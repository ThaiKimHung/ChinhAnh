# Lên Màu

Lên Màu là ứng dụng chỉnh ảnh, ghép ảnh và thiết kế chạy trong trình duyệt.

## Bắt đầu

- **Chỉnh ảnh nhanh** — Mở ảnh rồi chọn **Cân màu** hoặc **Da tự nhiên**. Dùng **Giữ xem gốc** để kiểm tra kết quả. Cả lần chỉnh có thể hoàn tác bằng một bước.
- **Chân dung** — Chọn một người trong ảnh nhóm để chỉnh da, sáng dưới mắt và hồng gò má. Chuyển sang **Nắn bóp** để chỉnh mắt, mũi, cằm và môi. Nhận diện khuôn mặt cần mạng để tải mô hình lần đầu.
- **Ghép ảnh** — Chọn **Tạo thiết kế hoặc ghép ảnh** trên màn hình đầu hoặc **Thiết kế** khi đang mở ảnh. Chọn bố cục rồi thêm nhiều ảnh cùng lúc để ghép tự động. Chọn một ảnh để đặt riêng lên trang.
- **Thiết kế** — Thêm mẫu bưu thiếp, áp phích hoặc tự tạo lớp chữ và hình. Chọn lớp rồi kéo trên ảnh. Lớp tự dừng ở giữa và ở mép của trang hoặc của lớp khác, giữ Alt để đặt tự do. Dùng **Tô ẩn** và **Tô hiện** để sửa mặt nạ. **Thay ảnh** giữ khung và mặt nạ, còn ảnh thông minh giữ nguồn để dựng lại khi đổi kích thước.

Các công cụ màu, da và chỉnh khuôn mặt tác động đến ảnh nền. Lớp thiết kế nằm trên ảnh nền và dưới chữ, khung, logo của công cụ **Chữ & Khung**. Bản nháp trên thiết bị giữ các lớp. JPG, PNG và WebP lưu ảnh đã gộp.

## Mở RAW máy ảnh

1. Chọn **Mở ảnh** hoặc kéo tệp RAW vào trang. Ứng dụng giải mã bằng LibRaw WebAssembly trên thiết bị và mở sẵn **Camera Raw** trong **Thiết kế**. Bạn cũng có thể dùng **Thêm ảnh vào thiết kế** để đặt RAW vào một bố cục.
2. Chọn **Nâng sáng**, **Ấm áp** hoặc **Trong trẻo**, rồi tinh chỉnh bằng thanh trượt. Để dùng công cụ làm đẹp hoặc mẫu màu, chọn **Tạo bản sao để làm đẹp**, hoặc **Tạo bản sao để chỉnh** ngay trong bảng công cụ. Bản PNG gộp lớp theo kích thước đang chỉnh sẽ mở ở mục Chân dung. Tài liệu RAW vẫn nằm trong album.
3. Chọn **Xuất ảnh → PSD giữ lớp** để nhúng tệp RAW gốc vào Smart Object và lưu bộ lọc Camera Raw. Nếu ảnh gốc quá lớn cho PSD, ứng dụng tự thu nhỏ vừa đủ và ghi rõ kích thước trong hộp thoại: ảnh RAW một lớp còn tối đa 20 triệu điểm ảnh. Chọn **Bản đang chỉnh** khi muốn trang PSD nhỏ hơn nữa. Nếu tổng dung lượng PSD vượt 320 MiB, Lên Màu sẽ không mở lại được tệp này.

Tệp RAW nhúng trong PSD là tệp nguyên gốc, kể cả khi chọn **Bản đang chỉnh**. Tệp có thể chứa vị trí chụp và thông tin máy ảnh. Để tránh, hãy xuất JPG hoặc PNG, hoặc dùng **Tạo bản sao để làm đẹp** trước. **Thay ảnh** trên lớp RAW bỏ tệp cũ cùng bộ Camera Raw của nó, còn các bộ lọc bạn tự thêm được giữ.

