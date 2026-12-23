# Kế hoạch hoàn thiện Lên Màu

Cập nhật: 19/12/2026  
Cơ sở: mã nguồn hiện tại trên nhánh `main`, sau commit `cbdbcaa`.

## Mục tiêu

Hoàn thiện độ chính xác màu và khả năng trao đổi PSD, đồng thời làm rõ các giới hạn cho người mới. Mục tiêu tương thích Photoshop CC là giữ được nội dung và khả năng chỉnh sửa trong các luồng đã kiểm thử, không cam kết mọi tính năng Photoshop hoạt động giống hệt.

## Việc còn lại

### P0 — Bảo toàn 16 bit trong toàn bộ luồng chỉnh sửa

- [ ] Chuyển thao tác cọ, tẩy, chữa vùng da và nắn ảnh sang lưu dữ liệu gốc 16 bit end-to-end. Hiện bản làm việc tương tác có thể ghi mẫu 8 bit rồi áp lại lên ảnh 16 bit.
- [ ] Nâng mặt nạ vẽ mới, mặt nạ cắt và thay nền lên 16 bit. Hiện các thao tác này có thể làm mất độ chuyển sắc hoặc khiến nền PSD gộp dùng dữ liệu thấp hơn.
- [ ] Nâng chữ, hình và một số công cụ đồ họa lên quy trình 16 bit, hoặc phát cảnh báo cụ thể khi xuất.
- [ ] Kiểm tra PSD 16 bit có adjustment, mask, blend mode và hiệu ứng cùng lúc. Hiện một số tổ hợp dùng ảnh xem trước 8 bit cho ảnh gộp dù lớp riêng vẫn được giữ.

**Hoàn thành khi:** kiểm thử so sánh dữ liệu trước và sau thao tác cho thấy ảnh nền, alpha và mask giữ được độ sâu, đồng thời cảnh báo chỉ xuất hiện với trường hợp thật sự cần giảm độ chính xác.

### P1 — Tăng độ trung thực khi đọc và ghi PSD

- [ ] Xử lý thêm adjustment layer Photoshop và hiển thị gần bản gốc hơn. Một số loại hiện chỉ được giữ để xuất lại, chưa xem trước hoặc chỉnh được trong ứng dụng.
- [ ] Mở rộng các chế độ hòa trộn, clipping, vector mask và hiệu ứng lớp trong ảnh gộp 16 bit.
- [ ] Kiểm thử mở, chỉnh và lưu qua lại với bộ tệp mẫu Photoshop CC, gồm chữ, vector, layer style, Smart Object, Smart Filter và mask.
- [ ] Bổ sung khả năng xử lý PSB nếu cần làm việc với tài liệu vượt giới hạn PSD hiện tại. PSB hiện chưa được hỗ trợ như tài liệu chính.

**Hoàn thành khi:** bộ mẫu được mở và xuất lại không mất cấu trúc hoặc nội dung đã cam kết hỗ trợ, các sai khác hiển thị được ghi lại và có cảnh báo trong UI.

### P1 — Hoàn thiện CMYK và quy trình in

- [ ] Thêm kiểm thử profile ICC nhiều loại với intent, black point compensation và dữ liệu kênh alpha.
- [ ] Kiểm tra trường hợp chỉnh lớp CMYK, đổi kích thước, mask, opacity và xuất lại. Kênh mực gốc hiện được giữ cho nền và lớp ảnh thường chưa sửa khi kích thước, profile tương ứng.
- [ ] Hoàn thiện quản lý profile khi người dùng chuyển qua lại giữa profile nhúng và ICC nhà in đã chọn.
- [ ] Kiểm thử file PSD CMYK trên Photoshop và quy trình proof với nhà in. Hiện chuyển đổi được kiểm tra bằng LittleCMS và profile cục bộ, chưa xác nhận bản in vật lý.
- [ ] Duy trì nhãn “ước lượng” và cảnh báo khi xuất CMYK không có ICC. Không có profile, màu chuyển đổi chỉ là gần đúng.

