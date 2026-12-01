let rows = [];
let currentPage = 1;
let total = 0;
let totalPages = 1;
let managerRows = [];
let pendingImportItems = null;
let pendingImportFileName = '';
// Khi import Thêm mới lỗi giữa chừng, phần còn lại chỉ được tiếp tục vào đúng thư viện ban đầu.
let pendingImportLibrary = '';
let manualBookMode = 'add';
const pageSize = 100;
const LIBRARY_STORAGE_KEY = 'tuvansach.admin.library';
const ALLOWED_LIBRARIES = Array.isArray(window.ALLOWED_LIBRARIES) ? window.ALLOWED_LIBRARIES : [];
// Thư viện đang quản lý. rowsLibrary là thư viện của danh sách đang hiển thị:
// nút Sửa / Xóa trên từng dòng luôn dùng giá trị này, không phụ thuộc dropdown.
let activeLibrary = '';
let rowsLibrary = '';
let booksRequestId = 0;
const EXPECTED_BOOK_HEADERS = ['No', 'Title', 'Author', 'Year', 'Publisher', 'Types', 'Shelf', 'Position'];
const OPTIONAL_BOOK_HEADERS = ['Description'];

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c]));


let supabaseStatusTimer = null;

function showSupabaseStatus(message, tone = 'success', duration = 4500) {
  const box = $('supabaseKeyStatus');
  if (!box) return;

  if (supabaseStatusTimer) clearTimeout(supabaseStatusTimer);

  const toneClass = tone === 'success'
    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
    : tone === 'error'
      ? 'bg-red-50 border-red-200 text-red-800'
      : 'bg-amber-50 border-amber-200 text-amber-800';

  box.className = `fixed top-20 right-4 z-50 max-w-xl rounded-xl px-4 py-3 text-sm border shadow-lg ${toneClass}`;
  box.textContent = message;
  box.classList.remove('hidden');

  if (duration > 0) {
    supabaseStatusTimer = setTimeout(() => {
      box.classList.add('hidden');
      box.textContent = '';
    }, duration);
  }
}

async function loadSupabaseStatus() {
  try {
    const res = await fetch('/admin/api/supabase-status', { cache: 'no-store' });
    const data = await res.json();

    if (data.public?.ok && data.admin?.ok) {
      showSupabaseStatus(
        `Supabase kết nối tốt · project ${data.projectRef || ''} · Publishable ✅ · Secret ✅`,
        'success',
        4500
      );
      return;
    }

    const parts = [];
    parts.push(`Publishable ${data.public?.ok ? '✅' : '❌'}`);
    parts.push(`Secret ${data.admin?.ok ? '✅' : '❌'}`);
    const detail = data.public?.ok ? data.admin?.error : data.public?.error;
    showSupabaseStatus(
      `Supabase chưa sẵn sàng · project ${data.projectRef || 'không rõ'} · ${parts.join(' · ')}${detail ? ` · ${detail}` : ''}`,
      'error',
      8000
    );
  } catch (error) {
    showSupabaseStatus(
      `Không thể kiểm tra kết nối Supabase · ${error.message}`,
      'warning',
      8000
    );
  }
}

function readStoredLibrary() {
  try { return localStorage.getItem(LIBRARY_STORAGE_KEY) || ''; } catch (_) { return ''; }
}

function storeLibrary(code) {
  try { localStorage.setItem(LIBRARY_STORAGE_KEY, code); } catch (_) { /* bỏ qua */ }
}

function libraryLabel(code = activeLibrary) {
  const option = Array.from($('adminLibrary')?.options || []).find(item => item.value === code);
  return option ? option.textContent.trim() : code;
}

function updateLibraryDisplay() {
  document.querySelectorAll('.adminLibraryName').forEach(el => { el.textContent = libraryLabel(); });
  const link = $('studentPageLink');
  if (link && activeLibrary) link.href = `/?library=${encodeURIComponent(activeLibrary)}`;

  // Đổi màu cả trang theo tòa đang chọn để thủ thư quản lý nhiều tòa không thao tác nhầm.
  const option = $('adminLibrary')?.selectedOptions?.[0];
  if (option) {
    document.documentElement.style.setProperty('--lib-color', option.dataset.color || '#475569');
    document.documentElement.style.setProperty('--lib-tint', option.dataset.tint || '#f8fafc');
  }
  if ($('adminLibraryBadge')) $('adminLibraryBadge').textContent = activeLibrary;
  if ($('exportCsvLink') && activeLibrary) $('exportCsvLink').href = `/admin/api/export.csv?library=${encodeURIComponent(activeLibrary)}`;
  document.title = activeLibrary ? `${activeLibrary} · Quản trị thư viện` : 'Quản trị thư viện';
}

