# Tư vấn sách - Supabase + Offline fallback

## Chạy local

```bash
npm install
npm start
```

Mở:
- Học sinh: http://localhost:3000
- Admin: http://localhost:3000/admin

Sao chép `.env.example` thành `.env` rồi điền giá trị thật. **Không commit `.env`** (đã có trong `.gitignore`).

Chạy test: `npm test`.

## Nhiều thư viện (T35, T36)

Trường có hai tòa thư viện, mỗi tòa một bộ sách. Cả hai nằm chung bảng `public.books`, phân biệt bằng cột `Library` (API vẫn nhận / trả tham số `library`).

- Khóa chính là `(library, No)`: **No được đánh số riêng trong từng thư viện**. T35 và T36 đều có thể có sách No 1.
- Danh sách thư viện khai báo ở `services/libraries.js`. Database có ràng buộc `check` để chặn mã lạ.
- Trang học sinh có dropdown **Thư viện**. Lựa chọn được nhớ trên trình duyệt và ghi lên URL (`/?library=T36`), nên có thể dán link hoặc in mã QR riêng cho từng tòa. Link cũ không có `?library` sẽ mở T35.
- Trang admin có dropdown **Thư viện** ở góc trên. Xem, tìm, thêm, sửa, xóa và import đều áp dụng cho thư viện đang chọn. File CSV import **không** có cột thư viện.
- **Phân quyền theo tòa**: admin chính quản lý mọi thư viện. Mỗi tài khoản quản lý được giao một hoặc nhiều thư viện (cột `manager_users.libraries`). Thao tác trên thư viện không được giao bị từ chối (403). Thu hồi quyền có hiệu lực trong tối đa 30 giây, không cần đăng nhập lại.

### Chống thao tác nhầm tòa (nhất là thủ thư quản lý cả hai tòa)

- Trang admin **đổi màu theo tòa** (T35 xanh dương, T36 xanh lá) và luôn hiện **huy hiệu mã tòa** ở góc trái. Tên tab trình duyệt bắt đầu bằng mã tòa.
- Tài khoản chỉ được giao một tòa: dropdown bị khóa, không thể chọn nhầm.
- Tài khoản quản lý từ hai tòa trở lên: khi import phải **gõ đúng mã tòa đích** (vd `T36`), không chỉ bấm OK.
- Import **Sửa / cập nhật**: trước khi ghi, hệ thống đối chiếu `No` + tên sách trong file với dữ liệu hiện có của các tòa (`POST /admin/api/import/check`). Nếu file khớp với tòa khác rõ rệt hơn, ví dụ 40 cuốn trùng ở T35 nhưng chỉ 2 cuốn ở T36, trang hiện **cảnh báo đỏ** và yêu cầu gõ mã tòa để xác nhận.
- Nút **Xuất CSV** (`GET /admin/api/export.csv?library=T36`): tải toàn bộ sách của tòa đang chọn, đúng 8 cột như file mẫu. Nên tải về trước mỗi lần import lớn để có bản sao lưu.
- Trong Supabase Dashboard, xem riêng từng tòa qua view `books_t35` / `books_t36` (chỉ đọc). Thêm, sửa, xóa sách qua `/admin`.

### Nâng cấp database đang chạy (chỉ làm một lần)

1. Sao lưu: Supabase Dashboard → Table Editor → `books` → Export CSV.
2. SQL Editor → chạy toàn bộ `supabase/books.sql`. Toàn bộ sách hiện có được gán `Library = 'T35'`, khóa chính đổi thành `(Library, No)`. Bảng còn cột cũ `library` (chữ thường) thì được đổi tên thành `Library`.
3. SQL Editor → chạy toàn bộ `supabase/manager_users.sql`. Các tài khoản quản lý hiện có được giữ quyền T35.
4. Triển khai mã nguồn mới **ngay sau** bước 2–3 (mã mới đọc cột `Description` nên cần SQL chạy trước). Trong khoảng giữa, mã cũ vẫn đọc được sách nhưng thao tác ghi của admin sẽ lỗi, nên đừng sửa sách lúc này.
5. Đăng nhập `/admin` → chọn **Thư viện T36** → import file T36 bằng chế độ **Sửa / cập nhật** để giữ nguyên No gốc trong file.
6. Admin chính vào **Tài khoản quản lý** và giao thư viện cho từng người.

