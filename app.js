var createError = require('http-errors');
var express = require('express');
var path = require('path');
var cookieParser = require('cookie-parser');
var logger = require('morgan');
var fs = require('fs');

// Load local .env before requiring routes/services.
// Khi chạy local, .env trong project được ưu tiên để biến môi trường cũ trên Windows
// không ghi đè key. Khi NODE_ENV=production, biến môi trường của nền tảng được ưu tiên.
var envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(function(line) {
    if (!line || line.trim().startsWith('#')) return;
    var separator = line.indexOf('=');
    if (separator < 1) return;
    var key = line.slice(0, separator).trim();
    var value = line.slice(separator + 1).trim();
    // Bỏ cặp dấu nháy bao ngoài: KEY="value" hoặc KEY='value'.
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value[value.length - 1] === value[0]) {
      value = value.slice(1, -1);
    }
    if (process.env.NODE_ENV === 'production') {
      if (!process.env[key]) process.env[key] = value;
    } else {
      process.env[key] = value;
    }
  });
}

var indexRouter = require('./routes/index');
var aiRouter = require('./routes/ai');
var booksRouter = require('./routes/books');
var adminRouter = require('./routes/admin');

var app = express();

app.set('views', path.join(__dirname, 'views'));
app.set('view engine', 'ejs');
app.disable('x-powered-by');
// Bật khi chạy sau reverse proxy (Vercel, Nginx...) để req.ip là IP thật của người dùng.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY);

app.use(logger('dev'));
// Body mặc định nhỏ; riêng route import trong /admin tự khai báo giới hạn lớn hơn.
var smallJson = express.json({ limit: '100kb' });
app.use(function(req, res, next) {
  if (req.path === '/admin/api/import' || req.path === '/admin/api/import/check') return next();
  smallJson(req, res, next);
});
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/', indexRouter);
app.use('/api/ai', aiRouter);
app.use('/api/books', booksRouter);
app.use('/admin', adminRouter);

app.use(function(req, res, next) {
  next(createError(404));
});

app.use(function(err, req, res, next) {
  // Chỉ hiện stack trace khi NODE_ENV=development được đặt tường minh.
  var showDetails = process.env.NODE_ENV === 'development';
  var status = err.status || 500;
  res.locals.message = status < 500 || showDetails ? err.message : 'Đã có lỗi xảy ra.';
  res.locals.error = showDetails ? err : { status: status };
  res.status(status);
  res.render('error');
});

module.exports = app;