function hideImportCheck() {
  const box = $('importCheckInfo');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

function showImportCheck(html, tone) {
  const box = $('importCheckInfo');
  if (!box) return;
  box.className = `text-sm rounded-lg p-3 mb-2 border ${tone === 'warning'
    ? 'bg-red-50 border-red-300 text-red-800'
    : 'bg-slate-50 border-slate-200 text-slate-700'}`;
  box.innerHTML = html;
}

// Sửa / cập nhật: hỏi server xem (No, tên sách) trong file khớp với tòa nào.
async function checkImportLibrary(library, items) {
  const rows = items.map(item => ({ No: item?.No ?? item?.no, Title: item?.Title ?? item?.title }));
  const { res, data } = await adminFetchJson('/admin/api/import/check', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ library, rows })
  });
  if (!res.ok || !data.success) throw new Error(data.error || 'Không kiểm tra được file.');
  return data;
}

// Tài khoản quản lý từ 2 tòa trở lên phải gõ đúng mã tòa, không chỉ bấm OK.
function confirmByTypingLibrary(library, reason) {
  if (ALLOWED_LIBRARIES.length < 2 && !reason) return true;
  const typed = prompt(`${reason ? reason + '\n\n' : ''}Để chắc chắn không ghi nhầm tòa, hãy gõ mã thư viện đích: ${library}`);
  if (typed === null) return false;
  if (typed.trim().toUpperCase() !== library) {
    alert(`Mã vừa gõ "${typed.trim()}" không khớp với ${library}. Chưa có dữ liệu nào được ghi.`);
    return false;
  }
  return true;
}

function initLibrary() {
  const stored = readStoredLibrary();
  activeLibrary = ALLOWED_LIBRARIES.includes(stored) ? stored : (ALLOWED_LIBRARIES[0] || '');
  if ($('adminLibrary')) {
    $('adminLibrary').value = activeLibrary;
    $('adminLibrary').onchange = () => {
      activeLibrary = $('adminLibrary').value;
      storeLibrary(activeLibrary);
      updateLibraryDisplay();
      hideImportCheck();
      $('adminSearch').value = '';
      loadBooks(1);
    };
  }
  updateLibraryDisplay();
}

document.addEventListener('DOMContentLoaded', () => {
  loadSupabaseStatus();
  initLibrary();
  $('adminSearchBtn').onclick = () => loadBooks(1);
  $('adminSearch').addEventListener('keydown', e => { if (e.key === 'Enter') loadBooks(1); });
  $('adminGotoBtn').onclick = goToTypedPage;
  $('adminGotoPage').addEventListener('keydown', e => { if (e.key === 'Enter') goToTypedPage(); });
  $('addBookBtn').onclick = () => openForm();
  $('manualAddMode').onclick = () => setManualBookMode('add');
  $('manualUpdateMode').onclick = () => setManualBookMode('update');
  $('closeDialog').onclick = closeForm;
  $('cancelDialog').onclick = closeForm;
  $('bookForm').onsubmit = saveBook;
  $('importFile').onchange = prepareImportFile;
  $('importAddBtn').onclick = () => runImport('add');
  $('importUpdateBtn').onclick = () => runImport('update');

  if (window.CAN_MANAGE_USERS) {
    $('addManagerBtn').onclick = () => openManagerForm();
    $('closeManagerDialog').onclick = closeManagerForm;
    $('cancelManagerDialog').onclick = closeManagerForm;
    $('managerForm').onsubmit = saveManager;
    loadManagers();
  }

  loadBooks(1);
});

