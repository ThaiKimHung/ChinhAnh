# Thư viện và mô hình bên thứ ba

Tra ngày 25/12/2026 từ `package.json` của từng gói và trang của từng mô hình.

## Thư viện đi kèm trang web

| Thành phần | Dùng để | Giấy phép |
|---|---|---|
| [@imgly/background-removal](https://github.com/imgly/background-removal-js) | Tách nền | **AGPL-3.0**, hoặc giấy phép thương mại của IMG.LY |
| [heic-to](https://github.com/hoppergee/heic-to) (gồm libheif) | Mở ảnh HEIC | LGPL-3.0 |
| [libraw-wasm](https://github.com/ybouane/LibRaw-Wasm) (gồm [LibRaw](https://www.libraw.org)) | Mở ảnh RAW | ISC cho phần bọc. LibRaw: LGPL-2.1 hoặc CDDL-1.0 |
| [lcms-wasm](https://www.npmjs.com/package/lcms-wasm) (gồm [Little CMS](https://www.littlecms.com)) | Chuyển màu theo ICC | MIT |
| [@mediapipe/tasks-vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) | Tìm khuôn mặt, chấm chọn | Apache-2.0 |
| [onnxruntime-web](https://github.com/microsoft/onnxruntime) | Chạy mô hình AI | MIT |
| [ag-psd](https://github.com/Agamnentzar/ag-psd) | Đọc và ghi PSD | MIT |
| [pako](https://github.com/nodeca/pako) | Nén | MIT và Zlib |
| [React](https://react.dev) | Giao diện | MIT |
| [lucide-react](https://lucide.dev) | Biểu tượng | ISC |
| [Inter](https://rsms.me/inter/) qua @fontsource-variable/inter | Phông chữ | OFL-1.1 |

## Mô hình AI, tải về khi dùng lần đầu

| Mô hình | Dùng để | Giấy phép |
|---|---|---|
| [ISNet (DIS)](https://github.com/xuebinqin/DIS) qua IMG.LY | Tách nền | MIT theo khai báo của IMG.LY |
| [LaMa](https://github.com/advimman/lama), bản ONNX của [g-ronimo](https://huggingface.co/g-ronimo/lama) | Xóa vật thể | Apache-2.0 |
| [SlimSAM-77](https://huggingface.co/Xenova/slimsam-77-uniform) | Chấm chọn vật thể | Apache-2.0 |
| MediaPipe Face Detector và Interactive Segmenter | Tìm khuôn mặt, chấm chọn | Chưa tra được giấy phép riêng của tệp mô hình |

## Dữ liệu

| Dữ liệu | Dùng để | Giấy phép |
|---|---|---|
| `src/engine/lensData.js`, rút gọn từ cơ sở dữ liệu ống kính của [Lensfun](https://lensfun.github.io) bằng `scripts/make-lens-data.mjs` | Sửa méo theo ống kính | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Tệp rút gọn giữ cùng giấy phép này |
