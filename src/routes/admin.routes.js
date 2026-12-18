const express = require('express');
const router = express.Router();
const { authenticate, requireRole } = require('../middleware/auth.middleware');
const User = require('../models/User');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Seller = require('../models/Seller');
const Expert = require('../models/Expert');
const Article = require('../models/Article');
const Wallet = require('../models/Wallet');
const PayoutRequest = require('../models/PayoutRequest');
const TransactionLog = require('../models/TransactionLog');
const { getNewArticle, createArticle } = require('../controllers/article.controller');

// ─── Middleware: Chỉ ADMIN mới vào được ──────────────────────────────────────
router.use(authenticate, requireRole('ADMIN'));

// Nạp số lượng yêu cầu chờ duyệt cho Sidebar Admin
router.use(async (req, res, next) => {
  res.locals.adminPath = req.path;
  try {
    const [pendingPayouts, pendingProducts, pendingUpgrades] = await Promise.all([
      PayoutRequest.countDocuments({ status: 'PENDING' }),
      Product.countDocuments({ status: 'PENDING_REVIEW' }),
      User.countDocuments({ 'upgradeRequest.status': 'PENDING' })
    ]);
    res.locals.adminBadges = { pendingPayouts, pendingProducts, pendingUpgrades };
  } catch (e) {
    res.locals.adminBadges = { pendingPayouts: 0, pendingProducts: 0, pendingUpgrades: 0 };
  }
  next();
});

