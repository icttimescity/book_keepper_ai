// Luồng admin với một Supabase (PostgREST) giả lập tối giản chạy trong bộ nhớ.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const db = {
  books: [
    { Library: 'T35', No: 1, Title: 'Sách 1', Author: 'Tác giả 1', Year: 2001, Publisher: 'NXB', Types: 'Văn học', Shelf: 'Đỏ', Position: 1 },
    { Library: 'T35', No: 2, Title: 'Sách 2', Author: 'Tác giả 2', Year: 2002, Publisher: 'NXB', Types: 'Lịch sử', Shelf: 'Vàng', Position: 2 }
  ],
  manager_users: []
};

// AI giả lập (cùng server với Supabase giả).
const aiCalls = [];
const failingModels = new Set(['agnes-3.0-flash']);

function filterRows(rows, params) {
  let out = rows.slice();
  for (const [key, value] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;
    if (value.startsWith('eq.')) out = out.filter((row) => String(row[key]) === value.slice(3));
    if (value === 'is.null') out = out.filter((row) => row[key] === null || row[key] === undefined);
    if (value.startsWith('in.(')) {
      const set = new Set(value.slice(4, -1).split(','));
      out = out.filter((row) => set.has(String(row[key])));
    }
  }
  const order = params.get('order');
  if (order) {
    const [col, dir] = order.split('.');
    out.sort((a, b) => (a[col] > b[col] ? 1 : -1) * (dir === 'desc' ? -1 : 1));
  }
  const offset = Number(params.get('offset') || 0);
  const limit = params.get('limit') ? Number(params.get('limit')) : Infinity;
  return { all: out, page: out.slice(offset, offset + limit) };
}

const fake = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const table = url.pathname.split('/').pop();
  const rows = db[table];
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const send = (status, data, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };
    if (url.pathname === '/ai/chat') {
      const { model } = JSON.parse(body);
      aiCalls.push(model);
      if (failingModels.has(model)) return send(404, { error: { message: `model ${model} not found` } });
      return send(200, { choices: [{ message: { content: `Giới thiệu do ${model} viết.` } }] });
    }
    if (!rows) return send(404, { message: 'not found' });
    const params = url.searchParams;
    const input = body ? JSON.parse(body) : null;

    if (req.method === 'GET') {
      const { all, page } = filterRows(rows, params);
      return send(200, page, { 'Content-Range': `0-${page.length - 1}/${all.length}` });
    }
    if (req.method === 'POST') {
      const list = Array.isArray(input) ? input : [input];
      // books: khóa chính (library, No) giống schema thật.
      const same = table === 'books'
        ? (row, item) => row.Library === item.Library && row.No === item.No
        : (row, item) => row.id === item.id;
      for (const item of list) {
        const idx = rows.findIndex((row) => same(row, item));
        if (idx >= 0 && !params.get('on_conflict')) return send(409, { code: '23505', message: 'duplicate' });
        if (table === 'manager_users' && item.id === undefined) item.id = rows.length + 1;
        if (idx >= 0) rows[idx] = { ...rows[idx], ...item };
        else rows.push(item);
      }
      return send(201, list);
    }
    if (req.method === 'PATCH') {
      const { all } = filterRows(rows, params);
      all.forEach((row) => Object.assign(row, input));
      return send(200, all);
    }
    if (req.method === 'DELETE') {
      const { all } = filterRows(rows, params);
      db[table] = rows.filter((row) => !all.includes(row));
      return send(200, all);
    }
    send(405, {});
  });
});

let app;
let server;
let base;

test.before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.NODE_ENV = 'production';
  process.env.SUPABASE_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test';
  process.env.ADMIN_USERNAME = 'admin';
  process.env.ADMIN_PASSWORD = 'mat-khau-test-123';
  process.env.ADMIN_SESSION_SECRET = 'secret-for-tests-0123456789';
  process.env.AGNES_API_KEY = 'test-key-not-real';
  const fakeBase = `http://127.0.0.1:${fake.address().port}`;
  process.env.AGNES_API_URL = `${fakeBase}/ai/chat`;
  // Đặt rõ ràng vì app.js còn nạp .env thật của máy.
  process.env.AGNES_MODEL = 'agnes-3.0-flash';
  process.env.AGNES_FALLBACK_MODELS = 'agnes-2.5-flash';
  app = require('../app');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fake.close(); });

async function call(path, { cookie, method = 'GET', json, form } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form !== undefined) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) {}
  return { res, data, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}

async function login(username, password) {
  const result = await call('/admin/login', { method: 'POST', form: { username, password } });
  return result.res.status === 302 ? result.cookie : null;
}

const findBook = (library, no) => db.books.find((b) => b.Library === library && b.No === no);