Trình chọn tệp nhận DNG, CR2, CR3, NEF, NRW, ARW, RAF, RW2, ORF, PEF và một số định dạng khác. Khả năng giải mã phụ thuộc mẫu máy và kiểu nén. Tệp tối đa 160 MiB, 64 triệu điểm ảnh và 16.384 px mỗi cạnh. Cần HTTPS hoặc localhost, trình duyệt hỗ trợ WebAssembly, OffscreenCanvas và cách ly nguồn chéo. LibRaw dùng cân bằng trắng máy ảnh và tạo bản dựng sRGB 16 bit mỗi kênh. Camera Raw xử lý bản dựng này bằng số thực, lưu riêng dữ liệu gốc và tạo bản xem trước sRGB 8 bit.

Khi không mở được RAW, thông báo cho biết lý do: tệp lỗi hoặc máy ảnh chưa được hỗ trợ, không đủ bộ nhớ, ảnh vượt giới hạn điểm ảnh, không tải được bộ đọc hoặc giải mã quá 2 phút.

## Độ sâu màu và ICC

Trong **Xuất ảnh → PSD giữ lớp**, chọn **Tự động** và **Giữ màu gốc** nếu muốn tiếp tục chỉnh sửa. RAW và PSD 16 bit sẽ mặc định lưu 16 bit mỗi kênh. Chọn **8 bit** để giảm dung lượng. Lưu nguồn 8 bit thành 16 bit không phục hồi các mức màu đã mất.

- Khi mở PSD, ứng dụng đọc ICC, chuyển màu sang sRGB cho màn hình và giữ dữ liệu riêng của lớp ảnh 16 bit, nền chưa chỉnh và mặt nạ chưa sửa. Khi xuất, ứng dụng chuyển dữ liệu ảnh sang không gian đích và nhúng ICC. Có thể chọn **sRGB**, **Adobe RGB (1998)** hoặc **Display P3**. Không gian màu đích rộng hơn không khôi phục màu đã nằm ngoài dải sRGB khi giải mã RAW.
- Hỗ trợ ICC RGB dạng ma trận với đường cong đáp ứng từng kênh. Khi không có cấu hình, ứng dụng dùng sRGB. Nếu không đọc được cấu hình, ứng dụng cảnh báo và dùng sRGB. ICC RGB chỉ dùng bảng tra chưa được hỗ trợ.
- Để in, chọn **Xuất ảnh → PSD giữ lớp → CMYK**. So sánh hai ảnh, chọn ICC hoặc ICM của nhà in (tối đa 32 MiB) và thử bật **Mô phỏng màu giấy**. LittleCMS dùng cấu hình này để chuyển màu và ứng dụng nhúng cấu hình vào PSD. Ảnh đã có hồ sơ CMYK nhúng sẽ dùng hồ sơ đó cho đến khi bạn chọn hồ sơ khác, và **Dùng lại hồ sơ nhúng** quay về hồ sơ cũ. Hộp thoại ghi rõ hồ sơ nào sẽ được nhúng. Màu giấy chỉ ảnh hưởng bản xem thử. Khi có hồ sơ in, bật **Tô hồng vùng màu mực in không tái tạo được** để biết chỗ nào sẽ khác rõ khi in. Nếu thiếu ICC, màu là ước lượng và tệp xuất không gắn cấu hình in.
- Khi mở PSD CMYK, ứng dụng giữ các kênh mực gốc của lớp ảnh thông thường chưa sửa và của những điểm ảnh nền chưa sửa, khi lưu lại cùng cấu hình, cùng kích thước. Cắt, lật và xoay từng 90 độ cũng giữ mực. Chỉnh màu, xoay lệch, chỉnh phối cảnh, sửa méo ống kính và tách nền thì chuyển lại toàn bộ mực của nền. Việc chỉnh sửa và gộp lớp diễn ra trong RGB rồi chuyển về CMYK. Hãy kiểm tra lại lượng mực và màu trên bản in mẫu.
- Khi xuất PSD 16 bit từ ảnh gốc 16 bit, ứng dụng tính lại trên dữ liệu 16 bit các phần: chỉnh màu, làm đẹp da và các vùng khuôn mặt, cắt xoay, cọ mịn da, nền một màu, nền xóa phông, Camera Raw, mặt nạ vẽ trên lớp thiết kế và nhiều hiệu ứng lớp. Đường viền tách nền giữ hình dạng như bản xem trước, còn màu và độ trong suốt được tính ở 16 bit.
- Cọ xóa mụn, sao chép, xóa vật thể và nắn ảnh: phần được di chuyển hoặc chép từ chỗ khác trong ảnh được đọc lại từ ảnh 16 bit. Nội dung mới sinh ra ở vùng phẳng như bầu trời được làm mượt. Chi tiết mới sinh ra (kể cả bằng AI) và chỗ không tìm được nguồn dùng mẫu 8 bit, kèm cảnh báo khi phần đó đáng kể.
- Phần còn dùng mẫu 8 bit: bản xem trước, ảnh nền mới lấy từ tệp, chữ và hình, một số lớp có biến đổi hoặc bộ lọc. Ảnh gộp chuyển sang 8 bit khi có kiểu chỉnh màu chưa xem trước được hoặc chế độ hòa trộn chưa tính được ở 16 bit, kèm cảnh báo ghi tên lớp. JPG, PNG và WebP vẫn xuất ở 8 bit.

