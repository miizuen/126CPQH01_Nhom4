const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const Product = require('../models/Product');
const ProductCategory = require('../models/ProductCategory');
const Order = require('../models/Order');
const Seller = require('../models/Seller');
const Wallet = require('../models/Wallet');
const PayoutRequest = require('../models/PayoutRequest');
const TransactionLog = require('../models/TransactionLog');
const multer = require('multer');

const uploadDir = path.join(__dirname, '../../public/uploads/products');
fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, Date.now() + '-' + Math.round(Math.random() * 1e6) + ext);
  }
});
const upload = multer({ storage });

router.use(authenticate, requireRole('SELLER'));

// ─── Dashboard ────────────────────────────────────────────────────────────────
router.get('/dashboard', async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    if (!seller) return res.redirect('/user/upgrade');

    const [totalProducts, pendingOrders, wallet, recentOrders] = await Promise.all([
      Product.countDocuments({ seller: seller._id }),
      Order.countDocuments({ 'items.seller': seller._id, status: 'PENDING' }),
      Wallet.findOne({ user: req.user._id }),
      Order.find({ 'items.seller': seller._id }).sort({ createdAt: -1 }).limit(5)
    ]);

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const revenueData = await Order.aggregate([
      { $match: { 'items.seller': seller._id, status: 'DELIVERED', createdAt: { $gte: sevenDaysAgo } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, revenue: { $sum: '$total' } } },
      { $sort: { _id: 1 } }
    ]);

    const orderStats = await Order.aggregate([
      { $match: { 'items.seller': seller._id } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);

    res.render('pages/seller/dashboard', {
      layout: 'layouts/seller',
      title: 'Dashboard – ORGO Seller',
      seller, totalProducts, pendingOrders, wallet: wallet || { balance: 0, lockedAmount: 0 },
      recentOrders, revenueData, orderStats
    });
  } catch (err) { console.error(err); res.redirect('/'); }
});

// ─── Sản phẩm ─────────────────────────────────────────────────────────────────
router.get('/products', async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    if (!seller) return res.redirect('/user/upgrade');
    const { status, page = 1 } = req.query;
    const limit = 100;
    let query = { seller: seller._id };
    if (status && status !== 'ALL') query.status = status;

    const [products, total, categories] = await Promise.all([
      Product.find(query).populate('category').sort({ createdAt: -1 })
        .skip((parseInt(page) - 1) * limit).limit(limit),
      Product.countDocuments(query),
      ProductCategory.find({ isActive: true })
    ]);

    res.render('pages/seller/products', {
      layout: 'layouts/seller',
      title: 'Sản phẩm – ORGO Seller',
      products, total, categories,
      totalPages: Math.ceil(total / limit), currentPage: parseInt(page),
      activeStatus: status || 'ALL'
    });
  } catch (err) { res.redirect('/seller/dashboard'); }
});

const renderCreateProduct = async (req, res) => {
  const categories = await ProductCategory.find({ isActive: true });
  res.render('pages/seller/product-form', {
    layout: 'layouts/seller',
    title: 'Thêm nông sản mới – ORGO',
    product: null, categories
  });
};
router.get('/products/new', renderCreateProduct);
router.get('/products/create', renderCreateProduct);

router.post('/products', upload.array('images', 5), async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    if (!seller) return res.redirect('/user/upgrade');
    const { name, category, description, ingredients, usageGuide, price, comparePrice, stock, unit, isOrganic, tags, origin, certifications, imageUrl } = req.body;

    let images = req.files?.map(f => '/uploads/products/' + f.filename) || [];
    if (imageUrl && imageUrl.trim()) {
      images = [imageUrl.trim(), ...images];
    }

    const certList = Array.isArray(certifications)
      ? certifications
      : (certifications ? String(certifications).split(',').map(c => c.trim()).filter(Boolean) : ['VietGAP']);

    await Product.create({
      name,
      category: category || undefined,
      description, ingredients, usageGuide,
      origin: origin || seller.shopName,
      certifications: certList,
      price: parseFloat(price),
      comparePrice: comparePrice ? parseFloat(comparePrice) : null,
      stock: parseInt(stock) || 0,
      unit: unit || 'kg',
      isOrganic: isOrganic === 'on' || isOrganic === 'true',
      images,
      thumbnail: images[0] || '/images/cai-kale.jpg',
      tags: tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [],
      seller: seller._id,
      status: 'PENDING_REVIEW'
    });

    req.flash('success', 'Sản phẩm đã được gửi để Admin kiểm duyệt trước khi lên sàn!');
    res.redirect('/seller/products');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Có lỗi xảy ra khi thêm sản phẩm');
    res.redirect('/seller/products/new');
  }
});

