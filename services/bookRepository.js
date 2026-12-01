const fs = require('fs');
const path = require('path');
const { supabaseSelect, supabaseWrite } = require('./supabaseRest');
const { resolveLibrary } = require('./libraries');

const DATA_DIR = path.join(__dirname, '..', 'data');
const INDEX_CACHE_MS = 5 * 60 * 1000;
const MAX_BATCH = 1000;
// Danh sách sách không cần mô tả (dài); mô tả chỉ đọc khi mở một cuốn (getBookByNo).
const LIST_COLUMNS = 'Library,No,Title,Author,Year,Publisher,Types,Shelf,Position';

// Mọi cache đều tách theo mã thư viện để dữ liệu T35 và T36 không bao giờ lẫn vào nhau.
const localCache = new Map();
const supabaseIndexCache = new Map();

function optionalText(value) {
  return value === undefined || value === null ? null : String(value).trim();
}

function normalizeBook(book, library) {
  return {
    // Cột trong database là "Library"; API trả cho trình duyệt vẫn dùng khóa "library".
    library: String(book.Library ?? book.library ?? library ?? ''),
    No: Number(book.No ?? book.no ?? 0),
    Title: String(book.Title ?? book.title ?? 'Đang cập nhật'),
    Author: String(book.Author ?? book.author ?? 'Đang cập nhật'),
    Year: Number(book.Year ?? book.year ?? 0),
    Publisher: String(book.Publisher ?? book.publisher ?? 'Đang cập nhật'),
    Types: String(book.Types ?? book.types ?? 'Đang cập nhật'),
    Shelf: String(book.Shelf ?? book.shelf ?? 'Đang cập nhật'),
    Position: Number(book.Position ?? book.position ?? 0),
    // null = chưa có mô tả (AI sẽ viết ở lượt xem đầu tiên).
    Description: optionalText(book.Description ?? book.description)
  };
}

function localDataPath(library) {
  return path.join(DATA_DIR, `databook${library}.json`);
}

