# Lên Màu (web-editor)

Trình chỉnh ảnh, ghép ảnh và thiết kế chạy hoàn toàn trong trình duyệt, không có máy chủ: React 19 + Vite + Tailwind 4, JavaScript.
Tính năng và giới hạn nằm ở `README.md`. Việc đang làm nằm ở `PLAN-CONTINUE.md`.

## Lệnh

| Việc | Lệnh |
|---|---|
| Chạy dev (cổng 5173) | `npm run dev` |
| Kiểm tra code | `npm run lint` |
| Một file test | `node --test tests/<ten>.test.js` |
| Toàn bộ test (khoảng 815 test) | `npm test` |
| Build | `npm run build` |
| Kiểm tra dung lượng, sau khi build | `npm run check:bundle` |
| Test giao diện (tự build) | `npm run test:e2e` |

- Test PSD và RAW khá nặng, cả bộ có thể mất vài phút. Khi đang sửa, chạy file test liên quan trước, cả bộ sau cùng.
- Nếu `test:e2e` báo thiếu trình duyệt, cần `npx playwright install chromium` (tải về máy, hỏi trước).

## Cấu trúc

- `src/App.jsx`: trạng thái và luồng chính. `src/hooks/`: cọ, xuất ảnh, hoàn tác, bản nháp, phím tắt.
- `src/components/`: khung giao diện. `src/components/panels/`: bảng điều chỉnh của từng công cụ.
- `src/engine/`: xử lý ảnh, không chứa giao diện. File `*.worker.js` chạy việc nặng ở luồng riêng.
  - Màu và da: `imagePipeline.js` (CPU), `gpuPipeline.js` (WebGL2). Xuất 16 bit: `edit16.js`, `effects16.js`, `mask16.js`.
  - PSD: `psdImport.js`, `psdExport.js`, `psdPixels.js`. Lớp thiết kế: `layers.js`. Bản nháp: `drafts.js`.
- `tests/`: test bằng Node. `e2e/`: test bằng Playwright.

## Quy tắc

- Chữ trên giao diện: tiếng Việt, dễ hiểu với người mới. Comment trong code: tiếng Anh.
- Sửa công thức màu hoặc da thì sửa cả bản CPU và GPU để hai bên ra cùng kết quả, rồi chạy `e2e/gpu.spec.js`. Xem thêm đường xuất 16 bit.
- Phần nào chỉ xử lý được 8 bit khi xuất 16 bit thì phải có cảnh báo cho người dùng.
- Thư viện nặng (PSD, RAW, ICC, AI) chỉ tải khi dùng tới. Lần tải đầu phải dưới 265 kB gzip.
- Việc xử lý ảnh lâu thì đưa vào worker để giao diện không bị đứng.
- Thêm thư viện, mô hình hoặc dữ liệu của bên ngoài thì ghi nguồn và giấy phép vào `THIRD-PARTY.md`.

## Dễ sai

- `ag-psd` khóa ở 34.2.8 và được `scripts/preserve-camera-raw.mjs` vá sau khi cài. Không nâng phiên bản khi chưa xem lại script. Nếu cài với `--ignore-scripts`, chạy `npm run postinstall`.
- `pako` được trỏ sang `src/engine/pako.js` trong `vite.config.js`.
- Trang cần header COOP/COEP để chạy WebAssembly nhiều luồng. Header có ở `vite.config.js` và `public/sw.js`, sửa thì sửa cả hai.
- `public/sw.js` lưu file cũ để chạy offline. Thấy bản cũ khi thử bản build thì kiểm tra service worker trước.
- Đẩy lên `main` là tự đăng lên GitHub Pages. Không push khi chưa được yêu cầu.

## Trước khi báo xong

Chạy `npm run lint`, test liên quan, `npm run build` và `npm run check:bundle`. Nếu sửa giao diện, mở ứng dụng với ảnh thật để xem.