## PSD và ảnh thông minh

1. Chọn **Mở ảnh** hoặc kéo PSD vào vùng ảnh. Mở **Thiết kế** để chọn một lớp. Bạn cũng có thể dùng **Thêm ảnh vào thiết kế** để đặt cả tệp PSD vào một khung.
2. Với lớp ảnh, chọn **Mở nội dung** để sửa các lớp bên trong rồi **Áp dụng nội dung**. **Hủy** bỏ thay đổi đang thử. **Bộ lọc thông minh** cho phép chỉnh sáng, tương phản, độ đậm màu và độ mờ mà vẫn giữ nguồn.
3. **Tạo bản liên kết** để nhiều khung dùng chung nội dung. Sửa nội dung hoặc thay ảnh sẽ cập nhật các bản liên kết. Bộ lọc, vị trí, góc xoay, lật và mặt nạ vẫn riêng. Dùng **Tách liên kết** hoặc **Nhân đôi lớp** khi cần bản độc lập.
4. Chọn **Xuất ảnh → PSD giữ lớp → Tải PSD về** để lưu một tài liệu. Tệp có thể chứa ảnh gốc nhúng, vùng đã che và lớp ẩn. Nếu chỉ muốn chia sẻ phần đang thấy, hãy xuất PNG hoặc JPG.

Lên Màu mở PSD RGB, CMYK hoặc thang xám 8 và 16 bit, tối đa 320 MiB, 32 triệu điểm ảnh, 16.384 px mỗi cạnh và 150 lớp. Tài liệu thang xám được xuất dưới dạng RGB. Xuất PSD giới hạn 24 triệu điểm ảnh cho trang và khoảng 60 triệu điểm ảnh cho tất cả các lớp cộng lại. JPG, PNG và WebP giới hạn 32 triệu điểm ảnh. Ảnh gốc lớn hơn được thu nhỏ vừa đủ khi xuất, và tỷ lệ 200% cũng dừng ở mức này. Ảnh 16 bit cần nhiều bộ nhớ hơn và PSD đã xuất có thể vượt giới hạn mở lại, nhất là khi nhúng RAW nguyên gốc. Khi đó Lên Màu cảnh báo ngay sau khi lưu.