const renderEditProduct = async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    const [product, categories] = await Promise.all([
      Product.findOne({ _id: req.params.id, seller: seller._id }),
      ProductCategory.find({ isActive: true })
    ]);
    if (!product) return res.redirect('/seller/products');
    res.render('pages/seller/product-form', {
      layout: 'layouts/seller',
      title: 'Chỉnh sửa sản phẩm',
      product, categories
    });
  } catch (err) { res.redirect('/seller/products'); }
};
router.get('/products/:id/edit', renderEditProduct);
router.get('/products/edit/:id', renderEditProduct);

router.post('/products/:id', upload.array('images', 5), async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    const product = await Product.findOne({ _id: req.params.id, seller: seller._id });
    if (!product) return res.redirect('/seller/products');

    const { name, category, description, ingredients, usageGuide, price, comparePrice, stock, unit, isOrganic, tags, origin, certifications, imageUrl } = req.body;
    let newImages = req.files?.map(f => '/uploads/products/' + f.filename) || [];
    if (imageUrl && imageUrl.trim()) {
      newImages = [imageUrl.trim(), ...newImages];
    }

    const certList = Array.isArray(certifications)
      ? certifications
      : (certifications ? String(certifications).split(',').map(c => c.trim()).filter(Boolean) : product.certifications);

    product.name = name;
    if (category) product.category = category;
    product.description = description;
    product.ingredients = ingredients;
    product.usageGuide = usageGuide;
    product.origin = origin || product.origin;
    product.certifications = certList;
    product.price = parseFloat(price);
    product.comparePrice = comparePrice ? parseFloat(comparePrice) : null;
    product.stock = parseInt(stock) || 0;
    product.unit = unit || 'kg';
    product.isOrganic = isOrganic === 'on' || isOrganic === 'true';
    product.tags = tags ? tags.split(',').map(t => t.trim()).filter(Boolean) : [];
    if (newImages.length > 0) { product.images = newImages; product.thumbnail = newImages[0]; }
    product.status = 'PENDING_REVIEW';

    await product.save();
    req.flash('success', 'Cập nhật thành công! Sản phẩm đang chờ Admin duyệt lại.');
    res.redirect('/seller/products');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi cập nhật sản phẩm');
    res.redirect('/seller/products');
  }
});

router.post('/products/delete/:id', async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    await Product.findOneAndUpdate({ _id: req.params.id, seller: seller._id }, { status: 'INACTIVE' });
    req.flash('success', 'Đã gỡ sản phẩm khỏi gian hàng.');
    res.redirect('/seller/products');
  } catch (err) {
    req.flash('error', 'Không thể gỡ sản phẩm');
    res.redirect('/seller/products');
  }
});

router.delete('/products/:id', async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    await Product.findOneAndUpdate({ _id: req.params.id, seller: seller._id }, { status: 'INACTIVE' });
    res.json({ success: true });
  } catch (err) { res.json({ success: false }); }
});

// ─── Đơn hàng của Seller ──────────────────────────────────────────────────────
router.get('/orders', async (req, res) => {
  try {
    const seller = await Seller.findOne({ user: req.user._id });
    if (!seller) return res.redirect('/user/upgrade');
    const { status, page = 1 } = req.query;
    const limit = 20;
    let query = { 'items.seller': seller._id };
    if (status && status !== 'ALL') query.status = status;

    const [orders, total] = await Promise.all([
      Order.find(query).populate('user', 'fullName phone email').sort({ createdAt: -1 }).skip((parseInt(page) - 1) * limit).limit(limit),
      Order.countDocuments(query)
    ]);

    res.render('pages/seller/orders', {
      layout: 'layouts/seller',
      title: 'Đơn hàng – ORGO Seller',
      orders, total, activeStatus: status || 'ALL',
      totalPages: Math.ceil(total / limit), currentPage: parseInt(page)
    });
  } catch (err) { res.redirect('/seller/dashboard'); }
});

