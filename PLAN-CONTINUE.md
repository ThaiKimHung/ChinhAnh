# Kế hoạch hoàn thiện Lên Màu

Cập nhật: 24/12/2026
Cơ sở: nhánh `main`, gồm phần thay đổi làm sau commit `8726ca5`.

## Mục tiêu

Hoàn thiện độ chính xác màu và khả năng trao đổi PSD, đồng thời làm rõ các giới hạn cho người mới. Mục tiêu tương thích Photoshop CC là giữ được nội dung và khả năng chỉnh sửa trong các luồng đã kiểm thử, không cam kết mọi tính năng Photoshop hoạt động giống hệt.

## Việc còn lại

### P0 — Bảo toàn 16 bit trong toàn bộ luồng chỉnh sửa

- [ ] Chuyển thao tác cọ, tẩy, chữa vùng da và nắn ảnh sang lưu dữ liệu gốc 16 bit end-to-end. Hiện bản làm việc tương tác có thể ghi mẫu 8 bit rồi áp lại lên ảnh 16 bit.
  - **Đã làm:** phần được di chuyển (nhân bản, cắt và dán, nắn) và cọ mịn da được tính lại trên ảnh 16 bit khi xuất, kể cả Adobe RGB và Display P3. **Còn lại:** nội dung mới sinh ra khi xóa vật thể hoặc xóa mụn vẫn là 8 bit, có cảnh báo.
- [ ] Nâng mặt nạ vẽ mới, mặt nạ cắt và thay nền lên 16 bit. Hiện các thao tác này có thể làm mất độ chuyển sắc hoặc khiến nền PSD gộp dùng dữ liệu thấp hơn.
  - **Đã làm:** mặt nạ vẽ trên lớp, cắt xoay, nền trong suốt, nền một màu và nền xóa phông tính ở 16 bit. **Còn lại:** đường viền tách nền tính ở 8 bit rồi áp lên ảnh 16 bit, ảnh nền lấy từ tệp là 8 bit và có cảnh báo.
- [x] Nâng chữ, hình và một số công cụ đồ họa lên quy trình 16 bit, hoặc phát cảnh báo cụ thể khi xuất.
  - Chữ và hình vẫn dựng ở 8 bit. Hộp thoại xuất ghi rõ phần nào dùng 8 bit.
- [x] Kiểm tra PSD 16 bit có adjustment, mask, blend mode và hiệu ứng cùng lúc. Hiện một số tổ hợp dùng ảnh xem trước 8 bit cho ảnh gộp dù lớp riêng vẫn được giữ.
  - Có kiểm thử tự động cho các tổ hợp này, kể cả nhóm lồng nhau. Trường hợp chưa tính được sẽ dùng ảnh 8 bit kèm cảnh báo.

**Hoàn thành khi:** kiểm thử so sánh dữ liệu trước và sau thao tác cho thấy ảnh nền, alpha và mask giữ được độ sâu, đồng thời cảnh báo chỉ xuất hiện với trường hợp thật sự cần giảm độ chính xác.

### P1 — Tăng độ trung thực khi đọc và ghi PSD

- [x] Xử lý thêm adjustment layer Photoshop và hiển thị gần bản gốc hơn. Một số loại hiện chỉ được giữ để xuất lại, chưa xem trước hoặc chỉnh được trong ứng dụng.
  - Xem trước 16 loại, tạo mới được 15 loại. Năm loại thêm vào chỉ gần đúng so với Photoshop.
- [x] Mở rộng các chế độ hòa trộn, clipping, vector mask và hiệu ứng lớp trong ảnh gộp 16 bit.
  - Gồm cả lớp cắt theo nhóm và mặt nạ nhóm. Màn hình chưa vẽ mặt nạ, hiệu ứng và chế độ hòa trộn của nhóm, xem việc số 9 bên dưới.
- [ ] Kiểm thử mở, chỉnh và lưu qua lại với bộ tệp mẫu Photoshop CC, gồm chữ, vector, layer style, Smart Object, Smart Filter và mask.
  - Mới kiểm bằng `ag-psd` với tệp tự tạo. Cần người có Photoshop làm theo `docs/photoshop-checklist.md`.
- [x] Bổ sung khả năng xử lý PSB nếu cần làm việc với tài liệu vượt giới hạn PSD hiện tại. PSB hiện chưa được hỗ trợ như tài liệu chính.
  - Mở được PSB trong cùng giới hạn với PSD, luôn lưu thành PSD.

**Hoàn thành khi:** bộ mẫu được mở và xuất lại không mất cấu trúc hoặc nội dung đã cam kết hỗ trợ, các sai khác hiển thị được ghi lại và có cảnh báo trong UI.