// ─── GET /admin: Dashboard thống kê ──────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const [
      totalUsers,
      totalSellers,
      totalOrders,
      totalProducts,
      pendingProductsCount,
      pendingPayoutsCount,
      revenueAgg,
      pendingPayoutAgg,
      recentOrders,
      pendingPayouts,
      pendingProductsList
    ] = await Promise.all([
      User.countDocuments(),
      Seller.countDocuments(),
      Order.countDocuments(),
      Product.countDocuments(),
      Product.countDocuments({ status: 'PENDING_REVIEW' }),
      PayoutRequest.countDocuments({ status: 'PENDING' }),
      Order.aggregate([
        { $match: { status: 'DELIVERED' } },
        { $group: { _id: null, total: { $sum: '$total' } } }
      ]),
      PayoutRequest.aggregate([
        { $match: { status: 'PENDING' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Order.find().populate('user', 'fullName email').sort({ createdAt: -1 }).limit(6),
      PayoutRequest.find({ status: 'PENDING' }).populate('requester', 'fullName email').sort({ createdAt: -1 }).limit(5),
      Product.find({ status: 'PENDING_REVIEW' }).populate('seller', 'shopName').sort({ createdAt: -1 }).limit(5)
    ]);

    const totalRevenue = revenueAgg[0]?.total || 0;
    const pendingPayoutAmount = pendingPayoutAgg[0]?.total || 0;

    res.render('pages/admin/dashboard', {
      layout: 'layouts/admin',
      title: 'Quản trị hệ thống ORGO',
      stats: {
        totalUsers,
        totalSellers,
        totalOrders,
        totalProducts,
        pendingProductsCount,
        pendingPayoutsCount,
        pendingPayoutAmount,
        totalRevenue
      },
      recentOrders,
      pendingPayouts,
      pendingProductsList
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('pages/error/500', { layout: 'layouts/admin', message: 'Lỗi tải trang quản trị' });
  }
});

router.get('/articles', async (req, res, next) => {
  try {
    const pageSize = 20;
    const total = await Article.countDocuments();
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const requestedPage = Number(req.query.page);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? Math.min(requestedPage, totalPages)
      : 1;
    const articles = await Article.find()
      .select('title slug expert category status viewCount publishedAt updatedAt')
      .populate('expert', 'displayName')
      .sort({ updatedAt: -1, _id: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean();

    res.render('pages/admin/articles', {
      layout: 'layouts/admin',
      title: 'Quản lý bài viết', articles, total, page, totalPages
    });
  } catch (err) {
    next(err);
  }
});

router.route('/articles/new')
  .get(getNewArticle)
  .post(createArticle);

// ─── GET /admin/payouts: Duyệt yêu cầu rút tiền Seller ───────────────────────
router.get('/payouts', async (req, res) => {
  try {
    const { status = 'ALL' } = req.query;
    const query = status !== 'ALL' ? { status } : {};

    const payouts = await PayoutRequest.find(query)
      .populate('requester', 'fullName email phone')
      .populate('wallet', 'balance lockedAmount')
      .populate('processedBy', 'fullName')
      .sort({ createdAt: -1 });

    // Map seller shopName cho từng requester
    const requesterIds = payouts.map(p => p.requester?._id).filter(Boolean);
    const sellers = await Seller.find({ user: { $in: requesterIds } }).select('user shopName');
    const sellerMap = {};
    sellers.forEach(s => { sellerMap[s.user.toString()] = s.shopName; });

    const [pendingCount, paidCount, rejectedCount, pendingTotalAgg] = await Promise.all([
      PayoutRequest.countDocuments({ status: 'PENDING' }),
      PayoutRequest.countDocuments({ status: 'PAID' }),
      PayoutRequest.countDocuments({ status: 'REJECTED' }),
      PayoutRequest.aggregate([
        { $match: { status: 'PENDING' } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])
    ]);

    res.render('pages/admin/payouts', {
      layout: 'layouts/admin',
      title: 'Duyệt rút tiền Seller',
      payouts,
      sellerMap,
      activeStatus: status,
      summary: {
        pendingCount,
        paidCount,
        rejectedCount,
        pendingAmount: pendingTotalAgg[0]?.total || 0
      }
    });
  } catch (err) {
    console.error(err);
    req.flash('error', 'Không thể tải danh sách yêu cầu rút tiền');
    res.redirect('/admin');
  }
});

// ─── POST /admin/payouts/:id/approve: Duyệt & xác nhận đã chuyển khoản ──────
router.post('/payouts/:id/approve', async (req, res) => {
  try {
    const payout = await PayoutRequest.findById(req.params.id);
    if (!payout || payout.status !== 'PENDING') {
      req.flash('error', 'Yêu cầu rút tiền không tồn tại hoặc đã được xử lý');
      return res.redirect('/admin/payouts');
    }

    const wallet = await Wallet.findById(payout.wallet);
    if (!wallet || wallet.balance < payout.amount || wallet.lockedAmount < payout.amount) {
      req.flash('error', 'Số dư hoặc số tiền tạm giữ trong ví không hợp lệ');
      return res.redirect('/admin/payouts');
    }

    wallet.balance -= payout.amount;
    wallet.lockedAmount = Math.max(0, wallet.lockedAmount - payout.amount);
    await wallet.save();

    const note = req.body.adminNote?.trim() || 'Admin đã duyệt và chuyển khoản qua ngân hàng';
    payout.status = 'PAID';
    payout.processedBy = req.user._id;
    payout.processedAt = new Date();
    payout.adminNote = note;
    await payout.save();

    await TransactionLog.create({
      wallet: wallet._id,
      type: 'DEBIT',
      amount: payout.amount,
      balanceAfter: wallet.balance,
      refId: payout._id,
      refType: 'PayoutRequest',
      description: `Đã giải ngân rút tiền – ${payout.bankName} ${payout.accountNo}`
    });

    req.flash('success', `Đã duyệt & xác nhận chuyển ${payout.amount.toLocaleString('vi-VN')}đ cho ${payout.accountName}!`);
    res.redirect('/admin/payouts');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi xử lý duyệt rút tiền');
    res.redirect('/admin/payouts');
  }
});

// ─── POST /admin/payouts/:id/reject: Từ chối & hoàn tiền tạm giữ về ví ───────
router.post('/payouts/:id/reject', async (req, res) => {
  try {
    const payout = await PayoutRequest.findById(req.params.id);
    if (!payout || payout.status !== 'PENDING') {
      req.flash('error', 'Yêu cầu rút tiền không tồn tại hoặc đã được xử lý');
      return res.redirect('/admin/payouts');
    }

    const wallet = await Wallet.findById(payout.wallet);
    if (wallet) {
      wallet.lockedAmount = Math.max(0, wallet.lockedAmount - payout.amount);
      await wallet.save();

      await TransactionLog.create({
        wallet: wallet._id,
        type: 'UNLOCK',
        amount: payout.amount,
        balanceAfter: wallet.balance,
        refId: payout._id,
        refType: 'PayoutRequest',
        description: `Hoàn tiền tạm giữ (từ chối rút tiền) – ${req.body.adminNote?.trim() || 'Thông tin chưa hợp lệ'}`
      });
    }

    payout.status = 'REJECTED';
    payout.processedBy = req.user._id;
    payout.processedAt = new Date();
    payout.adminNote = req.body.adminNote?.trim() || 'Yêu cầu rút tiền bị từ chối bởi Quản trị viên';
    await payout.save();

    req.flash('success', `Đã từ chối lệnh rút ${payout.amount.toLocaleString('vi-VN')}đ và hoàn tiền về số dư khả dụng của Seller.`);
    res.redirect('/admin/payouts');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi từ chối lệnh rút tiền');
    res.redirect('/admin/payouts');
  }
});

// ─── GET /admin/products: Kiểm duyệt nông sản Seller ──────────────────────────
router.get('/products', async (req, res) => {
  try {
    const { status = 'ALL' } = req.query;
    const query = status !== 'ALL' ? { status } : {};

    const products = await Product.find(query)
      .populate('seller', 'shopName')
      .populate('category', 'name')
      .sort({ createdAt: -1 });

    res.render('pages/admin/products', {
      layout: 'layouts/admin',
      title: 'Kiểm duyệt nông sản',
      products,
      activeStatus: status
    });
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi tải danh sách sản phẩm');
    res.redirect('/admin');
  }
});

router.post('/products/:id/approve', async (req, res) => {
  try {
    await Product.findByIdAndUpdate(req.params.id, { status: 'ACTIVE', adminNote: '' });
    req.flash('success', 'Đã duyệt sản phẩm lên sàn thành công!');
    res.redirect('/admin/products');
  } catch (err) {
    req.flash('error', 'Không thể duyệt sản phẩm');
    res.redirect('/admin/products');
  }
});

router.post('/products/:id/reject', async (req, res) => {
  try {
    const adminNote = req.body.adminNote?.trim() || 'Sản phẩm chưa đáp ứng tiêu chuẩn kiểm định';
    await Product.findByIdAndUpdate(req.params.id, { status: 'REJECTED', adminNote });
    req.flash('success', 'Đã từ chối sản phẩm.');
    res.redirect('/admin/products');
  } catch (err) {
    req.flash('error', 'Không thể từ chối sản phẩm');
    res.redirect('/admin/products');
  }
});

// ─── GET /admin/users: Quản lý người dùng & yêu cầu nâng cấp ─────────────────
router.get('/users', async (req, res) => {
  try {
    const { role = 'ALL' } = req.query;
    const query = role !== 'ALL' ? { role } : {};
    const users = await User.find(query).sort({ createdAt: -1 });
    const upgradeRequests = await User.find({ 'upgradeRequest.status': 'PENDING' }).sort({ 'upgradeRequest.submittedAt': -1 });

    res.render('pages/admin/users', {
      layout: 'layouts/admin',
      title: 'Quản lý người dùng & phân quyền',
      users,
      upgradeRequests,
      activeRole: role
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('pages/error/500', { layout: 'layouts/admin', message: 'Lỗi tải danh sách người dùng' });
  }
});

// ─── POST /admin/users/:id/role: Phân quyền người dùng ───────────────────────
router.post('/users/:id/role', async (req, res) => {
  try {
    const { role } = req.body;
    const validRoles = ['USER', 'SELLER', 'EXPERT', 'ADMIN'];
    if (!validRoles.includes(role)) {
      req.flash('error', 'Vai trò không hợp lệ');
      return res.redirect('/admin/users');
    }
    if (req.params.id === req.user._id.toString() && role !== 'ADMIN') {
      req.flash('error', 'Không thể tự hạ quyền tài khoản Admin đang đăng nhập');
      return res.redirect('/admin/users');
    }

    const user = await User.findByIdAndUpdate(req.params.id, { role }, { new: true });
    if (user && role === 'SELLER') {
      const existingSeller = await Seller.findOne({ user: user._id });
      if (!existingSeller) {
        await Seller.create({
          user: user._id,
          shopName: user.upgradeData?.shopName || user.fullName || 'Nông Trại ORGO',
          shopDescription: user.upgradeData?.shopDescription || 'Nông trại đối tác ORGO Organic',
          address: user.upgradeData?.address || user.address || '',
          status: 'ACTIVE'
        });
      }
      const existingWallet = await Wallet.findOne({ user: user._id });
      if (!existingWallet) await Wallet.create({ user: user._id });
    } else if (user && role === 'EXPERT') {
      const existingExpert = await Expert.findOne({ user: user._id });
      if (!existingExpert) {
        await Expert.create({
          user: user._id,
          displayName: user.fullName,
          title: user.upgradeData?.title || 'Chuyên gia Dinh dưỡng & Nông nghiệp Hữu cơ',
          specialization: user.upgradeData?.specialization || 'Nông nghiệp sạch',
          status: 'ACTIVE'
        });
      }
    }

    req.flash('success', `Cập nhật quyền ${user?.fullName || ''} thành ${role} thành công!`);
    res.redirect('/admin/users');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Cập nhật quyền thất bại');
    res.redirect('/admin/users');
  }
});

// ─── POST /admin/users/:id/status: Khóa / Mở khóa tài khoản ──────────────────
router.post('/users/:id/status', async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString()) {
      req.flash('error', 'Không thể khóa tài khoản Admin đang đăng nhập');
      return res.redirect('/admin/users');
    }
    const { status } = req.body;
    if (!['ACTIVE', 'BANNED'].includes(status)) {
      req.flash('error', 'Trạng thái không hợp lệ');
      return res.redirect('/admin/users');
    }
    await User.findByIdAndUpdate(req.params.id, { status });
    req.flash('success', status === 'BANNED' ? 'Đã khóa tài khoản!' : 'Đã mở khóa tài khoản!');
    res.redirect('/admin/users');
  } catch (err) {
    req.flash('error', 'Lỗi cập nhật trạng thái tài khoản');
    res.redirect('/admin/users');
  }
});

// ─── Duyệt yêu cầu nâng cấp Seller / Expert ──────────────────────────────────
router.post('/users/:id/upgrade-approve', async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user || user.upgradeRequest?.status !== 'PENDING') {
      req.flash('error', 'Yêu cầu nâng cấp không hợp lệ');
      return res.redirect('/admin/users');
    }
    const targetRole = user.upgradeRequest.type;
    user.role = targetRole;
    user.upgradeRequest.status = 'APPROVED';
    user.upgradeRequest.reviewedAt = new Date();
    await user.save();

    if (targetRole === 'SELLER') {
      const existingSeller = await Seller.findOne({ user: user._id });
      if (!existingSeller) {
        await Seller.create({
          user: user._id,
          shopName: user.upgradeData?.shopName || user.fullName,
          shopDescription: user.upgradeData?.shopDescription || 'Nông trại đối tác ORGO',
          address: user.upgradeData?.address || user.address || '',
          status: 'ACTIVE'
        });
      }
      if (!await Wallet.findOne({ user: user._id })) await Wallet.create({ user: user._id });
    } else if (targetRole === 'EXPERT') {
      const existingExpert = await Expert.findOne({ user: user._id });
      if (!existingExpert) {
        await Expert.create({
          user: user._id,
          displayName: user.fullName,
          title: user.upgradeData?.title || 'Chuyên gia Dinh dưỡng & Hữu cơ',
          specialization: user.upgradeData?.specialization || '',
          bio: user.upgradeData?.bio || '',
          credentials: user.upgradeData?.credentials || '',
          status: 'ACTIVE'
        });
      }
    }

    req.flash('success', `Đã duyệt tài khoản ${user.fullName} lên vai trò ${targetRole}!`);
    res.redirect('/admin/users');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Lỗi duyệt nâng cấp tài khoản');
    res.redirect('/admin/users');
  }
});

router.post('/users/:id/upgrade-reject', async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user || user.upgradeRequest?.status !== 'PENDING') {
      req.flash('error', 'Yêu cầu nâng cấp không hợp lệ');
      return res.redirect('/admin/users');
    }
    user.upgradeRequest.status = 'REJECTED';
    user.upgradeRequest.reviewedAt = new Date();
    user.upgradeRequest.adminNote = req.body.adminNote?.trim() || 'Chưa đạt yêu cầu';
    await user.save();
    req.flash('success', `Đã từ chối yêu cầu nâng cấp của ${user.fullName}.`);
    res.redirect('/admin/users');
  } catch (err) {
    req.flash('error', 'Lỗi từ chối nâng cấp');
    res.redirect('/admin/users');
  }
});

// ─── GET /admin/orders: Quản lý toàn bộ đơn hàng ─────────────────────────────
router.get('/orders', async (req, res) => {
  try {
    const { status = 'ALL' } = req.query;
    const query = status !== 'ALL' ? { status } : {};
    const orders = await Order.find(query)
      .populate('user', 'fullName email phone')
      .sort({ createdAt: -1 });
    res.render('pages/admin/orders', {
      layout: 'layouts/admin',
      title: 'Quản lý đơn hàng toàn sàn',
      orders,
      activeStatus: status
    });
  } catch (err) {
    console.error(err);
    res.status(500).render('pages/error/500', { layout: 'layouts/admin', message: 'Lỗi tải danh sách đơn hàng' });
  }
});

module.exports = router;
