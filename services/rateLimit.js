// Bộ giới hạn tần suất đơn giản trong bộ nhớ (đủ cho một tiến trình Node).
// Nếu chạy nhiều instance, mỗi instance có bộ đếm riêng.

function createRateLimiter({ windowMs, max }) {
  const hits = new Map();

  function prune(now) {
    if (hits.size < 5000) return;
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(key);
    }
  }

  function entryFor(key, now) {
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    return entry;
  }

  return {
    // Ghi nhận một lần và trả về { allowed, retryAfterSec }.
    hit(key, now = Date.now()) {
      prune(now);
      const entry = entryFor(key, now);
      entry.count += 1;
      return {
        allowed: entry.count <= max,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      };
    },
    // Kiểm tra mà không tăng bộ đếm.
    isBlocked(key, now = Date.now()) {
      const entry = hits.get(key);
      if (!entry || entry.resetAt <= now) return { blocked: false, retryAfterSec: 0 };
      return {
        blocked: entry.count >= max,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      };
    },
    reset(key) {
      hits.delete(key);
    }
  };
}

function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

module.exports = { createRateLimiter, clientIp };