- **PSB** — Mở được như tài liệu hoặc lớp ảnh, trong cùng giới hạn với PSD ở trên. Lên Màu luôn lưu thành PSD.
- **Smart Object thiếu tệp nguồn** — Tài liệu vẫn mở. Lớp dùng ảnh xem trước có sẵn, hoặc một ô gạch chéo đánh dấu vị trí nếu không có ảnh. Chọn **Thay ảnh** để dùng ảnh mới. Nếu chưa thay, PSD xuất ra giữ liên kết gốc và lưu ô gạch chéo thành lớp trống, nhưng ảnh gộp có thể còn ô này.
- **Thiếu phông chữ** — Khi mở, thông báo ghi tên phông thiếu và các lớp chữ dùng phông đó. Bản xem trước dùng phông khác. PSD vẫn giữ tên phông gốc nếu bạn không đổi phông. Lên Màu không tự tải phông.

### Chỉnh tiếp trong Photoshop

- **Chữ** — Sửa nội dung trong **Thiết kế**. PSD giữ thông tin phông, kiểu từng đoạn và phép biến đổi của lớp chữ được hỗ trợ. Chữ thường từ **Chữ & Khung** cũng xuất thành lớp chữ. Phông thiếu trên máy có thể khiến bản xem trước khác với Photoshop.
- **Vector** — Chọn **Sửa điểm vector** rồi kéo điểm vàng. Khi di chuyển một điểm, hai tay nắm của đường Bézier đi theo. Nhấn **Xong** để quay lại thao tác di chuyển hình. PSD giữ đường nét, màu tô và viền.
- **Phương án thiết kế (Layer Comps)** — Trong **Thiết kế**, sắp xếp các lớp rồi chọn **Lưu thành phương án mới**. Mỗi phương án nhớ lớp nào hiện, lớp nào ẩn và vị trí từng lớp. Nhấn tên để chuyển qua lại. Phương án trong PSD được đọc và lưu lại. Lớp thêm sau sẽ ẩn trong phương án cũ, chọn **Ghi lại theo hiện tại** để thêm vào.
- **Căn nhiều lớp** — Trong **Thiết kế**, mở **Căn nhiều lớp**, đánh dấu các lớp rồi chọn căn mép hoặc căn giữa. Lớp ẩn, lớp khóa và lớp chỉnh màu không có trong danh sách.
- **Vùng chọn đã lưu** — Khi lớp có mặt nạ, lưu mặt nạ đó với một tên rồi dùng lại cho lớp khác, có thể đảo ngược. Vùng chọn nằm trong bản nháp trên máy, không ghi vào PSD.
- **Hiệu ứng lớp** — Chọn chữ, hình hoặc ảnh và mở **Hiệu ứng lớp**. Thử **Bóng lụa (Satin)** trên tiêu đề lớn, chọn dáng vệt sáng, hướng và kiểu dập nổi. Có thể kết hợp với đổ bóng, viền, phát sáng, phủ màu, chuyển sắc đối xứng hoặc xoay quanh tâm, bóng bên trong và sáng mép trong. Bấm **Ẩn tất cả hiệu ứng** để so sánh. Lớp phủ họa tiết từ Photoshop hiện đúng cỡ và chỉnh được độ đậm, cỡ họa tiết. **Phủ họa tiết từ ảnh** lặp lại một ảnh của bạn thành họa tiết, ảnh lớn được thu về tối đa 1024 px. Hiệu ứng lưu riêng với nội dung lớp. Các lớp cùng nhóm được liệt kê riêng trong trình chỉnh sửa và ghép lại theo thứ tự khi xuất. Nếu chuyển một lớp ra giữa nhóm khác, nhóm có thể bị chia tách.
- **Chỉnh màu theo lớp** — Trong **Thiết kế**, tạo một lớp chỉnh màu rồi chọn kiểu chỉnh. Có 15 kiểu để tạo mới: độ sáng và tương phản, đổi tông màu, độ rực màu, phơi sáng, điểm đen và trắng (Levels), đường cong sáng (Curves), cân bằng màu, ảnh đen trắng, đen trắng hai mức, giảm số màu, đảo màu, bộ lọc màu ảnh, trộn kênh màu, ánh xạ dải màu và chỉnh màu chọn lọc. Bảng tra màu lấy từ PSD hoặc từ nút **Dùng tệp LUT** (.cube hoặc .3dl, tối đa 65 điểm mỗi chiều và 16 MB). Bộ lọc màu ảnh, trộn kênh màu, ánh xạ dải màu, chỉnh màu chọn lọc và bảng tra màu chỉ cho hình ảnh gần đúng, có thể lệch so với Photoshop. Thiết lập chưa xem trước được, như dải màu nhiễu hoặc LUT dạng hồ sơ ICC, vẫn được giữ khi xuất PSD. Dùng mũi tên để đặt lớp ngay trên ảnh muốn sửa rồi bật **Cắt theo lớp hoặc nhóm bên dưới**. Dùng **Tô ẩn** để giữ lại màu gốc ở một số vùng. **Chỉ chủ thể** và **Chỉ nền** dùng AI tách nền trên máy để tạo mặt nạ. **Chỉ một màu** tạo mặt nạ từ màu bạn chạm trên ảnh, gồm cả phần sáng tối của màu đó, với độ rộng tùy chỉnh. Bật **Cộng thêm vào vùng đang có** để chọn nhiều màu. **Lấy màu theo ảnh mẫu** cân phần mặt nạ đang hiện theo sáng tối và tông màu của một ảnh khác, ví dụ chỉ đổi nền. Các mặt nạ này không đi theo khi cắt, xoay hoặc nắn ảnh sau đó, hãy tạo lại khi cần. Bỏ chọn **Áp dụng mặt nạ** để tạm ngừng che mà vẫn giữ nét cọ.
- **Bộ lọc thông minh** — Chọn một lớp ảnh, mở **Bộ lọc thông minh** rồi thêm một hoặc nhiều bộ lọc. Mỗi lớp có danh sách riêng, kể cả các bản liên kết. Có thể dùng Camera Raw, chỉnh sáng và tương phản, làm mờ Gaussian, mờ chuyển động, tăng nét, hạt phim và ô vuông. Dùng mũi tên để đổi thứ tự xử lý. Từng bộ lọc có mức áp dụng, chế độ hòa trộn và nút bật tắt riêng.
- **Camera Raw** — **Chỉnh từng màu** tác động lên một trong tám dải màu. **Phối màu theo ánh sáng** cho phép chọn màu riêng cho vùng tối, trung gian, vùng sáng hoặc toàn ảnh. Trong **Đường cong sáng**, kéo điểm để chỉnh tổng thể hoặc từng kênh đỏ, xanh lá, xanh dương. **Chi tiết và hiệu ứng** có các tùy chọn nâng cao cho tăng nét, giảm nhiễu sáng và màu, hạt phim và viền ảnh.

