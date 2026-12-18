const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth.middleware');
const Product = require('../models/Product');
const ProductCategory = require('../models/ProductCategory');
const Article = require('../models/Article');
const Seller = require('../models/Seller');

router.use(authenticate);

function pageNumber(value) {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 10000) : 1;
}

// ─── Trang chủ ───────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const [featuredProducts, categories, latestArticles, sellers] = await Promise.all([
      Product.find({ status: 'ACTIVE', isFeatured: true })
        .populate('seller', 'shopName shopSlug')
        .limit(8).sort({ totalSold: -1 }),
      ProductCategory.find({ isActive: true }).sort({ order: 1 }).limit(8),
      Article.find({ status: 'PUBLISHED' })
        .populate({ path: 'expert', populate: { path: 'user', select: 'fullName avatar' } })
        .sort({ publishedAt: -1 }).limit(6),
      Seller.find({ status: 'ACTIVE' }).limit(6)
    ]);

    // Best sellers
    const bestSellers = await Product.find({ status: 'ACTIVE' })
      .populate('seller', 'shopName')
      .sort({ totalSold: -1 }).limit(8);

    // New arrivals
    const newArrivals = await Product.find({ status: 'ACTIVE' })
      .populate('seller', 'shopName')
      .sort({ createdAt: -1 }).limit(8);

    res.render('pages/public/home', {
      layout: 'layouts/main',
      title: 'ORGO – Thực Phẩm Hữu Cơ Đích Thực',
      featuredProducts, categories, latestArticles,
      bestSellers, newArrivals, sellers
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('pages/error/500', { layout: 'layouts/main', title: 'Lỗi' });
  }
});

// ─── Shop / Danh sách sản phẩm ───────────────────────────────────────────────
router.get('/shop', async (req, res) => {
  try {
    const filters = Object.fromEntries(Object.entries(req.query).filter(([, value]) => typeof value === 'string'));
    const { q, category, minPrice, maxPrice, minRating, organic, sort } = filters;
    const page = pageNumber(filters.page);
    const limit = 12;
    const skip = (page - 1) * limit;

    let query = { status: 'ACTIVE' };

    // Text search (supports partial Vietnamese text reliably)
    if (q && q.trim()) {
      const regex = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [{ name: regex }, { description: regex }, { tags: regex }, { origin: regex }];
    }

    // Category filter
    let selectedCategory = null;
    if (category) {
      selectedCategory = await ProductCategory.findOne({ slug: category });
      if (selectedCategory) query.category = selectedCategory._id;
    }

    // Price filter
    const prices = {};
    if (minPrice && Number.isFinite(Number(minPrice))) prices.$gte = Number(minPrice);
    if (maxPrice && Number.isFinite(Number(maxPrice))) prices.$lte = Number(maxPrice);
    if (Object.keys(prices).length) query.price = prices;

    // Rating filter
    if (minRating && Number.isFinite(Number(minRating))) query.averageRating = { $gte: Number(minRating) };

    // Organic / Certification filter
    if (organic === 'true') {
      query.isOrganic = true;
    } else if (organic && organic.trim()) {
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { certifications: organic.trim() },
          { 'organicCert.certName': organic.trim() }
        ]
      });
    }

    // Sort
    let sortOpt = { createdAt: -1 };
    if (sort === 'price_asc') sortOpt = { price: 1 };
    else if (sort === 'price_desc') sortOpt = { price: -1 };
    else if (sort === 'rating') sortOpt = { averageRating: -1 };
    else if (sort === 'best_seller') sortOpt = { totalSold: -1 };

    const [products, total, categories] = await Promise.all([
      Product.find(query).populate('seller', 'shopName').sort(sortOpt).skip(skip).limit(limit),
      Product.countDocuments(query),
      ProductCategory.find({ isActive: true }).sort({ order: 1 })
    ]);

    res.render('pages/public/shop', {
      layout: 'layouts/main',
      title: q ? `Tìm kiếm: "${q}" – ORGO` : 'Cửa hàng – ORGO',
      products, categories, total,
      totalProducts: total,
      selectedCategory,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      query: filters
    });
  } catch (err) {
    console.error(err);
    res.redirect('/');
  }
});

