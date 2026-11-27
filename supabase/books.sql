-- Schema tham chiếu cho bảng public.books (bảng sách chính).
-- Chạy trong Supabase Dashboard -> SQL Editor. An toàn khi chạy lại nhiều lần:
-- bảng đã tồn tại sẽ KHÔNG bị tạo lại hay xóa dữ liệu.
--
-- Ứng dụng dựa vào các điểm sau:
--   * Cột "No" là duy nhất: chế độ Thêm mới cấp No = max + 1 và thử lại khi trùng (lỗi 23505),
--     chế độ Sửa / cập nhật upsert với on_conflict=No. Thiếu ràng buộc này, hai người thêm
--     cùng lúc có thể tạo hai sách trùng No.
--   * Học sinh (khóa Publishable, role anon) chỉ được ĐỌC.
--   * Backend dùng khóa Secret (role service_role) để ghi.

create table if not exists public.books (
  "No"        integer primary key check ("No" > 0),
  "Title"     text    not null default 'Đang cập nhật',
  "Author"    text    not null default 'Đang cập nhật',
  "Year"      integer not null default 0,
  "Publisher" text    not null default 'Đang cập nhật',
  "Types"     text    not null default 'Đang cập nhật',
  "Shelf"     text    not null default 'Đang cập nhật',
  "Position"  integer not null default 0
);

-- Nếu bảng đã có từ trước nhưng chưa có ràng buộc duy nhất trên "No", lệnh này thêm vào.
-- (Sẽ báo lỗi nếu dữ liệu hiện tại đang có No trùng: hãy xử lý các bản ghi trùng trước.)
create unique index if not exists books_no_unique_idx on public.books ("No");

-- Hỗ trợ lọc theo thể loại.
create index if not exists books_types_idx on public.books ("Types");

alter table public.books enable row level security;

-- Cho phép mọi người đọc danh sách sách.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'books' and policyname = 'books_public_read'
  ) then
    create policy books_public_read on public.books for select to anon, authenticated using (true);
  end if;
end $$;

-- Học sinh không được ghi.
revoke insert, update, delete on table public.books from anon, authenticated;
grant select on table public.books to anon, authenticated;
grant select, insert, update, delete on table public.books to service_role;