**Hoàn thành khi:** các tệp kiểm thử có profile xác định được round-trip trong Photoshop, profile được nhúng chính xác và bản proof được đối chiếu với đầu ra in.

### P2 — Mở rộng Camera Raw và RAW

- [ ] Mở rộng bộ ảnh RAW theo hãng máy, kiểu nén, profile camera và độ sâu cảm biến.
- [ ] Đánh giá các giới hạn dung lượng và bộ nhớ với ảnh lớn. RAW hiện có giới hạn tệp, số điểm ảnh và phụ thuộc trình duyệt.
- [ ] Kiểm thử bảo toàn thông số Camera Raw khi sửa, nhân bản, lưu nháp và xuất PSD trên nhiều tệp thật.
- [ ] Bổ sung hướng dẫn về metadata riêng tư khi nhúng RAW gốc vào PSD.

**Hoàn thành khi:** bộ RAW đại diện theo hãng máy chạy ổn định, lỗi giải mã có thông báo rõ, dữ liệu Camera Raw và nguồn gốc được giữ theo thiết kế.

### P2 — Làm rõ giới hạn và hướng dẫn trong UI

- [ ] Hiển thị chính xác công cụ nào sẽ khiến một phần xuất xuống 8 bit.
- [ ] Tóm tắt các giới hạn của PSD và RAW tại lúc mở hoặc xuất, thay vì chỉ ghi trong tài liệu.
- [ ] Thêm giải thích ngắn về ICC nhà in, proof màu giấy, profile nhúng và profile chưa chọn.
- [ ] Thêm luồng khôi phục khi profile, Smart Object liên kết hoặc phông chữ không có trên máy.

**Hoàn thành khi:** người mới biết trước điều gì sẽ được giữ, điều gì có thể thay đổi và cách xử lý cảnh báo trước khi tải file.

### P3 — Hoàn thiện kiểm chứng và bảo trì

- [ ] Xây dựng bộ PSD mẫu hợp pháp, có thể chia sẻ, bao phủ các tính năng chính của Photoshop CC.
- [ ] Thêm bài kiểm tra mở và xuất PSD bằng Photoshop CC trong môi trường có Photoshop, bên cạnh kiểm thử nội bộ bằng `ag-psd`.
- [ ] Theo dõi dung lượng bundle sau khi thêm LittleCMS và tách phần proof thành tải động nếu giúp tải ứng dụng ban đầu nhanh hơn.
- [ ] Tạo ma trận trình duyệt, hệ điều hành, GPU và profile màu đã kiểm tra.

## Trình tự đề xuất

1. Hoàn tất 16 bit cho cọ, mask và thay nền.
2. Cải thiện PSD merge cho hiệu ứng, clipping, blend mode và adjustment layer.
3. Kiểm thử CMYK với PSD thật và quy trình in.
4. Mở rộng kiểm tra RAW và Camera Raw.
5. Hoàn thiện thông báo giới hạn và bộ kiểm thử Photoshop CC.

## Đã có trong mã nguồn

- CMYK PSD 8/16 bit, chuyển màu qua LittleCMS khi có profile ICC.
- Xem cạnh nhau giữa màu màn hình và proof, tùy chọn mô phỏng màu giấy.
- Giữ kênh mực của một số lớp CMYK gốc khi chưa chỉnh và xuất cùng profile.
- Chỉnh màu, làm đẹp theo vùng mặt, biến đổi hình học và nhiều hiệu ứng lớp 16 bit.
- Tạo bản sao làm đẹp từ nguồn 16 bit và giữ dữ liệu gốc qua xuất PSD.
- Hỗ trợ PSD 8/16 bit RGB, CMYK và xám trong giới hạn dung lượng hiện tại.

Đây là kế hoạch kỹ thuật dựa trên trạng thái hiện tại của repo. Mức tương thích với Photoshop CC cần được xác nhận bằng kiểm thử trên Photoshop và tệp mẫu thực tế trước khi công bố rộng hơn.

