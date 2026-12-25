# Kế hoạch hoàn thiện Lên Màu

Cập nhật: 25/12/2026
Cơ sở: nhánh `main`, gồm phần thay đổi làm sau commit `b889dc7`.

## Mục tiêu

Hoàn thiện độ chính xác màu và khả năng trao đổi PSD, đồng thời làm rõ các giới hạn cho người mới. Mục tiêu tương thích Photoshop CC là giữ được nội dung và khả năng chỉnh sửa trong các luồng đã kiểm thử, không cam kết mọi tính năng Photoshop hoạt động giống hệt.

## Việc còn lại

### P0 — Bảo toàn 16 bit trong toàn bộ luồng chỉnh sửa

- [x] Chuyển thao tác cọ, tẩy, chữa vùng da và nắn ảnh sang lưu dữ liệu gốc 16 bit end-to-end. Hiện bản làm việc tương tác có thể ghi mẫu 8 bit rồi áp lại lên ảnh 16 bit.
  - **Đã làm:** phần được di chuyển (nhân bản, cắt và dán, nắn) và cọ mịn da được tính lại trên ảnh 16 bit khi xuất, kể cả Adobe RGB và Display P3. Vùng xóa vật thể ghi lại từng điểm được chép từ đâu nên cũng đọc lại mẫu 16 bit. Nội dung mới sinh ra ở vùng phẳng được làm mượt, hết vệt bậc màu. **Giới hạn còn lại:** chi tiết mới sinh ra (xóa mụn, xóa bằng AI) chỉ có 8 bit vì không có nguồn 16 bit, có cảnh báo. Ảnh Adobe RGB và Display P3 có thể lệch bản xem trước ở vài điểm viền tách nền, rõ hơn khi màu rất rực.
- [x] Nâng mặt nạ vẽ mới, mặt nạ cắt và thay nền lên 16 bit. Hiện các thao tác này có thể làm mất độ chuyển sắc hoặc khiến nền PSD gộp dùng dữ liệu thấp hơn.
  - **Đã làm:** mặt nạ vẽ trên lớp, cắt xoay, nền trong suốt, nền một màu và nền xóa phông tính ở 16 bit. Đường viền tách nền có màu và độ trong suốt tính ở 16 bit, hình dạng khớp bản xem trước. **Giới hạn còn lại:** ảnh nền lấy từ tệp là 8 bit, có cảnh báo.
- [x] Nâng chữ, hình và một số công cụ đồ họa lên quy trình 16 bit, hoặc phát cảnh báo cụ thể khi xuất.
  - Chữ và hình vẫn dựng ở 8 bit. Hộp thoại xuất ghi rõ phần nào dùng 8 bit.
- [x] Kiểm tra PSD 16 bit có adjustment, mask, blend mode và hiệu ứng cùng lúc. Hiện một số tổ hợp dùng ảnh xem trước 8 bit cho ảnh gộp dù lớp riêng vẫn được giữ.
  - Có kiểm thử tự động cho các tổ hợp này, kể cả nhóm lồng nhau. Trường hợp chưa tính được sẽ dùng ảnh 8 bit kèm cảnh báo.

**Hoàn thành khi:** kiểm thử so sánh dữ liệu trước và sau thao tác cho thấy ảnh nền, alpha và mask giữ được độ sâu, đồng thời cảnh báo chỉ xuất hiện với trường hợp thật sự cần giảm độ chính xác.

### P1 — Tăng độ trung thực khi đọc và ghi PSD

- [x] Xử lý thêm adjustment layer Photoshop và hiển thị gần bản gốc hơn. Một số loại hiện chỉ được giữ để xuất lại, chưa xem trước hoặc chỉnh được trong ứng dụng.
  - Xem trước 16 loại, tạo mới được 15 loại. Năm loại thêm vào chỉ gần đúng so với Photoshop.
- [x] Mở rộng các chế độ hòa trộn, clipping, vector mask và hiệu ứng lớp trong ảnh gộp 16 bit.
  - Gồm cả lớp cắt theo nhóm và mặt nạ nhóm. Màn hình cũng vẽ mặt nạ, hiệu ứng và chế độ hòa trộn của nhóm, xem việc số 9 và 18 bên dưới.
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

- [x] Mở rộng bộ ảnh RAW theo hãng máy, kiểu nén, profile camera và độ sâu cảm biến.
  - Đã thử 13 tệp thật (giấy phép CC0) của 11 hãng, từ 8 đến 16 bit, nén và không nén. Cả 13 tệp đều mở được. Danh sách ở `docs/compatibility.md`, tệp ảnh không nằm trong kho mã.
- [ ] Đánh giá các giới hạn dung lượng và bộ nhớ với ảnh lớn. RAW hiện có giới hạn tệp, số điểm ảnh và phụ thuộc trình duyệt.
  - **Đã làm:** hiện giới hạn trong ứng dụng, giảm bộ nhớ khi giải mã, tính bộ đệm 16 bit vào lịch sử hoàn tác. Mở được PSD tới 320 MiB (trước là 128 MiB), nên tệp 16 bit một lớp 24 triệu điểm ảnh do ứng dụng xuất ra mở lại được. Xoay và nắn thẳng ảnh lớn khi xuất không còn làm đứng trang. Hai lớp 16 bit phủ kín 24 triệu điểm ảnh vẫn vượt giới hạn bộ nhớ giải mã (nay là 512 MB). Đã đo với RAW thật: ảnh 26 triệu điểm ảnh (Fujifilm X-S10) mở mất 18 giây, bộ nhớ của trang cao nhất khoảng 1,3 GB khi mở, 2,1 GB khi xuất PSD và 3,1 GB khi mở lại PSD. PSD được ghi ở luồng nền, nên lúc trang đứng lâu nhất khi xuất ảnh 12 triệu điểm ảnh giảm từ 6,6 xuống 1,2 giây. Ảnh gốc quá lớn được thu nhỏ vừa đủ, không còn tụt về bản đang chỉnh. Đổi lại, xuất PSD từ RAW 26 triệu điểm ảnh cần nhiều bộ nhớ hơn: cả trình duyệt cao nhất 4,3 GB, trước là 2,3 GB khi chỉ xuất 2400×1602. **Còn lại:** đo trên điện thoại.
