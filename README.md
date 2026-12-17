# ChinhAnh — LK Magic Web Studio

Ứng dụng web chỉnh sửa ảnh Studio tối (Dark UI) chạy trực tiếp trên trình duyệt (React + Vite + Tailwind CSS + HTML5 Canvas + `@imgly/background-removal`).

## Tính năng chính

- **Chỉnh màu sắc & Preset Studio:** 8 preset màu (Studio Trong Trẻo, Cưới Hàn Quốc, Nắng Ấm, Film Cổ Điển, Chân Dung Sáng Da, Tông Lạnh, Đen Trắng) và 10 thanh trượt chi tiết (Exposure, Contrast, Highlights, Shadows, Temp, Tint, Saturation, Vibrance, Sharpen, Vignette).
- **Chỉnh chân dung (Portrait Retouch):** Làm mịn da tự động giữ chi tiết mắt/tóc, làm sáng da, hồng hào, kèm cọ mịn da và cọ xóa mụn/khuyết điểm thủ công.
- **Nắn bóp thủ công (Liquify):** Đẩy (Push), Thu nhỏ (Pinch), Phóng to (Bloat) và Khôi phục vùng.
- **Xóa vật thể thừa:** Tô xóa bằng AI (mô hình LaMa chạy trên WebGPU, tải khoảng 62 MB ở lần đầu; máy không có GPU thì dùng Exemplar Patch Inpainting) và Nhân bản vùng (Clone Stamp).
- **Tách nền AI & Hậu cảnh:** Tách nền tự động ngay trên trình duyệt bằng `@imgly/background-removal`, hỗ trợ nền trong suốt (PNG), xóa phông Bokeh, nền màu đơn sắc và ghép ảnh nền.
- **Cắt, xoay, lật & Chữ/Khung viền:** Cắt theo tỷ lệ chuẩn, xoay 90°, lật ngang/dọc, thêm chữ watermark, khung viền và xuất ảnh JPG / PNG / WebP.
- **Công cụ Studio:** Kéo thả nhiều ảnh (Filmstrip), Zoom/Pan, chia đôi Trước/Sau, giữ để xem ảnh gốc, Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), xuất hàng loạt cả Filmstrip thành tệp ZIP.
- **Xử lý bằng GPU:** Chỉnh màu, làm đẹp da và làm nét chạy trên WebGL2 (nhanh hơn 10–40 lần), tự quay về CPU nếu trình duyệt không hỗ trợ.
- **Ảnh iPhone (HEIC/HEIF):** Tự chuyển sang JPEG khi mở trên trình duyệt không đọc được HEIC.
- **Điện thoại & cảm ứng:** Chụm hai ngón để phóng to/thu nhỏ và kéo ảnh.
- **Cài như ứng dụng (PWA):** Cài lên màn hình chính, dùng được khi mất mạng sau lần mở đầu; tách nền AI cũng chạy offline sau lần dùng đầu tiên. Bản nháp được lưu tự động trên thiết bị.

## Thử màu và đồng bộ album

Trong **Chỉnh màu**, chọn preset để xem trên ảnh đang mở. Kéo **Cường độ preset** về 0% để trở về màu trước khi thử, hoặc lên 100% để dùng trọn preset. Đổi preset khi đang thử sẽ giữ cùng điểm xuất phát. Dùng **Trước / Sau** để so sánh, rồi chọn **Hủy thử màu** hoặc **Áp dụng màu**. Có thể hoàn tác cả lần áp dụng bằng một bước.

**Lấy màu từ ảnh** ước lượng ánh sáng và sắc độ chung của ảnh mẫu. Với hai ảnh có chủ thể hoặc ánh sáng khác nhau, hãy kiểm tra lại màu da và vùng sáng. Bạn có thể nhập và xuất preset cá nhân theo định dạng JSON của LK Magic, phiên bản 1. Mỗi tệp nhập tối đa 1 MiB và 200 preset.

Đánh dấu ảnh trên dải ảnh rồi chọn **Đồng bộ**. Nếu chưa đánh dấu, phạm vi là cả album. Kiểm tra số ảnh trên nút áp dụng.

