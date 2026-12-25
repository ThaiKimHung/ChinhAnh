# Kiểm tra bằng Photoshop CC và nhà in

**Chưa ai làm bước nào trong tài liệu này.** Các tệp mẫu mới chỉ được đọc lại bằng thư viện `ag-psd`, chưa mở bằng Photoshop.

Có hai phần: phần 1 cho người có Photoshop CC, phần 2 cho nhà in. Ghi kết quả vào [ma trận tương thích](compatibility.md).

## Chuẩn bị

1. Chạy `npm run samples`. Thư mục `samples/` có các tệp mẫu và `manifest.json` (tên lớp, giá trị điểm ảnh tại một số tọa độ).
2. Ghi phiên bản Photoshop, hệ điều hành, ngày, và `git rev-parse --short HEAD`.
3. Làm trên bản sao. Không lưu đè lên tệp mẫu.

## Phần 1. Người có Photoshop CC

Mỗi mục làm hai lượt, và ghi riêng từng lượt:

- **Lượt A:** mở thẳng tệp mẫu bằng Photoshop. Lỗi ở lượt này có thể do tệp mẫu, chưa chắc do ứng dụng.
- **Lượt B:** mở tệp mẫu bằng Lên Màu, chọn **Xuất ảnh → PSD giữ lớp → Tải PSD về**, rồi mở tệp tải về bằng Photoshop.

Ảnh gộp trong một số tệp mẫu chỉ là lớp nền (`"merged": "base only"` trong `manifest.json`), nên hình xem trước ở Finder hay Explorer không giống hình trong Photoshop. Ảnh lưu sẵn của lớp chữ, hình và Smart Object cũng chỉ là tạm.

Với mỗi tệp: chép nguyên văn mọi hộp thoại cảnh báo khi mở, và đối chiếu tên lớp, thứ tự lớp với `manifest.json`.

| Mục | Tệp | Xem gì | Ghi gì |
|-----|-----|--------|--------|
| Chữ | `text.psd` | Nếu được hỏi, chọn cập nhật lớp chữ. Chữ "Lên Màu: ỄỮỢ đường" đủ dấu, sửa được bằng công cụ Type, phông ArialMT | Có sửa được không, có mất dấu không, vị trí |
| Vector | `shapes.psd` | Hai lớp hình, kéo được điểm neo, màu tô đỏ, viền 4 px | Còn là Shape layer hay đã thành ảnh |
| Hiệu ứng lớp | `effects.psd` | Mỗi lớp mang đúng hiệu ứng theo tên lớp, mở Layer Style xem thông số | Hiệu ứng nào thiếu hoặc khác thông số |
| Họa tiết phủ | `patterns.psd` | Photoshop không báo thiếu họa tiết. Ô góc đỏ bắt đầu ở góc lớp, riêng "Theo góc trang" bắt đầu ở góc trang. Mỗi ô 16 px, "Cỡ 50%" là 8 px. Kéo thử một lớp: họa tiết đi theo, trừ "Theo góc trang" | Lớp nào lệch chỗ hoặc sai cỡ, họa tiết nào mất ở lượt B |
| Hiệu ứng của nhóm và lớp mờ | `styles-mixed.psd` | Viền và bóng bao quanh cả nhóm, viền trong của lớp mờ chỉ nằm ở mép, màu phủ không nhuộm bóng, Fill thấp không làm mờ hiệu ứng | So hình với Lên Màu, chụp cả hai. Ghi giá trị ở giữa lớp "Fill 50%, phủ đỏ và bóng" |
| Blend If | `blend-if.psd` | Mở Layer Style > Blending Options: thông số đúng theo tên lớp. "Kênh đỏ của nền dưới 200" phải nằm ở kênh Red | Kênh nào nhận thông số, dải hiện ra khác Lên Màu ở đâu, thông số còn sau lượt B không |
| Layer Comps | `layer-comps.psd` | Bảng Layer Comps có ba bộ. "Đỏ bên trái": chỉ ô đỏ ở bên trái. "Đỏ bên phải, có xanh": ô đỏ dời sang phải 120 px, ô xanh hiện. "Chỉ có xanh": chỉ ô xanh. Thêm một lớp mới rồi áp lại từng bộ | Bộ nào hiện sai hoặc sai chỗ, lớp mới thêm có bị ẩn trong bộ cũ không, bộ còn đủ sau lượt B không |
| Smart Object | `smart-object.psd` | Bấm đúp mở được nội dung (đỏ bên trái, xanh bên phải). Áp dụng lại thì ảnh ngoài đổi theo | Mở được không |
| Smart Object thiếu nguồn | `smart-object-missing.psd` | Photoshop báo thiếu liên kết `missing.psd` (tệp này cố ý không tồn tại) | Nguyên văn thông báo, có nối lại được không |
| Smart Filter | `smart-object.psd` | Có Gaussian Blur 3 px và Brightness/Contrast (sáng +40), bật tắt và sửa được | Bộ lọc có hiện đúng thứ tự, có áp lên ảnh không |
| Mặt nạ | `masks.psd` | Nửa trái hiện; lỗ đen giữa nền trắng; mặt nạ đang tắt có dấu X đỏ; bật lớp "Mặt nạ vector" thấy hình elip | Mặt nạ nào sai |
| Mặt nạ mềm | `soft-masks.psd` | Bảng Properties của từng mặt nạ ghi đúng Feather và Density theo tên lớp. Mép mềm đều, "Density 50%" hiện mờ một nửa ở ngoài ô. Bật "Hình, Density 50%": màu xanh nhạt phủ cả trang | Thông số nào mất ở lượt B, độ mềm có khác Lên Màu không, hình có phủ cả trang không |
| Mặt nạ 16 bit | `rgb-16bit.psd` | Bật lớp "Mặt nạ chuyển sắc": chuyển từ trong suốt sang xanh, mịn, không có vạch | Có vạch không |
| Nhóm | `groups.psd` | Một nhóm ẩn, một nhóm 50%, một nhóm cắt theo "Đáy cắt" | Trạng thái nào mất |
| Clipping | `clipping.psd` | Dải xanh chỉ hiện trong khung vuông | Có còn clipping mask không |
| Lớp chỉnh màu | `adjustments.psd` | Bật từng lớp một. Có 16 loại, tên lớp là tên loại | Loại nào không mở, không đổi ảnh, hoặc khác thông số. Để ý riêng `color lookup` |
| Chế độ hòa trộn | `blend-modes.psd` | 27 ô, tên lớp là chế độ hòa trộn trong bảng Layers | Ô nào sai chế độ |
| Thang xám | `gray-8bit.psd` | Image > Mode là Grayscale, ô giữa có giá trị 128 | Lượt B xuất thành RGB là đúng thiết kế |
| PSB | `small.psb` | Mở được | Lượt B lưu thành PSD là đúng thiết kế |

