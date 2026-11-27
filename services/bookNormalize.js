// Chuẩn hóa dữ liệu sách khi ghi vào Supabase.

const PLACEHOLDER = 'Đang cập nhật';
const TEXT_FIELDS = ['Title', 'Author', 'Publisher', 'Types', 'Shelf'];
const NUMBER_FIELDS = ['Year', 'Position'];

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
  NUMBER_FIELDS.forEach((field) => {
    book[field] = toInt(readField(input, field)) ?? 0;
  });
  return book;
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
  NUMBER_FIELDS.forEach((field) => {
    const value = toInt(readField(input, field));
    if (value !== null) book[field] = value;
    else book[field] = toInt(existing?.[field]) ?? 0;
  });
  return book;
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
  normalizeBookForAppend,
  buildUpdatedBook,
  validateUniqueNos
};
