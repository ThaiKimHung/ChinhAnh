# Ma trận tương thích

Chỉ những ô ghi rõ kết quả mới là đã kiểm tra. **Chưa kiểm tra** nghĩa là chưa ai thử. Nó không có nghĩa là chạy được, cũng không có nghĩa là lỗi.

## Đã kiểm tra gì

| # | Trình duyệt | Hệ điều hành | GPU | Hồ sơ màu | Tính năng | Kết quả | Ngày, mã nguồn |
|---|-------------|--------------|-----|-----------|-----------|---------|----------------|
| 1 | Chromium (Playwright, bản 1259) | macOS | Máy Apple M1 Pro, vẽ bằng phần mềm (không kiểm tra GPU) | Chưa kiểm tra | Bộ kiểm thử đầu-cuối (`npm run test:e2e`) | Đạt 87, bỏ qua 1 | 23/12/2026, bộ thư viện của commit `4aea00f` |
| 2 | Chromium (Playwright, bản 1259) | macOS | Máy Apple M1 Pro, chưa kiểm tra riêng GPU | Chưa kiểm tra | Trang đang chạy: mở trang, áp một mẫu màu, nhận diện khuôn mặt, chấm chọn vật thể | Đạt | 23/12/2026 |
| 3 | Chromium (Playwright) | Linux (máy CI) | Chưa kiểm tra | Chưa kiểm tra | Cùng bộ kiểm thử đầu-cuối | CI chạy bộ này. Xem kết quả từng lần trên GitHub Actions | Theo từng lần chạy |
| 4 | Chromium (Playwright, bản 1259) | macOS | Vẽ bằng phần mềm (không kiểm tra GPU) | Generic CMYK của macOS cho hai bài ICC | Bộ kiểm thử đầu-cuối, thêm phần 16 bit, khôi phục PSD và giới hạn | Đạt 140 | 24/12/2026 |
| 5 | WebKit 26.0 (Playwright, bản 2248) | macOS | Chưa kiểm tra | Chưa kiểm tra | Mở một tệp RAW (Fujifilm X-S10) | Lỗi: trang gửi `Cross-Origin-Embedder-Policy: credentialless`, WebKit không hỗ trợ nên trang không được cách ly và không mở được RAW. Khi thử với `require-corp` thì mở được, điểm ảnh khớp cách giải mã thường | 25/12/2026, sau commit `b530f03` |
| 6 | Chrome 134 | Android 16 (máy ảo của Android Studio, 4 GB) | WebGL báo lỗi `GL_INVALID_ENUM`, ứng dụng tự chuyển sang CPU | Chưa kiểm tra | Mở trang, ảnh mẫu, kéo thanh sáng, mẫu đen trắng, mở RAW 24,6 MB (khoảng 42 giây gồm cả chép tệp), khôi phục bản nháp, mở hộp thoại xuất | Đạt. Đây là máy ảo, không phải điện thoại. Chưa thử bút | 25/12/2026, commit `47fc2a9` và bản sau đó |

## RAW máy ảnh đã thử

Thử ngày 24/12/2026 trên Chromium (Playwright, bản 1259), macOS. Mỗi tệp được mở, chỉnh Camera Raw, tải lại bản nháp, xuất PSD rồi mở lại. Tất cả **Đạt**. Màu, hướng và khung hình được so bằng mắt với bản dựng của macOS, trừ tệp Olympus vì macOS không đọc được. Mỗi hãng chỉ có một hoặc hai máy, nên kết quả không nói được gì về các máy khác.

Từ 25/12/2026, RAW dùng đường cong sRGB thay cho BT.709 nên sáng hơn lúc so ở trên. Cùng ngày đã so lại 12 trong 13 tệp với bản dựng của macOS (macOS không đọc được tệp Olympus). Sắc màu cùng hướng ở cả 12 tệp. Độ sáng khác nhau vì LibRaw tự nâng sáng còn macOS theo thông số của máy ảnh: độ sáng trung bình lệch từ 1 đến 9 (thang 0 đến 100), riêng Canon EOS 40D sRAW2 sáng hơn 19. Ảnh của ứng dụng thường nhạt và ít tương phản hơn.