- **Cân riêng từng ảnh** dùng tông ảnh đang mở và điều chỉnh theo ánh sáng của mỗi ảnh.
- **Tự động từng ảnh** cân độc lập, không cần ảnh mẫu.
- **Sao chép màu** dùng cùng thông số màu cho cả nhóm.

Chọn **Xem thử** để so sánh tối đa ba ảnh đại diện. Bạn có thể hủy trước khi áp dụng. Các chỉnh sửa làm đẹp, bố cục, nền và chữ được giữ riêng cho từng ảnh. **Hoàn tác đồng bộ** áp dụng cho lần đồng bộ gần nhất trong phiên hiện tại và bỏ qua ảnh đã chỉnh tiếp. Sau khi tải lại bản nháp, hãy hoàn tác trên từng ảnh.

## Khóa vùng khi nắn ảnh

Trong **Nắn bóp**, chọn **Tô vùng khóa** rồi tô lên chi tiết cần giữ nguyên. Chọn Đẩy, Thu nhỏ hoặc Phóng to để nắn phần còn lại. Tâm cọ khóa giữ nguyên điểm ảnh, mép cọ chuyển dần để giảm gãy viền. Dùng **Xóa vùng khóa** để mở lại một phần hoặc **Bỏ toàn bộ khóa** để xem ảnh mà không có lớp đỏ. Vùng khóa được lưu theo từng ảnh trong bản nháp. Khi hoàn tác thay đổi hình học, vùng khóa được bỏ để tránh lệch vị trí.

## Chấm chọn vật thể

Vào **Xóa vật thể → Tô xóa tự động → Chấm chọn**, chạm gần giữa vật thể rồi kiểm tra vùng đỏ. Có thể chấm tiếp nhiều vật. Chọn **Tô thêm** hoặc **Tô bớt** để sửa vùng chọn, nhất là tóc và chi tiết nhỏ. Chỉ khi bấm **Xóa vật thể đã tô** thì ảnh mới thay đổi.

Mô hình chạy trên thiết bị, độc lập với tùy chọn **Xóa bằng AI**, và chỉ được tải khi bạn dùng **Chấm chọn**:

- Máy có card đồ họa chạy được WebGPU với số thực 16 bit dùng SlimSAM-77 (giấy phép Apache 2.0), mô hình khoảng 21 MB, cùng WebAssembly của onnxruntime (dùng chung với **Xóa bằng AI**). Sau lần phân tích ảnh đầu tiên, mỗi lần chấm thêm trên cùng ảnh chỉ mất một phần giây.
- Máy khác, hoặc khi SlimSAM bị lỗi, dùng MagicTouch của MediaPipe trên bộ xử lý: khoảng 45 MB gồm mô hình và WebAssembly, mỗi lần chấm mất vài giây.

Có thể hủy trong lúc chờ và dùng cọ thủ công nếu trình duyệt thiếu hỗ trợ hoặc mạng chậm.

## Cài đặt & chạy

```bash
npm install
npm run dev
```

Build production:

```bash
npm run build
```

Kiểm tra:

```bash
npm run lint
npm test
```

## Triển khai lên GitHub Pages

Workflow `.github/workflows/deploy-pages.yml` tự build và đăng app mỗi khi đẩy lên nhánh `main`. Chỉ cần bật một lần: **Settings → Pages → Source: GitHub Actions**. App sẽ có địa chỉ `https://<tài-khoản>.github.io/<tên-repo>/`.

Khi tự host ở một đường dẫn con, đặt biến `BASE_PATH` lúc build, ví dụ `BASE_PATH=/ChinhAnh/ npm run build`.

## Cấu trúc mã nguồn

- `src/App.jsx`: trạng thái editor và luồng thao tác chính.
- `src/hooks/`: lịch sử undo (giới hạn theo RAM), bản nháp, phím tắt, preset cá nhân.
- `src/components/`: thanh công cụ, canvas, filmstrip, hộp thoại xuất ảnh; `components/panels/` gồm bảng điều chỉnh của từng tab.
- `src/engine/`: xử lý ảnh (CPU `imagePipeline.js`, GPU `gpuPipeline.js`), xóa vật thể, tách nền, xuất ảnh, lưu nháp.
- `public/sw.js`, `public/manifest.webmanifest`: chế độ offline và cài đặt PWA.
