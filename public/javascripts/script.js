// ==========================================
// 1. CẤU HÌNH & STATE
// ==========================================
const BOOKS_API = '/api/books';
const INITIAL_BOOK_COUNT = 100;
const LOAD_MORE_COUNT = 50;
const LIBRARY_STORAGE_KEY = 'tuvansach.library';

// Thư viện (tòa) đang xem. Mọi yêu cầu dữ liệu đều gửi kèm mã này.
let activeLibrary = '';

let currentBooks = [];
let currentTotal = 0;
let currentMode = 'random';
let currentOffset = 0;
let currentSeed = `${Date.now()}-${Math.random()}`;
let activeSearchKeyword = '';
let activeSearchMode = 'title';
let activeType = '';
let isLoadingMore = false;
// Mỗi lần tải danh sách mới tăng số này; phản hồi của lần tải cũ đến muộn sẽ bị bỏ qua.
let listRequestId = 0;
let aiRequestId = 0;

// ==========================================
// 2. KHỞI TẠO
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    initLibrary();
    setupEvents();
    loadBooksData();
});

// ==========================================
// CHỌN THƯ VIỆN
// Ưu tiên: ?library= trên URL (để dán link / mã QR riêng cho từng tòa)
// -> lựa chọn lần trước (localStorage) -> mặc định của server.
// ==========================================
function libraryCodes() {
    const select = document.getElementById('libraryFilter');
    return select ? Array.from(select.options).map((option) => option.value) : [];
}

function readStoredLibrary() {
    try { return localStorage.getItem(LIBRARY_STORAGE_KEY) || ''; } catch (_) { return ''; }
}

function storeLibrary(code) {
    try { localStorage.setItem(LIBRARY_STORAGE_KEY, code); } catch (_) { /* trình duyệt chặn lưu trữ: bỏ qua */ }
}

function initLibrary() {
    const select = document.getElementById('libraryFilter');
    const codes = libraryCodes();
    const fromUrl = (new URLSearchParams(window.location.search).get('library') || '').toUpperCase();
    const stored = readStoredLibrary();
    const fallback = select?.dataset.default || codes[0] || '';
    // Thứ tự ưu tiên: link có ?library= (vd mã QR dán ở từng tòa) -> thư viện đã chọn lần trước -> mặc định (T35).
    activeLibrary = [fromUrl, stored].find((code) => codes.includes(code)) || fallback;
    // Luôn ghi nhớ thư viện đang xem (kể cả khi vào bằng link / QR), để lần sau mở trang chủ vào đúng tòa đó.
    if (activeLibrary && activeLibrary !== stored) storeLibrary(activeLibrary);
    if (select) select.value = activeLibrary;
    updateLibraryDisplay();
}

function updateLibraryDisplay() {
    const select = document.getElementById('libraryFilter');
    const name = select?.selectedOptions?.[0]?.textContent || activeLibrary;
    const el = document.getElementById('libraryNameDisplay');
    if (el) el.textContent = name;
    document.title = `${name} · Trợ Lý Chọn Sách AI`;
}

function updateLibraryUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('library', activeLibrary);
    window.history.replaceState(null, '', url.toString());
}

async function switchLibrary() {
    const code = document.getElementById('libraryFilter')?.value || '';
    if (!code || code === activeLibrary) return;
    activeLibrary = code;
    storeLibrary(code);
    updateLibraryUrl();
    updateLibraryDisplay();

    // Thể loại và kết quả tìm kiếm của thư viện cũ không còn ý nghĩa: bắt đầu lại từ đầu.
    const input = document.getElementById('manualSearchInput');
    if (input) input.value = '';
    activeSearchKeyword = '';
    activeType = '';
    await loadBooksData();
}

