const express = require('express');
const router = express.Router();
const { authenticate, requireAuth, requireRole } = require('../middleware/auth.middleware');
const Cart = require('../models/Cart');
const Product = require('../models/Product');
const Order = require('../models/Order');
const DiscountCode = require('../models/DiscountCode');
const ShippingAddress = require('../models/ShippingAddress');
const { sendOrderConfirmEmail } = require('../services/mail.service');
const Wallet = require('../models/Wallet');
const TransactionLog = require('../models/TransactionLog');

router.use(authenticate, requireAuth);

// ─── Giỏ hàng ─────────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    if (req.user.role === 'ADMIN') {
      req.flash('info', 'Tài khoản Quản trị viên không sử dụng giỏ hàng mua sắm.');
      return res.redirect('/admin');
    }
    const cart = await Cart.findOne({ user: req.user._id }).populate('items.product');
    res.render('pages/user/cart', {
      layout: 'layouts/main',
      title: 'Giỏ hàng – ORGO',
      cart: cart || { items: [], appliedCoupon: {} }
    });
  } catch (err) {
    console.error(err);
    res.redirect('/');
  }
});

// ─── Thêm vào giỏ (AJAX) ────────────────────────────────────────────────────
router.post('/add', async (req, res) => {
  try {
    if (req.user.role === 'ADMIN') {
      return res.json({ success: false, message: 'Tài khoản Quản trị viên không thể mua hàng' });
    }
    const { productId, quantity = 1, variantId } = req.body;
    const qty = Math.max(1, parseInt(quantity) || 1);
    const product = await Product.findOne({ _id: productId, status: 'ACTIVE' });
    if (!product) return res.json({ success: false, message: 'Sản phẩm không tồn tại' });
    if (product.stock < qty) {
      return res.json({ success: false, message: `Sản phẩm chỉ còn ${product.stock} ${product.unit || 'sản phẩm'}` });
    }

    // Determine price
    let price = product.price;
    let variantName = null;
    if (variantId) {
      const variant = product.variants.id(variantId);
      if (variant) { price = variant.price; variantName = variant.name; }
    }

    let cart = await Cart.findOne({ user: req.user._id });
    if (!cart) cart = new Cart({ user: req.user._id, items: [] });

    // Check if item already in cart
    const existIdx = cart.items.findIndex(i =>
      i.product.toString() === productId &&
      (variantId ? i.variantId?.toString() === variantId : !i.variantId)
    );

    if (existIdx >= 0) {
      const nextQty = cart.items[existIdx].quantity + qty;
      if (nextQty > product.stock) {
        return res.json({ success: false, message: `Tối đa ${product.stock} ${product.unit || 'sản phẩm'} trong kho` });
      }
      cart.items[existIdx].quantity = nextQty;
    } else {
      cart.items.push({ product: productId, variantId: variantId || null, variantName, price, quantity: qty });
    }

    await cart.save();
    const totalItems = cart.items.reduce((s, i) => s + i.quantity, 0);
    res.json({ success: true, message: 'Đã thêm vào giỏ hàng!', totalItems });
  } catch (err) {
    console.error(err);
    res.json({ success: false, message: 'Có lỗi xảy ra' });
  }
});

// ─── Thêm Combo Gói Rau Định Kỳ vào giỏ hàng (Reset giỏ cũ & khớp đúng giá gói) ──
router.get('/add-combo/:tier', async (req, res) => {
  try {
    const tier = req.params.tier;
    const comboConfigs = {
      basic: {
        label: 'Combo Gói Cơ Bản',
        targetTotal: 249000,
        items: [
          { slug: 'cai-bo-xoi-huu-co', qty: 1, unitPrice: 35000 },
          { slug: 'ca-chua-bi-cherry-do', qty: 1, unitPrice: 55000 },
          { slug: 'chuoi-laba-huu-co-da-lat', qty: 1, unitPrice: 38000 },
          { slug: 'cam-sanh-huu-co-ham-yen', qty: 1, unitPrice: 49000 },
          { slug: 'bo-sap-034-tay-nguyen', qty: 1, unitPrice: 72000 } // 35+55+38+49+72 = 249.000đ
        ],
        fallbackLimit: 5
      },
      family: {
        label: 'Combo Gói Gia Đình',
        targetTotal: 399000,
        items: [
          { slug: 'cai-kale-huu-co-da-lat', qty: 1, unitPrice: 45000 },
          { slug: 'cai-bo-xoi-huu-co', qty: 1, unitPrice: 35000 },
          { slug: 'ca-chua-bi-cherry-do', qty: 1, unitPrice: 55000 },
          { slug: 'cam-sanh-huu-co-ham-yen', qty: 1, unitPrice: 49000 },
          { slug: 'xoai-cat-hoa-loc-huu-co', qty: 1, unitPrice: 85000 },
          { slug: 'dau-tay-huu-co-giong-nhat', qty: 1, unitPrice: 130000 } // 45+35+55+49+85+130 = 399.000đ
        ],
        fallbackLimit: 6
      },
      premium: {
        label: 'Combo Gói Cao Cấp',
        targetTotal: 599000,
        items: [
          { slug: 'cai-kale-huu-co-da-lat', qty: 1, unitPrice: 45000 },
          { slug: 'cai-bo-xoi-huu-co', qty: 1, unitPrice: 35000 },
          { slug: 'cam-sanh-huu-co-ham-yen', qty: 1, unitPrice: 49000 },
          { slug: 'bo-sap-034-tay-nguyen', qty: 1, unitPrice: 75000 },
          { slug: 'tao-do-huu-co-nhap-khau', qty: 1, unitPrice: 115000 },
          { slug: 'hat-hanh-nhan-say-moc', qty: 1, unitPrice: 120000 },
          { slug: 'ca-phe-hat-rang-moc-cau-dat', qty: 1, unitPrice: 160000 } // 45+35+49+75+115+120+160 = 599.000đ
        ],
        fallbackLimit: 7
      }
    };

    const config = comboConfigs[tier];
    if (!config) {
      req.flash('error', 'Gói combo không hợp lệ');
      return res.redirect('/');
    }

    let cart = await Cart.findOne({ user: req.user._id });
    if (!cart) cart = new Cart({ user: req.user._id, items: [] });

    // Reset giỏ hàng cũ khi khách chọn gói combo mới để không bị cộng dồn nhiều gói
    cart.items = [];
    cart.appliedCoupon = undefined;

    const slugs = config.items.map(i => i.slug);
    let products = await Product.find({ slug: { $in: slugs }, status: 'ACTIVE' });

    const itemConfigMap = {};
    config.items.forEach(i => { itemConfigMap[i.slug] = i; });

    if (products.length === 0) {
      products = await Product.find({ status: 'ACTIVE' }).limit(config.fallbackLimit);
    }

    for (const prod of products) {
      const cfg = itemConfigMap[prod.slug];
      const addQty = cfg ? cfg.qty : 1;
      const itemPrice = cfg ? cfg.unitPrice : prod.price;
      cart.items.push({
        product: prod._id,
        variantId: null,
        variantName: config.label,
        price: itemPrice,
        quantity: addQty
      });
    }

    await cart.save();
    req.flash('success', `Đã chọn ${config.label} (${config.targetTotal.toLocaleString('vi-VN')}đ) vào giỏ hàng!`);
    res.redirect('/cart');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Không thể thêm gói combo vào giỏ hàng');
    res.redirect('/');
  }
});