Các file SQL chạy lại nhiều lần không lỗi.

### Thêm thư viện mới (vd T37)

Sửa cùng lúc: `services/libraries.js`, ràng buộc `books_library_check` trong `supabase/books.sql`, `manager_users_libraries_check` trong `supabase/manager_users.sql`, rồi chạy lại các file SQL.

## Mô tả sách (tự làm giàu dữ liệu)

Bảng `books` có thêm cột `Description` (mô tả sách).

Khi học sinh mở một cuốn sách (`POST /api/ai`):
1. Đã có mô tả → trả ngay từ database, **không gọi AI**.
2. Chưa có mô tả → gọi AI viết (như trước) rồi lưu vào `Description`; học sinh sau xem cuốn đó không phải gọi AI nữa.
3. Chỉ ghi khi sách vẫn chưa có mô tả và tên / tác giả / thể loại chưa bị sửa trong lúc AI viết, nên không ghi đè mô tả thủ thư điền tay. Hai học sinh mở cùng lúc thì chỉ gọi AI một lần.

Thủ thư sửa mô tả trong form **Sửa sách**; xóa trắng ô thì AI viết lại ở lượt xem sau.
Đổi tên sách / tác giả / thể loại mà không sửa ô mô tả thì database tự xóa mô tả cũ (trigger `books_reset_description`) để AI viết lại cho đúng.
Xuất CSV có thêm cột `Description`; file import có thể có hoặc không có cột này (ô trống = giữ nguyên).

Danh sách sách (`/api/books`) không kèm `Description` cho nhẹ; mô tả chỉ được đọc khi mở một cuốn.

## Model AI (Agnes)

- `AGNES_MODEL`: model chính. Không đặt thì dùng `agnes-3.0-flash`.
- `AGNES_FALLBACK_MODELS`: model dự phòng, cách nhau bởi dấu phẩy (mặc định `agnes-3.0-flash,agnes-2.5-flash`, tự bỏ model trùng model chính; `none` để tắt).
- Model chính báo lỗi (vd đã ngừng hỗ trợ) → server tự thử model dự phòng. Sai key (401/403) hoặc hết hạn mức (429) thì không thử tiếp.
- `GET /admin/api/status` trả `ai.models` và `ai.last` (model gọi gần nhất, có lỗi không).

## Dữ liệu học sinh

- Nguồn chính: Supabase `public.books`
- Nguồn dự phòng theo từng thư viện: `data/databook<Mã>.json`. Hiện có `data/databookT35.json` (8.335 bản ghi) và `data/databookT36.json` (7.103 bản ghi, tạo từ file CSV T36, chuẩn hóa giống import /admin: ô chữ trống → "Đang cập nhật", năm / vị trí không phải số → 0). Các file này không tải công khai qua web. Thiếu file của thư viện nào thì khi Supabase lỗi, thư viện đó báo lỗi thay vì hiện dữ liệu.
  File offline **không tự cập nhật** theo database: sau khi thêm / sửa nhiều sách, hãy xuất CSV của tòa đó ở `/admin` và tạo lại file JSON.
- Frontend không tải toàn bộ dữ liệu; nó gọi API theo trang.
- Ban đầu 100 sách ngẫu nhiên; Xem thêm 50/lần.
- Tìm kiếm thủ công theo tên/tác giả.
- Lọc thể loại chạy ngay khi đổi dropdown.
- Chọn ngẫu nhiên trả về 1 cuốn (trong thể loại đang lọc, nếu có).

## API học sinh

Mọi API nhận `library` (`T35`, `T36`; không phân biệt hoa/thường). Thiếu thì mặc định `T35`; mã lạ trả 400.

- `GET /api/books?library=T36&mode=random&seed=abc&offset=0&limit=100`
- `GET /api/books?library=T36&mode=search&searchMode=title&q=doraemon&type=Truyện%20tranh&offset=0&limit=100`
- `GET /api/books/categories?library=T36`
- `GET /api/books/random?library=T36&type=Truyện%20tranh`
- `POST /api/ai` với body `{ "library": "T36", "no": 123 }` → `{ text, source }`: trả mô tả đã lưu (`source: "saved"`), hoặc nhờ AI viết rồi lưu (`source: "ai"`) — xem mục *Mô tả sách*. Giới hạn 20 lượt gọi AI mới / IP / 10 phút (mô tả đã lưu không tính)
- `GET /api/books/health`