function setupEvents() {
    const libraryFilter = document.getElementById('libraryFilter');
    if (libraryFilter) libraryFilter.addEventListener('change', switchLibrary);

    const input = document.getElementById('manualSearchInput');
    if (input) {
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') manualSearch();
        });
    }

    const searchMode = document.getElementById('searchMode');
    if (searchMode) searchMode.addEventListener('change', updateSearchPlaceholder);

    const typeFilter = document.getElementById('typeFilter');
    if (typeFilter) typeFilter.addEventListener('change', applyTypeFilterImmediately);

    const loadMoreBtn = document.getElementById('loadMoreBtn');
    if (loadMoreBtn) loadMoreBtn.addEventListener('click', loadMoreBooks);

    const modal = document.getElementById('aiModal');
    if (modal) {
        modal.addEventListener('click', function (e) {
            if (e.target === this) closeModal();
        });
    }
}

async function loadBooksData() {
    showInitialLoading(true);
    hideError();
    try {
        const startId = ++listRequestId;
        await loadCategories();
        // Trong lúc chờ thể loại, học sinh đã bấm Tìm kiếm / Chọn ngẫu nhiên: không ghi đè kết quả đó.
        if (startId !== listRequestId) return;
        currentMode = 'random';
        currentSeed = `${Date.now()}-${Math.random()}`;
        currentOffset = 0;
        currentBooks = [];
        currentTotal = 0;
        await fetchCurrentBooks(INITIAL_BOOK_COUNT, false);
    } catch (error) {
        showError(error.message || String(error));
    } finally {
        showInitialLoading(false);
    }
}

async function loadCategories() {
    const library = activeLibrary;
    const response = await fetch(`${BOOKS_API}/categories?library=${encodeURIComponent(library)}`, { cache: 'no-store' });
    const result = await response.json();
    if (library !== activeLibrary) return; // người dùng đã đổi sang thư viện khác
    if (!response.ok || !result.success) throw new Error(result.error || 'Không tải được thể loại');

    const select = document.getElementById('typeFilter');
    if (!select) return;
    select.innerHTML = '<option value="">Tất cả thể loại</option>';
    (result.data || []).forEach((type) => {
        const option = document.createElement('option');
        option.value = type;
        option.textContent = type;
        select.appendChild(option);
    });
}

function buildBooksUrl(limit) {
    const params = new URLSearchParams();
    params.set('library', activeLibrary);
    params.set('mode', currentMode);
    params.set('offset', String(currentOffset));
    params.set('limit', String(limit));

    if (currentMode === 'random') {
        params.set('seed', currentSeed);
    } else {
        if (activeSearchKeyword) params.set('q', activeSearchKeyword);
        params.set('searchMode', activeSearchMode);
        if (activeType) params.set('type', activeType);
    }

    return `${BOOKS_API}?${params.toString()}`;
}

async function fetchCurrentBooks(limit, append) {
    const requestId = append ? listRequestId : ++listRequestId;
    const response = await fetch(buildBooksUrl(limit), { cache: 'no-store' });
    const result = await response.json();
    if (requestId !== listRequestId) return; // đã có yêu cầu mới hơn
    if (!response.ok || !result.success) throw new Error(result.error || 'Không tải được dữ liệu sách');

    const rows = Array.isArray(result.data) ? result.data : [];
    currentBooks = append ? currentBooks.concat(rows) : rows;
    currentOffset = currentBooks.length;
    currentTotal = Number(result.total || currentBooks.length);
    renderGrid(currentBooks);
    updateLoadMoreButton();
}

// ==========================================
// 3. TÌM KIẾM / LỌC / NGẪU NHIÊN
// ==========================================
function updateSearchPlaceholder() {
    const mode = document.getElementById('searchMode')?.value || 'title';
    const input = document.getElementById('manualSearchInput');
    if (!input) return;
    input.placeholder = mode === 'author'
        ? 'Nhập tên tác giả cần tìm...'
        : 'Nhập tên sách cần tìm...';
}

async function manualSearch() {
    const input = document.getElementById('manualSearchInput');
    activeSearchMode = document.getElementById('searchMode')?.value || 'title';
    activeType = document.getElementById('typeFilter')?.value || '';
    activeSearchKeyword = (input?.value || '').trim();

    if (!activeSearchKeyword && !activeType) {
        currentMode = 'random';
        currentSeed = `${Date.now()}-${Math.random()}`;
    } else {
        currentMode = 'search';
    }

    await resetAndFetch();
}