- [x] Kiểm thử bảo toàn thông số Camera Raw khi sửa, nhân bản, lưu nháp và xuất PSD trên nhiều tệp thật.
  - Trên cả 13 tệp: chỉnh 38 thanh trượt, nhân đôi lớp, tạo bản liên kết, tải lại bản nháp, xuất và mở lại PSD. Thông số giữ nguyên và tệp RAW nhúng giống hệt bản gốc từng byte.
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
  - `npm run samples` tạo 21 PSD và 1 PSB. Tệp do `ag-psd` ghi, không phải do Photoshop lưu.
- [ ] Thêm bài kiểm tra mở và xuất PSD bằng Photoshop CC trong môi trường có Photoshop, bên cạnh kiểm thử nội bộ bằng `ag-psd`.
  - Mới có danh sách làm bằng tay trong `docs/photoshop-checklist.md`.
- [x] Theo dõi dung lượng bundle sau khi thêm LittleCMS và tách phần proof thành tải động nếu giúp tải ứng dụng ban đầu nhanh hơn.
  - CI chặn khi vượt 265 kB nén. Hiện là 242,2 kB, vì hộp thoại Xuất ảnh và Chỉnh màu album chỉ tải khi đã có ảnh. Phần proof không tách riêng vì chỉ bớt được 1,9 kB.
- [x] Tạo ma trận trình duyệt, hệ điều hành, GPU và profile màu đã kiểm tra.
  - Có trong `docs/compatibility.md`. Phần lớn tổ hợp vẫn ghi Chưa kiểm tra.

## So sánh với Photoshop CC và việc làm tiếp

Lập ngày 24/12/2026. Phần Photoshop lấy từ tài liệu của Adobe, phần lớn qua tóm tắt kết quả tìm kiếm vì trang helpx chặn đọc tự động. **Chưa mở Photoshop để đối chiếu.** Phần Lên Màu lấy từ mã nguồn trên nhánh `main`.

| Nhóm | Photoshop có | Lên Màu đã có | Còn thiếu |
|------|--------------|---------------|-----------|
| Chọn vùng | Select Subject, Object Selection, Color Range, Select and Mask, lưu vùng chọn | Tách chủ thể, chấm chọn vật thể, làm mềm và khử màu viền, chọn theo màu cho lớp chỉnh màu, chép mặt nạ giữa các lớp, lưu vùng chọn có tên | Lưu vùng chọn vào PSD |
| Sửa ảnh | Healing, Remove, Patch, Clone Source xoay và phóng, Dodge/Burn, Liquify theo khuôn mặt | Xóa mụn, xóa vật thể bằng AI trên máy, cắt và dán, nhân bản có xoay, phóng và lật nguồn, cọ làm sáng/tối, nắn, chỉnh từng khuôn mặt, khóa vùng | |
| Màu | Curves, Levels, Hue/Saturation, Match Color, LUT, Histogram, cảnh báo ngoài dải màu | 13 thanh chỉnh, 6 dải màu, histogram, cân màu album, 15 kiểu lớp chỉnh màu, Camera Raw theo lớp, mở tệp LUT, cảnh báo màu ngoài dải in, cân màu theo ảnh mẫu cho một vùng | |
| Lớp | Blend If, nhóm, Smart Object, Smart Filter, liên kết, căn hàng, Layer Comps | Lớp, mặt nạ, hiệu ứng, Smart Object, Smart Filter, đọc, ghi và xem trước nhóm có mặt nạ, mặt nạ theo chủ thể, đường gióng theo trang và theo lớp khác, căn nhiều lớp một lượt, xem trước hiệu ứng của nhóm, Blend If, Layer Comps | |
| Biến đổi | Warp, Puppet Warp, Perspective Warp, Lens Correction | Cắt, xoay, nắn thẳng, lật, chỉnh phối cảnh dọc và ngang, sửa méo ống kính bằng tay và theo tên ống kính | Uốn từng vùng |
| Chữ và hình | OpenType, kiểu đoạn, chữ theo đường, Pen | Chữ nhiều kiểu trong một lớp, sửa điểm vector | Chữ theo đường, phép hợp hình |
| Quy trình | Actions, Batch, bút cảm ứng lực, AVIF, nhúng bản quyền | Preset, áp màu cả album, xuất ZIP, tự lưu nháp, lực bút, ghi tác giả và bản quyền | |

### Việc làm tiếp, theo thứ tự