test('Import "Sửa": ô trống giữ dữ liệu cũ, đếm đúng cập nhật / thêm mới', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/import', {
    cookie: admin,
    method: 'POST',
    json: { library: 'T35', mode: 'update', rows: [
      { No: '1', Title: 'Sách 1 (sửa)', Author: '', Year: '', Publisher: '', Types: '', Shelf: '', Position: '' },
      { No: '50', Title: 'Sách mới', Author: '', Year: '', Publisher: '', Types: '', Shelf: '', Position: '' }
    ] }
  });
  assert.equal(data.success, true);
  assert.equal(data.updated, 1);
  assert.equal(data.inserted, 1);
  const book1 = findBook('T35', 1);
  assert.equal(book1.Title, 'Sách 1 (sửa)');
  assert.equal(book1.Author, 'Tác giả 1');
  assert.equal(book1.Year, 2001);
  assert.equal(findBook('T35', 50).Author, 'Đang cập nhật');
});

test('Import "Thêm mới": bỏ qua No trong file, cấp tiếp từ No lớn nhất', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { library: 'T35', mode: 'add', rows: [{ No: 1, Title: 'A' }, { No: 1, Title: 'B' }] }
  });
  assert.equal(data.assignedFrom, 51);
  assert.equal(data.assignedTo, 52);
  assert.equal(findBook('T35', 1).Title, 'Sách 1 (sửa)');
});

test('T36 đánh số No riêng: cùng No với T35 nhưng không đụng sách T35', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const update = await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { library: 'T36', mode: 'update', rows: [{ No: 1, Title: 'Sách T36 số 1' }] }
  });
  assert.equal(update.data.success, true);
  assert.equal(update.data.inserted, 1, 'No 1 chưa có trong T36 nên phải là thêm mới');
  assert.equal(findBook('T36', 1).Title, 'Sách T36 số 1');
  assert.equal(findBook('T35', 1).Title, 'Sách 1 (sửa)', 'sách No 1 của T35 giữ nguyên');

  // Thêm mới trong T36 cấp No theo T36 (max = 1), không theo T35 (max = 52).
  const add = await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { library: 'T36', mode: 'add', rows: [{ Title: 'Sách T36 mới' }] }
  });
  assert.equal(add.data.assignedFrom, 2);

  const list = await call('/admin/api/books?library=T36', { cookie: admin });
  assert.equal(list.data.total, 2);
  assert.ok(list.data.data.every((book) => book.library === 'T36'));

  // Xóa No 1 của T36 không xóa No 1 của T35.
  assert.equal((await call('/admin/api/books/T36/1', { cookie: admin, method: 'DELETE' })).res.status, 200);
  assert.equal(findBook('T36', 1), undefined);
  assert.ok(findBook('T35', 1));
});

test('API sách của admin bắt buộc chọn thư viện hợp lệ', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  assert.equal((await call('/admin/api/books', { cookie: admin })).res.status, 400);
  assert.equal((await call('/admin/api/books?library=T99', { cookie: admin })).res.status, 400);
  assert.equal((await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { mode: 'add', rows: [{ Title: 'x' }] }
  })).res.status, 400);
});

test('Sửa sách không đổi được No; sửa/xóa No không tồn tại trả 404', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const edit = await call('/admin/api/books/T35/2', { cookie: admin, method: 'PUT', json: { No: 1, Title: 'Đổi tên' } });
  assert.equal(edit.data.success, true);
  assert.equal(findBook('T35', 2).Title, 'Đổi tên');
  assert.equal(db.books.filter((b) => b.Library === 'T35' && b.No === 1).length, 1);
  assert.equal((await call('/admin/api/books/T35/999', { cookie: admin, method: 'PUT', json: { Title: 'x' } })).res.status, 404);
  assert.equal((await call('/admin/api/books/T35/999', { cookie: admin, method: 'DELETE' })).res.status, 404);
});

test('Tài khoản quản lý mất quyền ngay khi bị khóa hoặc đổi mật khẩu', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const created = await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly01', display_name: 'Cô Lan', password: 'matkhau-ql-1', libraries: ['T35'] }
  });
  assert.equal(created.data.success, true);
  const id = created.data.data.id;

  assert.equal((await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly02', password: '1234', libraries: ['T35'] }
  })).res.status, 400, 'mật khẩu quá ngắn phải bị từ chối');

  const manager = await login('quanly01', 'matkhau-ql-1');
  assert.ok(manager);
  assert.equal((await call('/admin/api/status', { cookie: manager })).res.status, 200);
  assert.equal((await call('/admin/api/managers', { cookie: manager })).res.status, 403);

  await call(`/admin/api/managers/${id}`, { cookie: admin, method: 'PUT', json: { active: false } });
  assert.equal((await call('/admin/api/status', { cookie: manager })).res.status, 401);
  assert.equal(await login('quanly01', 'matkhau-ql-1'), null);

  await call(`/admin/api/managers/${id}`, { cookie: admin, method: 'PUT', json: { active: true } });
  const again = await login('quanly01', 'matkhau-ql-1');
  assert.equal((await call('/admin/api/status', { cookie: again })).res.status, 200);
  await call(`/admin/api/managers/${id}`, { cookie: admin, method: 'PUT', json: { password: 'matkhau-moi-2' } });
  assert.equal((await call('/admin/api/status', { cookie: again })).res.status, 401);
});

