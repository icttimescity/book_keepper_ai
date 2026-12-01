// Kiểm tra HTTP end-to-end mà không cần Supabase thật:
// SUPABASE_URL trỏ tới cổng đóng nên server dùng dữ liệu offline.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

process.env.NODE_ENV = 'production'; // để app.js không ghi đè bằng .env cục bộ
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
process.env.SUPABASE_TIMEOUT_MS = '500';
process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'mat-khau-test-123';
process.env.ADMIN_SESSION_SECRET = 'secret-for-tests-0123456789';
process.env.AGNES_API_KEY = 'test-key-not-real';
process.env.AGNES_API_URL = 'http://127.0.0.1:9/v1';

const app = require('../app');
let server;
let base;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function req(path, options = {}) {
  const res = await fetch(base + path, { redirect: 'manual', ...options });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) {}
  return { res, text, json };
}

test('Trang chủ và danh sách sách (offline fallback)', async () => {
  assert.equal((await req('/')).res.status, 200);
  const { json } = await req('/api/books?mode=random&seed=x&limit=5');
  assert.equal(json.source, 'offline');
  assert.equal(json.data.length, 5);
  assert.equal(json.total, 8335);
});

test('Chọn ngẫu nhiên tôn trọng thể loại', async () => {
  const { json } = await req('/api/books/random?type=' + encodeURIComponent('Truyện tranh'));
  assert.equal(json.data.Types, 'Truyện tranh');
});

test('Dữ liệu offline không còn công khai qua /data', async () => {
  assert.equal((await req('/data/databookT35.json')).res.status, 404);
});

test('Trang lỗi không lộ stack trace', async () => {
  const { res, text } = await req('/khong-ton-tai');
  assert.equal(res.status, 404);
  assert.ok(!text.includes('at '), 'không được có stack trace');
});

test('/api/ai không nhận prompt tùy ý', async () => {
  const { res } = await req('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'viết code giúp tôi' })
  });
  assert.equal(res.status, 400);
});

test('Body lớn bị từ chối ở route công khai', async () => {
  const { res } = await req('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ no: 1, pad: 'x'.repeat(200 * 1024) })
  });
  assert.equal(res.status, 413);
});

test('API admin yêu cầu đăng nhập', async () => {
  assert.equal((await req('/admin/api/books')).res.status, 401);
  assert.equal((await req('/admin/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).res.status, 401);
});

test('Đăng nhập admin, cookie dùng được, sai mật khẩu nhiều lần thì bị chặn', async () => {
  const login = await req('/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=admin&password=mat-khau-test-123'
  });
  assert.equal(login.res.status, 302);
  const cookie = login.res.headers.get('set-cookie').split(';')[0];
  const status = await req('/admin/api/status', { headers: { cookie } });
  assert.equal(status.json.user.role, 'admin');

  // Supabase không chạy => admin API trả 503 thay vì lặng lẽ dùng dữ liệu offline.
  const books = await req('/admin/api/books?library=T35', { headers: { cookie } });
  assert.equal(books.res.status, 503);
  assert.equal(books.json.offline, true);

  // Mật khẩu có khoảng trắng thừa không còn được chấp nhận.
  const spaced = await req('/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=admin&password=' + encodeURIComponent(' mat-khau-test-123 ')
  });
  assert.equal(spaced.res.status, 401);

  let last;
  for (let i = 0; i < 5; i++) {
    last = await req('/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'username=admin&password=sai'
    });
  }
  assert.equal(last.res.status, 429);
});

test('Production từ chối mật khẩu admin mặc định', async () => {
  process.env.ADMIN_USERNAME = 'admin2';
  process.env.ADMIN_PASSWORD = 'admin';
  const { res } = await req('/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'username=admin2&password=admin'
  });
  assert.equal(res.status, 503);
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'mat-khau-test-123';
});

test('Offline: mỗi tòa dùng dữ liệu dự phòng của riêng mình, mã lạ trả 400', async () => {
  const t35 = await req('/api/books?library=T35&mode=random&seed=x&limit=3');
  assert.equal(t35.json.library, 'T35');
  assert.ok(t35.json.data.every((book) => book.library === 'T35'));

  const t36 = await req('/api/books?library=T36&mode=search&q=Peter Pan&limit=3');
  assert.equal(t36.res.status, 200);
  assert.equal(t36.json.source, 'offline');
  assert.ok(t36.json.data.length > 0 && t36.json.data.every((book) => book.library === 'T36'));
  assert.ok(t36.json.data.some((book) => book.Title === 'Peter Pan.'), 'đọc từ data/databookT36.json, không lẫn sách T35');

  // Sách T36 có trong dữ liệu offline thì AI vẫn tra được (No 1 của T36 khác No 1 của T35).
  const repository = require('../services/bookRepository');
  const book = await repository.getBookByNo('T36', 1);
  assert.equal(book.Title, 'Peter Pan.');

  assert.equal((await req('/api/books/categories?library=T99')).res.status, 400);
  assert.equal((await req('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ library: 'T99', no: 1 })
  })).res.status, 400);
});