- [x] **1. Mở tệp LUT.** Nút chọn tệp `.cube` hoặc `.3dl` khi tạo lớp chỉnh màu. Bộ đọc đã có, chỉ dùng cho PSD. Công sức: nhỏ. Tệp: `adjustment.js`, `AdjustmentControls.jsx`. Xong khi: tệp hợp lệ đổi màu ảnh, tệp hỏng hoặc quá 65 điểm báo lỗi rõ, xuất PSD rồi mở lại còn bảng màu. *Đã làm. Giới hạn thêm 16 MB mỗi tệp.*
- [x] **2. Lớp chỉnh màu chỉ cho chủ thể hoặc chỉ cho nền.** Dùng kết quả tách nền làm mặt nạ của lớp. Công sức: vừa. Tệp: `AdjustmentControls.jsx`, `DesignPanel.jsx`, `App.jsx`. Xong khi: chỉ vùng đã chọn đổi màu trên màn hình, trong JPG và PSD, và vẫn sửa được bằng cọ. *Đã làm. Nếu ảnh bên dưới đổi trong lúc AI chạy thì không áp mặt nạ và báo lại. Mặt nạ không đi theo khi cắt, xoay hoặc nắn ảnh sau đó.*
- [x] **3. Cọ làm sáng và làm tối (Dodge/Burn).** Chọn vùng tối, trung gian hoặc sáng, và độ mạnh. Công sức: vừa. Tệp: `inpaint.js` hoặc tệp cọ mới, `PortraitPanel.jsx`, `App.jsx`. Xong khi: nét chồng nhau không tạo vệt, hoàn tác được, PSD 16 bit giữ mức màu. *Đã làm.*
- [x] **4. Lực bút.** Bút cảm ứng đổi độ mạnh cọ, chuột và ngón tay giữ như cũ. Công sức: nhỏ. Tệp: `CanvasStage.jsx`, `App.jsx`. Xong khi: lực 0,2 và 1,0 cho kết quả khác nhau trong kiểm thử, chuột không đổi. Cần thử thêm trên bút thật. *Đã làm, đủ độ mạnh từ lực 0,5 vì bút không có cảm biến báo 0,5. Còn thiếu: thử trên bút thật.*
- [x] **5. Làm mờ chính xác khi trình duyệt không có bộ lọc canvas.** Cách thay thế hiện lệch tới 66/255 so với Gauss. Công sức: nhỏ. Tệp: `canvasBlur.js`. Xong khi: sai lệch tối đa 4/255 so với Gauss tính trực tiếp, không chậm hơn đáng kể. *Đã làm. Mặt nạ mềm ở 24 MP mất khoảng 0,4 đến 0,6 giây trên máy phát triển. Còn thiếu: đo trên Safari.*
- [x] **6. Đường gióng khi kéo lớp.** Hít vào giữa và mép trang. Công sức: vừa. Tệp: `LayerHandles.jsx`. Xong khi: hít trong 6 px màn hình, có đường báo, giữ Alt để tắt. *Đã làm.*
- [x] **7. Xoay và phóng nguồn nhân bản.** Công sức: vừa. Tệp: `inpaint.js`, `originMap.js`, `ErasePanel.jsx`. Xong khi: kết quả khớp phép xoay tính trực tiếp, PSD 16 bit giữ mức màu. *Đã làm, góc -180° đến 180°, cỡ 50% đến 200%.*
- [x] **8. Chỉnh màu 16 bit không làm đứng trang.** Hiện đứng khoảng 0,8 đến 1,1 giây ở 24 MP. Công sức: nhỏ. Tệp: `depth.js` hoặc `edit16.js`. Xong khi: không lần nào đứng quá 0,2 giây, kết quả giống từng giá trị. *Đã làm. Lần đứng dài nhất của bước chỉnh màu đo được ở 24 MP là 139 ms. Bước xoay ảnh và nắn thẳng cũng đã chia nhỏ: lần đứng dài nhất đo bằng Node ở 24 MP là 11 ms và 35 ms (trước là 316 ms và 839 ms).*
- [x] **9. Xem trước mặt nạ của nhóm PSD.** Công sức: lớn. Tệp: `layers.js`. Xong khi: màn hình, ảnh gộp 8 bit và 16 bit khớp nhau với tài liệu có mặt nạ nhóm. *Đã làm, kể cả chế độ hòa trộn của nhóm và nhóm Normal giữ hòa trộn bên trong. Chưa tính độ mềm, mật độ của mặt nạ và hiệu ứng của nhóm, có cảnh báo. So trên hàng nghìn tài liệu ngẫu nhiên, ba bản khớp nhau khi không đổi độ hiện. Còn khoảng 0,2% lượt xuất mở lại bị lệch khi độ hiện của lớp được tăng vượt mức của nhóm, bản lưu có cảnh báo. Bản nháp cũ không ghi khổ PSD gốc nên không xem trước mặt nạ nhóm, hãy mở lại PSD.*
- [x] **10. Cảnh báo màu ngoài dải in.** Tô vùng màu mà ICC nhà in không in được trong phần xem thử. Công sức: nhỏ. Tệp: `PrintProof.jsx`, `printColor.js`. Xong khi: dùng đúng ICC đang chọn và tắt bật được. *Đã làm. Tô hồng chỗ lệch hơn 6 đơn vị Lab khi chuyển sang mực và về lại, tính trên ảnh xem thử cạnh dài 480 px.*
- [x] **11. Lật nguồn nhân bản.** Công sức: nhỏ. Tệp: `inpaint.js`, `ErasePanel.jsx`. Xong khi: kết quả khớp phép lật tính trực tiếp, PSD 16 bit giữ mức màu. *Đã làm. Lật dọc là lật ngang rồi xoay 180°.*
- [x] **12. Ghi tác giả và bản quyền vào tệp xuất.** Công sức: nhỏ. Tệp: `credit.js`, `ExportModal.jsx`. Xong khi: JPG, PNG, WebP và PSD mang thông tin này và vẫn mở được. *Đã làm, bằng XMP. Bộ đọc ảnh của macOS đọc đúng cả JPG, PNG và WebP. Không ghi khi sao chép ảnh vào bộ nhớ tạm. Chưa mở bằng Photoshop hoặc Lightroom.*
- [x] **13. Căn hàng giữa các lớp.** Công sức: nhỏ. Tệp: `layers.js`, `LayerHandles.jsx`. Xong khi: lớp đang kéo hít vào mép và giữa của lớp khác trong 6 px màn hình, có đường báo, giữ Alt để tắt. *Đã làm. Nút căn nhiều lớp một lượt có ở việc 40.*
- [x] **14. Chỉnh phối cảnh.** Công sức: vừa. Tệp: `perspective.js`, `CropPanel.jsx`. Xong khi: đường chụm lại thành thẳng đứng, bản xem trước khớp kết quả, hoàn tác được, PSD 16 bit tính từ ảnh 16 bit. *Đã làm, hai thanh trượt dọc và ngang trong Cắt & Xoay. Ảnh giữ kích thước, phần mép bị đẩy ra ngoài được cắt bỏ. Khi xem trước, lớp, chữ và khung tạm ẩn vì chỉ ảnh nền thay đổi. Không tự dò đường thẳng. PSD CMYK chuyển lại toàn bộ mực của nền.*
- [x] **15. Lớp chỉnh màu chỉ cho một màu.** Công sức: nhỏ. Tệp: `subjectMask.js`, `lab.js`, `DesignPanel.jsx`. Xong khi: chạm một màu thì chỉ vùng màu đó đổi, có trong PSD, hoàn tác được. *Đã làm. Mỗi lần chạm thay mặt nạ cũ, trừ khi bật Cộng thêm (mục 17).*
- [x] **16. Sửa méo ống kính.** Công sức: nhỏ. Tệp: `perspective.js`, `CropPanel.jsx`. Xong khi: đường thẳng bị ống kính bẻ cong trở lại thẳng, bản xem trước khớp kết quả, hoàn tác được. *Đã làm, thanh trượt Méo ống kính cạnh hai thanh phối cảnh, chỉnh bằng tay. Không đọc tên ống kính, không sửa viền màu.*
- [x] **17. Cộng dồn nhiều màu.** Công sức: nhỏ. Tệp: `subjectMask.js`, `DesignPanel.jsx`. Xong khi: bật Cộng thêm rồi chạm màu thứ hai thì cả hai vùng cùng đổi, giữ phần đã tô, hoàn tác được. *Đã làm. Phần đã tô được gộp vào mặt nạ mới. Muốn bớt một màu thì dùng Tô ẩn hoặc hoàn tác.*
- [x] **18. Xem trước hiệu ứng của nhóm PSD.** Công sức: vừa. Tệp: `layers.js`, `layerEffects.js`. Xong khi: bóng, viền, màu phủ của nhóm hiện trên màn hình và khớp ảnh gộp 16 bit. *Đã làm. Cách vẽ gần đúng như hiệu ứng của lớp đơn, riêng viền của lớp mờ trong nhóm được tính như ảnh gộp 16 bit. Nhóm Pass Through chứa nhóm Normal có lớp chỉnh màu cũng bị coi là hòa trộn với nền, nên chưa vẽ hiệu ứng. Lớp được tăng độ hiện vượt nhóm thì độ hiện của nhóm chuyển vào từng lớp khi xuất, nên bóng trong tệp có thể khác ảnh xem trước. Sửa thêm màu phủ trên phần bán trong suốt, trước đây nhạt hơn đúng ra, cả ở lớp đơn. Lớp dừng ngay ngoài mép trang có thể lệch vài điểm ảnh ở mép. Nhóm vừa có lớp dừng đúng mép trang vừa có lớp vượt ra ngoài thì thiếu viền trong ở mép đó. Bản nháp cũ không ghi khổ trang của nhóm thì giữ nguyên hình cũ. Nhóm có lớp bên trong hòa trộn với phần nằm dưới nhóm (lớp chỉnh màu trong nhóm Pass Through) thì chưa vẽ hiệu ứng và có cảnh báo khi mở. Họa tiết phủ chưa vẽ được. Ở ảnh gộp 16 bit, màu phủ trên phần bán trong suốt vẫn nhuộm cả bóng nằm bên dưới (có từ trước). Fill Opacity của nhóm làm mờ cả hiệu ứng, như ở lớp đơn. Nhóm phủ kín trang 24 MP vẽ lại mất khoảng 11 giây khi vẽ bằng phần mềm, tương đương lớp đơn cùng hiệu ứng.*