### P1 — Hoàn thiện CMYK và quy trình in

- [x] Thêm kiểm thử profile ICC nhiều loại với intent, black point compensation và dữ liệu kênh alpha.
  - Dùng một hồ sơ CMYK tự tạo và hồ sơ của macOS. Chưa thử hồ sơ của nhà in.
- [x] Kiểm tra trường hợp chỉnh lớp CMYK, đổi kích thước, mask, opacity và xuất lại. Kênh mực gốc hiện được giữ cho nền và lớp ảnh thường chưa sửa khi kích thước, profile tương ứng.
  - Cọ, cắt, lật và xoay 90 độ giữ mực của phần chưa sửa. Chỉnh màu, xoay lệch, đổi kích thước và tách nền chuyển lại mực.
- [x] Hoàn thiện quản lý profile khi người dùng chuyển qua lại giữa profile nhúng và ICC nhà in đã chọn.
  - Hộp thoại luôn ghi hồ sơ sẽ được dùng và nhúng.
- [ ] Kiểm thử file PSD CMYK trên Photoshop và quy trình proof với nhà in. Hiện chuyển đổi được kiểm tra bằng LittleCMS và profile cục bộ, chưa xác nhận bản in vật lý.
  - Chưa làm được, cần Photoshop và nhà in.
- [x] Duy trì nhãn “ước lượng” và cảnh báo khi xuất CMYK không có ICC. Không có profile, màu chuyển đổi chỉ là gần đúng.
  - Có kiểm thử.

**Hoàn thành khi:** các tệp kiểm thử có profile xác định được round-trip trong Photoshop, profile được nhúng chính xác và bản proof được đối chiếu với đầu ra in.

### P2 — Mở rộng Camera Raw và RAW

- [ ] Mở rộng bộ ảnh RAW theo hãng máy, kiểu nén, profile camera và độ sâu cảm biến.
  - Mới có tệp DNG tự tạo. Cần ảnh RAW thật được phép dùng từ nhiều hãng máy.
- [ ] Đánh giá các giới hạn dung lượng và bộ nhớ với ảnh lớn. RAW hiện có giới hạn tệp, số điểm ảnh và phụ thuộc trình duyệt.
  - **Đã làm:** hiện giới hạn trong ứng dụng, giảm bộ nhớ khi giải mã, tính bộ đệm 16 bit vào lịch sử hoàn tác. **Còn lại:** đo với RAW thật và trên điện thoại.
- [ ] Kiểm thử bảo toàn thông số Camera Raw khi sửa, nhân bản, lưu nháp và xuất PSD trên nhiều tệp thật.
  - Đã kiểm với tệp tự tạo, chưa kiểm với tệp thật.
- [x] Bổ sung hướng dẫn về metadata riêng tư khi nhúng RAW gốc vào PSD.
  - Có trong hộp thoại xuất và README.

**Hoàn thành khi:** bộ RAW đại diện theo hãng máy chạy ổn định, lỗi giải mã có thông báo rõ, dữ liệu Camera Raw và nguồn gốc được giữ theo thiết kế.

### P2 — Làm rõ giới hạn và hướng dẫn trong UI

- [x] Hiển thị chính xác công cụ nào sẽ khiến một phần xuất xuống 8 bit.
  - Hộp thoại xuất nêu tên công cụ.
- [x] Tóm tắt các giới hạn của PSD và RAW tại lúc mở hoặc xuất, thay vì chỉ ghi trong tài liệu.
  - Có ở màn hình đầu và hộp thoại xuất.
- [x] Thêm giải thích ngắn về ICC nhà in, proof màu giấy, profile nhúng và profile chưa chọn.
  - Có trong phần xem thử màu in.
- [x] Thêm luồng khôi phục khi profile, Smart Object liên kết hoặc phông chữ không có trên máy.
  - Có cho hồ sơ màu, Smart Object thiếu nguồn và phông chữ thiếu.

**Hoàn thành khi:** người mới biết trước điều gì sẽ được giữ, điều gì có thể thay đổi và cách xử lý cảnh báo trước khi tải file.

### P3 — Hoàn thiện kiểm chứng và bảo trì

- [x] Xây dựng bộ PSD mẫu hợp pháp, có thể chia sẻ, bao phủ các tính năng chính của Photoshop CC.
  - `npm run samples` tạo 16 PSD và 1 PSB. Tệp do `ag-psd` ghi, không phải do Photoshop lưu.
- [ ] Thêm bài kiểm tra mở và xuất PSD bằng Photoshop CC trong môi trường có Photoshop, bên cạnh kiểm thử nội bộ bằng `ag-psd`.
  - Mới có danh sách làm bằng tay trong `docs/photoshop-checklist.md`.
