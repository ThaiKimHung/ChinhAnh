# Kế hoạch Auto Color cho LK Magic Web Studio

## Mục tiêu

Người dùng chọn tông màu trên chính ảnh của mình, chỉnh độ mạnh, kiểm tra trước/sau và áp cho một nhóm ảnh có ánh sáng khác nhau. Ảnh được xử lý tại thiết bị. Bản đầu dùng các preset của LK Magic và của người dùng.

## Căn cứ

[Trang sản phẩm Windows](https://editornghiepdu.vn/store/skills/auto-color-for-windows) giới thiệu chỉnh màu hàng loạt. Các mốc dưới đây lấy từ hình ảnh trong [demo của Thơ EDITOR](https://www.tiktok.com/@lopphovlog/video/7713180926150331669).

| Mốc | Quan sát | Áp dụng cho web |
|---|---|---|
| 00:22–00:32 | Hộp chọn thư mục và lưới preset trên cùng ảnh | Cho xem trước preset có sẵn, sau đó bổ sung nhập bộ màu |
| 01:04 và 03:04 | Vạch so sánh trên ảnh, dải ảnh phía dưới | Dùng lại chế độ chia đôi, thêm chọn nhiều ảnh |
| 01:11–01:20 | Thanh chỉnh mặt, dáng, giữ nền và cọ khóa vùng | Ưu tiên bảo vệ vùng khi nắn thủ công |
| 01:39 | Chấm chọn vật, tô bổ sung và tẩy vùng chọn | Tách bước chọn vùng khỏi bước xóa hiện có |
| 02:42 | Trang trong video quảng bá hơn 1.300 preset và nhập preset riêng | Chưa xác minh định dạng, thuật toán hay chất lượng từng preset |

Các cách tính màu và tiêu chí hiệu năng dưới đây là đề xuất riêng cho LK Magic. Chưa có bằng chứng từ video về cơ chế cân từng ảnh hoặc lấy màu từ ảnh tham chiếu.

## 1 · Xem trước preset và chỉnh cường độ

- Trong `ColorPanel.jsx`, thay chấm màu bằng ảnh thu nhỏ kèm tên. Giữ nút đặt lại và preset cá nhân trong `useCustomPresets.js`. Dùng cùng ảnh nguồn cho các ô, không cộng dồn màu khi đổi preset.
- Tạo một ảnh nhỏ cạnh dài 160 px từ ảnh đang chỉnh, bỏ chữ và khung. Xử lý các ô đang thấy trước bằng Worker. Hủy kết quả cũ khi đổi ảnh, giới hạn bộ nhớ đệm và tạm ngưng lúc kéo thanh chỉnh. Không đổi kích thước bộ đệm WebGL đang dùng cho ảnh chính để dựng từng ô.
- Lưu thông số ngay trước khi thử màu. Mức 0% trả về thông số đó, 100% dùng preset, mức giữa nội suy từng thông số kể cả HSL. Giữ nguyên làm đẹp, hình học và nền. Khi chỉnh tay, dùng kết quả hiện tại làm điểm bắt đầu. Hủy trả về trạng thái ban đầu, áp dụng tạo một bước hoàn tác.
- Kiểm tra đổi ảnh nhanh, ảnh trong suốt, preset cá nhân cũ, kéo trên điện thoại, hoàn tác và tải lại bản nháp. So sánh thông số xuất với mức đã chốt.

## 2 · Cân sáng từng ảnh và đồng bộ album

- Trong `imagePipeline.js`, tách phần tự cân sáng và cân bằng trắng khỏi phong cách màu. Dùng phân vị độ sáng, loại điểm trong suốt, giảm tác động của vùng màu quá đậm. Nếu có khuôn mặt đáng tin cậy, kiểm tra riêng độ sáng da. Giới hạn hiệu chỉnh với ảnh hoàng hôn, sân khấu và ảnh cố ý tối.
- Trong `App.jsx` và `Filmstrip.jsx`, giữ chế độ sao chép thông số hiện tại. Thêm lựa chọn “Cân riêng từng ảnh” cho ảnh được chọn. Cho xem thử ba ảnh đại diện trước khi áp dụng. Mặc định giữ chỉnh da riêng từng người.
- Tính trên ảnh thu nhỏ theo hàng đợi, ưu tiên ảnh đang mở. Lưu thông số cuối từng ảnh để bản nháp và xuất ZIP dùng cùng kết quả, kể cả ảnh chưa mở. Có tiến độ, hủy và hoàn tác nhóm mà không ghi đè chỉnh sửa mới hơn.
- Thử album gồm ảnh ngược sáng, đèn vàng, ngoài trời, cảnh đêm và ảnh không người. Kiểm tra ảnh ngoài nhóm giữ nguyên, hủy giữa chừng không mất dữ liệu và xuất lại không tự cân lần hai.

## 3 · Mở rộng sau khi hai bước đầu ổn định

1. Nhập và xuất bộ preset JSON có phiên bản, kiểm tra phạm vi từng giá trị. Chỉ cam kết hỗ trợ định dạng khác sau khi có tệp mẫu được phép sử dụng.
2. Thêm mặt nạ khóa vùng trong `LiquifyPanel.jsx` và `liquify.js`. Kiểm tra vùng khóa không dịch chuyển và viền không bị gãy.
3. Thử nghiệm chấm chọn vật thể trong `ErasePanel.jsx`. Cần mô hình phân vùng theo điểm riêng. Cho xem và sửa mặt nạ trước khi chuyển sang công cụ xóa hiện tại. Chỉ tải mô hình khi người dùng bật tính năng, giữ cọ thủ công cho máy yếu.

## Điều kiện phát hành

- Chạy lint, unit, build và Playwright. Kiểm tra riêng WebGL, CPU dự phòng và cảm ứng.
- So sánh trước và sau trên cùng thiết bị với cùng ảnh, ba lượt kéo phơi sáng, đổi preset liên tục và chuyển ảnh khi còn tác vụ nền. Ghi p95 thời gian khung hình, số khoảng trên 50 ms, số lần cập nhật ảnh thật và thời gian đến ảnh cuối. Mục tiêu p95 không tăng quá 10% khi bật lưới so với khi tắt, không đánh đổi bằng việc bỏ kết quả cuối.
- Thử bộ 30 ảnh, theo dõi bộ nhớ sau khi đổi album và hủy xử lý. Chưa bật mặc định nếu còn kết quả lẫn giữa ảnh, lệch màu khi xuất hoặc bộ nhớ tăng theo từng lần mở lại.
