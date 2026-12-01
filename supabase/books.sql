-- Schema cho bảng public.books (bảng sách chính, dùng chung cho mọi thư viện).
-- Chạy trong Supabase Dashboard -> SQL Editor. An toàn khi chạy lại nhiều lần,
-- dùng được cho cả cài mới lẫn NÂNG CẤP bảng cũ (chỉ có T35):
--   * Bảng cũ: mọi sách hiện có được gán "Library" = 'T35', dữ liệu không bị xóa.
--   * Khóa chính đổi từ ("No") sang ("Library", "No"): No được đánh số riêng trong từng thư viện,
--     nên T35 và T36 đều có thể có sách No 1.
--
-- Nên sao lưu bảng trước khi chạy lần đầu (Dashboard -> Table Editor -> books -> Export CSV).
--
-- Ứng dụng dựa vào các điểm sau:
--   * ("Library", "No") là duy nhất: chế độ Thêm mới cấp No = max + 1 trong thư viện và thử lại khi trùng
--     (lỗi 23505); chế độ Sửa / cập nhật upsert với on_conflict=Library,No.
--   * Học sinh (khóa Publishable, role anon) chỉ được ĐỌC.
--   * Backend dùng khóa Secret (role service_role) để ghi.
--
-- Thêm thư viện mới (vd T37): sửa ràng buộc books_library_check bên dưới, đồng thời sửa
-- services/libraries.js và supabase/manager_users.sql.

create table if not exists public.books (
  "Library"   text    not null,
  "No"        integer not null check ("No" > 0),
  "Title"     text    not null default 'Đang cập nhật',
  "Author"    text    not null default 'Đang cập nhật',
  "Year"      integer not null default 0,
  "Publisher" text    not null default 'Đang cập nhật',
  "Types"     text    not null default 'Đang cập nhật',
  "Shelf"     text    not null default 'Đang cập nhật',
  "Position"  integer not null default 0,
  -- Mô tả sách do AI viết, lưu lại để lần sau không phải gọi AI. null = chưa có.
  "Description" text,
  constraint books_pkey primary key ("Library", "No")
);

-- ===== Nâng cấp bảng cũ (chỉ có T35) =====

-- 0. Tên cột thư viện là "Library" (viết hoa như các cột khác). Bảng còn cột cũ "library" thì đổi tên.
do $$
begin
  if exists (select 1 from pg_attribute where attrelid = 'public.books'::regclass and attname = 'library' and not attisdropped)
     and not exists (select 1 from pg_attribute where attrelid = 'public.books'::regclass and attname = 'Library' and not attisdropped) then
    alter table public.books rename column library to "Library";
  end if;
end $$;

-- 1. Thêm cột "Library"; các dòng đang có được điền 'T35'. Sau đó bỏ giá trị mặc định
--    để mọi lần ghi sau này phải nói rõ thư viện.
alter table public.books add column if not exists "Library" text not null default 'T35';
alter table public.books alter column "Library" drop default;
alter table public.books alter column "No" set not null;

-- 2. Chỉ chấp nhận mã thư viện hợp lệ.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.books'::regclass and conname = 'books_library_check'
  ) then
    alter table public.books drop constraint books_library_check;
  end if;
  alter table public.books add constraint books_library_check check ("Library" in ('T35', 'T36'));
end $$;

-- 3. Bỏ mọi ràng buộc / index duy nhất chỉ trên "No" (gồm khóa chính cũ và books_no_unique_idx),
--    vì từ giờ No chỉ duy nhất trong từng thư viện. Sau đó đảm bảo có khóa ("Library", "No").
do $$
declare
  no_attnum  smallint;
  lib_attnum smallint;
  r record;