router.post('/orders/:id/status', async (req, res) => {
  const wantsJson = req.xhr || (req.headers.accept && req.headers.accept.includes('application/json') && !req.headers.accept.includes('text/html'));
  try {
    const { status } = req.body;
    const seller = await Seller.findOne({ user: req.user._id });
    const order = await Order.findOne({ _id: req.params.id, 'items.seller': seller._id });
    if (!order) {
      if (wantsJson) return res.json({ success: false, message: 'Không tìm thấy đơn hàng' });
      req.flash('error', 'Không tìm thấy đơn hàng');
      return res.redirect('/seller/orders');
    }

    const allowedTransitions = {
      PENDING: ['CONFIRMED', 'SHIPPING', 'DELIVERED'],
      CONFIRMED: ['SHIPPING', 'DELIVERED'],
      SHIPPING: ['DELIVERED']
    };

    if (!allowedTransitions[order.status]?.includes(status)) {
      if (wantsJson) return res.json({ success: false, message: 'Trạng thái không hợp lệ' });
      req.flash('error', 'Không thể chuyển sang trạng thái này');
      return res.redirect('/seller/orders');
    }

    order.status = status;
    if (status === 'CONFIRMED' && !order.confirmedAt) order.confirmedAt = new Date();
    if (status === 'SHIPPING') {
      if (!order.confirmedAt) order.confirmedAt = new Date();
      order.shippedAt = new Date();
    }
    if (status === 'DELIVERED') {
      order.deliveredAt = new Date();
      order.paymentStatus = 'PAID';
      // Credit seller wallet (90% after 10% platform fee)
      const sellerRevenue = Math.floor(order.total * 0.9);
      const wallet = await Wallet.findOneAndUpdate(
        { user: req.user._id },
        { $inc: { balance: sellerRevenue } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
      await TransactionLog.create({
        wallet: wallet._id, type: 'CREDIT',
        amount: sellerRevenue, balanceAfter: wallet.balance,
        refId: order._id, refType: 'Order',
        description: `Thu nhập từ đơn hàng #${order.orderCode || order._id.toString().slice(-8).toUpperCase()}`
      });
      // Update totalSold stats
      for (const item of order.items) {
        if (item.product) {
          await Product.findByIdAndUpdate(item.product, { $inc: { totalSold: item.quantity } });
        }
      }
      await Seller.findByIdAndUpdate(seller._id, { $inc: { totalSales: 1 } });
    }
    await order.save();
    if (wantsJson) return res.json({ success: true, message: `Cập nhật trạng thái: ${status}` });
    req.flash('success', 'Cập nhật trạng thái đơn hàng thành công!');
    res.redirect('/seller/orders');
  } catch (err) {
    console.error(err);
    if (wantsJson) return res.json({ success: false, message: 'Có lỗi xảy ra' });
    req.flash('error', 'Cập nhật trạng thái thất bại');
    res.redirect('/seller/orders');
  }
});

// ─── Ví tiền ──────────────────────────────────────────────────────────────────
router.get('/wallet', async (req, res) => {
  try {
    const [wallet, payoutHistory] = await Promise.all([
      Wallet.findOne({ user: req.user._id }),
      PayoutRequest.find({ requester: req.user._id }).sort({ createdAt: -1 }).limit(15)
    ]);

    let txns = [];
    if (wallet) {
      txns = await TransactionLog.find({ wallet: wallet._id }).sort({ createdAt: -1 }).limit(30);
    }

    res.render('pages/seller/wallet', {
      layout: 'layouts/seller',
      title: 'Ví tiền – ORGO Seller',
      wallet: wallet || { balance: 0, lockedAmount: 0 },
      transactions: txns, payoutHistory
    });
  } catch (err) { res.redirect('/seller/dashboard'); }
});

router.post('/wallet/payout', async (req, res) => {
  try {
    const { amount, bankName, accountNo, accountName } = req.body;
    const parsedAmount = parseInt(amount, 10);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 50000) {
      return res.json({ success: false, message: 'Số tiền rút tối thiểu là 50.000đ' });
    }
    if (!bankName?.trim() || !accountNo?.trim() || !accountName?.trim()) {
      return res.json({ success: false, message: 'Vui lòng nhập đầy đủ thông tin ngân hàng thụ hưởng' });
    }

    const wallet = await Wallet.findOne({ user: req.user._id });
    if (!wallet) return res.json({ success: false, message: 'Không tìm thấy ví' });

    const available = wallet.balance - wallet.lockedAmount;
    if (parsedAmount > available) {
      return res.json({ success: false, message: 'Số dư khả dụng không đủ để rút khoản này' });
    }

    const existing = await PayoutRequest.findOne({ requester: req.user._id, status: 'PENDING' });
    if (existing) return res.json({ success: false, message: 'Đang có yêu cầu rút tiền chờ Admin duyệt' });

    wallet.lockedAmount += parsedAmount;
    await wallet.save();

    const payout = await PayoutRequest.create({
      wallet: wallet._id, requester: req.user._id,
      amount: parsedAmount,
      bankName: bankName.trim(),
      accountNo: accountNo.trim(),
      accountName: accountName.trim().toUpperCase()
    });

    await TransactionLog.create({
      wallet: wallet._id, type: 'LOCK',
      amount: parsedAmount, balanceAfter: wallet.balance,
      refId: payout._id, refType: 'PayoutRequest',
      description: `Khoá tiền chờ Admin duyệt rút – ${bankName.trim()} ${accountNo.trim()}`
    });

    res.json({ success: true, message: 'Yêu cầu rút tiền đã được gửi tới Quản trị viên ORGO để duyệt!' });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: 'Có lỗi xảy ra khi tạo yêu cầu rút tiền' });
  }
});

module.exports = router;