async function loadBooks(page = 1) {
  if (!activeLibrary) {
    showBooksError('Tài khoản chưa được phân quyền thư viện nào.');
    return;
  }
  const requestId = ++booksRequestId;
  const library = activeLibrary;
  const requestedPage = Math.max(1, Math.trunc(Number(page) || 1));
  const requestedOffset = (requestedPage - 1) * pageSize;
  const params = new URLSearchParams({
    library,
    mode: 'search',
    offset: String(requestedOffset),
    limit: String(pageSize),
    searchMode: $('adminSearchMode').value
  });
  const q = $('adminSearch').value.trim();
  if (q) params.set('q', q);

  const res = await fetch('/admin/api/books?' + params.toString(), { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (requestId !== booksRequestId) return; // đã có yêu cầu mới hơn (vd vừa đổi thư viện)
  if (res.status === 401) return handleSessionExpired();
  if (!res.ok || !data.success) {
    showBooksError(data.error || 'Không tải được dữ liệu');
    return;
  }
  hideBooksError();

  total = Number(data.total || 0);
  totalPages = Math.max(1, Math.ceil(total / pageSize));

  // Nếu vừa xóa bản ghi cuối cùng của trang cuối, tự lùi về trang hợp lệ gần nhất.
  if (requestedPage > totalPages && total > 0) {
    return loadBooks(totalPages);
  }

  currentPage = total === 0 ? 1 : requestedPage;
  rows = data.data || [];
  rowsLibrary = library;
  renderTable();
}

function handleSessionExpired() {
  alert('Phiên đăng nhập đã hết hạn hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.');
  window.location.href = '/admin';
}

function showBooksError(message) {
  const box = $('adminBooksError');
  if (box) {
    box.textContent = message;
    box.classList.remove('hidden');
  }
  rows = [];
  rowsLibrary = '';
  total = 0;
  totalPages = 1;
  currentPage = 1;
  renderTable();
  $('adminPageInfo').textContent = 'Không có dữ liệu.';
}

function hideBooksError() {
  const box = $('adminBooksError');
  if (box) box.classList.add('hidden');
}

// Gọi API ghi dữ liệu; tự xử lý phiên hết hạn.
async function adminFetchJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (res.status === 401) {
    handleSessionExpired();
    throw new Error('Phiên đăng nhập không còn hiệu lực.');
  }
  return { res, data };
}

function getPaginationItems(current, pages) {
  if (pages <= 9) return Array.from({ length: pages }, (_, i) => i + 1);

  // Ở đầu danh sách luôn hiện 1–6 để có thể nhảy trực tiếp 1 → 4, 5, 6.
  if (current <= 5) return [1, 2, 3, 4, 5, 6, 'ellipsis', pages];

  // Ở cuối danh sách ưu tiên các trang cuối.
  if (current >= pages - 4) {
    return [1, 'ellipsis', pages - 5, pages - 4, pages - 3, pages - 2, pages - 1, pages];
  }

  return [1, 'ellipsis', current - 2, current - 1, current, current + 1, current + 2, 'ellipsis', pages];
}

function pageButton(label, page, options = {}) {
  const { active = false, disabled = false, title = '' } = options;
  const classes = active
    ? 'bg-blue-600 text-white border-blue-600'
    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100';
  return `<button type="button" ${disabled ? 'disabled' : ''} ${title ? `title="${esc(title)}"` : ''}
    class="min-w-9 h-9 px-2 rounded-lg border text-sm font-semibold ${classes} ${disabled ? 'opacity-40 cursor-not-allowed' : ''}"
    onclick="changeAdminPage(${Number(page)})">${esc(label)}</button>`;
}

function renderPagination() {
  const container = $('adminPagination');
  if (!container) return;

  if (total === 0) {
    container.innerHTML = '';
    $('adminGotoPage').value = '';
    $('adminGotoPage').max = '1';
    return;
  }

  const items = getPaginationItems(currentPage, totalPages);
  const html = [
    pageButton('‹', currentPage - 1, { disabled: currentPage <= 1, title: 'Trang trước' })
  ];

  for (const item of items) {
    if (item === 'ellipsis') {
      html.push('<span class="px-1 text-slate-400 select-none">…</span>');
    } else {
      html.push(pageButton(String(item), item, { active: item === currentPage, title: `Trang ${item}` }));
    }
  }

  html.push(pageButton('›', currentPage + 1, { disabled: currentPage >= totalPages, title: 'Trang sau' }));
  container.innerHTML = html.join('');
  $('adminGotoPage').max = String(totalPages);
  $('adminGotoPage').value = String(currentPage);
}

window.changeAdminPage = (page) => {
  const target = Math.max(1, Math.min(totalPages, Math.trunc(Number(page) || 1)));
  if (target === currentPage) return;
  loadBooks(target);
};

function goToTypedPage() {
  const raw = Number($('adminGotoPage').value);
  if (!Number.isFinite(raw)) return;
  const target = Math.trunc(raw);
  if (target < 1 || target > totalPages) {
    alert(`Vui lòng nhập số trang từ 1 đến ${totalPages}.`);
    $('adminGotoPage').value = String(currentPage);
    return;
  }
  loadBooks(target);
}

function renderTable() {
  const startNo = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endNo = total === 0 ? 0 : Math.min((currentPage - 1) * pageSize + rows.length, total);
  $('adminCount').textContent = `${total.toLocaleString('vi-VN')} cuốn sách`;
  $('adminPageInfo').textContent = total === 0
    ? 'Không có sách phù hợp.'
    : `Hiển thị ${startNo.toLocaleString('vi-VN')}–${endNo.toLocaleString('vi-VN')} / ${total.toLocaleString('vi-VN')} · Trang ${currentPage}/${totalPages}`;

  $('adminTable').innerHTML = rows.length ? rows.map(book => `
    <tr class="border-t">
      <td class="p-3">${esc(book.No)}</td><td class="p-3 min-w-64">${esc(book.Title)}</td><td class="p-3">${esc(book.Author)}</td>
      <td class="p-3">${esc(book.Types)}</td><td class="p-3">${esc(book.Shelf)}</td><td class="p-3">${esc(book.Position)}</td>
      <td class="p-3 whitespace-nowrap"><button class="text-blue-600 font-semibold mr-3" onclick="editBookByNo(${Number(book.No)})">Sửa</button><button class="text-red-600 font-semibold" onclick="deleteBook(${Number(book.No)})">Xóa</button></td>
    </tr>`).join('') : '<tr><td colspan="7" class="p-8 text-center text-slate-500">Không có sách phù hợp.</td></tr>';

  renderPagination();
}

function setManualBookMode(mode) {
  manualBookMode = mode === 'update' ? 'update' : 'add';
  const addBtn = $('manualAddMode');
  const updateBtn = $('manualUpdateMode');
  const hint = $('manualModeHint');
  const noInput = $('fNo');

  if (manualBookMode === 'add') {
    addBtn.className = 'text-left border-2 border-emerald-300 bg-emerald-50 rounded-xl p-3 transition';
    updateBtn.className = 'text-left border-2 border-slate-200 bg-white hover:border-amber-300 rounded-xl p-3 transition';
    hint.className = 'text-xs rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 mb-3';
    hint.textContent = 'Chế độ Thêm mới: No trong form chỉ để tham khảo; hệ thống sẽ tự cấp No tiếp theo để không ghi đè sách cũ.';
    noInput.required = false;
    $('saveBookBtn').textContent = 'Thêm mới';
    $('saveBookBtn').className = 'px-4 py-2 bg-emerald-600 text-white rounded-lg font-semibold';
  } else {
    addBtn.className = 'text-left border-2 border-slate-200 bg-white hover:border-emerald-300 rounded-xl p-3 transition';
    updateBtn.className = 'text-left border-2 border-amber-300 bg-amber-50 rounded-xl p-3 transition';
    hint.className = 'text-xs rounded-lg bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2 mb-3';
    hint.textContent = 'Chế độ Sửa / cập nhật: No là khóa đối chiếu. No đã có sẽ được sửa; No chưa có sẽ được thêm mới.';
    noInput.required = true;
    $('saveBookBtn').textContent = 'Sửa / cập nhật';
    $('saveBookBtn').className = 'px-4 py-2 bg-amber-500 text-white rounded-lg font-semibold';
  }
}

function openForm(book, bookLibrary) {
  const editingExisting = Boolean(book);
  if (!activeLibrary) return alert('Tài khoản chưa được phân quyền thư viện nào.');
  // Ghi nhớ thư viện của form ngay lúc mở, để đổi dropdown giữa chừng không ghi nhầm sang tòa khác.
  $('bookForm').dataset.library = editingExisting ? (bookLibrary || rowsLibrary) : activeLibrary;
  const formLibrary = libraryLabel($('bookForm').dataset.library);
  $('formTitle').textContent = `${editingExisting ? 'Sửa sách' : 'Thêm / sửa sách thủ công'} · ${formLibrary}`;
  $('originalNo').value = book?.No ?? '';
  $('fNo').value = book?.No ?? '';
  $('fTitle').value = book?.Title ?? '';
  $('fAuthor').value = book?.Author ?? '';
  $('fYear').value = book?.Year ?? '';
  $('fPublisher').value = book?.Publisher ?? '';
  $('fTypes').value = book?.Types ?? '';
  $('fShelf').value = book?.Shelf ?? '';
  $('fPosition').value = book?.Position ?? '';
  $('fDescription').value = book?.Description ?? '';
  $('formError').textContent = '';

  if (editingExisting) {
    manualBookMode = 'update';
    $('manualModePanel').classList.add('hidden');
    $('manualModeHint').className = 'text-xs rounded-lg bg-blue-50 border border-blue-200 text-blue-800 px-3 py-2 mb-3';
    $('manualModeHint').textContent = `Đang sửa sách No ${book.No} của ${formLibrary}. Thao tác này chỉ cập nhật cuốn sách đang chọn.`;
    $('fNo').required = true;
    $('fNo').readOnly = true;
    $('fNo').classList.add('bg-slate-100');
    $('saveBookBtn').textContent = 'Lưu thay đổi';
    $('saveBookBtn').className = 'px-4 py-2 bg-blue-600 text-white rounded-lg font-semibold';
  } else {
    $('fNo').readOnly = false;
    $('fNo').classList.remove('bg-slate-100');
    $('manualModePanel').classList.remove('hidden');
    setManualBookMode('add');
  }

  $('bookDialog').classList.remove('hidden');
  $('bookDialog').classList.add('flex');
}
function closeForm(){ $('bookDialog').classList.add('hidden'); $('bookDialog').classList.remove('flex'); }

// Danh sách không chứa mô tả (cho nhẹ): luôn đọc đầy đủ cuốn sách từ server trước khi mở form sửa,
// nếu không ô Mô tả sẽ trống và bấm Lưu sẽ xóa mất mô tả đang có.
async function openBookForEdit(library, no) {
  const { res, data } = await adminFetchJson(`/admin/api/books/${encodeURIComponent(library)}/${Number(no)}`, { cache: 'no-store' });
  if (!res.ok || !data.success) return alert(data.error || 'Không đọc được thông tin sách.');
  openForm(data.data, library);
}

// Không nhúng dữ liệu sách vào HTML (tránh XSS): chỉ truyền No rồi đọc lại từ server.
window.editBookByNo = (no) => {
  if (rowsLibrary) openBookForEdit(rowsLibrary, no);
};

function formBook(){
  return {
    No:Number($('fNo').value),
    Title:$('fTitle').value,
    Author:$('fAuthor').value,
    Year:Number($('fYear').value),
    Publisher:$('fPublisher').value,
    Types:$('fTypes').value,
    Shelf:$('fShelf').value,
    Position:Number($('fPosition').value),
    Description:$('fDescription').value
  };
}

async function saveBook(e) {
  e.preventDefault();
  $('formError').textContent = '';
  const original = $('originalNo').value;
  const book = formBook();
  const library = $('bookForm').dataset.library;
  const label = libraryLabel(library);

  // Nút Sửa ở từng dòng luôn sửa đúng bản ghi đã chọn như trước.
  if (original) {
    const { res, data } = await adminFetchJson(`/admin/api/books/${encodeURIComponent(library)}/${encodeURIComponent(original)}`, {
      method: 'PUT',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(book)
    });
    if (!res.ok || !data.success) { $('formError').textContent = data.error || 'Không lưu được'; return; }
    closeForm();
    await loadBooks(currentPage);
    return;
  }

  if (manualBookMode === 'update') {
    const no = Number(book.No);
    // Ô để trống sẽ giữ nguyên dữ liệu cũ của sách này.
    if (!Number.isInteger(no) || no <= 0) {
      $('formError').textContent = 'Chế độ Sửa / cập nhật yêu cầu No là số nguyên lớn hơn 0.';
      return;
    }
    if (!confirm(`[${label}] Sửa / cập nhật theo No ${no}?\n\n- Nếu No ${no} đã tồn tại trong ${label}: dữ liệu cũ sẽ được thay bằng thông tin trong form.\n- Nếu No ${no} chưa tồn tại: hệ thống sẽ thêm mới vào ${label}.`)) return;
  } else {
    if (!confirm(`Thêm mới cuốn sách này vào ${label}?\n\nHệ thống sẽ tự cấp No tiếp theo của ${label} và không ghi đè bất kỳ sách cũ nào.`)) return;
  }

  const { res, data } = await adminFetchJson('/admin/api/books/manual', {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ library, mode: manualBookMode, book })
  });
  if (!res.ok || !data.success) {
    $('formError').textContent = data.error || 'Không lưu được';
    return;
  }

  closeForm();
  if (manualBookMode === 'add') {
    alert(`Đã thêm mới sách vào ${label} với No ${data.assignedNo}.`);
    await showLastPageOfAllBooks();
  } else {
    alert(data.action === 'updated'
      ? `Đã cập nhật sách No ${data.assignedNo} của ${label}.`
      : `No ${data.assignedNo} chưa tồn tại trong ${label} nên hệ thống đã thêm mới.`);
    await loadBooks(currentPage);
  }
}

