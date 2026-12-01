const crypto = require('crypto');
const { getValidManagerSession } = require('./managerUsers');
const { allLibraryCodes } = require('./libraries');

const COOKIE_NAME = 'tuvansach_admin';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const INSECURE_SECRETS = new Set(['', 'change-me']);

let ephemeralSecret = null;

// Không còn dùng secret mặc định "change-me": nếu chưa cấu hình ADMIN_SESSION_SECRET
// (hoặc vẫn để giá trị mẫu), mỗi lần khởi động server sẽ tự sinh secret ngẫu nhiên.
// Hệ quả: khởi động lại server thì mọi người phải đăng nhập lại, nhưng không ai giả được cookie.
function getSecret() {
  const configured = String(process.env.ADMIN_SESSION_SECRET || '').trim();
  if (!INSECURE_SECRETS.has(configured) && configured.length >= 16) return configured;
  if (!ephemeralSecret) {
    ephemeralSecret = crypto.randomBytes(32).toString('base64url');
    console.warn('[Admin] ADMIN_SESSION_SECRET chưa được cấu hình đúng (cần ít nhất 16 ký tự, khác "change-me"). Đang dùng secret tạm thời ngẫu nhiên.');
  }
  return ephemeralSecret;
}

function adminPasswordVersion() {
  // Phiên admin chính hết hiệu lực khi ADMIN_PASSWORD hoặc ADMIN_USERNAME trong .env thay đổi.
  return crypto.createHmac('sha256', getSecret())
    .update(`${process.env.ADMIN_USERNAME || ''}\n${process.env.ADMIN_PASSWORD || ''}`)
    .digest('base64url')
    .slice(0, 16);
}

function sign(value) {
  return crypto.createHmac('sha256', getSecret()).update(value).digest('base64url');
}

function createToken(user = {}) {
  const role = user.role === 'manager' ? 'manager' : 'admin';
  const payload = Buffer.from(JSON.stringify({
    role,
    username: String(user.username || process.env.ADMIN_USERNAME || 'admin'),
    displayName: String(user.displayName || user.display_name || user.username || 'Admin'),
    userId: user.userId || user.id || null,
    pv: role === 'admin' ? adminPasswordVersion() : String(user.passwordVersion || ''),
    exp: Date.now() + SESSION_TTL_MS
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function readToken(token) {
  try {
    if (!token || !token.includes('.')) return null;
    const [payload, signature] = token.split('.');
    const expected = sign(payload);
    const a = Buffer.from(String(signature));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!['admin', 'manager'].includes(data.role) || Number(data.exp) <= Date.now()) return null;
    if (data.role === 'admin') {
      if (data.pv !== adminPasswordVersion()) return null;
      if (!data.username) data.username = process.env.ADMIN_USERNAME || 'admin';
      if (!data.displayName) data.displayName = 'Admin';
    } else if (!data.userId || !data.pv) {
      return null;
    }
    return data;
  } catch (_) {
    return null;
  }
}

// Đọc và xác minh phiên. Với tài khoản quản lý, kiểm tra lại trong database
// để tài khoản bị khóa / xóa / đổi mật khẩu mất quyền ngay (tối đa ~30 giây do cache).
// Nếu không kiểm tra được Supabase thì từ chối (fail closed).
async function resolveSession(req) {
  const session = readToken(req.cookies?.[COOKIE_NAME]);
  if (!session) return { session: null };
  // Admin chính quản lý được mọi thư viện.
  if (session.role === 'admin') return { session: { ...session, libraries: allLibraryCodes() } };
  try {
    const manager = await getValidManagerSession(session);
    // Không lấy quyền thư viện từ cookie: luôn dùng giá trị hiện tại trong database.
    return { session: manager ? { ...session, libraries: manager.libraries } : null };
  } catch (error) {
    console.warn('[Admin session check]', error.message);
    return { session: null, unavailable: true };
  }
}

function deny(res, unavailable) {
  if (unavailable) {
    return res.status(503).json({ success: false, error: 'Không kiểm tra được tài khoản quản lý (Supabase không phản hồi). Vui lòng thử lại.' });
  }
  return res.status(401).json({ success: false, error: 'Phiên đăng nhập quản trị không hợp lệ.' });
}

async function requireAdmin(req, res, next) {
  const { session, unavailable } = await resolveSession(req);
  if (!session) {
    if (!unavailable) clearAdminCookie(res);
    return deny(res, unavailable);
  }
  req.adminUser = session;
  next();
}

async function requireSuperAdmin(req, res, next) {
  const { session, unavailable } = await resolveSession(req);
  if (!session) {
    if (!unavailable) clearAdminCookie(res);
    return deny(res, unavailable);
  }
  if (session.role !== 'admin') return res.status(403).json({ success: false, error: 'Chỉ tài khoản admin chính mới được quản lý tài khoản.' });
  req.adminUser = session;
  next();
}

// Chặn thao tác trên thư viện mà tài khoản không được phân quyền.
function assertLibraryAccess(user, library) {
  if (!Array.isArray(user?.libraries) || !user.libraries.includes(library)) {
    const error = new Error(`Tài khoản của bạn không có quyền quản lý ${library}.`);
    error.httpStatus = 403;
    throw error;
  }
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/'
  };
}

function setAdminCookie(res, user) {
  res.cookie(COOKIE_NAME, createToken(user), { ...cookieOptions(), maxAge: SESSION_TTL_MS });
}

function clearAdminCookie(res) {
  res.clearCookie(COOKIE_NAME, cookieOptions());
}

module.exports = {
  resolveSession,
  requireAdmin,
  requireSuperAdmin,
  setAdminCookie,
  clearAdminCookie,
  assertLibraryAccess,
  _internals: { createToken, readToken }
};