### Đợt tiếp theo

Việc 1 đến 28, 32 và 33 đã làm xong. Phần còn lại xếp theo thứ tự nên làm. Việc 20 đến 28, 32 và 33 chưa đưa lên `main`.

**Chốt phần đã làm**

- [x] **19. Đưa phần đang có lên `main`.** *Đã gộp ngày 25/12/2026.* Lưu ý khi xem lại: bản sửa cuối (viền của lớp mờ trong nhóm, cảnh báo lớp chồng nhau trong nhóm lồng) làm sau hai vòng rà soát độc lập, mới có kiểm thử tự động.

**Sửa sai lệch đã biết**

- [x] **20. Màu phủ trong ảnh gộp 16 bit không nhuộm bóng.** Công sức: nhỏ. Tệp: `effects16.js`. Lớp bán trong suốt có cả màu phủ và bóng lệch tới 64/255 so với màn hình. Xong khi: hai bản lệch không quá 2/255 ở lớp đơn và nhóm. *Đã làm. Đo trên Chromium: màn hình, PSD 8 bit và 16 bit khớp trong 2/255 ở lớp đơn và nhóm bán trong suốt.*
- [x] **21. Viền của lớp đơn có phần bán trong suốt.** Công sức: nhỏ. Tệp: `layerEffects.js`. Dùng lại cách tính viền đã có cho nhóm (`translucentOutline`). Xong khi: viền trong không lan vào giữa lớp, lớp đặc giữ nguyên từng điểm ảnh. *Đã làm. Chỉ dùng cách tính mới khi lớp có vùng bán trong suốt đều màu từ 3×3 điểm ảnh hoặc chuyển dần từ 5×5. So 808 hình, chữ và ảnh tách nền với bản trước: giống từng điểm ảnh. Ảnh tách nền phóng to tới 4 lần cũng giống, từ 6 lần có thể khác vì mép đã nhòe. Ảnh có sẵn độ trong suốt rất nhẹ (alpha 224 đến 254) vẫn bị viền trong tô đầy trên màn hình như trước.*
- [x] **22. Nhóm Normal giữ hòa trộn bên trong thì nhóm ngoài vẫn có hiệu ứng.** Công sức: nhỏ. Tệp: `layers.js`, `psdPixels.js`. Xong khi: nhóm Pass Through có bóng, chứa nhóm Normal có lớp chỉnh màu, hiện đủ bóng và không còn cảnh báo sai. *Đã làm, kể cả khi có nhóm Pass Through xen giữa.*
- [x] **23. Vẽ lại nhanh hơn với hiệu ứng phủ kín trang lớn.** Công sức: vừa. Tệp: `layers.js`, `layerEffects.js`. Lớp hoặc nhóm phủ kín 24 MP có viền và bóng mất khoảng 10 đến 13 giây mỗi lần vẽ (vẽ bằng phần mềm, chưa đo GPU). Hướng làm: giữ lại kết quả khi lớp và hiệu ứng không đổi. Xong khi: kéo một lớp khác không vẽ lại hiệu ứng đó. *Đã làm, giữ tối đa 48 triệu điểm ảnh (khoảng 192 MB) trong 2 phút, không giữ khi xuất tệp hay khi chuyển sang ảnh khác. Đo ở 24 MP bằng phần mềm: kéo lớp khác mất khoảng 0,3 đến 0,4 giây, trước là 12 đến 13 giây. Lần vẽ đầu và khi đổi chính hiệu ứng đó vẫn chậm như cũ. Khi vừa chuyển sang một lớp lớn khác có thể phải vẽ lại thêm một lần.*