// ─── Cập nhật số lượng (AJAX) ─────────────────────────────────────────────────
router.put('/update/:itemId', async (req, res) => {
  try {
    const { quantity } = req.body;
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.json({ success: false, message: 'Không tìm thấy giỏ hàng' });

    const item = cart.items.id(req.params.itemId);
    if (!item) return res.json({ success: false, message: 'Sản phẩm không có trong giỏ' });

    if (parseInt(quantity) <= 0) {
      item.deleteOne();
    } else {
      item.quantity = parseInt(quantity);
    }

    await cart.save();
    const total = cart.items.reduce((s, i) => s + i.price * i.quantity, 0);
    const totalItems = cart.items.reduce((s, i) => s + i.quantity, 0);
    res.json({ success: true, total, totalItems });
  } catch (err) {
    res.json({ success: false, message: 'Lỗi' });
  }
});

// ─── Xóa sản phẩm khỏi giỏ (Form POST) ────────────────────────────────────────
router.post('/remove', async (req, res) => {
  try {
    const { itemId } = req.body;
    const cart = await Cart.findOne({ user: req.user._id });
    if (cart && itemId) {
      cart.items.id(itemId)?.deleteOne();
      await cart.save();
      req.flash('success', 'Đã xóa sản phẩm khỏi giỏ hàng');
    }
    res.redirect('/cart');
  } catch (err) {
    console.error(err);
    req.flash('error', 'Không thể xóa sản phẩm');
    res.redirect('/cart');
  }
});

// ─── Xóa sản phẩm khỏi giỏ (AJAX DELETE) ──────────────────────────────────────
router.delete('/remove/:itemId', async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id });
    if (!cart) return res.json({ success: false });
    cart.items.id(req.params.itemId)?.deleteOne();
    await cart.save();
    const totalItems = cart.items.reduce((s, i) => s + i.quantity, 0);
    res.json({ success: true, totalItems });
  } catch (err) {
    res.json({ success: false });
  }
});

// ─── Áp dụng coupon (AJAX) ────────────────────────────────────────────────────
router.post('/apply-coupon', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code || !code.trim()) {
      return res.json({ success: false, message: 'Vui lòng nhập mã giảm giá' });
    }
    const cart = await Cart.findOne({ user: req.user._id }).populate('items.product');
    if (!cart || !cart.items.length) return res.json({ success: false, message: 'Giỏ hàng trống' });

    const coupon = await DiscountCode.findOne({
      code: code.trim().toUpperCase(),
      isActive: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }]
    });

    if (!coupon) return res.json({ success: false, message: 'Mã giảm giá không hợp lệ' });
    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
      return res.json({ success: false, message: 'Mã đã hết lượt sử dụng' });
    }

    const subtotal = cart.items.reduce((s, i) => s + i.price * i.quantity, 0);
    if (subtotal < coupon.minOrderAmount) {
      return res.json({ success: false, message: `Đơn hàng tối thiểu ${coupon.minOrderAmount.toLocaleString('vi-VN')}đ` });
    }

    let discount = 0;
    if (coupon.type === 'PERCENT') {
      discount = Math.round(subtotal * coupon.value / 100);
      if (coupon.maxDiscount) discount = Math.min(discount, coupon.maxDiscount);
    } else {
      discount = coupon.value;
    }

    cart.appliedCoupon = { code: coupon.code, discount };
    await cart.save();

    res.json({ success: true, message: `Áp dụng thành công! Giảm ${discount.toLocaleString('vi-VN')}đ`, discount });
  } catch (err) {
    res.json({ success: false, message: 'Lỗi' });
  }
});

module.exports = router;