async function applyTypeFilterImmediately() {
    activeType = document.getElementById('typeFilter')?.value || '';
    currentMode = (!activeType && !activeSearchKeyword) ? 'random' : 'search';
    if (currentMode === 'random') currentSeed = `${Date.now()}-${Math.random()}`;
    await resetAndFetch();
}

async function resetAndFetch() {
    hideError();
    showInitialLoading(true);
    try {
        currentOffset = 0;
        currentBooks = [];
        currentTotal = 0;
        await fetchCurrentBooks(INITIAL_BOOK_COUNT, false);
    } catch (error) {
        showError(error.message || String(error));
    } finally {
        showInitialLoading(false);
    }
}

async function showRandomBook() {
    hideError();
    showInitialLoading(true);
    try {
        const requestId = ++listRequestId;
        // Chọn ngẫu nhiên trong thể loại đang lọc (nếu có).
        const type = document.getElementById('typeFilter')?.value || '';
        const params = new URLSearchParams({ library: activeLibrary });
        if (type) params.set('type', type);
        const url = `${BOOKS_API}/random?${params.toString()}`;
        const response = await fetch(url, { cache: 'no-store' });
        const result = await response.json();
        if (requestId !== listRequestId) return;
        if (!response.ok || !result.success) throw new Error(result.error || 'Không chọn được sách ngẫu nhiên');
        currentMode = 'single';
        currentBooks = result.data ? [result.data] : [];
        currentTotal = currentBooks.length;
        currentOffset = currentBooks.length;
        renderGrid(currentBooks);
        updateLoadMoreButton();
    } catch (error) {
        showError(error.message || String(error));
    } finally {
        showInitialLoading(false);
    }
}

async function loadMoreBooks() {
    if (isLoadingMore || currentBooks.length >= currentTotal || currentMode === 'single') return;
    isLoadingMore = true;
    updateLoadMoreButton();
    try {
        await fetchCurrentBooks(LOAD_MORE_COUNT, true);
    } catch (error) {
        showError(error.message || String(error));
    } finally {
        isLoadingMore = false;
        updateLoadMoreButton();
    }
}