**Tính năng còn thiếu so với Photoshop**

- [x] **24. Lưu và dùng lại mặt nạ.** Công sức: nhỏ. Tệp: `DesignPanel.jsx`, `subjectMask.js`. Chép mặt nạ của lớp này sang lớp khác, có thể đảo ngược. Xong khi: hai lớp có cùng vùng, sửa một bên không đổi bên kia, có trong PSD, hoàn tác được. *Đã làm, có ở mục Mặt nạ lớp khi một lớp khác có mặt nạ. Hai lớp cùng khung thì nét cọ và độ mềm vẫn sửa được, khác khung hoặc đảo ngược thì mặt nạ thành ảnh 8 bit. Mặt nạ đang tắt khi chép sang sẽ được bật. Mặt nạ vector chưa chép được.*
- [x] **25. Blend If.** Công sức: vừa. Tệp: `psdImport.js`, `layers.js`, `psdPixels.js`. Mã hiện chưa đọc thông số này. Bước đầu là giữ nguyên khi mở rồi lưu PSD và báo cho người dùng, sau đó mới xem trước và chỉnh. Xong khi: thông số không mất qua một lượt mở và lưu, màn hình khớp ảnh gộp 16 bit. *Đã làm, có ở cuối phần chỉnh của lớp. Xem trước theo độ sáng chung và theo từng kênh màu, chỉnh được phần độ sáng chung. So 150 tài liệu ngẫu nhiên, màn hình và ảnh gộp 16 bit lệch không quá 5/255 ở chỗ chuyển mềm. Blend If của nhóm và kênh màu CMYK chỉ được giữ, chưa xem trước, có cảnh báo. Thứ tự kênh trong tệp, cách tính ở chỗ trong suốt và với hiệu ứng lớp là suy đoán, cần đối chiếu Photoshop (việc 29).*
- [x] **26. Cân màu cho một vùng.** Công sức: vừa. Tệp: `AlbumColorModal.jsx`, `useColorStudio.js`. Cân màu theo ảnh mẫu nhưng chỉ áp trong mặt nạ, ví dụ chỉ nền hoặc chỉ áo. Xong khi: phần ngoài mặt nạ không đổi, PSD giữ được dưới dạng lớp chỉnh màu. *Đã làm bằng lớp chỉnh màu: tạo mặt nạ (chủ thể, nền, một màu, hoặc chép từ lớp khác) rồi chọn Lấy màu theo ảnh mẫu. Kết quả là đường cong cho từng kênh đỏ, xanh lá, xanh dương, sửa tiếp được và Độ mạnh giảm được hiệu ứng. Chỉ đo phần lớp thật sự tác động, tính cả lớp bị cắt theo và mặt nạ của nhóm. Không thêm vào cửa sổ Cân màu album. Ứng dụng nối các điểm bằng đoạn thẳng, Photoshop vẽ đường cong mềm nên có thể lệch nhẹ.*
- [x] **27. Xem trước họa tiết phủ (Pattern Overlay).** Công sức: vừa. Tệp: `pattern.js`, `layerEffects.js`, `effects16.js`. Xong khi: màn hình và ảnh gộp 16 bit cùng vẽ họa tiết đúng tỉ lệ. *Đã làm, cả viền dùng họa tiết và hiệu ứng của nhóm, chỉnh được độ đậm và cỡ. Trước đây ảnh của họa tiết bị mất khi lưu PSD, nay giữ được. Trên Chromium, 15 kiểu lệch không quá 3/255. Sửa thêm: màn hình nay tính chế độ hòa trộn của màu phủ, chuyển sắc và họa tiết. Thêm họa tiết từ ảnh có ở việc 42. Khi lưu PSD thu nhỏ mà lớp rơi vào nửa điểm ảnh, họa tiết trong ảnh gộp có thể lệch so với màn hình, viền cũng vậy từ trước. Điểm bắt đầu của họa tiết gắn với lớp là suy đoán, cần đối chiếu Photoshop (việc 29, tệp mẫu `patterns.psd`).*
- [x] **34. Ảnh lớn nhanh hơn và ít tốn bộ nhớ hơn.** Tệp: `layerEffects.js`, `pako.js`, `psd16.js`, `psdImport.js`, `canvasBlur.js`, `mask16.js`, `useBrushStrokes.js`, `useExport.js`. *Đã làm. Đo bằng Chrome dùng GPU của Apple M1 Pro:*
  - Hiệu ứng lớp ở 24 MP: một hiệu ứng mất 50 đến 210 ms, bật tất cả khoảng 0,4 giây. Bóng lụa cùng viền giảm từ 1,3 xuống 0,3 giây, vì trình duyệt không còn đưa vùng vẽ ra khỏi GPU khi đọc điểm ảnh. Vì vậy không thêm chế độ xem trước cỡ nhỏ.
  - PSD 16 bit 15 MP có hai lớp và một mặt nạ: lưu từ 11,0 xuống khoảng 6,1 giây, tệp to hơn khoảng 6%. Mở lại dùng tối đa khoảng 1,6 GB thay vì 1,9 GB, vì ảnh xem trước của từng lớp chỉ tạo khi cần và được giải phóng ngay. Ảnh gốc 16 bit đang mở vẫn phải nằm trong bộ nhớ.
  - PSD có mặt nạ mềm ở 15 MP: mở từ 2,0 xuống 1,6 giây, không có mặt nạ mềm là 1,2 giây.
  - Nét cọ và phần xuất ảnh tách khỏi `App.jsx`, cách hoạt động giữ nguyên.
  - Hộp thoại tải lỗi thì bấm Thử lại được, không cần tải lại trang. Thiếu bộ nhớ khi mở PSD vẫn được báo đúng lý do.
  - Giới hạn đã biết: lớp 16 bit rất mịn như dải chuyển màu có thể nén kém hơn trước 2 đến 3 lần, dù cỡ tuyệt đối vẫn nhỏ. Hiệu ứng vẽ bằng GPU lệch nhẹ so với vẽ bằng phần mềm, nhiều nhất 4/255 ở 800 × 600, hình rất nhỏ có dập nổi thì tới 26/255.
  - Mở RAW Fujifilm X-Trans 26 MP (X-S10): từ khoảng 20 xuống 10 giây tính đến lúc hiện bảng Camera Raw, cả ảnh ngang và dọc, bộ nhớ cao nhất của trang vẫn khoảng 1 GB. Bộ đọc chạy tối đa 6 vùng ảnh song song (`rawRegions.js`), điểm ảnh giống cách cũ, trừ mẫu nằm đúng mức trắng trước đây bị LibRaw ghi nhầm thành 0. Điện thoại, máy dưới 8 GB và máy ít hơn 4 nhân vẫn giải mã như cũ. Safari và Firefox không cho biết bộ nhớ nên được coi là đủ. RAW Bayer 26 MP giải mã khoảng 3,3 giây nên không đổi.
  - RAW nay dùng đường cong sRGB. Trước đây `libraw-wasm` bỏ qua `gamm` có 2 giá trị (cần đủ 6) nên ảnh dùng BT.709 và tối hơn, nhất là vùng tối và trung gian. PSD có RAW nhúng khi mở lại cũng được dựng theo đường cong mới.
  - `npm audit` báo `zod` (GHSA-mrhx-c7xc-m3w5) qua `@imgly/background-removal`: không ảnh hưởng, vì lỗi nằm ở kiểm tra mảng còn thư viện chỉ dùng `zod` cho cấu hình cố định không có mảng. Không chạy `npm audit fix --force`, lệnh này hạ thư viện tách nền xuống 1.1.5.