- [x] Theo dõi dung lượng bundle sau khi thêm LittleCMS và tách phần proof thành tải động nếu giúp tải ứng dụng ban đầu nhanh hơn.
  - CI chặn khi vượt 265 kB nén. Hiện là 250,7 kB. Phần proof không tách riêng vì chỉ bớt được 1,9 kB.
- [x] Tạo ma trận trình duyệt, hệ điều hành, GPU và profile màu đã kiểm tra.
  - Có trong `docs/compatibility.md`. Phần lớn tổ hợp vẫn ghi Chưa kiểm tra.

## So sánh với Photoshop CC và việc làm tiếp

Lập ngày 24/12/2026. Phần Photoshop lấy từ tài liệu của Adobe, phần lớn qua tóm tắt kết quả tìm kiếm vì trang helpx chặn đọc tự động. **Chưa mở Photoshop để đối chiếu.** Phần Lên Màu lấy từ mã nguồn trên nhánh `main`.

| Nhóm | Photoshop có | Lên Màu đã có | Còn thiếu |
|------|--------------|---------------|-----------|
| Chọn vùng | Select Subject, Object Selection, Color Range, Select and Mask, lưu vùng chọn | Tách chủ thể, chấm chọn vật thể, làm mềm và khử màu viền | Chọn theo màu, lưu vùng chọn |
| Sửa ảnh | Healing, Remove, Patch, Clone Source xoay và phóng, Dodge/Burn, Liquify theo khuôn mặt | Xóa mụn, xóa vật thể bằng AI trên máy, cắt và dán, nhân bản có xoay và phóng nguồn, cọ làm sáng/tối, nắn, chỉnh từng khuôn mặt, khóa vùng | Lật nguồn nhân bản |
| Màu | Curves, Levels, Hue/Saturation, Match Color, LUT, Histogram, cảnh báo ngoài dải màu | 13 thanh chỉnh, 6 dải màu, histogram, cân màu album, 15 kiểu lớp chỉnh màu, Camera Raw theo lớp, mở tệp LUT, cảnh báo màu ngoài dải in | Match Color cho một vùng chọn |
| Lớp | Blend If, nhóm, Smart Object, Smart Filter, liên kết, căn hàng, Layer Comps | Lớp, mặt nạ, hiệu ứng, Smart Object, Smart Filter, đọc, ghi và xem trước nhóm có mặt nạ, mặt nạ theo chủ thể, đường gióng | Xem trước hiệu ứng của nhóm, căn hàng nhiều lớp |
| Biến đổi | Warp, Puppet Warp, Perspective Warp, Lens Correction | Cắt, xoay, nắn thẳng, lật | Chỉnh phối cảnh, sửa méo ống kính |
| Chữ và hình | OpenType, kiểu đoạn, chữ theo đường, Pen | Chữ nhiều kiểu trong một lớp, sửa điểm vector | Chữ theo đường, phép hợp hình |
| Quy trình | Actions, Batch, bút cảm ứng lực, AVIF, nhúng bản quyền | Preset, áp màu cả album, xuất ZIP, tự lưu nháp, lực bút | Nhúng thông tin bản quyền |

### Việc làm tiếp, theo thứ tự