// Sách thêm mới nằm ở cuối danh sách No tăng dần: bỏ từ khóa tìm kiếm rồi nhảy tới trang cuối.
async function showLastPageOfAllBooks() {
  $('adminSearch').value = '';
  await loadBooks(1);
  if (totalPages > 1) await loadBooks(totalPages);
}

window.deleteBook = async (no) => {
  const library = rowsLibrary;
  if (!library) return;
  if (!confirm(`Xóa sách No ${no} của ${libraryLabel(library)}?`)) return;
  const { res, data } = await adminFetchJson(`/admin/api/books/${encodeURIComponent(library)}/${Number(no)}`, { method: 'DELETE' });
  if (!res.ok || !data.success) return alert(data.error || 'Không xóa được');
  await loadBooks(currentPage);
};

function parseCsv(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const records=[]; let row=[]; let field=''; let quoted=false;
  for(let i=0;i<cleanText.length;i++){
    const c=cleanText[i];
    if(quoted){
      if(c==='"' && cleanText[i+1]==='"'){field+='"';i++;}
      else if(c==='"'){quoted=false;}
      else field+=c;
    } else {
      if(c==='"') quoted=true;
      else if(c===','){row.push(field);field='';}
      else if(c==='\n'){row.push(field.replace(/\r$/,''));records.push(row);row=[];field='';}
      else field+=c;
    }
  }
  if (quoted) throw new Error('CSV có dấu ngoặc kép chưa đóng.');
  if(field.length || row.length){row.push(field);records.push(row);}
  const header=(records.shift()||[]).map(x=>x.trim());
  const dataRows = records.filter(r=>r.some(v=>String(v).trim()!==''));
  return {
    header,
    rows: dataRows.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]??''])))
  };
}