- [x] **33. Độ mềm và mật độ của mặt nạ PSD.** Công sức: vừa. Tệp: `mask16.js`, `layers.js`, `psdPixels.js`, `psdImport.js`, `psdExport.js`. Lớp có mặt nạ dùng Feather hoặc Density mở ra bị cứng mép mà không có cảnh báo, và lưu lại thì mất cả hai thông số. Nhóm thì giữ được nhưng không hiện. Xong khi: màn hình và ảnh gộp 16 bit khớp Photoshop, thông số còn nguyên khi lưu. *Đã làm cho lớp, nhóm và lớp hình, cả mặt nạ vector. Đối chiếu với ảnh gộp do Photoshop lưu trong 12 tệp thật của bộ kiểm thử `psd-tools`: Feather là sigma của Gauss, sai lệch trung bình giảm từ 3 đến 72 xuống dưới 0,4/255 ở 10 tệp, và từ 42 xuống 2,1 ở một tệp lớp hình có đường biên không nằm đúng điểm ảnh. Tệp còn lại có ảnh gộp trắng nên không so được. Lớp hình có Density dưới 100% phủ màu nhạt cả trang như Photoshop, nên khung của lớp rộng bằng trang. Dời lớp đó thì phần màu nhạt dời theo. Lớp như vậy cũng tính là một lớp cỡ trang khi lưu, nên ảnh lớn có thể phải giảm cỡ PSD, có cảnh báo từ 10 MP. Phần của hình mềm nằm ngoài trang hơn 512 px (trên trang rất lớn là mọi phần ngoài trang) không hiện khi kéo hình vào. Kéo điểm neo của hình mềm ra gần mép khung thì phần mềm ở phía đó bị cắt trên màn hình. Hình có viền hoặc tô chuyển màu chỉ giữ thông số của đường vector, có cảnh báo. Sửa hoặc dời lớp thì hình dạng mặt nạ giữ nguyên nhưng thông số được tính thẳng vào mặt nạ. Bản nháp cũ của lớp vẫn hiện mép cứng và xuất đúng như màn hình, tệp 16 bit vẫn giữ thông số nên mở lại sẽ có mép mềm. Bản nháp cũ của nhóm hiện mép mềm ngay. Cần đối chiếu Photoshop (tệp mẫu `soft-masks.psd`).*
- [x] **32. Fill Opacity của lớp.** Công sức: vừa. Tệp: `layerEffects.js`, `effects16.js`, `layers.js`, `psdImport.js`, `psdExport.js`. Lớp Photoshop có Fill 0% và hiệu ứng, ví dụ chữ chỉ có viền, không hiện gì trên màn hình. Xong khi: Fill chỉ làm mờ nội dung của lớp, hiệu ứng giữ nguyên, màn hình khớp ảnh gộp 16 bit, thông số không mất khi lưu. *Đã làm, có thanh Độ hiện nội dung trong Hiệu ứng lớp. Bản nháp cũ vẫn gộp Fill vào độ hiện như trước, mở lại PSD để tách ra. Bóng đổ không hiện bên trong hình, trừ khi tắt Layer Knocks Out Drop Shadow. Fill của nhóm vẫn làm mờ cả hiệu ứng trên màn hình. Cần đối chiếu Photoshop (tệp mẫu `styles-mixed.psd`).*
- [x] **28. Layer Comps.** Công sức: lớn. Tệp: `layerComps.js`, `LayerComps.jsx`, `psdImport.js`, `psdExport.js`. Xong khi: lưu và chuyển được giữa các bộ hiện, ẩn, vị trí lớp. *Đã làm, có trong Thiết kế với tên Phương án thiết kế. Đọc và ghi được trong PSD, kể cả nhóm. Đã thử với một tệp Photoshop thật trong bộ kiểm thử của `ag-psd`: bộ được áp dụng sau cùng trùng với trạng thái của tài liệu. Hiệu ứng, độ hiện và cách hòa trộn riêng của từng bộ chỉ được giữ khi lưu, chưa đổi trên màn hình, có cảnh báo. Khi ghi lại một bộ như vậy thì phần đó bị bỏ. Lớp không có trong bộ thì ẩn, đây là suy đoán, cần đối chiếu Photoshop (tệp mẫu `layer-comps.psd`). Lớp dưới cùng bị ẩn hoặc dời trong một bộ thì mở thành lớp thường, không làm ảnh nền. Mặt nạ của nhóm và của lớp chỉnh màu không dời theo phương án trên màn hình, thông số vẫn được giữ. Mặt nạ vector có vị trí riêng trong một bộ thì trên màn hình vẫn đi cùng lớp, có cảnh báo.*