test('Phân quyền theo tòa: quản lý T36 không đọc / ghi được T35', async () => {
  const admin = await login('admin', 'mat-khau-test-123');

  const noLibrary = await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly-x', display_name: 'X', password: 'matkhau-ql-x', libraries: [] }
  });
  assert.equal(noLibrary.res.status, 400, 'phải chọn ít nhất một thư viện');
  const badLibrary = await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly-y', display_name: 'Y', password: 'matkhau-ql-y', libraries: ['T99'] }
  });
  assert.equal(badLibrary.res.status, 400, 'mã thư viện lạ phải bị từ chối');

  const created = await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly36', display_name: 'Thầy Minh', password: 'matkhau-ql-36', libraries: ['T36'] }
  });
  assert.deepEqual(created.data.data.libraries, ['T36']);
  const id = created.data.data.id;

  const manager = await login('quanly36', 'matkhau-ql-36');
  const status = await call('/admin/api/status', { cookie: manager });
  assert.deepEqual(status.data.user.libraries, ['T36']);

  assert.equal((await call('/admin/api/books?library=T36', { cookie: manager })).res.status, 200);
  assert.equal((await call('/admin/api/books?library=T35', { cookie: manager })).res.status, 403);
  assert.equal((await call('/admin/api/import', {
    cookie: manager, method: 'POST', json: { library: 'T35', mode: 'add', rows: [{ Title: 'Lén ghi T35' }] }
  })).res.status, 403);
  assert.equal((await call('/admin/api/books/T35/1', { cookie: manager, method: 'DELETE' })).res.status, 403);
  assert.equal((await call('/admin/api/books/T35/2', { cookie: manager, method: 'PUT', json: { Title: 'x' } })).res.status, 403);
  assert.equal((await call('/admin/api/books/manual', {
    cookie: manager, method: 'POST', json: { library: 'T35', mode: 'add', book: { Title: 'x' } }
  })).res.status, 403);
  assert.ok(findBook('T35', 1), 'sách T35 không bị xóa');
  assert.ok(!db.books.some((b) => b.Title === 'Lén ghi T35'));

  // Admin chính đổi quyền sang T35: có hiệu lực ngay, không cần đăng nhập lại.
  await call(`/admin/api/managers/${id}`, { cookie: admin, method: 'PUT', json: { libraries: ['T35'] } });
  assert.equal((await call('/admin/api/books?library=T35', { cookie: manager })).res.status, 200);
  assert.equal((await call('/admin/api/books?library=T36', { cookie: manager })).res.status, 403);
});

test('Danh sách admin đọc từ Supabase', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/books?library=T35&limit=100', { cookie: admin });
  assert.equal(data.source, 'supabase');
  assert.equal(data.total, db.books.filter((b) => b.Library === 'T35').length);
});

test('Trang học sinh: dữ liệu theo thư viện, thiếu library thì dùng T35', async () => {
  const t36 = await call('/api/books?library=T36&mode=search');
  assert.equal(t36.data.source, 'supabase');
  assert.ok(t36.data.data.every((book) => book.library === 'T36'));
  assert.equal(t36.data.total, db.books.filter((b) => b.Library === 'T36').length);

  const legacy = await call('/api/books?mode=search');
  assert.equal(legacy.data.library, 'T35');
  assert.ok(legacy.data.data.every((book) => book.library === 'T35'));

  assert.equal((await call('/api/books?library=T99')).res.status, 400);
  assert.equal((await call('/api/books/categories?library=t36')).data.library, 'T36', 'mã thư viện không phân biệt hoa/thường');
});

