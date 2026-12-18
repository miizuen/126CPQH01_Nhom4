const express = require('express');
const router = express.Router();
const { authenticate, requireAuth } = require('../middleware/auth.middleware');
const Cart = require('../models/Cart');
const Order = require('../models/Order');
const ShippingAddress = require('../models/ShippingAddress');
const DiscountCode = require('../models/DiscountCode');
const Product = require('../models/Product');
const Seller = require('../models/Seller');
const { mailConfigured, sendOrderConfirmEmail } = require('../services/mail.service');

router.use(authenticate, requireAuth, (req, res, next) => {
  if (req.user.role === 'ADMIN') return res.redirect('/admin');
  next();
});

const bankTransfer = {
  bankName: process.env.PAYMENT_BANK_NAME,
  accountNumber: process.env.PAYMENT_BANK_ACCOUNT,
  accountName: process.env.PAYMENT_BANK_HOLDER
};
const bankTransferEnabled = Object.values(bankTransfer).every(Boolean);

function getComboTier(cart) {
  if (!cart || !cart.items || !cart.items.length) return null;
  const v = cart.items[0].variantName || '';
  if (v.includes('Cơ Bản')) return 'basic';
  if (v.includes('Gia Đình')) return 'family';
  if (v.includes('Cao Cấp')) return 'premium';
  return null;
}

function calculateShippingFee(tier, km) {
  const distance = Number(km);
  const dist = Number.isFinite(distance) && distance > 0 ? distance : 3;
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
      cart, addresses, subtotal, discount, shippingFee, total, comboTier, distanceKm, bankTransferEnabled
    });
  } catch (err) {
    console.error(err);
    res.redirect('/cart');
  }
});

// ─── POST /checkout ───────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  const stockReserved = [];
  let couponReserved;
  let order;
  let cart;
  try {
    await Order.init();
    const { addressId, paymentMethod, newAddress, recipientName, phone, address, distanceKm, notes } = req.body;
    if (paymentMethod && paymentMethod !== 'COD' && !(paymentMethod === 'BANK_TRANSFER' && bankTransferEnabled)) {
      req.flash('error', 'Phương thức thanh toán không khả dụng');
      return res.redirect('/checkout');
    }
    cart = await Cart.findOne({ user: req.user._id }).populate('items.product');

    if (!cart || cart.items.length === 0) {
      req.flash('error', 'Giỏ hàng trống');
      return res.redirect('/cart');
    }

    // Determine shipping address
    let shippingAddr;
    let shouldSaveAddress = false;
    if (addressId) {
      const addr = await ShippingAddress.findOne({ _id: addressId, user: req.user._id });
      if (!addr) { req.flash('error', 'Địa chỉ không hợp lệ'); return res.redirect('/checkout'); }
      shippingAddr = { fullName: addr.fullName, phone: addr.phone, province: addr.province, district: addr.district, ward: addr.ward, address: addr.address };
    } else if (newAddress) {
      const { fullName, phone: p, province, district, ward, address: a, saveAddress } = JSON.parse(newAddress);
      shippingAddr = { fullName, phone: p, province, district, ward, address: a };
      shouldSaveAddress = saveAddress === true;
    } else if (recipientName && phone && address) {
      shippingAddr = { fullName: recipientName, phone, province: '', district: '', ward: '', address };
    } else {
      req.flash('error', 'Vui lòng nhập đầy đủ thông tin giao hàng');
      return res.redirect('/checkout');
    }

    if (![shippingAddr.fullName, shippingAddr.phone, shippingAddr.address].every(
      value => typeof value === 'string' && value.trim()
    )) {
      req.flash('error', 'Vui lòng nhập đầy đủ thông tin giao hàng');
      return res.redirect('/checkout');
    }

    const existingOrder = await Order.findOne({ checkoutCart: cart._id });
    if (existingOrder) return res.redirect('/checkout/success?orderId=' + existingOrder._id);

    const orderItems = [];
    const stockUpdates = new Map();
    for (const item of cart.items) {
      const product = item.product;
      if (!product || product.status !== 'ACTIVE') {
        req.flash('error', `Sản phẩm "${item.product?.name || 'này'}" không còn hoạt động`);
        return res.redirect('/cart');
      }
      const quantity = (stockUpdates.get(product._id.toString()) || 0) + item.quantity;
      if (product.stock < quantity) {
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
      stockUpdates.set(product._id.toString(), quantity);
    }

    const subtotal = cart.totalAmount;
    const couponCode = cart.appliedCoupon?.code;
    let discount = 0;
    if (couponCode) {
      couponReserved = await DiscountCode.findOneAndUpdate({
        code: couponCode,
        isActive: true,
        expiresAt: { $not: { $lte: new Date() } },
        minOrderAmount: { $lte: subtotal },
        $or: [{ usageLimit: null }, { usageLimit: 0 }, { $expr: { $lt: ['$usedCount', '$usageLimit'] } }]
      }, { $inc: { usedCount: 1 } });
      if (!couponReserved) {
        cart.appliedCoupon = undefined;
        await cart.save();
        req.flash('error', 'Mã giảm giá đã hết hiệu lực. Vui lòng kiểm tra lại giỏ hàng.');
        return res.redirect('/cart');
      }
      discount = Math.min(subtotal, cart.appliedCoupon.discount);
    }

    for (const [productId, quantity] of stockUpdates) {
      const result = await Product.updateOne(
        { _id: productId, status: 'ACTIVE', stock: { $gte: quantity } },
        { $inc: { stock: -quantity } }
      );
      if (!result.modifiedCount) throw new Error('Tồn kho vừa thay đổi');
      stockReserved.push([productId, quantity]);
    }

    const comboTier = getComboTier(cart);
    const shippingFee = calculateShippingFee(comboTier, distanceKm);
    const total = Math.max(0, subtotal - discount) + shippingFee;

    order = await Order.create({
      checkoutCart: cart._id,
      user: req.user._id,
      items: orderItems,
      shippingAddress: { ...shippingAddr, notes },
      subtotal, shippingFee, discount, total,
      paymentMethod: paymentMethod || 'COD',
      couponCode
    });

    await Cart.deleteOne({ _id: cart._id }).catch(console.error);
    if (shouldSaveAddress) {
      await ShippingAddress.create({ user: req.user._id, ...shippingAddr }).catch(console.error);
    }
    if (mailConfigured) {
      sendOrderConfirmEmail(req.user.email, req.user.fullName, order).catch(console.error);
    }
    res.redirect('/checkout/success?orderId=' + order._id);
  } catch (err) {
    console.error(err);
    if (!order) {
      const undo = stockReserved.map(([productId, quantity]) =>
        Product.updateOne({ _id: productId }, { $inc: { stock: quantity } })
      );
      if (couponReserved) {
        undo.push(DiscountCode.updateOne({ _id: couponReserved._id }, { $inc: { usedCount: -1 } }));
      }
      for (const result of await Promise.allSettled(undo)) {
        if (result.status === 'rejected') console.error(result.reason);
      }
    }
    if (cart && err.code === 11000 && err.keyPattern?.checkoutCart) {
      const existingOrder = await Order.findOne({ checkoutCart: cart._id }).catch(console.error);
      if (existingOrder) return res.redirect('/checkout/success?orderId=' + existingOrder._id);
    }
    req.flash('error', 'Đặt hàng thất bại. Vui lòng kiểm tra số lượng và thử lại.');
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
      order, bankTransfer: bankTransferEnabled ? bankTransfer : null
    });
  } catch (err) {
    res.redirect('/');
  }
});

module.exports = router;
