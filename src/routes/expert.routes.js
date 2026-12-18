const express = require('express');
const router = express.Router();
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const Article = require('../models/Article');
const Expert = require('../models/Expert');
const { getNewArticle, createArticle } = require('../controllers/article.controller');

router.use(authenticate, requireRole('EXPERT', 'ADMIN'));

function redirectAdmin(req, res, next) {
  if (req.user.role !== 'ADMIN') return next();

  const target = req.route.path === '/new' ? '/admin/articles/new' : '/admin/articles';
  return res.redirect(req.method === 'POST' ? 307 : 302, target);
}

// ─── GET /expert: Danh sách bài viết ─────────────────────────────────────────
router.get('/', redirectAdmin, async (req, res) => {
  try {
    const expertProfile = await Expert.findOne({ user: req.user._id });
    const expertId = expertProfile ? expertProfile._id : req.user._id;

    const articles = await Article.find({
      $or: [{ expert: expertId }, { expert: req.user._id }]
    }).sort({ createdAt: -1 });

    res.render('pages/expert/articles', {
      title: 'Quản lý bài viết kiến thức hữu cơ – Chuyên gia',
      expertProfile,
      articles
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('pages/error/500', { message: 'Lỗi tải bài viết' });
  }
});

router.route('/new')
  .get(redirectAdmin, getNewArticle)
  .post(redirectAdmin, createArticle);

module.exports = router;