test('Kiểm tra file import: phát hiện file thuộc tòa khác', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  // Các dòng này là sách của T35 (trùng cả No lẫn tên sách).
  const rows = [
    { No: 1, Title: 'Sách 1 (sửa)' },
    { No: 2, Title: 'đổi tên' },          // khác hoa/thường vẫn tính là trùng
    { No: 50, Title: 'Sách mới.' }        // khác dấu câu vẫn tính là trùng
  ];
  const wrong = await call('/admin/api/import/check', { cookie: admin, method: 'POST', json: { library: 'T36', rows } });
  assert.equal(wrong.data.success, true);
  assert.equal(wrong.data.results.T35.titleMatches, 3);
  assert.equal(wrong.data.results.T36.titleMatches, 0);
  assert.equal(wrong.data.suggestedLibrary, 'T35');

  const right = await call('/admin/api/import/check', { cookie: admin, method: 'POST', json: { library: 'T35', rows } });
  assert.equal(right.data.suggestedLibrary, null);

  // Quản lý chỉ thấy kết quả của các tòa mình được giao (quanly36 hiện chỉ có T35).
  const manager = await login('quanly36', 'matkhau-ql-36');
  const own = await call('/admin/api/import/check', { cookie: manager, method: 'POST', json: { library: 'T35', rows } });
  assert.deepEqual(Object.keys(own.data.results), ['T35']);
  assert.equal((await call('/admin/api/import/check', { cookie: manager, method: 'POST', json: { library: 'T36', rows } })).res.status, 403);
});

test('Xuất CSV theo tòa: 8 cột + Description, chỉ chứa sách của tòa đó', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const res = await fetch(`${base}/admin/api/export.csv?library=T35`, { headers: { cookie: admin } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /sach_T35_\d{4}-\d{2}-\d{2}\.csv/);
  const lines = (await res.text()).replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines[0], 'No,Title,Author,Year,Publisher,Types,Shelf,Position,Description');
  assert.equal(lines.length - 1, db.books.filter((b) => b.Library === 'T35').length);
  assert.ok(!lines.some((line) => line.includes('T36')));

  const manager = await login('quanly36', 'matkhau-ql-36');
  assert.equal((await fetch(`${base}/admin/api/export.csv?library=T36`, { headers: { cookie: manager } })).status, 403);
});

test('Mô tả: lần đầu gọi AI (tự chuyển model dự phòng) và lưu lại, lần sau đọc từ database', async () => {
  aiCalls.length = 0;
  const book = findBook('T35', 2);
  book.Title = 'Sách 2';
  delete book.Description;

  const first = await call('/api/ai', { method: 'POST', json: { library: 'T35', no: 2 } });
  assert.equal(first.res.status, 200);
  assert.equal(first.data.source, 'ai');
  // agnes-3.0-flash (mặc định) lỗi => tự dùng agnes-2.5-flash.
  assert.deepEqual(aiCalls, ['agnes-3.0-flash', 'agnes-2.5-flash']);
  assert.equal(first.data.text, 'Giới thiệu do agnes-2.5-flash viết.');
  assert.equal(book.Description, 'Giới thiệu do agnes-2.5-flash viết.');

  const second = await call('/api/ai', { method: 'POST', json: { library: 'T35', no: 2 } });
  assert.equal(second.data.source, 'saved');
  assert.equal(second.data.text, book.Description);
  assert.equal(aiCalls.length, 2, 'không gọi AI lần nữa');
});

test('Không ghi đè mô tả thủ thư vừa điền tay', async () => {
  const book = findBook('T35', 2);
  book.Description = null;
  const { saveDescription } = require('../services/bookRepository');
  const snapshot = { ...book, library: book.Library }; // như sách đã chuẩn hóa từ getBookByNo
  book.Description = 'Thủ thư viết';
  assert.equal(await saveDescription(snapshot, 'AI viết'), false);
  assert.equal(book.Description, 'Thủ thư viết');
});

test('Admin sửa / xóa mô tả; import có cột Description tùy chọn', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const full = await call('/admin/api/books/T35/2', { cookie: admin });
  assert.equal(full.data.data.Description, 'Thủ thư viết');

  const tooLong = await call('/admin/api/books/T35/2', { cookie: admin, method: 'PUT', json: { Description: 'x'.repeat(4001) } });
  assert.equal(tooLong.res.status, 400);

  const ok = await call('/admin/api/books/T35/2', {
    cookie: admin, method: 'PUT', json: { Title: 'Sách 2', Description: '' }
  });
  assert.equal(ok.res.status, 200);
  assert.equal(findBook('T35', 2).Description, null, 'xóa trắng ô mô tả => null để AI viết lại');
  findBook('T35', 2).Description = 'Mô tả cũ';

  // Import: cột tùy chọn, dòng không điền giữ giá trị cũ; mọi dòng gửi lên cùng bộ cột.
  const imported = await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { library: 'T35', mode: 'update', rows: [
      { No: 1, Title: '', Description: 'Mô tả nhập từ file' },
      { No: 2, Title: '' }
    ] }
  });
  assert.equal(imported.data.success, true);
  assert.equal(findBook('T35', 1).Description, 'Mô tả nhập từ file');
  assert.equal(findBook('T35', 2).Description, 'Mô tả cũ', 'dòng để trống giữ mô tả cũ');
});