function validateCsvHeaders(header) {
  const missing = EXPECTED_BOOK_HEADERS.filter(h => !header.includes(h));
  const allowed = [...EXPECTED_BOOK_HEADERS, ...OPTIONAL_BOOK_HEADERS];
  const extra = header.filter(h => !allowed.includes(h));
  if (missing.length || extra.length || new Set(header).size !== header.length) {
    const parts = [];
    if (missing.length) parts.push(`thiếu cột: ${missing.join(', ')}`);
    if (extra.length) parts.push(`thừa/sai tên cột: ${extra.join(', ')}`);
    throw new Error(`Cấu trúc CSV không đúng (${parts.join('; ')}). Hãy tải file CSV mẫu và giữ nguyên 8 tên cột (được thêm cột Description).`);
  }
}

function validateImportRowsForUpdate(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Không tìm thấy dữ liệu hợp lệ.');
  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const no = Number(items[i]?.No ?? items[i]?.no);
    if (!Number.isInteger(no) || no <= 0) throw new Error(`Dòng dữ liệu ${i + 1}: No không hợp lệ để Sửa / cập nhật.`);
    if (seen.has(no)) throw new Error(`File có No bị trùng: ${no}. Chế độ Sửa / cập nhật yêu cầu mỗi No chỉ xuất hiện một lần.`);
    seen.add(no);
  }
}

