const express = require('express');
const router = express.Router();
const repository = require('../services/bookRepository');
const { resolveLibrary } = require('../services/libraries');

// Trang học sinh: thiếu ?library thì dùng thư viện mặc định (T35) để link cũ vẫn chạy.
function sendError(res, label, error) {
  if (error?.httpStatus === 400) return res.status(400).json({ success: false, error: error.message });
  console.error(label, error);
  return res.status(500).json({ success: false, error: error.message });
}

router.get('/', async (req, res) => {
  try {
    const library = resolveLibrary(req.query.library);
    const result = await repository.listBooks({ ...req.query, library });
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, library, ...result });
  } catch (error) {
    sendError(res, '[GET /api/books]', error);
  }
});

router.get('/categories', async (req, res) => {
  try {
    const library = resolveLibrary(req.query.library);
    const result = await repository.getCategories(library);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, library, ...result });
  } catch (error) {
    sendError(res, '[GET /api/books/categories]', error);
  }
});

router.get('/random', async (req, res) => {
  try {
    const library = resolveLibrary(req.query.library);
    const result = await repository.getRandomBook(library, String(req.query.type || ''));
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, library, ...result });
  } catch (error) {
    sendError(res, '[GET /api/books/random]', error);
  }
});

router.get('/health', async (_req, res) => {
  res.json({
    success: true,
    supabaseConfigured: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY),
    offlineFallback: true
  });
});

module.exports = router;
