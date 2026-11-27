const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const { supabaseWrite, supabaseTableRequest, testSupabaseConnection } = require('../services/supabaseRest');
const repository = require('../services/bookRepository');
const {
  authenticateManager,
  listManagers,
  createManager,
  updateManager,
  deleteManager,
  isMissingManagerTableError
} = require('../services/managerUsers');
const {
  resolveSession,
  requireAdmin,
  requireSuperAdmin,
  setAdminCookie,
  clearAdminCookie
} = require('../services/adminAuth');
const { createRateLimiter, clientIp } = require('../services/rateLimit');
const {
  normalizeBookForAppend,
  buildUpdatedBook,
  validateUniqueNos
} = require('../services/bookNormalize');

const BOOK_HEADERS = ['No', 'Title', 'Author', 'Year', 'Publisher', 'Types', 'Shelf', 'Position'];
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

// Chống dò mật khẩu: tối đa 5 lần sai cho mỗi cặp IP + tài khoản và 20 lần sai cho mỗi IP trong 15 phút.
const loginByUser = createRateLimiter({ windowMs: LOGIN_WINDOW_MS, max: 5 });
const loginByIp = createRateLimiter({ windowMs: LOGIN_WINDOW_MS, max: 20 });

function statusForError(error) {
  if (String(error?.message || '').includes('SUPABASE_SECRET_KEY')) return 503;
  if (error?.httpStatus) return error.httpStatus;
  return 400;
}

function sendError(res, error) {
  res.status(statusForError(error)).json({ success: false, error: error.message });
}

function adminUserFromEnv() {
  return {
    role: 'admin',
    username: process.env.ADMIN_USERNAME || 'admin',
    displayName: 'Admin'
  };
}

function adminLoginProblem() {
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!password) return 'Chưa cấu hình ADMIN_PASSWORD nên tài khoản admin chính bị tắt.';
  if (process.env.NODE_ENV === 'production' && (password === 'admin' || password.length < 8)) {
    return 'ADMIN_PASSWORD quá yếu (mặc định "admin" hoặc dưới 8 ký tự) nên tài khoản admin chính bị tắt khi chạy production. Hãy đổi mật khẩu trong biến môi trường.';
  }
  return null;
}

router.get('/', async (req, res) => {
  const { session, unavailable } = await resolveSession(req);
  if (!session) {
    if (!unavailable) clearAdminCookie(res);
    return res.render('admin-login', {
      error: unavailable ? 'Không kiểm tra được tài khoản quản lý (Supabase không phản hồi). Vui lòng thử lại.' : null
    });
  }
  res.render('admin', {
    secretConfigured: Boolean(process.env.SUPABASE_SECRET_KEY),
    sessionUser: session,
    canManageUsers: session.role === 'admin'
  });
});

router.post('/login', async (req, res) => {
  const username = String(req.body.username || '').trim();
  // Không trim mật khẩu: mật khẩu được lưu đúng như người dùng nhập.
  const password = String(req.body.password || '');
  const ip = clientIp(req);
  const userKey = `${ip}|${username.toLowerCase()}`;

  const blocked = [loginByUser.isBlocked(userKey), loginByIp.isBlocked(ip)].find((item) => item.blocked);
  if (blocked) {
    res.set('Retry-After', String(blocked.retryAfterSec));
    return res.status(429).render('admin-login', {
      error: `Đăng nhập sai quá nhiều lần. Hãy thử lại sau ${Math.ceil(blocked.retryAfterSec / 60)} phút.`
    });
  }

  const failLogin = (status, message) => {
    loginByUser.hit(userKey);
    loginByIp.hit(ip);
    return res.status(status).render('admin-login', { error: message });
  };

  const validUser = String(process.env.ADMIN_USERNAME || 'admin').trim();
  const validPass = String(process.env.ADMIN_PASSWORD || '');

  // Admin chính luôn được xác thực cục bộ từ .env và KHÔNG gọi Supabase.
  if (username.toLowerCase() === validUser.toLowerCase()) {
    const problem = adminLoginProblem();
    if (problem) return res.status(503).render('admin-login', { error: problem });
    if (password === validPass) {
      loginByUser.reset(userKey);
      setAdminCookie(res, adminUserFromEnv());
      return res.redirect('/admin');
    }
    return failLogin(401, 'Sai tài khoản hoặc mật khẩu.');
  }

  try {
    const manager = await authenticateManager(username, password);
    if (!manager) return failLogin(401, 'Sai tài khoản hoặc mật khẩu.');
    loginByUser.reset(userKey);
    setAdminCookie(res, {
      role: 'manager',
      username: manager.username,
      displayName: manager.display_name,
      userId: manager.id,
      passwordVersion: manager.passwordVersion
    });
    return res.redirect('/admin');
  } catch (error) {
    if (isMissingManagerTableError(error)) {
      return res.status(503).render('admin-login', {
        error: 'Chưa khởi tạo bảng manager_users. Tài khoản admin chính vẫn đăng nhập được; hãy chạy file supabase/manager_users.sql để bật tài khoản quản lý.'
      });
    }
    console.error('[Admin login manager]', error);
    return res.status(503).render('admin-login', { error: 'Không thể kiểm tra tài khoản quản lý: ' + error.message });
  }
});