### Histogram 16 bit không bị đứt quãng

1. Mở `rgb-16bit.psd`. Kiểm tra Image > Mode là **16 Bits/Channel**. Tắt lớp "Ô đỏ".
2. Mở Window > Histogram. Nếu có tam giác cảnh báo, bấm vào để tính lại không dùng bộ đệm.
3. Image > Adjustments > Levels, kéo Input thành 0 và 64 (giãn vùng tối gấp khoảng 4 lần). Mở lại Histogram: đường phải liền, không có răng lược.
4. Đặt bảng Info đọc 16 bit. Điểm (0, 0) là 0, điểm (255, 191) là 32768 (Photoshop dùng thang 0 đến 32768).
5. Làm lại với tệp lượt B. Ghi: liền hay đứt quãng, giá trị đọc được.

### Giá trị mực CMYK

1. Mở `cmyk-8bit.psd` rồi `cmyk-16bit.psd`. Tệp không gắn hồ sơ: chọn giữ nguyên, không chuyển đổi.
2. Mở Window > Info, đặt một ô đọc **Actual Color**. Eyedropper đặt Point Sample.
3. Đọc tại tâm từng ô:

| Tọa độ | C | M | Y | K |
|--------|---|---|---|---|
| (0, 0) giấy trắng | 0 | 0 | 0 | 0 |
| (44, 52) | 100 | 0 | 0 | 0 |
| (126, 52) | 0 | 100 | 0 | 0 |
| (208, 52) | 0 | 0 | 100 | 0 |
| (44, 142) | 0 | 0 | 0 | 100 |
| (126, 142) | 60 | 50 | 50 | 100 |
| (208, 142) | 0 | 0 | 0 | 50 |

4. Làm lại với tệp lượt B (chọn **Giữ màu gốc**). Ghi từng giá trị lệch.

### Hồ sơ màu nhúng

1. Mở `rgb-16bit-adobergb.psd`. Ở thanh trạng thái chọn hiện **Document Profile**: phải là Adobe RGB (1998), không hỏi thiếu hồ sơ.
2. Mở `rgb-8bit.psd`: phải là sRGB. Hai hồ sơ này do ứng dụng tự tạo, không phải bản của hệ điều hành.
3. Làm lại với tệp lượt B. Ghi tên hồ sơ Photoshop hiển thị.

### Chiều ngược lại

Trong Photoshop, sửa một chi tiết ở mỗi tệp `text.psd`, `shapes.psd`, `effects.psd`, `smart-object.psd`, `masks.psd`, lưu thành tệp mới với **Maximize Compatibility**, rồi mở bằng Lên Màu. Ghi cảnh báo, lớp mất và chỗ hiển thị khác.

## Phần 2. Nhà in: bản in thử

1. Xin nhà in tệp hồ sơ ICC CMYK đúng với giấy và máy in sẽ dùng. Ghi tên hồ sơ, loại giấy, máy in, tổng lượng mực cho phép.
2. Chọn một ảnh chân dung bạn được phép dùng, có màu da, vùng tối và chuyển sắc. Tệp mẫu chỉ là khối màu, không đủ để đánh giá ảnh thật.
3. Trong Lên Màu: **Xuất ảnh → PSD giữ lớp**, **Không gian màu** chọn CMYK, nạp **Hồ sơ ICC của nhà in**, chọn **Cách chuyển màu**. Bật **Mô phỏng màu giấy** để xem thử (chỉ đổi bản xem, không đổi tệp). Tải PSD về.
4. Nhà in mở tệp bằng Photoshop và kiểm tra: chế độ CMYK, hồ sơ nhúng đúng tên đã nạp, giá trị mực ở vùng tối nhất bằng bảng Info, tổng lượng mực không vượt giới hạn.
5. In thử trên đúng giấy. In thêm `cmyk-8bit.psd` để kiểm tra các ô mực đơn.
6. So bản in với bản xem thử dưới đèn chuẩn D50, hoặc ghi rõ ánh sáng đã dùng.
7. Ghi: màu da, độ sâu vùng tối, dải chuyển sắc, màu lệch rõ nhất, chấp nhận hay không.

## Ghi kết quả ở đâu

Thêm một dòng vào bảng trên cùng của [ma trận tương thích](compatibility.md) cho mỗi tổ hợp đã thử (phiên bản Photoshop, hệ điều hành, hồ sơ màu, mục). Chi tiết sai khác ghi ở mục **Ghi chú sai khác** trong tài liệu đó: tên tệp, lượt A hay B, mong đợi gì, thấy gì.
