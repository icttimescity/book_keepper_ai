// Danh mục thư viện (tòa nhà). Mỗi sách thuộc đúng một thư viện; No được đánh số riêng trong từng thư viện.
//
// Thêm thư viện mới (ví dụ T37) cần sửa ĐỒNG THỜI:
//   1. Danh sách LIBRARIES bên dưới.
//   2. Ràng buộc check trong supabase/books.sql (books_library_check)
//      và supabase/manager_users.sql (manager_users_libraries_check).
//   3. (Tùy chọn) file dữ liệu offline data/databook<Mã>.json.
// color / tint: màu nhận diện của từng tòa trên trang admin, để thủ thư quản lý nhiều tòa
// nhìn là biết đang thao tác trên tòa nào.
const LIBRARIES = Object.freeze([
  Object.freeze({ code: 'T35', name: 'Thư viện T35', color: '#1d4ed8', tint: '#eff6ff' }),
  Object.freeze({ code: 'T36', name: 'Thư viện T36', color: '#047857', tint: '#ecfdf5' })
]);

// Dùng khi trang học sinh không chỉ định thư viện, để link / bookmark cũ vẫn chạy như trước.
const DEFAULT_LIBRARY = 'T35';

const CODES = new Set(LIBRARIES.map((library) => library.code));

function libraryError(message) {
  const error = new Error(message);
  error.httpStatus = 400;
  return error;
}

function isLibraryCode(value) {
  return CODES.has(String(value || '').trim().toUpperCase());
}

// Trả về mã thư viện chuẩn (chữ hoa). Thiếu giá trị thì dùng mặc định, trừ khi required.
function resolveLibrary(value, { required = false } = {}) {
  const code = String(value ?? '').trim().toUpperCase();
  if (!code) {
    if (required) throw libraryError('Thiếu thư viện (library).');
    return DEFAULT_LIBRARY;
  }
  if (!CODES.has(code)) throw libraryError(`Thư viện "${String(value).trim()}" không tồn tại.`);
  return code;
}

// Chuẩn hóa danh sách thư viện được phân quyền cho một tài khoản quản lý.
function normalizeLibraryList(value) {
  if (!Array.isArray(value)) throw libraryError('Danh sách thư viện phải là một mảng.');
  const result = [];
  value.forEach((item) => {
    const code = resolveLibrary(item, { required: true });
    if (!result.includes(code)) result.push(code);
  });
  return LIBRARIES.map((library) => library.code).filter((code) => result.includes(code));
}

// Đọc quyền đã lưu trong database; bỏ qua mã lạ thay vì làm hỏng phiên đăng nhập.
function sanitizeStoredLibraries(value) {
  if (!Array.isArray(value)) return [];
  const set = new Set(value.map((item) => String(item || '').trim().toUpperCase()));
  return LIBRARIES.map((library) => library.code).filter((code) => set.has(code));
}

function allLibraryCodes() {
  return LIBRARIES.map((library) => library.code);
}

function libraryName(code) {
  return LIBRARIES.find((library) => library.code === code)?.name || code;
}

module.exports = {
  LIBRARIES,
  DEFAULT_LIBRARY,
  isLibraryCode,
  resolveLibrary,
  normalizeLibraryList,
  sanitizeStoredLibraries,
  allLibraryCodes,
  libraryName
};
