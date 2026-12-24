# Ma trận tương thích

Chỉ những ô ghi rõ kết quả mới là đã kiểm tra. **Chưa kiểm tra** nghĩa là chưa ai thử. Nó không có nghĩa là chạy được, cũng không có nghĩa là lỗi.

## Đã kiểm tra gì

| # | Trình duyệt | Hệ điều hành | GPU | Hồ sơ màu | Tính năng | Kết quả | Ngày, mã nguồn |
|---|-------------|--------------|-----|-----------|-----------|---------|----------------|
| 1 | Chromium (Playwright, bản 1259) | macOS | Máy Apple M1 Pro, vẽ bằng phần mềm (không kiểm tra GPU) | Chưa kiểm tra | Bộ kiểm thử đầu-cuối (`npm run test:e2e`) | Đạt 87, bỏ qua 1 | 23/12/2026, bộ thư viện của commit `4aea00f` |
| 2 | Chromium (Playwright, bản 1259) | macOS | Máy Apple M1 Pro, chưa kiểm tra riêng GPU | Chưa kiểm tra | Trang đang chạy: mở trang, áp một mẫu màu, nhận diện khuôn mặt, chấm chọn vật thể | Đạt | 23/12/2026 |
| 3 | Chromium (Playwright) | Linux (máy CI) | Chưa kiểm tra | Chưa kiểm tra | Cùng bộ kiểm thử đầu-cuối | CI chạy bộ này. Xem kết quả từng lần trên GitHub Actions | Theo từng lần chạy |
| 4 | Chromium (Playwright, bản 1259) | macOS | Vẽ bằng phần mềm (không kiểm tra GPU) | Generic CMYK của macOS cho hai bài ICC | Bộ kiểm thử đầu-cuối, thêm phần 16 bit, khôi phục PSD và giới hạn | Đạt 118 | 24/12/2026 |

## Chưa kiểm tra

| Trình duyệt | Hệ điều hành | GPU | Hồ sơ màu | Tính năng | Kết quả | Ngày, mã nguồn |
|-------------|--------------|-----|-----------|-----------|---------|----------------|
| Playwright WebKit | macOS | Apple M1 Pro | Chưa kiểm tra | Bộ kiểm thử đầu-cuối | Chưa kiểm tra (không chạy được trên máy này) | |
| Safari | macOS | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Safari | iOS, iPadOS | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Chrome (bản phát hành) | macOS | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Chrome (bản phát hành) | Windows | NVIDIA, AMD, Intel: chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Chrome | Android | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Edge | Windows | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Firefox | macOS, Windows, Linux | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Bất kỳ | Bất kỳ | Bất kỳ | sRGB, Display P3, Adobe RGB trên màn hình đã cân màu | Màu hiển thị đúng | Chưa kiểm tra | |
| Bất kỳ | Bất kỳ | Bất kỳ | ICC CMYK của nhà in | Proof và bản in thử | Chưa kiểm tra | |
| Photoshop CC | macOS, Windows | Chưa kiểm tra | sRGB, Adobe RGB, CMYK | Các mục trong [danh sách Photoshop](photoshop-checklist.md) | Chưa kiểm tra | |

## Cách điền một dòng

1. Mỗi dòng là một tổ hợp đã thật sự thử: một trình duyệt (ghi số phiên bản), một hệ điều hành (ghi phiên bản), một GPU, một hồ sơ màu, một nhóm tính năng.
2. **Kết quả** chỉ ghi một trong: `Đạt`, `Lỗi` (kèm mô tả ở mục Ghi chú), `Đạt có sai khác` (mô tả sai khác), `Chưa kiểm tra`.
3. **Ngày, mã nguồn**: ngày thử và kết quả của `git rev-parse --short HEAD`, hoặc địa chỉ trang đã thử.
4. Cột nào không để ý khi thử thì giữ `Chưa kiểm tra`. Không suy ra từ dòng khác.
5. Chuyển dòng từ bảng dưới lên bảng trên khi đã có kết quả.

## Các bước kiểm tra

### A. Tự động

1. `git rev-parse --short HEAD` và ghi lại.
2. `npm ci`
3. `npx playwright install chromium`
4. `npm run test:e2e`
5. Ghi số bài đạt, lỗi, bỏ qua và phiên bản trình duyệt Playwright đã cài.

Bộ này dùng SwiftShader (vẽ bằng phần mềm, xem `playwright.config.js`), nên không chứng minh được gì về GPU.

### B. Bằng tay trên một trình duyệt

1. `npm run samples` để tạo tệp mẫu trong thư mục `samples/`.
2. Mở ứng dụng (trang đang chạy, hoặc `npm run build` rồi `npm run preview`). Ghi trình duyệt, hệ điều hành, GPU (Chrome: xem `chrome://gpu`, có tăng tốc phần cứng hay không).
3. Mở một ảnh chân dung bạn được phép dùng. Áp một mẫu màu. Ảnh đổi màu và không báo lỗi.
4. Vào **Chân dung**, chờ nhận diện khuôn mặt (lần đầu cần mạng để tải mô hình). Chỉnh một thanh trượt và xem đúng vùng mặt có đổi.
5. Vào **Xóa vật thể → Tô xóa tự động → Chấm chọn**, chạm một vật thể, xem vùng đỏ, rồi xóa.
6. Mở lần lượt các tệp trong `samples/`. Đối chiếu số lớp và tên lớp với `manifest.json`. Chép nguyên văn cảnh báo hiện ra.
7. **Xuất ảnh**: tải JPG, PNG, WebP và **PSD giữ lớp**. Mở lại các tệp đã tải.
8. Tải lại trang và xem bản nháp còn nguyên.

### C. Hồ sơ màu

1. Ghi màn hình đang dùng và đã cân màu hay chưa. Chưa cân màu thì chỉ kết luận về số liệu, không kết luận về màu nhìn thấy.
2. Mở `rgb-16bit-adobergb.psd`, xuất **PSD giữ lớp** với **Giữ màu gốc**, kiểm tra hồ sơ nhúng trong phần mềm khác.
3. Với CMYK và bản in, làm theo [danh sách Photoshop và nhà in](photoshop-checklist.md).

## Ghi chú sai khác

Chưa có.