**Cần người có thiết bị hoặc phần mềm**

- [ ] **29. Thử trong Photoshop CC** theo `docs/photoshop-checklist.md`. Nên thử trước nhất hiệu ứng của nhóm, lớp mờ có viền và Fill Opacity, vì các chỗ này đang so với ảnh gộp 16 bit của chính ứng dụng.
- [ ] **30. Thử CMYK với nhà in**, dùng ICC của họ và một bản in thật.
- [ ] **31. Thử trên máy thật bằng Chrome:** điện thoại Android, bút cảm ứng và máy có GPU. Ghi kết quả vào `docs/compatibility.md`. *Đã thử trên máy ảo Android 16 ngày 25/12/2026, chưa có điện thoại và bút thật.*

### Không nên làm lúc này

- **Generative Fill và các tính năng AI trên máy chủ:** cần máy chủ và phải gửi ảnh đi, trái với cách làm mọi việc trên máy người dùng.
- **Artboard, tài liệu đám mây, Actions, in trực tiếp:** nhiều công sức, ít giúp người sửa ảnh chân dung.
- **Puppet Warp, Perspective Warp, chữ theo đường:** công sức lớn. Nên chờ có người dùng cần.
- **Xuất AVIF:** chưa làm vì không phải trình duyệt nào cũng nén được từ canvas, và bộ nén riêng làm tăng dung lượng tải.