Nếu Supabase lỗi/timeout, trang học sinh tự dùng JSON offline. Trang admin thì **không** dùng dữ liệu offline mà báo lỗi rõ ràng, để tránh sửa/xóa dựa trên dữ liệu cũ.

## Admin

Nhánh `/admin` đã có:
- Đăng nhập bằng `ADMIN_USERNAME` / `ADMIN_PASSWORD` trong `.env` (khi `NODE_ENV=production`, mật khẩu `admin` hoặc dưới 8 ký tự bị từ chối)
- Sai mật khẩu 5 lần / 15 phút cho một tài khoản (hoặc 20 lần cho một IP) sẽ bị tạm khóa
- Xem/tìm danh sách
- Thêm sách
- Sửa sách
- Xóa sách
- Import `.json` hoặc `.csv`
- Import tự chia batch 500 và upsert theo `No`

**Quan trọng:** các thao tác ghi cần điền `SUPABASE_SECRET_KEY` trong `.env`. Publishable key chỉ dành cho đọc vì RLS đang chặn ghi từ học sinh.

## Environment

Điền Supabase URL, Publishable key, Agnes AI key vào `.env`. Secret key lấy từ Supabase Dashboard > Settings > API Keys:

```env
SUPABASE_SECRET_KEY=sb_secret_xxx
```

Không cần sửa mã nguồn.

## Cập nhật: tài khoản quản lý

- Admin chính lấy từ `.env` (`ADMIN_USERNAME` / `ADMIN_PASSWORD`).
- Các tài khoản quản lý bổ sung được lưu trong bảng Supabase `public.manager_users`.
- Admin chính có thể thêm, sửa, khóa hoặc xóa tài khoản quản lý ngay tại `/admin`.
- Tài khoản quản lý có thể đăng nhập `/admin` và thêm/sửa/xóa/import sách, nhưng không được quản lý tài khoản khác.
- Mật khẩu tài khoản quản lý được lưu dạng hash `scrypt`, không lưu plaintext. Mật khẩu mới phải có ít nhất 8 ký tự; mật khẩu không bị cắt khoảng trắng.
- Khóa, xóa hoặc đổi mật khẩu một tài khoản quản lý sẽ làm phiên đăng nhập hiện tại của họ mất hiệu lực (trong vòng tối đa 30 giây).
- Đổi `ADMIN_PASSWORD` sẽ đăng xuất mọi phiên admin chính. `ADMIN_SESSION_SECRET` cần ít nhất 16 ký tự; nếu để trống hoặc `change-me`, server tự sinh secret tạm (khởi động lại là phải đăng nhập lại).

### Khởi tạo bảng manager_users (chỉ làm một lần)

1. Mở Supabase Dashboard.
2. Chọn **SQL Editor** -> **New query**.
3. Mở file `supabase/manager_users.sql` trong project (hoặc đăng nhập `/admin` và bấm **Tải file SQL khởi tạo**).
4. Dán toàn bộ SQL và bấm **Run**.
5. Quay lại `/admin`, phần **Tài khoản quản lý** sẽ hoạt động.

Secret key của project chỉ cho phép backend CRUD dữ liệu qua REST; việc tạo bảng (DDL) vẫn cần chạy SQL một lần trong SQL Editor.

## Cập nhật: CSV mẫu import sách

Trong `/admin`, mục **Cập nhật sách bằng file** có nút **Tải CSV mẫu**.
File mẫu giữ đúng 8 header:

`No,Title,Author,Year,Publisher,Types,Shelf,Position`

Trang admin sẽ kiểm tra header, No không hợp lệ và No trùng trong file trước khi gửi batch lên Supabase.

## Tài khoản quản lý nhập trực tiếp trong Supabase