Thêm một ảnh Fujifilm chụp dọc thật: X100VI, 40 MP, [7301](https://raw.pixls.us/getfile.php/7301/nice/), SHA-256 `e9709b98f4ff`. Mở đúng chiều sau khoảng 14 giây, tối hơn bản của macOS (39 so với 51), sắc màu gần như nhau.

Tệp lấy từ [raw.pixls.us](https://raw.pixls.us) theo giấy phép CC0. Chúng không nằm trong kho mã. Cột cuối là phần đầu của mã SHA-256.

| Máy ảnh | Loại tệp | Kiểu RAW | Kích thước mở ra (px) | Số trên raw.pixls.us | SHA-256 |
|---------|----------|----------|------------------------|----------------------|---------|
| Apple iPhone 6s Plus | DNG | 16bit (4:3) | 4032 × 3024 | [915](https://raw.pixls.us/getfile.php/915/nice/) | `845fee4f09c8` |
| Canon EOS 40D | CR2 | sRAW2 (sRAW) (3:2) | 1944 × 1296 | [2102](https://raw.pixls.us/getfile.php/2102/nice/) | `ba644e7dd2ab` |
| Canon EOS R6 | CR3 | 3:2 | 3407 × 2271 | [4659](https://raw.pixls.us/getfile.php/4659/nice/) | `74abb0a113d0` |
| DJI FC4382 | DNG | 16bit (4:3) | 4032 × 3024 | [7823](https://raw.pixls.us/getfile.php/7823/nice/) | `f33ddaf2a7fa` |
| Fujifilm X S10 | RAF | 14bit 14bit compressed (3:2) | 6246 × 4170 | [4190](https://raw.pixls.us/getfile.php/4190/nice/) | `9419d1408ebf` |
| Google Pixel 4 XL | DNG | 16bit (4:3) | 3700 × 2774 | [3502](https://raw.pixls.us/getfile.php/3502/nice/) | `0c03a6c93b4b` |
| Leica M8 | DNG | 8bit 8bit uncompressed (3:2) | 3920 × 2638 | [2988](https://raw.pixls.us/getfile.php/2988/nice/) | `7fdcca2371bb` |
| Nikon D2H | NEF | 12bit 12bit compressed (Lossy (type 1)) (3:2) | 2482 × 1648 | [5227](https://raw.pixls.us/getfile.php/5227/nice/) | `155edb938f88` |
| Nikon D3 | NEF | 14bit 14bit compressed (Lossy (type 2)) (3:2) | 4284 × 2844 | [3519](https://raw.pixls.us/getfile.php/3519/nice/) | `0626c09a58ca` |
| Olympus C5060WZ | ORF | 12bit (4:3) | 2608 × 1950 | [1799](https://raw.pixls.us/getfile.php/1799/nice/) | `3fc12bc3f632` |
| Panasonic DMC LX7 | RW2 | 3:2 | 1904 × 1276 | [7010](https://raw.pixls.us/getfile.php/7010/nice/) | `18dfc3877e94` |
| Pentax K10D | PEF | 12bit 12bit compressed (3:2) | 3896 × 2616 | [2239](https://raw.pixls.us/getfile.php/2239/nice/) | `e35ae4154a46` |
| Sony ILCE 7S | ARW | 14bit 14bit compressed (3:2) | 2784 × 1872 | [1582](https://raw.pixls.us/getfile.php/1582/nice/) | `a35ebb2fbec9` |

## Chưa kiểm tra

Ứng dụng chỉ hỗ trợ Chrome. Safari và Firefox không nằm trong phạm vi kiểm tra.

| Trình duyệt | Hệ điều hành | GPU | Hồ sơ màu | Tính năng | Kết quả | Ngày, mã nguồn |
|-------------|--------------|-----|-----------|-----------|---------|----------------|
| Chrome (bản phát hành) | macOS | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Chrome (bản phát hành) | Windows | NVIDIA, AMD, Intel: chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Chrome | Android, điện thoại thật và bút | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
| Edge | Windows | Chưa kiểm tra | Chưa kiểm tra | Mở, chỉnh, xuất | Chưa kiểm tra | |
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