// ==========================================
// 4. HIỂN THỊ GIAO DIỆN
// ==========================================
function parseTags(tagData) {
    if (!tagData) return [];
    if (Array.isArray(tagData)) return tagData.map(t => String(t).trim()).filter(Boolean);
    if (typeof tagData === 'string') {
        return tagData.split(/[,\/]/).map(t => t.trim()).filter(Boolean);
    }
    return [];
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function displayNumberOrUpdating(value) {
    const num = Number(value);
    return Number.isFinite(num) && num > 0 ? String(num) : 'Đang cập nhật';
}

const GRID_LAYOUT_CLASS = 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6';
const FEATURED_LAYOUT_CLASS = 'flex justify-center items-center py-2 sm:py-6 sm:min-h-[55vh]';

// Thẻ lớn cho sách chọn ngẫu nhiên. Mọi dữ liệu sách đều qua escapeHtml.
function renderFeaturedBook(book) {
    const title = book.Title || 'Đang cập nhật';
    const author = book.Author || 'Đang cập nhật';
    const publisher = book.Publisher || 'Đang cập nhật';
    const year = displayNumberOrUpdating(book.Year);
    const shelf = book.Shelf || 'Đang cập nhật';
    const position = displayNumberOrUpdating(book.Position);
    const tags = parseTags(book.Types);
    const tagsHtml = tags.length
        ? tags.map((tag) => `<span class="inline-block bg-blue-50 text-blue-700 text-xs sm:text-sm font-semibold px-2.5 py-1 rounded-lg border border-blue-100">${escapeHtml(tag)}</span>`).join('')
        : '<span class="text-slate-500">Đang cập nhật</span>';

    const card = document.createElement('article');
    card.className = 'featured-book w-full max-w-2xl bg-white rounded-3xl border border-blue-100 shadow-xl shadow-blue-100/60 overflow-hidden';
    card.innerHTML = `
        <div class="bg-gradient-to-r from-blue-600 to-indigo-600 px-5 py-6 sm:px-8 sm:py-8 text-white">
            <span class="inline-flex items-center gap-1.5 bg-white/15 text-white text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full">🎲 Gợi ý ngẫu nhiên</span>
            <h3 class="mt-4 text-2xl sm:text-3xl lg:text-4xl font-extrabold leading-tight [overflow-wrap:anywhere]">${escapeHtml(title)}</h3>
            <p class="mt-2 text-base sm:text-lg text-blue-100 font-medium [overflow-wrap:anywhere]">${escapeHtml(author)}</p>
        </div>
        <div class="px-5 py-5 sm:px-8 sm:py-7 space-y-5">
            <dl class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm sm:text-base">
                <div><dt class="text-xs font-semibold uppercase tracking-wide text-slate-400">Nhà xuất bản</dt><dd class="mt-1 font-semibold text-slate-800 [overflow-wrap:anywhere]">${escapeHtml(publisher)}</dd></div>
                <div><dt class="text-xs font-semibold uppercase tracking-wide text-slate-400">Năm xuất bản</dt><dd class="mt-1 font-semibold text-slate-800">${escapeHtml(year)}</dd></div>
                <div class="sm:col-span-2"><dt class="text-xs font-semibold uppercase tracking-wide text-slate-400">Thể loại</dt><dd class="mt-1.5 flex flex-wrap gap-2">${tagsHtml}</dd></div>
            </dl>
            <div class="rounded-2xl bg-orange-50 border border-orange-100 px-4 py-3 sm:px-5 sm:py-4">
                <div class="text-xs font-semibold uppercase tracking-wide text-orange-500">Vị trí trên kệ</div>
                <div class="mt-1 text-lg sm:text-xl font-bold text-orange-800">📚 ${escapeHtml(book.library || activeLibrary)} · Tủ ${escapeHtml(shelf)} - Ngăn ${escapeHtml(position)}</div>
            </div>
            <div class="flex flex-col sm:flex-row gap-3 pt-1">
                <button type="button" data-action="summary" class="w-full sm:flex-1 inline-flex justify-center items-center gap-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold transition-colors">✨ Tóm tắt sách</button>
                <button type="button" data-action="another" class="w-full sm:flex-1 inline-flex justify-center items-center gap-2 px-5 py-3 rounded-xl bg-white hover:bg-slate-50 text-slate-700 font-semibold border border-slate-200 transition-colors">🎲 Chọn cuốn khác</button>
            </div>
            <button type="button" data-action="back" class="block mx-auto text-sm font-semibold text-slate-500 hover:text-blue-600 transition-colors">← Quay lại danh sách gợi ý</button>
        </div>`;
    card.querySelector('[data-action="summary"]').addEventListener('click', () => openModal(book));
    card.querySelector('[data-action="another"]').addEventListener('click', () => showRandomBook());
    card.querySelector('[data-action="back"]').addEventListener('click', () => backToSuggestions());
    return card;
}

// Đưa thẻ vào giữa phần màn hình còn trống bên dưới header đang dính (nếu có).
// Thẻ cao hơn chỗ trống (điện thoại nằm dọc) thì đặt mép trên của thẻ ngay dưới header.
function scrollFeaturedIntoView(card) {
    const header = document.querySelector('header');
    const headerHeight = header && getComputedStyle(header).position === 'sticky' ? header.getBoundingClientRect().height : 0;
    const rect = card.getBoundingClientRect();
    const available = window.innerHeight - headerHeight;
    const gap = rect.height < available ? (available - rect.height) / 2 : 12;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - headerHeight - gap), behavior: reduceMotion ? 'auto' : 'smooth' });
}