## Kế hoạch còn lại

Lập ngày 25/12/2026. **Chỉ hỗ trợ Chrome**, không làm thêm cho Safari và Firefox. Chrome trên iPhone dùng nhân của Safari nên không mở được RAW.

### Đợt 1: đưa bản hiện tại lên web

- [x] **35. Commit và đẩy phần RAW.** Công sức: nhỏ. Xong khi: CI xanh, trang web mở ảnh Fujifilm 26 MP trong khoảng 10 giây.
- [ ] **36. Chốt giấy phép.** Công sức: nhỏ nếu giữ thư viện, lớn nếu thay. `@imgly/background-removal` dùng AGPL-3.0, kho mã công khai nhưng chưa có tệp giấy phép và chưa ghi công thư viện. Chọn một: phát hành ứng dụng theo AGPL, mua giấy phép thương mại của IMG.LY, hoặc thay thư viện tách nền. Xong khi: có `LICENSE`, có danh sách thư viện và mô hình AI kèm giấy phép, gồm cả mô hình LaMa chưa kiểm tra. *Đã có danh sách trong `THIRD-PARTY.md`. Còn thiếu quyết định của chủ dự án về giấy phép, và giấy phép riêng của hai tệp mô hình MediaPipe.*
- [x] **37. Kiểm thử in chạy trên CI.** Công sức: nhỏ. Bốn kiểm thử ICC đang bị bỏ qua nếu không đặt `PRINT_ICC`. Chạy tay ngày 25/12 với hồ sơ CMYK của macOS thì đạt. Dùng hồ sơ tự tạo trong `tests/cmykProfile.js`. Xong khi: CI không còn bỏ qua bốn bài này.
- [x] **38. So lại màu RAW.** Công sức: vừa. RAW sáng hơn từ khi dùng đường cong sRGB. Xong khi: 13 tệp trong `docs/compatibility.md` được so lại với bản dựng của macOS, thêm ít nhất một ảnh Fujifilm chụp dọc thật. *Đã làm, kết quả ở `docs/compatibility.md`.*

### Đợt 2: cần người có phần mềm hoặc thiết bị

- [ ] Photoshop CC (29), làm trước vì kết quả có thể sinh ra lỗi cần sửa.
- [ ] Điện thoại Android và bút cảm ứng (31).
- [ ] Nhà in (30), chỉ khi có đơn in thật.

### Đợt 3: chỉ làm khi có người dùng cần

- [x] **39. Giảm bộ nhớ khi lưu PSD 16 bit.** Công sức: lớn, dễ sinh lỗi. Tệp: `psdWrite.js`, `psdWriteParts.js`, `preserve-camera-raw.mjs`. *Đã làm: các lớp được nén lần lượt và điểm ảnh được trả lại ngay. Phần bộ nhớ tăng thêm khi lưu, trung bình ba lần đo: 15 MP có 2 lớp từ khoảng 1.060 xuống 780 MB, 7,5 MP có 6 lớp từ khoảng 850 xuống 460 MB. Tệp ghi ra giống từng byte, thời gian không tăng. Tài liệu đang mở vẫn chiếm bộ nhớ như trước.*
- [x] **40. Căn nhiều lớp một lượt.** Công sức: nhỏ. Tệp: `layers.js`, `AlignLayers.jsx`.
- [x] **41. Lưu vùng chọn có tên.** Công sức: vừa. Tệp: `SavedMasks.jsx`, `drafts.js`. *Đã làm, lưu trong bản nháp, chưa ghi vào PSD.*
- [x] **42. Tạo họa tiết từ ảnh.** Công sức: vừa. Tệp: `pattern.js`, `LayerEffects.jsx`.
- [x] **43. Tự sửa méo theo tên ống kính.** Công sức: lớn, cần dữ liệu ống kính. Tệp: `lensMatch.js`, `lensData.js`, `LensMatch.jsx`. *Đã làm với dữ liệu Lensfun, 1.513 ống kính. Người dùng xem ống kính tìm được rồi mới bấm tính. Ứng dụng chỉ có một mức cong nên phần méo còn lại thường dưới 0,1%, 10% số trường hợp trên 0,34% khoảng cách từ tâm đến góc. Trong 13 tệp RAW thử, 4 tệp tự nhận ra ống kính, các tệp khác không ghi tên và phải chọn tay. Không sửa viền tối và viền màu.*

## Đã có trong mã nguồn

- CMYK PSD 8/16 bit, chuyển màu qua LittleCMS khi có profile ICC.
- Xem cạnh nhau giữa màu màn hình và proof, tùy chọn mô phỏng màu giấy.
- Giữ kênh mực của một số lớp CMYK gốc khi chưa chỉnh và xuất cùng profile.
- Chỉnh màu, làm đẹp theo vùng mặt, biến đổi hình học và nhiều hiệu ứng lớp 16 bit.
- Tạo bản sao làm đẹp từ nguồn 16 bit và giữ dữ liệu gốc qua xuất PSD.
- Hỗ trợ PSD 8/16 bit RGB, CMYK và xám trong giới hạn dung lượng hiện tại.

Đây là kế hoạch kỹ thuật dựa trên trạng thái hiện tại của repo. Mức tương thích với Photoshop CC cần được xác nhận bằng kiểm thử trên Photoshop và tệp mẫu thực tế trước khi công bố rộng hơn.

