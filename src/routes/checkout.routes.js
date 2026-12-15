const express = require('express');
const router = express.Router();
const { authenticate, requireAuth } = require('../middleware/auth.middleware');
const Cart = require('../models/Cart');
const Order = require('../models/Order');
const ShippingAddress = require('../models/ShippingAddress');
const DiscountCode = require('../models/DiscountCode');
const Product = require('../models/Product');
const Wallet = require('../models/Wallet');
const TransactionLog = require('../models/TransactionLog');
const { sendOrderConfirmEmail } = require('../services/mail.service');

router.use(authenticate, requireAuth);

function getComboTier(cart) {
  if (!cart || !cart.items || !cart.items.length) return null;
  const v = cart.items[0].variantName || '';
  if (v.includes('Cơ Bản')) return 'basic';
  if (v.includes('Gia Đình')) return 'family';
  if (v.includes('Cao Cấp')) return 'premium';
  return null;
}

function calculateShippingFee(tier, km) {
  const dist = Math.max(1, parseFloat(km) || 3);
  if (tier === 'basic') return dist <= 3 ? 0 : Math.round((dist - 3) * 5000);
  if (tier === 'family') return dist <= 5 ? 0 : Math.round((dist - 5) * 5000);
  if (tier === 'premium') return dist <= 10 ? 0 : Math.round((dist - 10) * 5000);
  return 30000;
}

// ─── GET /checkout ────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const cart = await Cart.findOne({ user: req.user._id }).populate('items.product');
    if (!cart || cart.items.length === 0) {
      req.flash('error', 'Giỏ hàng trống');
      return res.redirect('/cart');
    }

    const addresses = await ShippingAddress.find({ user: req.user._id }).sort({ isDefault: -1 });
    const subtotal = cart.items.reduce((s, i) => s + i.price * i.quantity, 0);
    const discount = cart.appliedCoupon?.discount || 0;
    const comboTier = getComboTier(cart);
    const distanceKm = 3;
    const shippingFee = calculateShippingFee(comboTier, distanceKm);
    const total = Math.max(0, subtotal - discount) + shippingFee;

    res.render('pages/user/checkout', {
      layout: 'layouts/main',
      title: 'Đặt hàng – ORGO',
      cart, addresses, subtotal, discount, shippingFee, total, comboTier, distanceKm
    });
  } catch (err) {
    console.error(err);
    res.redirect('/cart');
  }
});

// ─── POST /checkout ───────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  try {
    const { addressId, paymentMethod, newAddress, recipientName, phone, address, distanceKm } = req.body;
    const cart = await Cart.findOne({ user: req.user._id }).populate('items.product');

    if (!cart || cart.items.length === 0) {
      req.flash('error', 'Giỏ hàng trống');
      return res.redirect('/cart');
    }

    // Determine shipping address
    let shippingAddr;
    if (addressId) {
      const addr = await ShippingAddress.findOne({ _id: addressId, user: req.user._id });
      if (!addr) { req.flash('error', 'Địa chỉ không hợp lệ'); return res.redirect('/checkout'); }
      shippingAddr = { fullName: addr.fullName, phone: addr.phone, province: addr.province, district: addr.district, ward: addr.ward, address: addr.address };
    } else if (newAddress) {
      const { fullName, phone: p, province, district, ward, address: a, saveAddress } = JSON.parse(newAddress);
      shippingAddr = { fullName, phone: p, province, district, ward, address: a };
      if (saveAddress) {
        await ShippingAddress.create({ user: req.user._id, ...shippingAddr });
      }
    } else if (recipientName && phone && address) {
      shippingAddr = { fullName: recipientName, phone, province: '', district: '', ward: '', address };
    } else {
      req.flash('error', 'Vui lòng nhập đầy đủ thông tin giao hàng');
      return res.redirect('/checkout');
    }

    // Build order items & validate ALL stock before mutating DB
    const Seller = require('../models/Seller');
    const orderItems = [];
    const stockUpdates = [];
    for (const item of cart.items) {
      const product = await Product.findById(item.product?._id || item.product);
      if (!product || product.status !== 'ACTIVE') {
        req.flash('error', `Sản phẩm "${item.product?.name || 'này'}" không còn hoạt động`);
        return res.redirect('/cart');
      }
      if (product.stock < item.quantity) {
        req.flash('error', `Sản phẩm "${product.name}" chỉ còn ${product.stock} ${product.unit || 'sản phẩm'}`);
        return res.redirect('/cart');
      }
      const seller = await Seller.findById(product.seller);
      orderItems.push({
        product: product._id,
        productName: product.name,
        productImage: product.thumbnail || (product.images && product.images[0]) || null,
        variantName: item.variantName,
        price: item.price,
        quantity: item.quantity,
        seller: product.seller,
        sellerName: seller?.shopName || ''
      });
      stockUpdates.push({ productId: product._id, quantity: item.quantity });
    }

    for (const upd of stockUpdates) {
      await Product.findByIdAndUpdate(upd.productId, { $inc: { stock: -upd.quantity } });
    }

    const subtotal = cart.items.reduce((s, i) => s + i.price * i.quantity, 0);
    const discount = cart.appliedCoupon?.discount || 0;
    const comboTier = getComboTier(cart);
    const shippingFee = calculateShippingFee(comboTier, distanceKm);
    const total = Math.max(0, subtotal - discount) + shippingFee;

    // Create order
    const order = await Order.create({
      user: req.user._id,
      items: orderItems,
      shippingAddress: shippingAddr,
      subtotal, shippingFee, discount, total,
      paymentMethod: paymentMethod || 'COD',
      paymentStatus: paymentMethod === 'COD' ? 'UNPAID' : 'UNPAID',
      couponCode: cart.appliedCoupon?.code
    });

    // Update coupon usage
    if (cart.appliedCoupon?.code) {
      await DiscountCode.findOneAndUpdate(
        { code: cart.appliedCoupon.code },
        { $inc: { usedCount: 1 } }
      );
    }

    // Clear cart
    await Cart.findByIdAndDelete(cart._id);

    // Send confirmation email
    const User = require('../models/User');
    const user = await User.findById(req.user._id);
    await sendOrderConfirmEmail(user.email, user.fullName, order).catch(console.error);
    res.redirect(`/checkout/success?orderId=${order._id}`);
  } catch (err) {
    console.error(err);
    req.flash('error', 'Đặt hàng thất bại, vui lòng thử lại');
    res.redirect('/checkout');
  }
});

// ─── GET /checkout/success ────────────────────────────────────────────────────
router.get('/success', async (req, res) => {
  try {
    const order = await Order.findById(req.query.orderId).populate('items.product');
    if (!order || order.user.toString() !== req.user._id.toString()) {
      return res.redirect('/');
    }
    res.render('pages/user/order-success', {
      layout: 'layouts/main',
      title: 'Đặt hàng thành công – ORGO',
      order
    });
  } catch (err) {
    res.redirect('/');
  }
});

module.exports = router;
