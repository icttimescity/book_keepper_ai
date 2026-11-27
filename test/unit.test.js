const test = require('node:test');
const assert = require('node:assert/strict');

process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = 'mat-khau-test-123';
process.env.ADMIN_SESSION_SECRET = 'secret-for-tests-0123456789';

const { normalizeBookForAppend, buildUpdatedBook, validateUniqueNos } = require('../services/bookNormalize');
const { createRateLimiter } = require('../services/rateLimit');
const { verifyPassword, hashPassword, validatePassword, passwordVersion } = require('../services/managerUsers');
const { _internals: auth } = require('../services/adminAuth');
const { foldText } = require('../services/bookRepository');
const { buildPrompt } = require('../routes/ai')._internals;

test('Thêm mới: trường trống được điền mặc định, No do hệ thống cấp', () => {
  const book = normalizeBookForAppend({ No: 5, Title: '  Dế Mèn ', Year: '2016,' }, 9001);
  assert.equal(book.No, 9001);
  assert.equal(book.Title, 'Dế Mèn');
  assert.equal(book.Author, 'Đang cập nhật');
  assert.equal(book.Year, 2016);
  assert.equal(book.Position, 0);
});

test('Sửa / cập nhật: ô trống giữ nguyên dữ liệu cũ', () => {
  const existing = { No: 7, Title: 'Cũ', Author: 'Tác giả cũ', Year: 2010, Publisher: 'NXB', Types: 'Văn học', Shelf: 'Đỏ', Position: 3 };
  const book = buildUpdatedBook({ No: '7', Title: 'Mới', Author: '', Year: '', Shelf: '   ' }, existing);
  assert.deepEqual(book, { ...existing, Title: 'Mới' });
});

test('Sửa / cập nhật: No chưa tồn tại thì dùng mặc định', () => {
  const book = buildUpdatedBook({ No: 99, Title: 'X' }, undefined);
  assert.equal(book.Author, 'Đang cập nhật');
  assert.equal(book.Year, 0);
});

test('Sửa / cập nhật: chặn No không hợp lệ và No trùng', () => {
  assert.throws(() => buildUpdatedBook({ No: 0 }), /No phải là số nguyên/);
  assert.throws(() => validateUniqueNos([{ No: 1 }, { no: 1 }]), /bị trùng/);
  assert.deepEqual(validateUniqueNos([{ No: 1 }, { no: '2' }]), [1, 2]);
});

test('Rate limiter chặn sau khi vượt ngưỡng và mở lại sau cửa sổ thời gian', () => {
  const limiter = createRateLimiter({ windowMs: 1000, max: 2 });
  assert.equal(limiter.hit('a', 0).allowed, true);
  assert.equal(limiter.hit('a', 10).allowed, true);
  assert.equal(limiter.isBlocked('a', 20).blocked, true);
  assert.equal(limiter.hit('a', 20).allowed, false);
  assert.equal(limiter.isBlocked('a', 1500).blocked, false);
  limiter.hit('b', 0); limiter.hit('b', 0); limiter.reset('b');
  assert.equal(limiter.isBlocked('b', 1).blocked, false);
});

test('Mật khẩu: không bị cắt khoảng trắng, mật khẩu mới tối thiểu 8 ký tự', () => {
  const stored = hashPassword(' co dau cach ');
  assert.equal(verifyPassword(' co dau cach ', stored), true);
  assert.equal(verifyPassword('co dau cach', stored), false);
  assert.throws(() => validatePassword('1234'), /8 đến 128/);
  assert.throws(() => validatePassword('        '), /khoảng trắng/);
  assert.equal(validatePassword('12345678'), '12345678');
});

test('Cookie phiên: chữ ký sai hoặc admin đổi mật khẩu thì phiên cũ mất hiệu lực', () => {
  const token = auth.createToken({ role: 'admin', username: 'admin' });
  assert.equal(auth.readToken(token)?.role, 'admin');

  const [payload] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), username: 'x' })).toString('base64url');
  assert.equal(auth.readToken(`${forged}.${token.split('.')[1]}`), null);

  process.env.ADMIN_PASSWORD = 'mat-khau-moi-456';
  assert.equal(auth.readToken(token), null);
  process.env.ADMIN_PASSWORD = 'mat-khau-test-123';
});

test('Cookie phiên quản lý phải mang userId và dấu vân tay mật khẩu', () => {
  const ok = auth.createToken({ role: 'manager', username: 'ql', userId: 3, passwordVersion: passwordVersion('scrypt$a$b') });
  assert.equal(auth.readToken(ok)?.userId, 3);
  const missing = auth.createToken({ role: 'manager', username: 'ql', userId: 3 });
  assert.equal(auth.readToken(missing), null);
});

test('Tìm kiếm offline không phân biệt dấu', () => {
  assert.equal(foldText('Đường Về Nhà'), 'duong ve nha');
  assert.ok(foldText('Toán học vui').includes(foldText('toan')));
});

test('Prompt AI được dựng ở server từ dữ liệu sách', () => {
  const prompt = buildPrompt({ No: 1, Title: 'Doraemon', Author: 'Fujiko', Types: 'Truyện tranh' });
  assert.match(prompt, /Tên sách: "Doraemon"/);
  assert.match(prompt, /Truyện tranh/);
});