Ứng dụng giữ các mục Camera Raw chưa có thanh chỉnh bằng cách lưu lại dữ liệu nhị phân nếu thư viện đọc được kiểu dữ liệu đó. Khi cài phụ thuộc, `scripts/preserve-camera-raw.mjs` cập nhật hai bản phân phối cục bộ của `ag-psd` 34.2.8. Nếu cài đặt với `--ignore-scripts`, chạy `npm run postinstall` trước khi build. Cần kiểm tra lại bản vá và các kiểm thử PSD trước khi nâng phiên bản thư viện.
- **Mặt nạ bộ lọc** — Chọn **Chỉ vùng tô** để thêm hiệu ứng tại vùng quét cọ, hoặc **Trừ vùng tô** để giữ nguyên vùng đó. Phần trắng của hình thu nhỏ nhận bộ lọc, phần đen giữ ảnh gốc. Dùng **Ẩn bộ lọc** và **Hiện bộ lọc** để sửa vùng tô rồi chọn **Tô xong**. Các bộ lọc trên cùng một lớp chia sẻ mặt nạ này. Mặt nạ lớp riêng vẫn kiểm soát độ hiện của cả ảnh.
- **Smart Object** — PSD giữ nguồn nhúng hoặc thông tin liên kết ngoài, phép biến đổi và các Smart Filter được hỗ trợ. Lên Màu không tự đọc đường dẫn ngoài máy. Trình sửa nội dung hỗ trợ một cấp lồng nhau. Với nguồn chỉ xem trước được, giữ nguyên lớp để bảo toàn nguồn khi xuất. **Thay ảnh** sẽ đổi nguồn.