// Thoát chế độ một cuốn: quay về danh sách gợi ý (giữ thể loại đang lọc, bỏ từ khóa tìm kiếm cũ).
async function backToSuggestions() {
    activeSearchKeyword = '';
    const input = document.getElementById('manualSearchInput');
    if (input) input.value = '';
    activeType = document.getElementById('typeFilter')?.value || '';
    currentMode = activeType ? 'search' : 'random';
    currentSeed = `${Date.now()}-${Math.random()}`;
    await resetAndFetch();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderGrid(books) {
    const grid = document.getElementById('bookGrid');
    const noResult = document.getElementById('noResult');
    const stats = document.getElementById('resultStats');
    if (!grid || !noResult || !stats) return;

    grid.innerHTML = '';

    if (!books.length) {
        grid.classList.add('hidden');
        stats.classList.add('hidden');
        noResult.classList.remove('hidden');
        noResult.classList.add('flex');
        updateLoadMoreButton();
        return;
    }

    noResult.classList.add('hidden');
    noResult.classList.remove('flex');
    document.getElementById('countDisplay').innerText = books.length;
    document.getElementById('totalCountDisplay').innerText = currentTotal;
    stats.classList.remove('hidden');

    // Chọn ngẫu nhiên: một cuốn duy nhất, hiển thị lớn ở giữa màn hình thay vì lưới thẻ nhỏ.
    const featured = currentMode === 'single';
    grid.className = featured ? FEATURED_LAYOUT_CLASS : GRID_LAYOUT_CLASS;
    document.getElementById('resultTitle').textContent = featured ? 'Cuốn sách dành cho bạn' : 'Gợi ý cho bạn';
    document.getElementById('resultCountBadge').classList.toggle('hidden', featured);
    if (featured) {
        const card = renderFeaturedBook(books[0]);
        grid.appendChild(card);
        requestAnimationFrame(() => scrollFeaturedIntoView(card));
        return;
    }

    books.forEach((book) => {
        const title = book.Title || 'Đang cập nhật';
        const author = book.Author || 'Đang cập nhật';
        const year = displayNumberOrUpdating(book.Year);
        const shelf = book.Shelf || 'Đang cập nhật';
        const position = displayNumberOrUpdating(book.Position);
        const tags = parseTags(book.Types);

        let tagsHtml = '';
        tags.slice(0, 2).forEach((tag) => {
            tagsHtml += `<span class="inline-block bg-slate-100 text-slate-600 text-[11px] font-medium px-2 py-1 rounded-md mr-1.5 mb-1.5 border border-slate-200">${escapeHtml(tag)}</span>`;
        });

        const card = document.createElement('div');
        card.className = 'book-card bg-white rounded-2xl border border-slate-200 p-5 flex flex-col h-full cursor-pointer relative overflow-hidden group';
        card.onclick = () => openModal(book);

        card.innerHTML = `
            <div class="flex-grow flex flex-col">
                <div class="flex justify-between items-start mb-3 h-6">
                    <span class="inline-flex items-center gap-1 bg-green-50/80 text-green-700 font-semibold text-[10px] uppercase tracking-wider px-2 py-1 rounded-md">${escapeHtml(year)}</span>
                </div>
                <h3 class="font-bold text-slate-800 text-base leading-snug mb-2 line-clamp-2" title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
                <p class="text-sm text-slate-500 mb-4 flex items-center gap-1.5 font-medium">
                    <svg class="w-4 h-4 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"/></svg>
                    ${escapeHtml(author)}
                </p>
                <div class="flex flex-wrap mt-auto pt-2">${tagsHtml}</div>
                <div class="mt-3 text-sm text-orange-700 bg-orange-50 rounded-lg px-3 py-2 font-semibold">📚 ${escapeHtml(book.library || activeLibrary)} · Tủ ${escapeHtml(shelf)} - Ngăn ${escapeHtml(position)}</div>
            </div>
            <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-blue-600 group-hover:text-blue-700 transition-colors">
                <span class="text-xs font-bold uppercase tracking-wide">Tóm tắt sách</span>
                <div class="bg-blue-50 p-1 rounded-full group-hover:bg-blue-100 transition-colors">
                    <svg class="w-4 h-4 transform group-hover:translate-x-0.5 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
                </div>
            </div>`;
        grid.appendChild(card);
    });
}

function updateLoadMoreButton() {
    const btn = document.getElementById('loadMoreBtn');
    if (!btn) return;
    const canLoad = currentMode !== 'single' && currentBooks.length < currentTotal;
    btn.style.display = canLoad ? 'inline-flex' : 'none';
    btn.disabled = isLoadingMore;
    btn.textContent = isLoadingMore ? 'Đang tải...' : 'Xem thêm 50 cuốn sách';
}

function showInitialLoading(show) {
    const el = document.getElementById('initialLoading');
    if (el) el.style.display = show ? 'flex' : 'none';
}

function hideError() {
    const el = document.getElementById('errorState');
    if (el) {
        el.classList.add('hidden');
        el.classList.remove('flex');
    }
}

function showError(message) {
    const text = document.getElementById('errorText');
    if (text) text.innerText = 'Chi tiết lỗi: ' + message;
    const el = document.getElementById('errorState');
    if (el) {
        el.classList.remove('hidden');
        el.classList.add('flex');
    }
}

// ==========================================
// 5. AGNES AI QUA SERVER API
// ==========================================
async function openModal(book) {
    const requestId = ++aiRequestId;
    const title = book.Title || 'Đang cập nhật';
    const author = book.Author || 'Đang cập nhật';
    const tags = parseTags(book.Types);

    const modal = document.getElementById('aiModal');
    const modalContent = document.getElementById('aiModalContent');
    document.getElementById('modalBookTitle').innerText = title;
    const library = book.library || activeLibrary;
    document.getElementById('modalBookAuthor').innerText = `Tác giả: ${author} | ${library} · Tủ ${book.Shelf || 'Đang cập nhật'} - Vị trí ${displayNumberOrUpdating(book.Position)}`;

    const tagsContainer = document.getElementById('modalTagsInfo');
    tagsContainer.innerHTML = '';
    tags.forEach((tag) => {
        const span = document.createElement('span');
        span.className = 'px-2.5 py-1 bg-white/20 backdrop-blur-sm text-white rounded-md text-xs font-semibold border border-white/10 shadow-sm';
        span.textContent = tag;
        tagsContainer.appendChild(span);
    });

    document.getElementById('aiSourceNote').textContent = '';
    document.getElementById('aiLoading').style.display = 'flex';
    document.getElementById('aiResultText').style.display = 'none';
    document.getElementById('aiError').style.display = 'none';
    modal.classList.remove('opacity-0', 'pointer-events-none');
    modalContent.classList.remove('scale-95');

    try {
        // Server tự dựng prompt từ dữ liệu sách; trình duyệt chỉ gửi mã sách.
        const response = await fetch('/api/ai', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ library, no: book.No })
        });
        const aiData = await response.json();
        if (requestId !== aiRequestId) return; // người dùng đã mở cuốn khác
        if (!response.ok) throw new Error(aiData.error || 'AI request failed');
        document.getElementById('aiSourceNote').textContent = aiData.source === 'saved'
            ? 'Mô tả đã lưu của thư viện'
            : 'Mô tả do AI viết';

        const rawText = String(aiData.text || 'Không có nội dung trả về.');
        const formattedHtml = rawText.split('\n')
            .filter(line => line.trim() !== '')
            .map(line => `<p class="mb-3">${escapeHtml(line)}</p>`)
            .join('');

        document.getElementById('aiResultText').innerHTML = formattedHtml;
        document.getElementById('aiLoading').style.display = 'none';
        document.getElementById('aiResultText').style.display = 'block';
    } catch (error) {
        if (requestId !== aiRequestId) return;
        console.error('Lỗi Agnes AI:', error);
        document.getElementById('aiLoading').style.display = 'none';
        document.getElementById('aiErrorText').innerText = `Lỗi từ Agnes AI: ${String(error.message || error).replace(/\.$/, "")}. Vui lòng thử lại.`;
        document.getElementById('aiError').style.display = 'flex';
    }
}

function closeModal() {
    aiRequestId++;
    const modal = document.getElementById('aiModal');
    const modalContent = document.getElementById('aiModalContent');
    modal.classList.add('opacity-0', 'pointer-events-none');
    modalContent.classList.add('scale-95');
    setTimeout(() => {
        document.getElementById('aiResultText').innerHTML = '';
    }, 300);
}

