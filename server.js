require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const cookieParser = require('cookie-parser');
const methodOverride = require('method-override');
const flash = require('express-flash');
const morgan = require('morgan');
const expressLayouts = require('express-ejs-layouts');
const path = require('path');

const app = express();

const requiredEnv = ['MONGODB_URI', 'SESSION_SECRET', 'JWT_SECRET'];
const missingEnv = requiredEnv.filter(key => !process.env[key]?.trim());
if (missingEnv.length) {
  console.error(`Thiếu cấu hình ${missingEnv.join(', ')}. Hãy sao chép .env.example thành .env và cập nhật giá trị.`);
  process.exit(1);
}

// ─── View Engine ─────────────────────────────────────────────────────────────
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(expressLayouts);
app.set('layout', 'layouts/main');

// ─── Static Files ─────────────────────────────────────────────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(methodOverride('_method'));
if (process.env.NODE_ENV === 'development') app.use(morgan('dev'));

// ─── Session ──────────────────────────────────────────────────────────────────
app.use(session({
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({ mongoUrl: process.env.MONGODB_URI }),
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 } // 7 days
}));
app.use(flash());

// ─── Global Locals ────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.cartCount = 0;
  res.locals.success = req.flash('success');
  res.locals.error = req.flash('error');
  res.locals.info = req.flash('info');
  next();
});

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/', require('./src/routes/public.routes'));
app.use('/auth', require('./src/routes/auth.routes'));
app.use('/cart', require('./src/routes/cart.routes'));
app.use('/checkout', require('./src/routes/checkout.routes'));
app.use('/user', require('./src/routes/user.routes'));
app.use('/seller', require('./src/routes/seller.routes'));
app.use('/expert', require('./src/routes/expert.routes'));
app.use('/admin', require('./src/routes/admin.routes'));

// ─── 404 Handler ─────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).render('pages/error/404', {
    layout: 'layouts/main',
    title: '404 – Trang Không Tìm Thấy'
  });
});

// ─── Error Handler ────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error(err.stack);
  res.status(500).render('pages/error/500', {
    layout: 'layouts/main',
    title: '500 – Lỗi Máy Chủ',
    message: process.env.NODE_ENV === 'development' ? err.message : 'Có lỗi xảy ra'
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
  .then(() => {
    console.log('✅ MongoDB connected');
    const server = app.listen(PORT, () => {
      console.log(`🌿 ORGO Server running at http://localhost:${PORT}`);
    });
    server.once('error', err => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Cổng ${PORT} đang được sử dụng. Hãy dừng phiên ORGO đang chạy hoặc đổi PORT và APP_URL trong .env.`);
      } else {
        console.error('Không khởi động được máy chủ:', err.message);
      }
      process.exit(1);
    });
  })
  .catch(err => {
    console.error('❌ Không kết nối được MongoDB:', err.message);
    process.exit(1);
  });

module.exports = app;
