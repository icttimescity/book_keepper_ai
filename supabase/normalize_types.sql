-- Chuẩn hóa thể loại ("Types") đang có trong bảng books, để ô lọc thể loại không còn mục trùng nhau.
-- Chạy trong Supabase Dashboard -> SQL Editor. Chạy lại nhiều lần không sao (lần sau không còn gì để sửa).
--
-- Quy tắc giống services/bookNormalize.js (normalizeTypes), mà /admin áp dụng cho mọi lần thêm / sửa / import:
-- chỉ viết hoa chữ cái đầu, "Kĩ" -> "Kỹ", "#N/A" -> "Đang cập nhật".
-- Liệt kê rõ từng giá trị thay vì dùng lower()/upper(), vì kết quả của hai hàm đó với chữ tiếng Việt
-- phụ thuộc collation của database.
--
-- Lưu ý: trigger books_reset_description xóa mô tả AI của sách đổi thể loại; AI sẽ viết lại khi có học sinh xem.

begin;

-- 1. Ba ô bị hỏng chữ (U+FFFD) khi import CSV T36 qua Supabase.
update public.books set "Types" = 'Lịch sử'
where "Library" = 'T36' and "No" = 3837 and "Types" like '%' || chr(65533) || '%';

update public.books set "Author" = 'Phạm Đình Thực'
where "Library" = 'T36' and "No" = 1896 and "Author" like '%' || chr(65533) || '%';

update public.books set "Author" = 'Lời: Hà Giang - Thành Đạt; Minh hoạ: Trang Phạm - Quỳnh Hương'
where "Library" = 'T36' and "No" = 6664 and "Author" like '%' || chr(65533) || '%';

-- 2. Gộp các cách viết khác nhau của cùng một thể loại.
update public.books b
set "Types" = m.new_type
from (values
  ('Tiếng Anh',                              'Tiếng anh'),
  ('Văn Học',                                'Văn học'),
  ('VĂN HỌC',                                'Văn học'),
  ('Tham Khảo',                              'Tham khảo'),
  ('THAM KHẢO',                              'Tham khảo'),
  ('Kĩ năng sống',                           'Kỹ năng sống'),
  ('Tham khảo cho giáo viên bằng Tếng Anh',  'Tham khảo cho giáo viên bằng tiếng anh'),
  ('#N/A',                                   'Đang cập nhật')
) as m(old_type, new_type)
where b."Types" = m.old_type;

commit;

-- 3. Kiểm tra: danh sách thể loại sau khi sửa (mỗi thể loại chỉ còn một dòng cho mỗi tòa).
select "Library", "Types", count(*) as so_sach
from public.books
group by "Library", "Types"
order by "Library", so_sach desc;