// ─── Chi tiết sản phẩm (Hỗ trợ cả /shop/:slug và /products/:slug) ──────────────
const renderProductDetail = async (req, res) => {
  try {
    const product = await Product.findOne({ slug: req.params.slug, status: 'ACTIVE' })
      .populate('seller')
      .populate('category');

    if (!product) {
      return res.status(404).render('pages/error/404', {
        layout: 'layouts/main', title: 'Không tìm thấy sản phẩm'
      });
    }

    const Review = require('../models/Review');
    const [reviews, relatedProducts] = await Promise.all([
      Review.find({ product: product._id, status: 'PUBLISHED' })
        .populate('user', 'fullName avatar').sort({ createdAt: -1 }).limit(10),
      Product.find({
        category: product.category,
        status: 'ACTIVE',
        _id: { $ne: product._id }
      }).populate('seller', 'shopName').limit(4)
    ]);

    // Rating distribution
    const ratingDist = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    reviews.forEach(r => ratingDist[r.rating]++);

    res.render('pages/public/product-detail', {
      layout: 'layouts/main',
      title: `${product.name} – ORGO`,
      product, reviews, relatedProducts, ratingDist
    });
  } catch (err) {
    console.error(err);
    res.redirect('/shop');
  }
};

router.get('/shop/:slug', renderProductDetail);
router.get('/products/:slug', renderProductDetail);

// ─── Blog / Bài viết ─────────────────────────────────────────────────────────
router.get('/blog', async (req, res) => {
  try {
    const { category } = req.query;
    const page = pageNumber(req.query.page);
    const limit = 9;
    const skip = (page - 1) * limit;

    let query = { status: 'PUBLISHED' };
    if (category && ['BLOG', 'RECIPE', 'FAQ', 'NEWS'].includes(category)) {
      query.category = category;
    }

    const [articles, total] = await Promise.all([
      Article.find(query)
        .populate({ path: 'expert', populate: { path: 'user', select: 'fullName avatar' } })
        .sort({ publishedAt: -1 }).skip(skip).limit(limit),
      Article.countDocuments(query)
    ]);

    res.render('pages/public/blog', {
      layout: 'layouts/main',
      title: 'Blog & Công thức – ORGO',
      articles, total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      activeCategory: category || 'ALL'
    });
  } catch (err) {
    console.error(err);
    res.redirect('/');
  }
});

// ─── Chi tiết bài viết ────────────────────────────────────────────────────────
router.get('/blog/:slug', async (req, res) => {
  try {
    const productFields = 'name slug thumbnail images price unit stock description';
    const activeOrganicProducts = { status: 'ACTIVE', isOrganic: true };
    const article = await Article.findOne({ slug: req.params.slug, status: 'PUBLISHED' })
      .populate({ path: 'expert', populate: { path: 'user', select: 'fullName avatar' } })
      .populate({
        path: 'linkedProducts',
        match: activeOrganicProducts,
        select: productFields
      });

    if (!article) {
      return res.status(404).render('pages/error/404', { layout: 'layouts/main', title: '404' });
    }

    // Increment view
    await Article.findByIdAndUpdate(article._id, { $inc: { viewCount: 1 } });

    const articleProducts = article.linkedProducts.length ? article.linkedProducts : await Product.find({
      ...activeOrganicProducts,
      stock: { $gt: 0 }
    }).select(productFields).sort({ isFeatured: -1, totalSold: -1, _id: 1 }).limit(3).lean();

    const related = await Article.find({
      status: 'PUBLISHED',
      category: article.category,
      _id: { $ne: article._id }
    }).limit(3).sort({ publishedAt: -1 });

    res.render('pages/public/article-detail', {
      layout: 'layouts/main',
      title: `${article.title} – ORGO`,
      article, related, articleProducts
    });
  } catch (err) {
    console.error(err);
    res.redirect('/blog');
  }
});

// ─── Trang About ─────────────────────────────────────────────────────────────
router.get('/about', (req, res) => {
  res.render('pages/public/about', {
    layout: 'layouts/main',
    title: 'Về Chúng Tôi – ORGO'
  });
});

// ─── Trang Contact ────────────────────────────────────────────────────────────
router.get('/contact', (req, res) => {
  res.render('pages/public/contact', {
    layout: 'layouts/main',
    title: 'Liên Hệ – ORGO'
  });
});

module.exports = router;
