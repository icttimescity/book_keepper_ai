const express = require('express');
const router = express.Router();
const repository = require('../services/bookRepository');
const { createRateLimiter, clientIp } = require('../services/rateLimit');
const { resolveLibrary } = require('../services/libraries');

const AI_TIMEOUT_MS = Number(process.env.AGNES_TIMEOUT_MS || 20000);
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 2000;

// Model mặc định và model dự phòng. Đổi trong .env, không cần sửa code:
//   AGNES_MODEL=agnes-3.0-flash
//   AGNES_FALLBACK_MODELS=agnes-2.5-flash      (nhiều model: cách nhau bởi dấu phẩy; "none" để tắt)
// Không đặt gì: dùng agnes-3.0-flash, dự phòng agnes-2.5-flash.
// Nếu model chính báo lỗi (vd bị ngừng hỗ trợ), server tự thử lần lượt các model dự phòng.
const DEFAULT_MODEL = 'agnes-3.0-flash';
// Model trùng với model chính sẽ tự bị bỏ, nên đặt AGNES_MODEL là 2.5 hay 3.0 thì model kia đều làm dự phòng.
const DEFAULT_FALLBACK_MODELS = 'agnes-3.0-flash,agnes-2.5-flash';

// Mỗi IP tối đa 20 lượt gọi AI mới / 10 phút (mô tả đã lưu / đã cache không tính).
const limiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: Number(process.env.AI_RATE_LIMIT || 20) });
const cache = new Map();
// Hai học sinh mở cùng một cuốn chưa có mô tả cùng lúc: chỉ gọi AI một lần.
const inflight = new Map();
let lastModelStatus = { model: '', ok: null, error: '', at: null };

function aiModels() {
  const primary = String(process.env.AGNES_MODEL || DEFAULT_MODEL).trim();
  const fallbackRaw = process.env.AGNES_FALLBACK_MODELS ?? DEFAULT_FALLBACK_MODELS;
  const fallbacks = String(fallbackRaw).trim().toLowerCase() === 'none'
    ? []
    : String(fallbackRaw).split(',').map((model) => model.trim()).filter(Boolean);
  return [...new Set([primary, ...fallbacks].filter(Boolean))];
}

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

// Có mã thư viện: sách No 5 của T35 và No 5 của T36 là hai cuốn khác nhau.
function cacheKey(book) {
  return `${book.library}|${book.No}|${book.Title}|${book.Author}|${book.Types}`;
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

function httpError(status, message) {
  const error = new Error(message);
  error.httpStatus = status;
  return error;
}

// Lỗi phía model (model không tồn tại / ngừng hỗ trợ / quá tải): thử model kế tiếp.
// Sai API key (401/403) hoặc hết hạn mức (429) thì đổi model cũng không giúp được.
function shouldTryNextModel(status) {
  return ![401, 403, 429].includes(status);
}

async function callAgnes(book) {
  const models = aiModels();
  const deadline = Date.now() + AI_TIMEOUT_MS;
  let lastError = null;

  for (const model of models) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      const response = await fetch(process.env.AGNES_API_URL || 'https://apihub.agnes-ai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.AGNES_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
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
        console.error(`[AI] ${model} lỗi`, response.status, message);
        lastModelStatus = { model, ok: false, error: `HTTP ${response.status}: ${String(message).slice(0, 200)}`, at: new Date().toISOString() };
        lastError = httpError(502, 'Dịch vụ AI đang lỗi, vui lòng thử lại sau.');
        if (shouldTryNextModel(response.status)) continue;
        throw lastError;
      }

      const text = String(data?.choices?.[0]?.message?.content || '').trim();
      lastModelStatus = { model, ok: true, error: '', at: new Date().toISOString() };
      if (models.indexOf(model) > 0) console.warn(`[AI] đã dùng model dự phòng ${model}`);
      return { text, model };
    } catch (error) {
      if (error?.name === 'AbortError') {
        lastModelStatus = { model, ok: false, error: 'timeout', at: new Date().toISOString() };
        throw httpError(504, 'AI phản hồi quá lâu, vui lòng thử lại.');
      }
      if (error?.httpStatus) throw error;
      console.error(`[AI] ${model}`, error);
      lastModelStatus = { model, ok: false, error: String(error?.message || error).slice(0, 200), at: new Date().toISOString() };
      lastError = httpError(500, 'Không gọi được dịch vụ AI.');
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || httpError(504, 'AI phản hồi quá lâu, vui lòng thử lại.');
}

// Nhờ AI viết mô tả rồi lưu vào database cho các lượt xem sau.
async function generateDescription(book) {
  const key = cacheKey(book);
  let text = readCache(key);
  if (!text) {
    ({ text } = await callAgnes(book));
    if (text) writeCache(key, text);
  }
  if (text) {
    try {
      await repository.saveDescription(book, text);
    } catch (error) {
      // Không lưu được (vd thiếu khóa Secret / Supabase lỗi): vẫn trả kết quả cho học sinh.
      console.warn('[AI] không lưu được mô tả:', error.message);
    }
  }
  return text;
}

router.post('/', async (req, res) => {
  const no = Number(req.body?.no);
  if (!Number.isInteger(no) || no <= 0) {
    return res.status(400).json({ error: 'Thiếu hoặc sai mã sách (no).' });
  }

  let library;
  try {
    library = resolveLibrary(req.body?.library);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  let book;
  try {
    book = await repository.getBookByNo(library, no);
  } catch (error) {
    console.error('[AI] book lookup', error);
    return res.status(500).json({ error: 'Không đọc được dữ liệu sách.' });
  }
  if (!book) return res.status(404).json({ error: 'Không tìm thấy sách.' });

  // Đã có mô tả trong database: trả ngay, không gọi AI.
  if (book.Description) {
    return res.json({ text: book.Description, source: 'saved' });
  }

  const flightKey = `${book.library}|${book.No}`;
  if (!readCache(cacheKey(book))) {
    if (!process.env.AGNES_API_KEY) {
      return res.status(500).json({ error: 'Chưa cấu hình AGNES_API_KEY' });
    }
    if (!inflight.has(flightKey)) {
      const rate = limiter.hit(clientIp(req));
      if (!rate.allowed) {
        res.set('Retry-After', String(rate.retryAfterSec));
        return res.status(429).json({ error: `Bạn đã hỏi AI quá nhiều lần. Hãy thử lại sau ${Math.ceil(rate.retryAfterSec / 60)} phút.` });
      }
    }
  }

  let task = inflight.get(flightKey);
  if (!task) {
    task = generateDescription(book).finally(() => inflight.delete(flightKey));
    inflight.set(flightKey, task);
  }

  try {
    const text = await task;
    return res.json({ text: text || 'Không có nội dung trả về.', source: 'ai' });
  } catch (error) {
    return res.status(error.httpStatus || 500).json({ error: error.httpStatus ? error.message : 'Không gọi được dịch vụ AI.' });
  }
});

// Cho trang admin xem model đang dùng và lần gọi gần nhất có lỗi không.
function aiStatus() {
  return { models: aiModels(), last: lastModelStatus };
}

router._internals = { buildPrompt, cacheKey, aiModels, shouldTryNextModel };
router.aiStatus = aiStatus;
module.exports = router;