router.post('/logout', (req, res) => {
  clearAdminCookie(res);
  res.redirect('/admin');
});

router.get('/template/books.csv', requireAdmin, (_req, res) => {
  const csv = '﻿' + BOOK_HEADERS.join(',') + '\r\n';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="mau_import_sach.csv"');
  res.send(csv);
});

router.get('/template/manager-users.sql', requireSuperAdmin, (_req, res) => {
  const filePath = path.join(__dirname, '..', 'supabase', 'manager_users.sql');
  const sql = fs.readFileSync(filePath, 'utf8');
  res.setHeader('Content-Type', 'application/sql; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="manager_users.sql"');
  res.send(sql);
});

router.get('/api/status', requireAdmin, (req, res) => {
  res.json({
    success: true,
    secretConfigured: Boolean(process.env.SUPABASE_SECRET_KEY),
    user: {
      role: req.adminUser.role,
      username: req.adminUser.username,
      displayName: req.adminUser.displayName
    }
  });
});

router.get('/api/supabase-status', requireAdmin, async (_req, res) => {
  const [publicResult, adminResult] = await Promise.all([
    testSupabaseConnection('public'),
    testSupabaseConnection('admin')
  ]);
  res.json({
    success: publicResult.ok && adminResult.ok,
    public: publicResult,
    admin: adminResult,
    projectRef: String(process.env.SUPABASE_URL || '').replace(/^https?:\/\//, '').split('.')[0] || ''
  });
});

// Danh sách sách cho trang admin: đọc trực tiếp Supabase, KHÔNG dùng dữ liệu offline,
// để người quản lý không vô tình sửa/xóa dựa trên dữ liệu cũ.
router.get('/api/books', requireAdmin, async (req, res) => {
  try {
    const result = await repository.listBooks({ ...req.query, mode: 'search' }, { noFallback: true });
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(503).json({
      success: false,
      offline: true,
      error: 'Không đọc được dữ liệu từ Supabase nên tạm thời không thể quản lý sách: ' + error.message
    });
  }
});

router.get('/api/managers', requireSuperAdmin, async (_req, res) => {
  try {
    const data = await listManagers();
    res.json({ success: true, data });
  } catch (error) {
    if (isMissingManagerTableError(error)) {
      return res.status(503).json({
        success: false,
        setupRequired: true,
        error: 'Chưa có bảng manager_users. Hãy chạy file supabase/manager_users.sql trong SQL Editor của Supabase một lần.'
      });
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

router.post('/api/managers', requireSuperAdmin, async (req, res) => {
  try {
    const data = await createManager(req.body || {});
    res.json({ success: true, data });
  } catch (error) {
    if (isMissingManagerTableError(error)) {
      return res.status(503).json({ success: false, setupRequired: true, error: 'Chưa có bảng manager_users. Hãy chạy file supabase/manager_users.sql.' });
    }
    res.status(400).json({ success: false, error: error.message });
  }
});

router.put('/api/managers/:id', requireSuperAdmin, async (req, res) => {
  try {
    const data = await updateManager(req.params.id, req.body || {});
    res.json({ success: true, data });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

router.delete('/api/managers/:id', requireSuperAdmin, async (req, res) => {
  try {
    await deleteManager(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

async function getMaxBookNo() {
  const result = await supabaseTableRequest('books', 'GET', {
    select: 'No',
    order: 'No.desc',
    limit: 1
  }, undefined, { keyMode: 'admin' });
  const row = Array.isArray(result.data) ? result.data[0] : null;
  const maxNo = Number(row?.No || 0);
  return Number.isInteger(maxNo) && maxNo > 0 ? maxNo : 0;
}

// Đọc các bản ghi hiện có theo danh sách No (dùng cho chế độ Sửa / cập nhật).
async function fetchExistingBooks(nos) {
  const map = new Map();
  if (!nos.length) return map;
  const { data } = await supabaseTableRequest('books', 'GET', {
    select: '*',
    No: `in.(${nos.join(',')})`
  }, undefined, { keyMode: 'admin' });
  (Array.isArray(data) ? data : []).forEach((row) => map.set(Number(row.No), row));
  return map;
}

function isConflict(error) {
  return error?.status === 409 || error?.code === '23505';
}

// Chèn sách mới với No tự cấp từ số lớn nhất + 1; thử lại khi hai người thêm cùng lúc.
async function appendBooks(inputs) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const maxNo = await getMaxBookNo();
    const books = inputs.map((input, index) => normalizeBookForAppend(input, maxNo + index + 1));
    try {
      await supabaseWrite('POST', {}, books, { prefer: 'return=minimal' });
      return books;
    } catch (error) {
      if (!isConflict(error) || attempt === 3) throw error;
    }
  }
  throw new Error('Không thêm được sách.');
}

// Sửa / cập nhật theo No: ô để trống giữ nguyên dữ liệu cũ thay vì ghi đè thành "Đang cập nhật".
async function upsertBooks(inputs) {
  const nos = validateUniqueNos(inputs);
  const existing = await fetchExistingBooks(nos);
  const books = inputs.map((input) => buildUpdatedBook(input, existing.get(Number(input.No ?? input.no))));
  await supabaseWrite('POST', { on_conflict: 'No' }, books, {
    prefer: 'resolution=merge-duplicates,return=minimal'
  });
  const updated = books.filter((book) => existing.has(book.No)).length;
  return { books, updated, inserted: books.length - updated };
}

router.post('/api/books/manual', requireAdmin, async (req, res) => {
  try {
    const mode = String(req.body?.mode || '').trim().toLowerCase();
    const input = req.body?.book || {};
    if (!['add', 'update'].includes(mode)) throw new Error('Chế độ lưu sách không hợp lệ.');

    if (mode === 'add') {
      // THÊM MỚI: không bao giờ ghi đè No cũ; No người dùng nhập chỉ để tham khảo.
      const [book] = await appendBooks([input]);
      repository.invalidateBookIndexCache();
      return res.json({ success: true, mode, action: 'inserted', assignedNo: book.No, data: [book] });
    }

    // SỬA / CẬP NHẬT: No là khóa đối chiếu.
    const { books, updated } = await upsertBooks([input]);
    repository.invalidateBookIndexCache();
    return res.json({
      success: true,
      mode,
      action: updated ? 'updated' : 'inserted',
      assignedNo: books[0].No,
      data: books
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/api/books/:no', requireAdmin, async (req, res) => {
  try {
    const originalNo = Number(req.params.no);
    if (!Number.isInteger(originalNo) || originalNo <= 0) throw new Error('No không hợp lệ.');
    const existing = (await fetchExistingBooks([originalNo])).get(originalNo);
    if (!existing) {
      const error = new Error(`Không tìm thấy sách No ${originalNo}.`);
      error.httpStatus = 404;
      throw error;
    }
    // Không cho đổi No (khóa chính) qua form sửa: luôn giữ No gốc.
    const book = buildUpdatedBook({ ...(req.body || {}), No: originalNo }, existing);
    const data = await supabaseWrite('PATCH', { No: `eq.${originalNo}` }, book, {
      prefer: 'return=representation'
    });
    repository.invalidateBookIndexCache();
    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/api/books/:no', requireAdmin, async (req, res) => {
  try {
    const no = Number(req.params.no);
    if (!Number.isInteger(no) || no <= 0) throw new Error('No không hợp lệ.');
    const data = await supabaseWrite('DELETE', { No: `eq.${no}` }, undefined, {
      prefer: 'return=representation'
    });
    if (Array.isArray(data) && !data.length) {
      const error = new Error(`Không tìm thấy sách No ${no}.`);
      error.httpStatus = 404;
      throw error;
    }
    repository.invalidateBookIndexCache();
    res.json({ success: true });
  } catch (error) {
    sendError(res, error);
  }
});

// Route import nhận body lớn (tối đa 500 bản ghi / batch); các route khác dùng giới hạn 100kb.
router.post('/api/import', express.json({ limit: '8mb' }), requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const mode = String(req.body?.mode || '').trim().toLowerCase();
    if (!rows.length) throw new Error('Không có dữ liệu để import.');
    if (rows.length > 500) throw new Error('Mỗi batch tối đa 500 bản ghi.');
    if (!['add', 'update'].includes(mode)) throw new Error('Chế độ import không hợp lệ.');
    if (rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('Mỗi bản ghi phải là một object.');
    }

    if (mode === 'add') {
      const books = await appendBooks(rows);
      repository.invalidateBookIndexCache();
      return res.json({
        success: true,
        mode,
        processed: books.length,
        assignedFrom: books[0].No,
        assignedTo: books[books.length - 1].No
      });
    }

    const { books, updated, inserted } = await upsertBooks(rows);
    repository.invalidateBookIndexCache();
    return res.json({ success: true, mode, processed: books.length, updated, inserted });
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
