// Chuẩn hóa dữ liệu sách khi ghi vào Supabase.

const PLACEHOLDER = 'Đang cập nhật';
const TEXT_FIELDS = ['Title', 'Author', 'Publisher', 'Types', 'Shelf'];
const NUMBER_FIELDS = ['Year', 'Position'];
// Trường không bắt buộc: không điền "Đang cập nhật"; để trống = giữ nguyên / để hệ thống tự tạo.
const MAX_DESCRIPTION = 4000;

// Thể loại dùng cho ô lọc (so khớp chính xác), nên mọi cách viết của cùng một thể loại phải về một dạng:
// gộp khoảng trắng, chỉ viết hoa chữ cái đầu ("TIẾNG ANH", "Tiếng Anh" -> "Tiếng anh"),
// cộng vài cách viết khác / lỗi chính tả đã gặp. Quy tắc này khớp với câu SQL chuẩn hóa trong
// supabase/normalize_types.sql; sửa ở đây thì sửa cả ở đó.
const TYPE_ALIASES = Object.freeze({
  'kĩ năng sống': 'Kỹ năng sống',
  'tham khảo cho giáo viên bằng tếng anh': 'Tham khảo cho giáo viên bằng tiếng anh',
  '#n/a': PLACEHOLDER
});

function normalizeTypes(value) {
  const text = String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!text) return PLACEHOLDER;
  const lower = text.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TYPE_ALIASES, lower)) return TYPE_ALIASES[lower];
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function readField(input, field) {
  return input?.[field] ?? input?.[field.toLowerCase()];
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

function toInt(value) {
  if (isBlank(value)) return null;
  const direct = Number(value);
  if (Number.isFinite(direct)) return Math.trunc(direct);
  // Chấp nhận dạng "2016." hoặc "2016," thường gặp khi copy từ Excel.
  const parsed = parseInt(String(value).trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeDescription(value) {
  const text = String(value ?? '').trim();
  if (text.length > MAX_DESCRIPTION) throw new Error(`Mô tả sách tối đa ${MAX_DESCRIPTION} ký tự.`);
  return text;
}

// Chỉ ghi Description khi ô có nội dung; ô trống không đụng tới mô tả đang có.
function applyOptionalFields(book, input) {
  const description = readField(input, 'Description');
  if (!isBlank(description)) book.Description = normalizeDescription(description);
  return book;
}

function requirePositiveNo(input) {
  const no = toInt(readField(input, 'No'));
  if (!no || no <= 0) throw new Error('No phải là số nguyên lớn hơn 0.');
  return no;
}

// Thêm mới: mọi trường trống được điền giá trị mặc định.
function normalizeBookForAppend(input, assignedNo) {
  const book = { No: assignedNo };
  TEXT_FIELDS.forEach((field) => {
    const value = readField(input, field);
    book[field] = isBlank(value) ? PLACEHOLDER : String(value).trim();
  });
  book.Types = normalizeTypes(book.Types);
  NUMBER_FIELDS.forEach((field) => {
    book[field] = toInt(readField(input, field)) ?? 0;
  });
  return applyOptionalFields(book, input);
}

// Sửa / cập nhật: trường để trống (hoặc không hợp lệ) giữ nguyên giá trị đang có;
// nếu sách chưa tồn tại thì dùng giá trị mặc định như khi thêm mới.
function buildUpdatedBook(input, existing) {
  const no = requirePositiveNo(input);
  const book = { No: no };
  TEXT_FIELDS.forEach((field) => {
    const value = readField(input, field);
    if (!isBlank(value)) book[field] = String(value).trim();
    else book[field] = isBlank(existing?.[field]) ? PLACEHOLDER : String(existing[field]);
  });
  book.Types = normalizeTypes(book.Types);
  NUMBER_FIELDS.forEach((field) => {
    const value = toInt(readField(input, field));
    if (value !== null) book[field] = value;
    else book[field] = toInt(existing?.[field]) ?? 0;
  });
  return applyOptionalFields(book, input);
}

function validateUniqueNos(inputs) {
  const seen = new Set();
  return inputs.map((input, index) => {
    let no;
    try {
      no = requirePositiveNo(input);
    } catch (error) {
      throw new Error(`Bản ghi ${index + 1}: ${error.message}`);
    }
    if (seen.has(no)) throw new Error(`No ${no} bị trùng trong cùng một lần cập nhật.`);
    seen.add(no);
    return no;
  });
}

module.exports = {
  PLACEHOLDER,
  normalizeTypes,
  normalizeDescription,
  normalizeBookForAppend,
  buildUpdatedBook,
  validateUniqueNos
};