function validateImportRowsForAdd(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Không tìm thấy dữ liệu hợp lệ.');
  // Ở chế độ Thêm mới, No trong file chỉ để tham khảo và sẽ bị bỏ qua.
  // Vì vậy không chặn No trùng, No trống hoặc No đã tồn tại trong database.
}

async function prepareImportFile(e) {
  const file = e.target.files?.[0];
  const status = $('importStatus');
  pendingImportItems = null;
  pendingImportFileName = '';
  pendingImportLibrary = '';
  hideImportCheck();
  $('importModePanel').classList.add('hidden');
  $('importFileInfo').classList.add('hidden');
  if (!file) return;

  status.textContent = 'Đang đọc và kiểm tra cấu trúc file...';
  try {
    const text = await file.text();
    let items;
    if (file.name.toLowerCase().endsWith('.json')) {
      const obj = JSON.parse(text);
      items = Array.isArray(obj) ? obj : obj.data;
      if (!Array.isArray(items)) throw new Error('JSON phải là một mảng sách hoặc có thuộc tính data là mảng sách.');
    } else {
      const parsed = parseCsv(text);
      validateCsvHeaders(parsed.header);
      items = parsed.rows;
    }
    if (!items.length) throw new Error('File không có bản ghi nào.');

    pendingImportItems = items;
    pendingImportFileName = file.name;
    $('importFileInfo').innerHTML = `<b>${esc(file.name)}</b> · ${items.length} bản ghi. Hãy chọn một chế độ import bên dưới.`;
    $('importFileInfo').classList.remove('hidden');
    $('importModePanel').classList.remove('hidden');
    status.textContent = 'File hợp lệ. Chưa có dữ liệu nào được ghi vào Supabase.';
  } catch (err) {
    status.textContent = 'Lỗi: ' + err.message;
    e.target.value = '';
  }
}

