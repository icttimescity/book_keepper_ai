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

const { resolveLibrary, normalizeLibraryList, sanitizeStoredLibraries } = require('../services/libraries');
const { cacheKey } = require('../routes/ai')._internals;

test('Thư viện: chuẩn hóa mã, mặc định T35, chặn mã lạ', () => {
  assert.equal(resolveLibrary(''), 'T35');
  assert.equal(resolveLibrary(' t36 '), 'T36');
  assert.throws(() => resolveLibrary('', { required: true }), /Thiếu thư viện/);
  assert.throws(() => resolveLibrary('T99'), /không tồn tại/);
  assert.deepEqual(normalizeLibraryList(['t36', 'T35', 'T36']), ['T35', 'T36']);
  assert.throws(() => normalizeLibraryList(['T35', 'T99']), /không tồn tại/);
  assert.deepEqual(sanitizeStoredLibraries(['T36', 'rác', null]), ['T36']);
  assert.deepEqual(sanitizeStoredLibraries(null), []);
});

test('Cache AI tách theo thư viện: cùng No ở hai tòa không dùng chung lời giới thiệu', () => {
  const book = { No: 5, Title: 'A', Author: 'B', Types: 'C' };
  assert.notEqual(cacheKey({ ...book, library: 'T35' }), cacheKey({ ...book, library: 'T36' }));
});

const adminInternals = require('../routes/admin')._internals;

test('Gợi ý tòa: chỉ cảnh báo khi tòa khác khớp rõ rệt hơn', () => {
  const { suggestLibrary } = adminInternals;
  assert.equal(suggestLibrary('T36', { T35: { titleMatches: 40 }, T36: { titleMatches: 2 } }), 'T35');
  assert.equal(suggestLibrary('T36', { T35: { titleMatches: 2 }, T36: { titleMatches: 0 } }), null, 'quá ít dòng khớp thì không cảnh báo');
  assert.equal(suggestLibrary('T36', { T35: { titleMatches: 30 }, T36: { titleMatches: 20 } }), null, 'chênh lệch nhỏ thì không cảnh báo');
  assert.equal(suggestLibrary('T35', { T35: { titleMatches: 50 } }), null);
});

test('CSV xuất ra bọc ngoặc kép khi có dấu phẩy / ngoặc kép / xuống dòng', () => {
  const { csvCell } = adminInternals;
  assert.equal(csvCell('Dế Mèn'), 'Dế Mèn');
  assert.equal(csvCell('Thế giới,'), '"Thế giới,"');
  assert.equal(csvCell('Cuốn "A"'), '"Cuốn ""A"""');
  assert.equal(csvCell(null), '');
});

test('Mô tả nhập tay: ô trống không đụng mô tả cũ, quá dài bị chặn', () => {
  assert.equal('Description' in buildUpdatedBook({ No: 1, Description: '  ' }, { Title: 'A' }), false);
  assert.equal(buildUpdatedBook({ No: 1, Description: ' Hay ' }, {}).Description, 'Hay');
  assert.throws(() => buildUpdatedBook({ No: 1, Description: 'x'.repeat(4001) }, {}), /4000/);
});

test('Model AI: model chính + dự phòng, không trùng', () => {
  const { aiModels, shouldTryNextModel } = require('../routes/ai')._internals;
  const saved = { m: process.env.AGNES_MODEL, f: process.env.AGNES_FALLBACK_MODELS };
  try {
    delete process.env.AGNES_MODEL; delete process.env.AGNES_FALLBACK_MODELS;
    assert.deepEqual(aiModels(), ['agnes-3.0-flash', 'agnes-2.5-flash']);
    process.env.AGNES_MODEL = 'agnes-2.5-flash';
    assert.deepEqual(aiModels(), ['agnes-2.5-flash', 'agnes-3.0-flash']);
    process.env.AGNES_FALLBACK_MODELS = 'none';
    assert.deepEqual(aiModels(), ['agnes-2.5-flash']);
    assert.equal(shouldTryNextModel(404), true);
    assert.equal(shouldTryNextModel(401), false);
    assert.equal(shouldTryNextModel(429), false);
  } finally {
    if (saved.m === undefined) delete process.env.AGNES_MODEL; else process.env.AGNES_MODEL = saved.m;
    if (saved.f === undefined) delete process.env.AGNES_FALLBACK_MODELS; else process.env.AGNES_FALLBACK_MODELS = saved.f;
  }
});

test('Import: dòng thiếu cột tùy chọn lấy giá trị đang có để mọi dòng cùng bộ cột', () => {
  const { alignOptionalFields } = adminInternals;
  const books = alignOptionalFields([{ No: 1, Description: 'a' }, { No: 2 }, { No: 3 }], new Map([[2, { Description: 'cũ' }]]));
  assert.deepEqual(books.map((b) => b.Description), ['a', 'cũ', null]);
});

test('Thể loại: mọi cách viết của cùng một thể loại về một dạng', () => {
  const { normalizeTypes, normalizeBookForAppend, buildUpdatedBook } = require('../services/bookNormalize');
  for (const v of ['Tiếng anh', 'Tiếng Anh', 'TIẾNG ANH', '  tiếng   anh ']) assert.equal(normalizeTypes(v), 'Tiếng anh');
  for (const v of ['Văn học', 'Văn Học', 'VĂN HỌC']) assert.equal(normalizeTypes(v), 'Văn học');
  assert.equal(normalizeTypes('THAM KHẢO'), 'Tham khảo');
  assert.equal(normalizeTypes('Kĩ năng sống'), 'Kỹ năng sống');
  assert.equal(normalizeTypes('Kỹ Năng Sống'), 'Kỹ năng sống');
  assert.equal(normalizeTypes('Tham khảo cho giáo viên bằng Tếng Anh'), 'Tham khảo cho giáo viên bằng tiếng anh');
  assert.equal(normalizeTypes('#N/A'), 'Đang cập nhật');
  assert.equal(normalizeTypes(''), 'Đang cập nhật');
  // Chữ tổ hợp (NFD) được chuẩn về NFC.
  assert.equal(normalizeTypes('Lịch sử'.normalize('NFD')), 'Lịch sử'.normalize('NFC'));
  assert.equal(normalizeBookForAppend({ Title: 'A', Types: 'VĂN HỌC' }, 1).Types, 'Văn học');
  assert.equal(buildUpdatedBook({ No: 1, Types: 'Tiếng Anh' }, {}).Types, 'Tiếng anh');
});
