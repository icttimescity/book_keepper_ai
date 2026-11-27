const express = require('express');
const router = express.Router();
const repository = require('../services/bookRepository');
const { createRateLimiter, clientIp } = require('../services/rateLimit');

const AI_TIMEOUT_MS = Number(process.env.AGNES_TIMEOUT_MS || 20000);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 2000;

// Mỗi IP tối đa 20 lượt gọi AI mới / 10 phút (kết quả đã cache không tính).
const limiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: Number(process.env.AI_RATE_LIMIT || 20) });
const cache = new Map();

function parseTags(value) {
  return String(value || '').split(/[,/]/).map((tag) => tag.trim()).filter(Boolean);
}

// Prompt được dựng hoàn toàn ở server từ dữ liệu sách trong database,
// nên người dùng không thể dùng endpoint này để gửi prompt tùy ý.
function buildPrompt(book) {
  const tags = parseTags(book.Types);
  return `Bạn là một chuyên gia tư vấn sách giáo dục chuyên nghiệp.
Nhiệm vụ của bạn là viết một đoạn giới thiệu ngắn gọn (khoảng 3-4 câu), khách quan và hấp dẫn về cuốn sách được cung cấp.
Yêu cầu bắt buộc:
- Sử dụng ngôn từ chuẩn mực, truyền cảm hứng.
- Tuyệt đối không dùng văn phong quá trẻ con hoặc nhí nhảnh.
- Khi đưa ra lời khuyên hoặc tương tác với người đọc (trong độ tuổi học sinh), hãy sử dụng đại từ nhân xưng là "con".
Hãy tư vấn cuốn sách này:
- Tên sách: "${book.Title || 'Đang cập nhật'}"
- Tác giả: "${book.Author || 'Đang cập nhật'}"
- Chủ đề/Thể loại: "${tags.length ? tags.join(', ') : 'Không có'}"`;
}

function cacheKey(book) {
  return `${book.No}|${book.Title}|${book.Author}|${book.Types}`;
}

function readCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.text;
}

function writeCache(key, text) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { text, expiresAt: Date.now() + CACHE_TTL_MS });
}

router.post('/', async (req, res) => {
  const no = Number(req.body?.no);
  if (!Number.isInteger(no) || no <= 0) {
    return res.status(400).json({ error: 'Thiếu hoặc sai mã sách (no).' });
  }

  if (!process.env.AGNES_API_KEY) {
    return res.status(500).json({ error: 'Chưa cấu hình AGNES_API_KEY' });
  }

  let book;
  try {
    book = await repository.getBookByNo(no);
  } catch (error) {
    console.error('[AI] book lookup', error);
    return res.status(500).json({ error: 'Không đọc được dữ liệu sách.' });
  }
  if (!book) return res.status(404).json({ error: 'Không tìm thấy sách.' });

  const key = cacheKey(book);
  const cached = readCache(key);
  if (cached) return res.json({ text: cached, cached: true });

  const rate = limiter.hit(clientIp(req));
  if (!rate.allowed) {
    res.set('Retry-After', String(rate.retryAfterSec));
    return res.status(429).json({ error: `Bạn đã hỏi AI quá nhiều lần. Hãy thử lại sau ${Math.ceil(rate.retryAfterSec / 60)} phút.` });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const response = await fetch(process.env.AGNES_API_URL || 'https://apihub.agnes-ai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.AGNES_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: process.env.AGNES_MODEL || 'agnes-2.5-flash',
        messages: [{ role: 'user', content: buildPrompt(book) }],
        max_tokens: 800
      }),
      signal: controller.signal
    });

    const raw = await response.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }

    if (!response.ok) {
      const message = data?.error?.message || data?.error || `HTTP ${response.status}`;
      console.error('[AI] upstream error', response.status, message);
      return res.status(502).json({ error: 'Dịch vụ AI đang lỗi, vui lòng thử lại sau.' });
    }

    const text = data?.choices?.[0]?.message?.content;
    if (!text) return res.json({ text: 'Không có nội dung trả về.' });
    writeCache(key, text);
    return res.json({ text });
  } catch (error) {
    if (error?.name === 'AbortError') {
      return res.status(504).json({ error: 'AI phản hồi quá lâu, vui lòng thử lại.' });
    }
    console.error('[AI]', error);
    return res.status(500).json({ error: 'Không gọi được dịch vụ AI.' });
  } finally {
    clearTimeout(timer);
  }
});

router._internals = { buildPrompt };
module.exports = router;