Chỉnh màu trực tiếp trên ảnh gốc và làm da được gộp vào nền. Muốn sửa màu sau khi xuất PSD, hãy dùng **Thiết kế → Chỉnh màu theo lớp**. Khung, logo và chữ lặp trong **Chữ & Khung** được gộp thành một lớp ảnh.

Bản xem trước có thể khác Photoshop ở Camera Raw, hiệu ứng của lớp và nhóm, đường cong, chuyển sắc, họa tiết, biến dạng và kiểu chữ phức tạp. Ứng dụng hỗ trợ mặt nạ Smart Filter 8 bit có dữ liệu đọc được, gắn với khung ảnh. Một số thông số Camera Raw, lớp điều chỉnh, bộ lọc hoặc dữ liệu riêng của plugin ngoài phạm vi hỗ trợ có thể bị mất. Hãy giữ bản gốc và kiểm tra bản xuất trước khi dùng thay thế. PSD có thể chứa đường dẫn đến tệp liên kết ngoài.

## Tính năng chính

- **Chỉnh màu sắc & Preset Studio:** 8 preset màu (Studio Trong Trẻo, Cưới Hàn Quốc, Nắng Ấm, Film Cổ Điển, Chân Dung Sáng Da, Tông Lạnh, Đen Trắng) và 10 thanh trượt chi tiết (Exposure, Contrast, Highlights, Shadows, Temp, Tint, Saturation, Vibrance, Sharpen, Vignette).
- **Chỉnh chân dung (Portrait Retouch):** Làm mịn da tự động giữ chi tiết mắt/tóc, làm sáng da, hồng hào, kèm cọ mịn da, cọ xóa mụn/khuyết điểm và cọ **Làm sáng**, **Làm tối** cho vùng tối, vùng trung gian hoặc vùng sáng. Bút cảm ứng đổi độ mạnh của cọ theo lực nhấn (chưa thử trên bút thật).
- **Nắn bóp thủ công (Liquify):** Đẩy (Push), Thu nhỏ (Pinch), Phóng to (Bloat) và Khôi phục vùng.
- **Xóa vật thể thừa:** Tô xóa bằng AI (mô hình LaMa chạy trên WebGPU, tải khoảng 62 MB ở lần đầu; máy không có GPU thì dùng Exemplar Patch Inpainting) và Nhân bản vùng (Clone Stamp), có thể xoay, lật và đổi cỡ mẫu.
- **Tách nền AI & Hậu cảnh:** Tách nền tự động ngay trên trình duyệt bằng `@imgly/background-removal`, hỗ trợ nền trong suốt (PNG), xóa phông Bokeh, nền màu đơn sắc và ghép ảnh nền.
- **Cắt, xoay, lật & Chữ/Khung viền:** Cắt theo tỷ lệ chuẩn, xoay 90°, nắn thẳng, lật ngang/dọc, chỉnh phối cảnh khi chụp nghiêng tòa nhà hoặc trang giấy, sửa méo ống kính bằng tay hoặc theo tên ống kính (dữ liệu [Lensfun](https://lensfun.github.io), xem [THIRD-PARTY.md](THIRD-PARTY.md)), thêm chữ watermark, khung viền và xuất ảnh JPG / PNG / WebP (JPG và WebP mặc định chất lượng 100% để giữ nét nhất, có sẵn mức Nhỏ gọn, Cao, Tối đa).
- **Công cụ Studio:** Kéo thả nhiều ảnh hoặc cả thư mục vào bất cứ đâu trong cửa sổ (Filmstrip), đổi ảnh bằng phím `,` và `.`, bấm **Lấy lại** trong 15 giây nếu lỡ bỏ một ảnh khỏi danh sách, Zoom/Pan, chia đôi Trước/Sau, giữ để xem ảnh gốc, Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), xuất hàng loạt cả Filmstrip vào một thư mục hoặc thành tệp ZIP. Mục **Tác giả và bản quyền** trong hộp thoại xuất ghi tên bạn vào JPG, PNG, WebP và PSD.
- **Xử lý bằng GPU:** Chỉnh màu, làm đẹp da và làm nét chạy trên WebGL2 (nhanh hơn 10–40 lần), tự quay về CPU nếu trình duyệt không hỗ trợ.
- **Ảnh iPhone (HEIC/HEIF):** Tự chuyển sang JPEG khi mở trên trình duyệt không đọc được HEIC.
- **Điện thoại & cảm ứng:** Chụm hai ngón để phóng to/thu nhỏ và kéo ảnh.
- **Cài như ứng dụng (PWA):** Cài lên màn hình chính, dùng được khi mất mạng sau lần mở đầu; tách nền AI cũng chạy offline sau lần dùng đầu tiên. Bản nháp được lưu tự động trên thiết bị.

## Thử màu và đồng bộ album

Trong **Chỉnh màu**, chọn preset để xem trên ảnh đang mở. Kéo **Cường độ preset** về 0% để trở về màu trước khi thử, hoặc lên 100% để dùng trọn preset. Đổi preset khi đang thử sẽ giữ cùng điểm xuất phát. Dùng **Trước / Sau** để so sánh, rồi chọn **Hủy thử màu** hoặc **Áp dụng màu**. Có thể hoàn tác cả lần áp dụng bằng một bước.

**Lấy màu từ ảnh** ước lượng ánh sáng và sắc độ chung của ảnh mẫu. Với hai ảnh có chủ thể hoặc ánh sáng khác nhau, hãy kiểm tra lại màu da và vùng sáng. Bạn có thể nhập và xuất preset cá nhân theo định dạng JSON của Lên Màu, phiên bản 1. Mỗi tệp nhập tối đa 1 MiB và 200 preset.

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
npm run samples       # tạo tệp PSD mẫu trong thư mục samples/
npm run check:bundle  # sau npm run build, kiểm tra dung lượng tải lần đầu
```

Xem thêm [ma trận tương thích](docs/compatibility.md) và [danh sách kiểm tra trong Photoshop](docs/photoshop-checklist.md).

## Triển khai lên GitHub Pages

Workflow `.github/workflows/deploy-pages.yml` tự build và đăng app mỗi khi đẩy lên nhánh `main`. Chỉ cần bật một lần: **Settings → Pages → Source: GitHub Actions**. App sẽ có địa chỉ `https://<tài-khoản>.github.io/<tên-repo>/`.

Khi tự host ở một đường dẫn con, đặt biến `BASE_PATH` lúc build, ví dụ `BASE_PATH=/len-mau/ npm run build`.

## Cấu trúc mã nguồn

- `src/App.jsx`: trạng thái editor và luồng thao tác chính.
- `src/hooks/`: nét cọ, xuất ảnh, lịch sử undo (giới hạn theo RAM), bản nháp, phím tắt, preset cá nhân.
- `src/components/`: thanh công cụ, canvas, filmstrip, hộp thoại xuất ảnh; `components/panels/` gồm bảng điều chỉnh của từng tab.
- `src/engine/`: xử lý ảnh (CPU `imagePipeline.js`, GPU `gpuPipeline.js`), xóa vật thể, tách nền, xuất ảnh, lưu nháp.
- `public/sw.js`, `public/manifest.webmanifest`: chế độ offline và cài đặt PWA.
