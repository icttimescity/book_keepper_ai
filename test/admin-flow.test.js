// Luồng admin với một Supabase (PostgREST) giả lập tối giản chạy trong bộ nhớ.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const db = {
  books: [
    { No: 1, Title: 'Sách 1', Author: 'Tác giả 1', Year: 2001, Publisher: 'NXB', Types: 'Văn học', Shelf: 'Đỏ', Position: 1 },
    { No: 2, Title: 'Sách 2', Author: 'Tác giả 2', Year: 2002, Publisher: 'NXB', Types: 'Lịch sử', Shelf: 'Vàng', Position: 2 }
  ],
  manager_users: []
};

function filterRows(rows, params) {
  let out = rows.slice();
  for (const [key, value] of params) {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;
    if (value.startsWith('eq.')) out = out.filter((row) => String(row[key]) === value.slice(3));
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
    if (!rows) return send(404, { message: 'not found' });
    const params = url.searchParams;
    const input = body ? JSON.parse(body) : null;

    if (req.method === 'GET') {
      const { all, page } = filterRows(rows, params);
      return send(200, page, { 'Content-Range': `0-${page.length - 1}/${all.length}` });
    }
    if (req.method === 'POST') {
      const list = Array.isArray(input) ? input : [input];
      const key = table === 'books' ? 'No' : 'id';
      for (const item of list) {
        const idx = rows.findIndex((row) => row[key] === item[key]);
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
  process.env.AGNES_API_URL = 'http://127.0.0.1:9/v1';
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

test('Import "Sửa": ô trống giữ dữ liệu cũ, đếm đúng cập nhật / thêm mới', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/import', {
    cookie: admin,
    method: 'POST',
    json: { mode: 'update', rows: [
      { No: '1', Title: 'Sách 1 (sửa)', Author: '', Year: '', Publisher: '', Types: '', Shelf: '', Position: '' },
      { No: '50', Title: 'Sách mới', Author: '', Year: '', Publisher: '', Types: '', Shelf: '', Position: '' }
    ] }
  });
  assert.equal(data.success, true);
  assert.equal(data.updated, 1);
  assert.equal(data.inserted, 1);
  const book1 = db.books.find((b) => b.No === 1);
  assert.equal(book1.Title, 'Sách 1 (sửa)');
  assert.equal(book1.Author, 'Tác giả 1');
  assert.equal(book1.Year, 2001);
  assert.equal(db.books.find((b) => b.No === 50).Author, 'Đang cập nhật');
});

test('Import "Thêm mới": bỏ qua No trong file, cấp tiếp từ No lớn nhất', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/import', {
    cookie: admin, method: 'POST', json: { mode: 'add', rows: [{ No: 1, Title: 'A' }, { No: 1, Title: 'B' }] }
  });
  assert.equal(data.assignedFrom, 51);
  assert.equal(data.assignedTo, 52);
  assert.equal(db.books.find((b) => b.No === 1).Title, 'Sách 1 (sửa)');
});

test('Sửa sách không đổi được No; sửa/xóa No không tồn tại trả 404', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const edit = await call('/admin/api/books/2', { cookie: admin, method: 'PUT', json: { No: 1, Title: 'Đổi tên' } });
  assert.equal(edit.data.success, true);
  assert.equal(db.books.find((b) => b.No === 2).Title, 'Đổi tên');
  assert.equal(db.books.filter((b) => b.No === 1).length, 1);
  assert.equal((await call('/admin/api/books/999', { cookie: admin, method: 'PUT', json: { Title: 'x' } })).res.status, 404);
  assert.equal((await call('/admin/api/books/999', { cookie: admin, method: 'DELETE' })).res.status, 404);
});

test('Tài khoản quản lý mất quyền ngay khi bị khóa hoặc đổi mật khẩu', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const created = await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly01', display_name: 'Cô Lan', password: 'matkhau-ql-1' }
  });
  assert.equal(created.data.success, true);
  const id = created.data.data.id;

  assert.equal((await call('/admin/api/managers', {
    cookie: admin, method: 'POST', json: { username: 'quanly02', password: '1234' }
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

test('Danh sách admin đọc từ Supabase', async () => {
  const admin = await login('admin', 'mat-khau-test-123');
  const { data } = await call('/admin/api/books?limit=100', { cookie: admin });
  assert.equal(data.source, 'supabase');
  assert.equal(data.total, db.books.length);
});