async function runImport(mode) {
  const items = pendingImportItems;
  const status = $('importStatus');
  let done = 0;
  if (!Array.isArray(items) || !items.length) {
    status.textContent = 'Hãy chọn file CSV hoặc JSON trước.';
    return;
  }

  // Chốt thư viện ngay khi bấm: mọi batch của lần import này đều ghi vào cùng một thư viện.
  const library = activeLibrary;
  const label = libraryLabel(library);
  if (!library) {
    status.textContent = 'Tài khoản chưa được phân quyền thư viện nào.';
    return;
  }
  if (pendingImportLibrary && pendingImportLibrary !== library) {
    status.textContent = `Phần còn lại của file này thuộc ${libraryLabel(pendingImportLibrary)}. Hãy chọn lại ${libraryLabel(pendingImportLibrary)} ở góc trên để tiếp tục, hoặc chọn lại file.`;
    return;
  }

  try {
    if (mode === 'update') validateImportRowsForUpdate(items);
    else validateImportRowsForAdd(items);

    const isAdd = mode === 'add';
    const message = isAdd
      ? `THÊM MỚI ${items.length} bản ghi từ file "${pendingImportFileName}" vào ${label.toUpperCase()}?

- Không bản ghi cũ nào bị sửa.
- No trong file sẽ bị bỏ qua.
- Hệ thống tự đánh No mới liên tiếp từ số lớn nhất hiện có của ${label} + 1.`
      : `SỬA / CẬP NHẬT ${items.length} bản ghi từ file "${pendingImportFileName}" trong ${label.toUpperCase()}?

- No đã tồn tại trong ${label} sẽ bị cập nhật bằng dữ liệu trong file (ô để trống giữ nguyên dữ liệu cũ).
- No chưa tồn tại sẽ được thêm mới vào ${label}.

Hãy chắc chắn đây đúng là thao tác bạn muốn.`;
    // Sửa / cập nhật ghi đè dữ liệu cũ theo No: kiểm tra file có thật sự thuộc tòa đang chọn không.
    let mismatchWarning = '';
    if (!isAdd) {
      status.textContent = `Đang đối chiếu file với dữ liệu hiện có của ${label}...`;
      const check = await checkImportLibrary(library, items);
      const target = check.results[library] || { existing: 0, titleMatches: 0 };
      const lines = Object.entries(check.results).map(([code, r]) =>
        `<li><b>${esc(code)}</b>: ${r.existing} No đã tồn tại, trong đó ${r.titleMatches} trùng cả tên sách</li>`).join('');
      if (check.suggestedLibrary) {
        const other = check.results[check.suggestedLibrary];
        mismatchWarning = `⚠ CẢNH BÁO: file này giống ${check.suggestedLibrary} hơn!\n${check.suggestedLibrary}: ${other.titleMatches} cuốn trùng No + tên sách; ${library}: chỉ ${target.titleMatches} cuốn.\nNếu tiếp tục, ${target.existing} sách của ${library} sẽ bị ghi đè bằng dữ liệu có thể là của tòa khác.`;
        showImportCheck(`<b>⚠ File có vẻ thuộc ${esc(check.suggestedLibrary)}, không phải ${esc(library)}.</b> Hãy kiểm tra lại dropdown thư viện.<ul class="list-disc ml-5 mt-1">${lines}</ul>`, 'warning');
      } else {
        showImportCheck(`Đối chiếu với dữ liệu hiện có:<ul class="list-disc ml-5 mt-1">${lines}</ul>`, 'info');
      }
      status.textContent = '';
    }

    if (!confirm(mismatchWarning ? `${mismatchWarning}\n\n${message}` : message)) {
      status.textContent = 'Đã hủy. Chưa có dữ liệu nào được thay đổi.';
      return;
    }
    if (!confirmByTypingLibrary(library, mismatchWarning ? `Bạn vẫn muốn ghi vào ${library} dù file có vẻ thuộc tòa khác?` : '')) {
      status.textContent = 'Đã hủy. Chưa có dữ liệu nào được thay đổi.';
      return;
    }

    $('importAddBtn').disabled = true;
    $('importUpdateBtn').disabled = true;
    let firstAssigned = null;
    let lastAssigned = null;
    let updatedCount = 0;
    let insertedCount = 0;

    for (let i = 0; i < items.length; i += 500) {
      const batch = items.slice(i, i + 500);
      status.textContent = `${isAdd ? 'Đang thêm mới' : 'Đang sửa / cập nhật'} ${done}/${items.length}...`;
      const { res, data } = await adminFetchJson('/admin/api/import', {
        method: 'POST',
        headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ library, rows: batch, mode })
      });
      if (!res.ok || !data.success) throw new Error(data.error || `Lỗi batch ${Math.floor(i / 500) + 1}`);
      if (isAdd) {
        if (firstAssigned === null) firstAssigned = data.assignedFrom;
        lastAssigned = data.assignedTo;
      } else {
        updatedCount += Number(data.updated || 0);
        insertedCount += Number(data.inserted || 0);
      }
      done += batch.length;
    }

    status.textContent = isAdd
      ? `Hoàn tất (${label}): đã thêm mới ${done} bản ghi. No mới: ${firstAssigned} → ${lastAssigned}. Không ghi đè sách cũ.`
      : `Hoàn tất (${label}): đã xử lý ${done} bản ghi (cập nhật ${updatedCount}, thêm mới ${insertedCount}). Ô để trống trong file được giữ nguyên dữ liệu cũ.`;
    pendingImportItems = null;
    pendingImportFileName = '';
    pendingImportLibrary = '';
    $('importFile').value = '';
    $('importModePanel').classList.add('hidden');
    $('importFileInfo').classList.add('hidden');
    if (library === activeLibrary) {
      if (isAdd) await showLastPageOfAllBooks();
      else await loadBooks(currentPage);
    }
  } catch (err) {
    // Đặc biệt với Thêm mới: nếu các batch trước đã thành công, chỉ giữ lại phần chưa xử lý.
    // Nhờ đó người quản lý bấm lại sẽ không thêm trùng các batch đã hoàn tất.
    if (mode === 'add' && done > 0 && done < items.length) {
      pendingImportItems = items.slice(done);
      pendingImportLibrary = library;
      $('importFileInfo').innerHTML = `<b>${esc(pendingImportFileName)}</b> · ${esc(label)} · đã thêm ${done} bản ghi, còn ${pendingImportItems.length} bản ghi chưa xử lý. Bấm <b>Thêm mới</b> để tiếp tục phần còn lại.`;
      status.textContent = `Lỗi sau khi đã thêm ${done}/${items.length} bản ghi: ${err.message}. Các bản ghi đã thêm được giữ nguyên; hệ thống sẽ chỉ tiếp tục phần còn lại khi bấm lại.`;
    } else {
      status.textContent = 'Lỗi: ' + err.message;
    }
  } finally {
    $('importAddBtn').disabled = false;
    $('importUpdateBtn').disabled = false;
  }
}