- Nếu tạo user bằng giao diện `/admin`, mật khẩu được lưu dạng `scrypt$...`.
- Nếu nhập user thủ công trực tiếp vào bảng `manager_users`, có thể nhập mật khẩu thường vào cột `password_hash`; lần đăng nhập đầu tiên thành công hệ thống sẽ tự chuyển sang hash scrypt.
- Username được kiểm tra không phân biệt chữ hoa/chữ thường.
- Form `/admin` không còn điền sẵn `admin/admin`.


## Hai chế độ import sách

- **Thêm mới**: hệ thống bỏ qua `No` trong file, lấy `No` lớn nhất đang có và tự gán số mới liên tiếp. Không sửa hoặc ghi đè bất kỳ sách cũ nào.
- **Sửa / cập nhật**: hệ thống dùng `No` trong file làm khóa. `No` đã tồn tại sẽ được cập nhật; `No` chưa tồn tại sẽ được thêm mới. **Ô để trống giữ nguyên dữ liệu cũ**, không bị ghi đè thành "Đang cập nhật".
- File chỉ được đọc và kiểm tra khi vừa chọn. Dữ liệu chỉ được ghi sau khi người quản lý bấm một trong hai nút và xác nhận cảnh báo.

## Quy tắc an toàn import

Ví dụ database hiện có No 1 -> 8385:
- Thêm mới file có No 1 -> 100: hệ thống bỏ qua các No đó và tạo No 8386 -> 8485.
- Sửa file có No 1 và 9000: No 1 được cập nhật; No 9000 được thêm mới.

Nếu chế độ Thêm mới bị lỗi giữa các batch, giao diện giữ lại phần chưa xử lý để tiếp tục, tránh thêm lại các batch đã hoàn tất.

## Phân trang danh sách sách trong Admin

- Danh sách `/admin` hiển thị tối đa 100 cuốn mỗi trang.
- Tổng số trang được tính tự động từ tổng số kết quả hiện tại.
- Có thể bấm trực tiếp số trang, dùng nút trang trước/trang sau hoặc nhập số vào ô `Đi đến trang`.
- Ví dụ với 8.335 cuốn: 84 trang; trang 4 hiển thị bản ghi thứ 301-400; trang cuối hiển thị phần còn lại.
- Khi tìm kiếm, phân trang được tính lại theo tổng số kết quả tìm kiếm.

## Chẩn đoán lỗi `Unregistered API key`

Bản này có lệnh kiểm tra riêng:

```bash
npm run check:supabase
```

Kết quả sẽ tách riêng `Publishable` và `Secret`.

- `Publishable: OK`, `Secret: FAIL - ... Unregistered API key`: Secret key không được project trong `SUPABASE_URL` chấp nhận. Mở Supabase -> Settings -> API Keys và copy lại `sb_secret_...` đúng của project này.
- Cả hai đều FAIL: kiểm tra `SUPABASE_URL` và chắc chắn URL/key thuộc cùng một project.
- Admin chính từ `.env` luôn đăng nhập cục bộ, không phụ thuộc kết nối Supabase.

Khi chạy local, `.env` trong project được ưu tiên để tránh biến môi trường cũ trên Windows ghi đè key. Khi chạy production (`NODE_ENV=production`), biến môi trường của nền tảng vẫn được ưu tiên.

## `.env` và `.env.example`

Hai file phải có cùng danh sách biến và cùng thứ tự. `.env` chứa giá trị đang chạy thật; `.env.example` chỉ là mẫu để biết cần cấu hình những biến nào, nên giá trị key trong `.env.example` là placeholder.

Schema tham chiếu cho bảng `books` (khóa `(library, No)`, RLS chỉ cho học sinh đọc) nằm ở `supabase/books.sql`.

API admin bắt buộc có `library` (không có giá trị mặc định) và kiểm tra quyền: `GET /admin/api/books?library=T36`, `POST /admin/api/import` và `POST /admin/api/books/manual` với body `{ "library": "T36", ... }`, `PUT|DELETE /admin/api/books/:library/:no`.

Project hiện chỉ dùng ba biến Supabase sau:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY`

Không còn dùng biến `SUPABASE_SERVICE_ROLE_KEY` làm fallback. Lưu ý: từ `service_role` vẫn xuất hiện trong file SQL `manager_users.sql` vì đó là **Postgres role** mà Supabase Secret key ánh xạ tới, không phải một biến môi trường khác.