// Dữ liệu offline của từng thư viện: data/databookT35.json, data/databookT36.json, ...
function loadLocalBooks(libraryValue) {
  const library = resolveLibrary(libraryValue, { required: true });
  if (localCache.has(library)) return localCache.get(library);
  const filePath = localDataPath(library);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Chưa có dữ liệu offline cho ${library} (thiếu file data/databook${library}.json).`);
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const rows = Array.isArray(raw) ? raw : raw.data;
  if (!Array.isArray(rows)) throw new Error(`File databook${library}.json không hợp lệ`);
  // Mã thư viện lấy theo tên file, không tin cột library (nếu có) bên trong file.
  const books = rows.map((row) => ({ ...normalizeBook(row), library }));
  localCache.set(library, books);
  return books;
}

function hashSeed(seed) {
  const text = String(seed || 'default');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function() {
    let t = a += 0x6D2B79F5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(values, seed) {
  const result = values.slice();
  const random = mulberry32(hashSeed(seed));
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

async function loadSupabaseIndex(library) {
  const cached = supabaseIndexCache.get(library);
  if (cached && (Date.now() - cached.at) < INDEX_CACHE_MS) return cached.index;

  const nos = [];
  const typesByNo = new Map();
  const typeSet = new Set();
  let offset = 0;

  while (true) {
    const { data } = await supabaseSelect({
      select: 'No,Types',
      Library: `eq.${library}`,
      order: 'No.asc',
      offset,
      limit: MAX_BATCH
    });

    data.forEach((row) => {
      const no = Number(row.No);
      const type = String(row.Types || '').trim();
      if (Number.isFinite(no) && no > 0) {
        nos.push(no);
        typesByNo.set(no, type);
      }
      if (type && type !== '#N/A') typeSet.add(type);
    });

    if (data.length < MAX_BATCH) break;
    offset += data.length;
  }

  // Supabase trả về rỗng:
  // - Thư viện có file offline (vd T35): bất thường (sai RLS, chưa chạy migration...) => báo lỗi để dùng offline.
  // - Thư viện chưa có file offline (vd T36 mới tạo, chưa import): trạng thái hợp lệ, trả danh sách rỗng.
  if (!nos.length && fs.existsSync(localDataPath(library))) {
    throw new Error(`Supabase không trả về dữ liệu sách của ${library}`);
  }

  const index = {
    nos,
    typesByNo,
    categories: Array.from(typeSet).sort((a, b) => a.localeCompare(b, 'vi'))
  };
  supabaseIndexCache.set(library, { index, at: Date.now() });
  return index;
}

// Gọi sau mọi thao tác ghi. Không truyền library thì xóa cache của tất cả thư viện.
function invalidateBookIndexCache(library) {
  if (library === undefined) supabaseIndexCache.clear();
  else supabaseIndexCache.delete(library);
  // Dữ liệu offline là file tĩnh đi kèm mã nguồn; thao tác admin không sửa file này.
}

// Chuẩn hóa để tìm kiếm không phân biệt hoa/thường và dấu tiếng Việt (chỉ dùng cho dữ liệu offline).
function foldText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function getLocalCategories(library) {
  const set = new Set();
  loadLocalBooks(library).forEach((book) => {
    const type = String(book.Types || '').trim();
    if (type && type !== '#N/A') set.add(type);
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
}

function parseLimit(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(100, Math.trunc(num)));
}

function parseOffset(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.trunc(num));
}

async function getRandomPageFromSupabase({ library, seed, offset, limit, type }) {
  const index = await loadSupabaseIndex(library);
  const selectedType = String(type || '').trim();
  const pool = selectedType ? index.nos.filter((no) => index.typesByNo.get(no) === selectedType) : index.nos;
  const order = seededShuffle(pool, seed);
  const selectedNos = order.slice(offset, offset + limit);
  if (!selectedNos.length) return { data: [], total: pool.length, source: 'supabase' };

  const { data } = await supabaseSelect({
    select: LIST_COLUMNS,
    Library: `eq.${library}`,
    No: `in.(${selectedNos.join(',')})`
  });

  const map = new Map(data.map((row) => [Number(row.No), normalizeBook(row, library)]));
  return {
    data: selectedNos.map((no) => map.get(no)).filter(Boolean),
    total: pool.length,
    source: 'supabase'
  };
}

function getRandomPageFromLocal({ library, seed, offset, limit, type }) {
  const selectedType = String(type || '').trim();
  const books = loadLocalBooks(library).filter((book) => !selectedType || String(book.Types || '').trim() === selectedType);
  const order = seededShuffle(books.map((book) => book.No), seed);
  const selectedNos = order.slice(offset, offset + limit);
  const map = new Map(books.map((book) => [book.No, book]));
  return {
    data: selectedNos.map((no) => map.get(no)).filter(Boolean),
    total: books.length,
    source: 'offline'
  };
}

async function getSearchPageFromSupabase({ library, q, searchMode, type, offset, limit }) {
  const params = {
    select: LIST_COLUMNS,
    Library: `eq.${library}`,
    order: 'No.asc',
    offset,
    limit
  };

  const keyword = String(q || '').trim();
  const selectedType = String(type || '').trim();

  if (keyword) {
    const clean = keyword.replace(/\*/g, '');
    params[searchMode === 'author' ? 'Author' : 'Title'] = `ilike.*${clean}*`;
  }
  if (selectedType) params.Types = `eq.${selectedType}`;

  const { data, total } = await supabaseSelect(params, { count: true });
  return {
    data: data.map((row) => normalizeBook(row, library)),
    total,
    source: 'supabase'
  };
}

function getSearchPageFromLocal({ library, q, searchMode, type, offset, limit }) {
  const keyword = foldText(q);
  const selectedType = String(type || '').trim();
  const field = searchMode === 'author' ? 'Author' : 'Title';

  const filtered = loadLocalBooks(library).filter((book) => {
    if (selectedType && String(book.Types || '').trim() !== selectedType) return false;
    if (!keyword) return true;
    return foldText(book[field]).includes(keyword);
  });

  return {
    data: filtered.slice(offset, offset + limit),
    total: filtered.length,
    source: 'offline'
  };
}

// query.library là bắt buộc: route phải xác định thư viện (và quyền) trước khi gọi.
async function listBooks(query, options = {}) {
  const mode = query.mode === 'search' ? 'search' : 'random';
  const limit = parseLimit(query.limit, 100);
  const offset = parseOffset(query.offset);

  const args = {
    library: resolveLibrary(query.library, { required: true }),
    seed: query.seed || 'library',
    offset,
    limit,
    q: query.q || '',
    searchMode: query.searchMode === 'author' ? 'author' : 'title',
    type: query.type || ''
  };

  try {
    return mode === 'search'
      ? await getSearchPageFromSupabase(args)
      : await getRandomPageFromSupabase(args);
  } catch (error) {
    // Trang admin không được lặng lẽ hiển thị dữ liệu offline: admin sửa/xóa theo No trên Supabase.
    if (options.noFallback) throw error;
    console.warn(`[Books ${args.library}] Supabase unavailable, using local fallback:`, error.message);
    const fallback = mode === 'search'
      ? getSearchPageFromLocal(args)
      : getRandomPageFromLocal(args);
    fallback.warning = error.message;
    return fallback;
  }
}

async function getCategories(libraryValue) {
  const library = resolveLibrary(libraryValue, { required: true });
  try {
    const index = await loadSupabaseIndex(library);
    return { data: index.categories, source: 'supabase' };
  } catch (error) {
    console.warn(`[Categories ${library}] Supabase unavailable, using local fallback:`, error.message);
    return { data: getLocalCategories(library), source: 'offline', warning: error.message };
  }
}

async function getRandomBook(library, type) {
  const seed = `${Date.now()}-${Math.random()}`;
  const page = await listBooks({ library, mode: 'random', seed, offset: 0, limit: 1, type: type || '' });
  return {
    data: page.data[0] || null,
    source: page.source,
    warning: page.warning
  };
}

async function getBookByNo(libraryValue, no) {
  const library = resolveLibrary(libraryValue, { required: true });
  const target = Number(no);
  if (!Number.isInteger(target) || target <= 0) return null;
  try {
    const { data } = await supabaseSelect({ select: '*', Library: `eq.${library}`, No: `eq.${target}`, limit: 1 });
    return data[0] ? normalizeBook(data[0], library) : null;
  } catch (error) {
    console.warn(`[Book by No ${library}] Supabase unavailable, using local fallback:`, error.message);
    return loadLocalBooks(library).find((book) => book.No === target) || null;
  }
}

// Lưu mô tả AI vừa viết. Chỉ ghi khi sách VẪN CHƯA có mô tả (is.null) và tên / tác giả / thể loại
// vẫn đúng như lúc gọi AI: nếu thủ thư vừa sửa sách hoặc vừa điền tay thì bỏ qua, không ghi đè.
// Trả về true nếu đã ghi.
async function saveDescription(book, text) {
  const library = resolveLibrary(book?.library, { required: true });
  const no = Number(book?.No);
  const description = String(text || '').trim();
  if (!Number.isInteger(no) || no <= 0 || !description) return false;
  const rows = await supabaseWrite('PATCH', {
    Library: `eq.${library}`,
    No: `eq.${no}`,
    Title: `eq.${book.Title}`,
    Author: `eq.${book.Author}`,
    Types: `eq.${book.Types}`,
    Description: 'is.null',
    select: 'No'
  }, { Description: description }, { prefer: 'return=representation' });
  return Array.isArray(rows) && rows.length > 0;
}

module.exports = {
  listBooks,
  saveDescription,
  LIST_COLUMNS,
  getBookByNo,
  foldText,
  getCategories,
  getRandomBook,
  loadLocalBooks,
  invalidateBookIndexCache
};