begin
  select attnum into no_attnum  from pg_attribute where attrelid = 'public.books'::regclass and attname = 'No';
  select attnum into lib_attnum from pg_attribute where attrelid = 'public.books'::regclass and attname = 'Library';

  -- Lưu ý: indkey (int2vector) đánh chỉ số từ 0, nên so sánh từng phần tử (indkey[0], indkey[1])
  -- thay vì so cả mảng với array[...] (mảng khác chỉ số bắt đầu luôn bị coi là khác nhau).
  for r in
    select i.indexrelid::regclass::text as index_name, c.conname
    from pg_index i
    left join pg_constraint c on c.conindid = i.indexrelid and c.conrelid = i.indrelid
    where i.indrelid = 'public.books'::regclass
      and i.indisunique
      and i.indnatts = 1
      and i.indkey[0] = no_attnum
  loop
    if r.conname is not null then
      execute format('alter table public.books drop constraint %I', r.conname);
    else
      execute format('drop index %s', r.index_name);
    end if;
  end loop;

  if exists (
    select 1 from pg_index i
    where i.indrelid = 'public.books'::regclass
      and i.indisprimary
      and i.indnatts = 2
      and i.indkey[0] = lib_attnum
      and i.indkey[1] = no_attnum
  ) then
    null; -- Đã đúng: khóa chính ("Library", "No").
  elsif exists (select 1 from pg_constraint where conrelid = 'public.books'::regclass and contype = 'p') then
    -- Bảng có khóa chính trên cột khác (vd id): chỉ cần ràng buộc duy nhất để upsert on_conflict hoạt động.
    if not exists (
      select 1 from pg_index i
      where i.indrelid = 'public.books'::regclass
        and i.indisunique
        and i.indnatts = 2
        and i.indkey[0] = lib_attnum
        and i.indkey[1] = no_attnum
    ) then
      alter table public.books add constraint books_library_no_key unique ("Library", "No");
    end if;
  elsif exists (
    select 1 from pg_constraint
    where conrelid = 'public.books'::regclass and conname = 'books_library_no_key' and contype = 'u'
  ) then
    -- Lần chạy trước đã tạo ràng buộc duy nhất ("Library", "No"): nâng thành khóa chính.
    alter table public.books drop constraint books_library_no_key;
    alter table public.books add constraint books_pkey primary key ("Library", "No");
  else
    alter table public.books add constraint books_pkey primary key ("Library", "No");
  end if;
end $$;

-- 4. Index lọc thể loại trong từng thư viện (thay cho index cũ chỉ trên "Types").
drop index if exists public.books_types_idx;
create index if not exists books_library_types_idx on public.books ("Library", "Types");

-- 5. Mô tả sách: AI viết lần đầu có học sinh mở sách, các lần sau đọc lại từ đây.
alter table public.books add column if not exists "Description" text;

-- Khi tên sách / tác giả / thể loại đổi thì mô tả cũ có thể sai: tự xóa để AI viết lại.
-- Nếu chính câu lệnh đó cũng ghi mô tả mới (thủ thư sửa tay) thì giữ mô tả mới.
create or replace function public.books_reset_description()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new."Title", new."Author", new."Types") is distinct from (old."Title", old."Author", old."Types")
     and new."Description" is not distinct from old."Description" then
    new."Description" := null;
  end if;
  return new;
end $$;

drop trigger if exists books_reset_description on public.books;
create trigger books_reset_description
  before update on public.books
  for each row execute function public.books_reset_description();

-- ===== Phân quyền =====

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

-- Học sinh chỉ được đọc (thu hồi cả TRUNCATE / REFERENCES / TRIGGER mà Supabase cấp mặc định).
revoke all on table public.books from anon, authenticated;
grant select on table public.books to anon, authenticated;
grant select, insert, update, delete on table public.books to service_role;

-- ===== View xem riêng từng tòa trong Supabase Dashboard =====
-- Table Editor hiện bảng books với sách của cả hai tòa trộn lẫn. Hai view này hiện như
-- hai "bảng" riêng để thủ thư xem / lọc / xuất cho dễ. Dữ liệu vẫn nằm chung bảng books.
-- Hãy thêm / sửa / xóa sách qua trang /admin, không sửa qua view.
-- security_invoker: view áp dụng quyền và RLS của người truy vấn, không mở thêm quyền nào.
-- Tạo lại view (không dùng "create or replace": view không đổi được tên / thứ tự cột, vd library -> "Library").
drop view if exists public.books_t35;
drop view if exists public.books_t36;
create view public.books_t35 with (security_invoker = true) as
  select * from public.books where "Library" = 'T35';
create view public.books_t36 with (security_invoker = true) as
  select * from public.books where "Library" = 'T36';

-- View chỉ để đọc: chặn ghi qua view với mọi role ứng dụng.
revoke all on public.books_t35, public.books_t36 from anon, authenticated, service_role;
grant select on public.books_t35, public.books_t36 to anon, authenticated, service_role;

-- Báo PostgREST (REST API của Supabase) nạp lại cấu trúc bảng ngay.
notify pgrst, 'reload schema';
