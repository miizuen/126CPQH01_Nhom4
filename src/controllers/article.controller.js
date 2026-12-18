const { isObjectIdOrHexString } = require('mongoose');
const Article = require('../models/Article');
const Expert = require('../models/Expert');
const Product = require('../models/Product');

const ingredientFilter = { status: 'ACTIVE', isOrganic: true };

async function renderArticleForm(req, res, article = {}, errorMessage) {
  const products = await Product.find(ingredientFilter).select('name price unit stock').sort({ name: 1 }).lean();
  const isAdmin = req.user.role === 'ADMIN';
  return res.status(errorMessage ? 400 : 200).render('pages/expert/article-form', {
    layout: isAdmin ? 'layouts/admin' : 'layouts/main',
    articleBasePath: isAdmin ? '/admin/articles' : '/expert',
    title: 'Viết bài chia sẻ kiến thức mới',
    article,
    products,
    selectedProducts: new Set(article.linkedProducts),
    errorMessage
  });
}

async function getNewArticle(req, res, next) {
  try {
    await renderArticleForm(req, res);
  } catch (err) {
    next(err);
  }
}

async function createArticle(req, res) {
  const isAdmin = req.user.role === 'ADMIN';
  const articleBasePath = isAdmin ? '/admin/articles' : '/expert';
  try {
    const { title, summary, content, category, thumbnail } = req.body;
    const submittedIds = [].concat(req.body.linkedProducts ?? []);
    const linkedProducts = [...new Set(submittedIds.filter(isObjectIdOrHexString).map(id => id.toLowerCase()))];
    const validCount = linkedProducts.length
      ? await Product.countDocuments({ ...ingredientFilter, _id: { $in: linkedProducts } })
      : 0;
    if (submittedIds.some(id => !isObjectIdOrHexString(id)) || validCount !== linkedProducts.length) {
      return await renderArticleForm(req, res, { title, summary, content, category, thumbnail, linkedProducts },
        'Một số nguyên liệu đã chọn không còn khả dụng. Vui lòng kiểm tra lại danh sách.');
    }

    let expertProfile = await Expert.findOne({ user: req.user._id });
    if (!expertProfile) {
      expertProfile = await Expert.create({
        user: req.user._id,
        displayName: req.user.fullName || 'Chuyên gia ORGO',
        title: isAdmin ? 'Quản trị viên nội dung ORGO' : 'Chuyên gia Nông nghiệp Hữu cơ'
      });
    }

    await Article.create({
      title,
      summary: summary || '',
      content: content || '',
      category: category || 'BLOG',
      linkedProducts,
      thumbnail: thumbnail || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80',
      expert: expertProfile._id,
      status: 'PUBLISHED',
      publishedAt: new Date()
    });

    req.flash('success', 'Xuất bản bài viết kiến thức thành công! ');
    res.redirect(articleBasePath);
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi lưu bài viết: ' + err.message);
    res.redirect(articleBasePath + '/new');
  }
}

module.exports = { getNewArticle, createArticle };