async function loadManagers() {
  if (!window.CAN_MANAGE_USERS) return;
  const status = $('managerStatus');
  status.textContent = 'Đang tải tài khoản quản lý...';
  try {
    const { res, data } = await adminFetchJson('/admin/api/managers', { cache: 'no-store' });
    if (!res.ok || !data.success) {
      if (data.setupRequired) $('managerSetupNotice').classList.remove('hidden');
      throw new Error(data.error || 'Không tải được tài khoản quản lý.');
    }
    $('managerSetupNotice').classList.add('hidden');
    managerRows = data.data || [];
    status.textContent = `${managerRows.length} tài khoản quản lý`;
    renderManagers();
  } catch (error) {
    managerRows = [];
    renderManagers();
    status.textContent = error.message;
  }
}

function renderManagers() {
  if (!$('managerTable')) return;
  $('managerTable').innerHTML = managerRows.length ? managerRows.map(user => `
    <tr class="border-t">
      <td class="p-3 font-semibold">${esc(user.username)}</td>
      <td class="p-3">${esc(user.display_name)}</td>
      <td class="p-3">${(user.libraries || []).length ? (user.libraries || []).map(code => `<span class="inline-block px-2 py-0.5 mr-1 rounded bg-blue-50 text-blue-700 text-xs font-semibold">${esc(code)}</span>`).join('') : '<span class="text-amber-700 text-xs">Chưa giao</span>'}</td>
      <td class="p-3"><span class="px-2 py-1 rounded-full text-xs font-semibold ${user.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}">${user.active ? 'Đang hoạt động' : 'Đã khóa'}</span></td>
      <td class="p-3 whitespace-nowrap">
        <button class="text-indigo-600 font-semibold mr-3" onclick="editManagerById(${Number(user.id)})">Sửa</button>
        <button class="text-red-600 font-semibold" onclick="deleteManagerById(${Number(user.id)})">Xóa</button>
      </td>
    </tr>`).join('') : '<tr><td colspan="5" class="p-4 text-center text-slate-500">Chưa có tài khoản quản lý.</td></tr>';
}

function openManagerForm(user) {
  $('managerFormTitle').textContent = user ? 'Sửa tài khoản quản lý' : 'Thêm tài khoản quản lý';
  $('managerId').value = user?.id ?? '';
  $('managerUsername').value = user?.username ?? '';
  $('managerDisplayName').value = user?.display_name ?? '';
  $('managerPassword').value = '';
  $('managerPassword').required = !user;
  $('managerActive').checked = user ? Boolean(user.active) : true;
  const assigned = user ? (user.libraries || []) : [];
  document.querySelectorAll('input[name="managerLibraries"]').forEach(box => { box.checked = assigned.includes(box.value); });
  $('managerFormError').textContent = '';
  $('managerDialog').classList.remove('hidden');
  $('managerDialog').classList.add('flex');
}

function closeManagerForm() {
  $('managerDialog').classList.add('hidden');
  $('managerDialog').classList.remove('flex');
}

window.editManagerById = (id) => {
  const user = managerRows.find(item => Number(item.id) === Number(id));
  if (user) openManagerForm(user);
};

async function saveManager(e) {
  e.preventDefault();
  const id = $('managerId').value;
  const payload = {
    username: $('managerUsername').value,
    display_name: $('managerDisplayName').value,
    active: $('managerActive').checked,
    libraries: Array.from(document.querySelectorAll('input[name="managerLibraries"]:checked')).map(box => box.value)
  };
  if (!payload.libraries.length) {
    $('managerFormError').textContent = 'Hãy chọn ít nhất một thư viện cho tài khoản quản lý.';
    return;
  }
  const password = $('managerPassword').value;
  if (password) payload.password = password;
  if (!id && !password) {
    $('managerFormError').textContent = 'Hãy nhập mật khẩu cho tài khoản mới.';
    return;
  }

  if (password && password.length < 8) {
    $('managerFormError').textContent = 'Mật khẩu phải có ít nhất 8 ký tự.';
    return;
  }

  let res, data;
  try {
    ({ res, data } = await adminFetchJson(id ? `/admin/api/managers/${encodeURIComponent(id)}` : '/admin/api/managers', {
      method: id ? 'PUT' : 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify(payload)
    }));
  } catch (error) {
    $('managerFormError').textContent = error.message;
    return;
  }
  if (!res.ok || !data.success) {
    $('managerFormError').textContent = data.error || 'Không lưu được tài khoản quản lý.';
    return;
  }
  closeManagerForm();
  await loadManagers();
}

window.deleteManagerById = async (id) => {
  const user = managerRows.find(item => Number(item.id) === Number(id));
  if (!user) return;
  if (!confirm(`Xóa tài khoản quản lý "${user.username}"?`)) return;
  const { res, data } = await adminFetchJson(`/admin/api/managers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok || !data.success) return alert(data.error || 'Không xóa được tài khoản.');
  await loadManagers();
};

