# Kế hoạch cho studio: so với Lumato AI và AIPhoto

Lập ngày 28/12/2026. Cơ sở: nhánh `main`, commit `8841cba`. Số việc nối tiếp `PLAN-CONTINUE.md` (việc cuối ở đó là 43).

**Nguồn so sánh.** Phần Lumato lấy từ [trang chủ](https://lumato.ai/vi), [bảng giá](https://lumato.ai/vi/pricing) và [hướng dẫn](https://lumato.ai/vi/user-guide). Phần AIPhoto lấy từ [trang chủ](https://aiphoto.io.vn/) và [hướng dẫn](https://aiphoto.io.vn/huong-dan.html). **Chưa cài và chưa chạy thử hai ứng dụng này**, nên bảng dưới ghi điều họ quảng cáo, không phải chất lượng đã kiểm chứng. Phần Lên Màu lấy từ mã nguồn.

## Kết luận

- **Lumato** là ứng dụng Windows chuyên làm đẹp chân dung hàng loạt. Họ hơn ở số công cụ AI cho da, răng, tóc, dáng và quần áo.
- **AIPhoto** lo quy trình của studio: lọc ảnh, gửi khách chọn, tìm lại tệp gốc. Phần sửa ảnh của họ là panel Photoshop gửi ảnh tới Gemini, ChatGPT hoặc Grok bằng tài khoản của người dùng.
- **Lên Màu** hơn ở phần chỉnh sửa: lớp, PSD, RAW, 16 bit, màu in, chạy trên trình duyệt và không cần tài khoản. Ứng dụng yếu ở hai đầu: chưa giúp chọn ảnh trước khi sửa, và chưa làm đẹp được cả loạt.
- **Nên làm trước:** đồng bộ màu cho RAW, tìm tệp theo tin nhắn khách, lọc ảnh trên máy, xóa mụn hàng loạt. Cả bốn việc đều chạy được trên máy người dùng, không cần máy chủ.

## So sánh

Có = đã có. Một phần = có nhưng thiếu so với bên kia. Không thấy = trang của họ không nhắc tới.

### Cách dùng và giá

| | Lumato AI | AIPhoto | Lên Màu |
|---|---|---|---|
| Nền tảng | Windows. Bản Mac ghi "sẽ sớm ra mắt" | Ứng dụng Windows, macOS và panel Photoshop 2022 trở lên | Chrome, không cần cài |
| Tài khoản | Cần, kích hoạt bằng key | Cần, mỗi tài khoản gắn một máy | Không cần |
| Giá | 200.000đ/tháng, 500.000đ/năm, 1.600.000đ/5 năm | 1.299.000đ mỗi phần, 1.999.000đ trọn bộ, dùng vĩnh viễn. Ảnh nét 2K đến 8K tính thêm 2.000 đến 6.000đ | Chưa thu phí |
| Ảnh có rời máy không | Không rõ. Trang chính sách bảo mật báo lỗi 404 ngày 28/12/2026 | Lọc ảnh: không. Sửa ảnh AI: có, gửi tới dịch vụ AI. Album: ảnh nằm trên Google Drive hoặc Photos | Không |

### Trước và sau khi sửa

| Tính năng | Lumato AI | AIPhoto | Lên Màu |
|---|---|---|---|
| Lọc ảnh mờ, nhắm mắt, trùng nhau | Không thấy | Có | **Chưa có** |
| Học gu chọn ảnh của studio | Không thấy | Có | **Chưa có** |
| Mở thư mục hàng nghìn ảnh | Có xử lý hàng loạt, không ghi giới hạn | Có | **Một phần.** Kéo thả được cả thư mục, nhưng mỗi tệp RAW được giải mã đầy đủ ngay khi mở |
| Album cho khách chọn và ghi chú | Không thấy | Có | **Chưa có** |
| Tìm tệp gốc theo tin nhắn khách | Không thấy | Có, hiểu "6244-6250" | **Chưa có** |
| Xuất hàng loạt | Có | Không thấy | Có, ra thư mục hoặc ZIP |

### Làm đẹp chân dung

| Tính năng | Lumato AI | AIPhoto (qua câu lệnh) | Lên Màu |
|---|---|---|---|
| Mịn, sáng, hồng da | Có | Có | Có, chỉnh riêng từng người |
| Xóa mụn | Tự động, cả loạt | Có | **Một phần.** Chỉ có cọ, làm từng ảnh |
| Dodge & Burn làm đều da | Tự động | Không thấy | **Một phần.** Chỉ có cọ |
| Nắn mặt | Có | Có | **Một phần.** Sáu nút (mắt, mặt, mũi, cằm, khóe môi, môi), không đồng bộ sang ảnh khác |
| Nắn dáng | Có, giữ hậu cảnh | Có | **Một phần.** Cọ đẩy và vùng khóa |
| Răng | Có | Không thấy | **Chưa có** |
| Trang điểm | Có | Không thấy | **Một phần.** Chỉ có hồng gò má |
| Tóc con, tóc rối, tóc dày | Có | Không thấy | **Chưa có** |
| Làm phẳng quần áo | Có | Có phồng váy, đổi trang phục | **Chưa có** |

### Màu, nền và phục hồi

| Tính năng | Lumato AI | AIPhoto | Lên Màu |
|---|---|---|---|
| Lấy màu từ ảnh mẫu | Có | Có, dùng ảnh tham chiếu | Có |
| Đồng bộ màu cả album | Có | Không thấy | **Một phần.** Có cho JPG, chưa tác động lên lớp RAW |
| Preset cá nhân | Có | Có mẫu câu lệnh | **Một phần.** Chỉ lưu màu, không lưu phần làm đẹp |
| Thay nền | Có | Có | Có, bằng ảnh của người dùng |
| Thay bầu trời | Có | Không thấy | **Chưa có** |
| Ảnh thẻ | Có, đổi màu nền | Không thấy | **Một phần.** Có tờ in 3×4 và 4×6, làm từng ảnh |
| Phục chế ảnh cũ, phóng to | Có nhắc tới | Có | **Chưa có** |

### Lên Màu có mà trang của hai bên không nhắc tới

- Mở và lưu PSD giữ lớp, Smart Object, Smart Filter. AIPhoto dựa vào Photoshop cho phần này.
- Xuất PSD 16 bit, CMYK theo ICC nhà in, xem thử màu in.
- Lớp chỉnh màu có mặt nạ, tệp LUT, Blend If, Layer Comps.
- Chỉnh da riêng cho từng người trong ảnh nhóm.
- Dùng được khi mất mạng sau lần mở đầu. Mô hình AI cần tải trước một lần.

## Điểm nghẽn trong mã hiện tại

1. **RAW không ăn màu album.** `openRawDocument` tạo ảnh nền trong suốt và đặt RAW thành một lớp phía trên. **Đồng bộ** và **Tất cả** chỉ đổi thông số của ảnh nền, nên lớp RAW giữ nguyên. Hiện phải bấm **Tạo bản sao để chỉnh** cho từng ảnh.
2. **Mở RAW quá chậm để lọc ảnh.** `handleFilesSelected` giải mã lần lượt từng tệp. Với khoảng 10 giây cho một tệp Fujifilm 26 MP (số đo trong `PLAN-CONTINUE.md`), 500 tệp mất khoảng 83 phút. `libraw-wasm` có sẵn hàm `thumbnailData()` để đọc ảnh xem trước nhúng trong RAW nhưng ứng dụng chưa dùng.
3. **Nhận diện mặt còn thô.** `faces.js` dùng BlazeFace, chỉ cho khung mặt và vài điểm (hai mắt, mũi, miệng). Chưa đủ để biết mắt nhắm, viền môi hay vùng răng.
4. **Nắn mặt ghi thẳng vào điểm ảnh.** Không có thông số để lưu vào preset hoặc áp cho ảnh khác.

`@mediapipe/tasks-vision` đang dùng đã có sẵn `FaceLandmarker`, `ImageSegmenter` và `PoseLandmarker`, nên không cần thêm thư viện. Dung lượng tải thêm, đo ngày 28/12/2026:

| Mô hình | Dung lượng | Cho biết |
|---|---|---|
| [Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker) | 3,8 MB | 478 điểm trên mặt và 52 chỉ số biểu cảm |
| [Selfie Multiclass](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter) | 16,4 MB | Tóc, da mặt, da người, quần áo, nền. Chạy ở 256×256 nên viền thô |
| Pose Landmarker Lite | 5,8 MB | Điểm khớp trên cơ thể |

## Việc cần làm

Công sức: nhỏ, vừa, lớn, theo cách ghi của `PLAN-CONTINUE.md`. Các mốc thời gian xử lý trong "Xong khi" là mục tiêu, chưa đo.

### Đợt 1: làm được cả buổi chụp

- [ ] **44. Đồng bộ màu cho RAW.** Công sức: vừa. Tệp: `colorEdits.js`, `useColorStudio.js`, `AlbumColorModal.jsx`, `cameraRaw.js`. Ghi màu vào bộ lọc Camera Raw của lớp RAW thay vì ảnh nền. Xong khi: đồng bộ một nhóm có cả RAW và JPG thì mọi ảnh đều đổi màu, hoàn tác được một lượt, PSD xuất ra vẫn chỉnh tiếp được Camera Raw.
- [ ] **45. Tìm tệp theo tin nhắn khách.** Công sức: nhỏ. Tệp mới: `pickList.js`. Dán tin nhắn, ứng dụng nhận số lẻ, dải số "6244-6250" và vài số cuối, rồi chép RAW và JPG trùng số sang thư mục mới. Xong khi: báo rõ số nào thiếu, số nào khớp nhiều tệp, và tệp gốc không bị sửa hoặc di chuyển.
- [ ] **46. Preset trọn bộ.** Công sức: vừa. Tệp: `presetLibrary.js`, `useCustomPresets.js`, `ColorPanel.jsx`. Preset lưu thêm phần làm đẹp da, và cho chọn phần nào được áp (màu, da). Xong khi: tệp JSON phiên bản 1 vẫn nhập được, và mức riêng của từng người trong ảnh không bị ghi đè.

### Đợt 2: lọc ảnh trên máy

- [ ] **47. Mở thư mục ở chế độ lọc.** Công sức: lớn. Tệp mới: `cull.js`, `CullView.jsx`. Đọc ảnh xem trước nhúng trong RAW, chỉ giải mã đầy đủ khi người dùng chọn sửa. Danh sách không nằm trong bản nháp. Xong khi: 1.000 ảnh hiện thành lưới mà trang không đứng quá 0,2 giây và bộ nhớ không tăng theo số ảnh đã xem.
- [ ] **48. Dùng Face Landmarker.** Công sức: vừa. Tệp: `faces.js`, `faces.worker.js`. Giữ BlazeFace để tìm mặt, chạy thêm Landmarker trên từng mặt. Xong khi: có độ mở mắt và viền môi cho từng người, còn các chỉnh sửa trong bản nháp cũ giữ nguyên. Việc 49, 51, 52 và 53 cần việc này.
- [ ] **49. Chấm điểm và gom nhóm.** Công sức: lớn. Tệp mới: `cullScore.js`. Gom ảnh theo giờ chụp và độ giống nhau, rồi chấm độ nét ở mặt, mắt nhắm, cháy sáng, thiếu sáng. Xong khi: có bộ ít nhất 300 ảnh thật đã được người chọn tay để so, mỗi ảnh bị loại đều ghi lý do, và công bố tỉ lệ loại nhầm.
- [ ] **50. Duyệt và xuất kết quả lọc.** Công sức: vừa. Tệp: `CullView.jsx`, `useEditorShortcuts.js`. Xem từng nhóm, so hai ảnh cạnh nhau, đổi giữ hoặc loại bằng phím, rồi chép ảnh giữ sang thư mục **Đã chọn** hoặc mở để sửa. Xong khi: không tệp nào bị xóa hoặc di chuyển, đóng trang rồi mở lại vẫn còn lựa chọn.

### Đợt 3: làm đẹp hàng loạt

- [ ] **51. Tự tìm và xóa mụn.** Công sức: lớn. Tệp mới: `blemish.js`, dùng lại cách chữa của cọ **Xóa mụn**. Tìm đốm nhỏ khác màu trong vùng da, tránh mắt, môi, lông mày. Có mức độ, xem trước các điểm tìm được và bỏ bớt điểm. Xong khi: chạy được cho các ảnh đã đánh dấu, nốt ruồi lớn được giữ theo mặc định, hoàn tác được từng ảnh.
- [ ] **52. Trắng răng.** Công sức: nhỏ sau việc 48. Tệp: `beautyWeights.js`, `PortraitPanel.jsx`. Giảm vàng và nâng sáng phần răng trong viền môi. Xong khi: môi và lợi không đổi màu, miệng ngậm thì không có tác dụng, chỉnh riêng được từng người.
- [ ] **53. Nắn mặt bằng thanh trượt.** Công sức: lớn. Tệp: `faces.js`, `liquify.js`, `LiquifyPanel.jsx`, `history.js`. Lưu mức nắn thành thông số và tính lại từ ảnh gốc thay vì cộng dồn. Xong khi: kéo về 0 trả lại đúng ảnh trước khi nắn, lưu được vào preset và áp được cho cả loạt.
- [ ] **54. Làm đều sáng tối trên da.** Công sức: vừa. Tệp: `imagePipeline.js`, `gpuPipeline.js`. San các mảng loang cỡ trung bình, giữ lỗ chân lông và khối của mặt. Xong khi: CPU, GPU và bản 16 bit khớp nhau trong mức sai lệch của các kiểm thử hiện có.
- [ ] **55. Kiểu da trắng lạnh và son môi.** Công sức: nhỏ sau việc 48. Tệp: `PortraitPanel.jsx`, `beautyWeights.js`. Xong khi: chỉ da hoặc môi đổi màu, áo trắng và nền không đổi.

### Đợt 4: nền, ảnh thẻ, dáng

- [ ] **56. Ảnh thẻ hàng loạt.** Công sức: vừa. Tệp: `idPhoto.js`, `ExportModal.jsx`. Tách nền, đổi nền trắng hoặc xanh, cắt theo mặt cho mọi ảnh đã đánh dấu. Xong khi: một lượt cho ra tệp riêng từng người và tờ in, ảnh không tìm thấy mặt được liệt kê ra.
- [ ] **57. Thay bầu trời.** Công sức: lớn. Cần chọn mô hình tách trời trước, vì mô hình tách nền hiện tại chỉ tách chủ thể. Xong khi: tóc và cành cây không có viền sáng, màu của cảnh chỉnh được theo trời mới.
- [ ] **58. Nắn dáng theo khớp.** Công sức: lớn. Dùng Pose Landmarker và mặt nạ tách nền để thon eo, tay, chân. Xong khi: đường thẳng trong hậu cảnh sát người không cong thấy rõ.
- [ ] **59. Thử nghiệm phóng to và phục chế.** Công sức: vừa cho bản thử. Đo thời gian và bộ nhớ trên máy phổ thông trước khi quyết định làm. Xong khi: có số đo và ảnh so sánh.
- [ ] **60. Thử nghiệm tóc con và nếp nhăn quần áo.** Công sức: vừa cho bản thử. Thử bằng mặt nạ tóc, quần áo và công cụ xóa vật thể sẵn có. Xong khi: có 20 ảnh so sánh để quyết định làm tiếp hay bỏ.

## Cần chủ dự án quyết định

- **Album cho khách chọn.** Khách mở link trên điện thoại thì ảnh phải nằm ở đâu đó trên mạng, trái với nguyên tắc "ảnh không rời máy". Đề xuất: làm việc 45 trước. Studio vẫn gửi ảnh bằng Drive hoặc Zalo như đang làm, còn ứng dụng tìm tệp theo tin nhắn. Khi có studio thật sự cần thì mới tính tới album riêng, chỉ tải lên ảnh nhỏ có đóng dấu.
- **Giấy phép, trước khi thu phí.** Thư viện tách nền dùng AGPL-3.0 (việc 36 trong `PLAN-CONTINUE.md`, chưa chốt). Theo kết quả tìm kiếm, [CodeFormer](https://github.com/sczhou/CodeFormer) chỉ cho dùng phi thương mại nên không nên dùng cho việc 59. [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) (BSD-3) và [GFPGAN](https://github.com/TencentARC/GFPGAN) (Apache 2.0) thoáng hơn. Cần đọc lại tệp giấy phép gốc, kể cả của các mô hình MediaPipe, trước khi đưa vào.
- **Thư mục `clavicle/`.** Đây là bản thử làm nổi xương quai xanh, chưa đưa vào git. Có thể thành một mục trong Chân dung, hoặc để riêng.

## Không nên chạy theo

- **Sửa ảnh bằng câu lệnh qua Gemini, ChatGPT, Grok.** Phải gửi ảnh khách đi, kết quả phụ thuộc dịch vụ ngoài và có thể làm thay đổi khuôn mặt.
- **Panel Photoshop.** Ứng dụng đã trao đổi được với Photoshop bằng PSD.
- **Chat AI và tạo ảnh từ chữ.** Không giúp việc hậu kỳ.
- **AI học gu chọn ảnh.** Chỉ làm sau khi việc 49 và 50 đã có người dùng và có đủ lượt sửa tay để học.