- [x] **1. Mở tệp LUT.** Nút chọn tệp `.cube` hoặc `.3dl` khi tạo lớp chỉnh màu. Bộ đọc đã có, chỉ dùng cho PSD. Công sức: nhỏ. Tệp: `adjustment.js`, `AdjustmentControls.jsx`. Xong khi: tệp hợp lệ đổi màu ảnh, tệp hỏng hoặc quá 65 điểm báo lỗi rõ, xuất PSD rồi mở lại còn bảng màu. *Đã làm. Giới hạn thêm 16 MB mỗi tệp.*
- [x] **2. Lớp chỉnh màu chỉ cho chủ thể hoặc chỉ cho nền.** Dùng kết quả tách nền làm mặt nạ của lớp. Công sức: vừa. Tệp: `AdjustmentControls.jsx`, `DesignPanel.jsx`, `App.jsx`. Xong khi: chỉ vùng đã chọn đổi màu trên màn hình, trong JPG và PSD, và vẫn sửa được bằng cọ. *Đã làm. Nếu ảnh bên dưới đổi trong lúc AI chạy thì không áp mặt nạ và báo lại. Mặt nạ không đi theo khi cắt, xoay hoặc nắn ảnh sau đó.*
- [x] **3. Cọ làm sáng và làm tối (Dodge/Burn).** Chọn vùng tối, trung gian hoặc sáng, và độ mạnh. Công sức: vừa. Tệp: `inpaint.js` hoặc tệp cọ mới, `PortraitPanel.jsx`, `App.jsx`. Xong khi: nét chồng nhau không tạo vệt, hoàn tác được, PSD 16 bit giữ mức màu. *Đã làm.*
- [x] **4. Lực bút.** Bút cảm ứng đổi độ mạnh cọ, chuột và ngón tay giữ như cũ. Công sức: nhỏ. Tệp: `CanvasStage.jsx`, `App.jsx`. Xong khi: lực 0,2 và 1,0 cho kết quả khác nhau trong kiểm thử, chuột không đổi. Cần thử thêm trên bút thật. *Đã làm, đủ độ mạnh từ lực 0,5 vì bút không có cảm biến báo 0,5. Còn thiếu: thử trên bút thật.*
- [x] **5. Làm mờ chính xác khi trình duyệt không có bộ lọc canvas.** Cách thay thế hiện lệch tới 66/255 so với Gauss. Công sức: nhỏ. Tệp: `canvasBlur.js`. Xong khi: sai lệch tối đa 4/255 so với Gauss tính trực tiếp, không chậm hơn đáng kể. *Đã làm. Mặt nạ mềm ở 24 MP mất khoảng 0,4 đến 0,6 giây trên máy phát triển. Còn thiếu: đo trên Safari.*
- [x] **6. Đường gióng khi kéo lớp.** Hít vào giữa và mép trang. Công sức: vừa. Tệp: `LayerHandles.jsx`. Xong khi: hít trong 6 px màn hình, có đường báo, giữ Alt để tắt. *Đã làm.*
- [x] **7. Xoay và phóng nguồn nhân bản.** Công sức: vừa. Tệp: `inpaint.js`, `originMap.js`, `ErasePanel.jsx`. Xong khi: kết quả khớp phép xoay tính trực tiếp, PSD 16 bit giữ mức màu. *Đã làm, góc -180° đến 180°, cỡ 50% đến 200%.*
- [x] **8. Chỉnh màu 16 bit không làm đứng trang.** Hiện đứng khoảng 0,8 đến 1,1 giây ở 24 MP. Công sức: nhỏ. Tệp: `depth.js` hoặc `edit16.js`. Xong khi: không lần nào đứng quá 0,2 giây, kết quả giống từng giá trị. *Đã làm. Lần đứng dài nhất của bước chỉnh màu đo được ở 24 MP là 139 ms. Bước xoay ảnh vẫn đứng khoảng 0,3 giây và nắn thẳng khoảng 1 giây, chưa chia nhỏ.*
- [x] **9. Xem trước mặt nạ của nhóm PSD.** Công sức: lớn. Tệp: `layers.js`. Xong khi: màn hình, ảnh gộp 8 bit và 16 bit khớp nhau với tài liệu có mặt nạ nhóm. *Đã làm, kể cả chế độ hòa trộn của nhóm và nhóm Normal giữ hòa trộn bên trong. Chưa tính độ mềm, mật độ của mặt nạ và hiệu ứng của nhóm, có cảnh báo. So trên hàng nghìn tài liệu ngẫu nhiên, ba bản khớp nhau khi không đổi độ hiện. Còn khoảng 0,2% lượt xuất mở lại bị lệch khi độ hiện của lớp được tăng vượt mức của nhóm, bản lưu có cảnh báo. Bản nháp cũ không ghi khổ PSD gốc nên không xem trước mặt nạ nhóm, hãy mở lại PSD.*
- [x] **10. Cảnh báo màu ngoài dải in.** Tô vùng màu mà ICC nhà in không in được trong phần xem thử. Công sức: nhỏ. Tệp: `PrintProof.jsx`, `printColor.js`. Xong khi: dùng đúng ICC đang chọn và tắt bật được. *Đã làm. Tô hồng chỗ lệch hơn 6 đơn vị Lab khi chuyển sang mực và về lại, tính trên ảnh xem thử cạnh dài 480 px.*

### Không nên làm lúc này

- **Generative Fill và các tính năng AI trên máy chủ:** cần máy chủ và phải gửi ảnh đi, trái với cách làm mọi việc trên máy người dùng.
- **Artboard, tài liệu đám mây, Actions, in trực tiếp:** nhiều công sức, ít giúp người sửa ảnh chân dung.
- **Puppet Warp, Perspective Warp, chữ theo đường:** công sức lớn. Nên chờ có người dùng cần.
- **Xuất AVIF:** chưa làm vì không phải trình duyệt nào cũng nén được từ canvas, và bộ nén riêng làm tăng dung lượng tải.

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

