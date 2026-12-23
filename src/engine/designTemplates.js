import { createLayer } from './layers.js';

// A template adds ordinary editable layers above the user's photo.
export function postcardLayers() {
  return [
    createLayer('rect', { name: 'Giấy ngà', color: '#fff5df', width: 100, height: 24, y: 88 }),
    createLayer('rect', { name: 'Dòng kẻ', color: '#97432a', x: 50, y: 80, width: 88, height: 0.3 }),
    createLayer('text', { text: 'NHẬT KÝ HÀNH TRÌNH', align: 'left', color: '#97432a', fontSize: 2.3, width: 88, height: 4, y: 84 }),
    createLayer('text', { text: 'Một ngày ở Đà Lạt', align: 'left', color: '#322719', fontFamily: 'Times New Roman', italic: true, bold: false, fontSize: 8, width: 88, height: 12, y: 91 }),
  ];
}

export function posterLayers() {
  return [
    createLayer('rect', { name: 'Nền xanh', color: '#13322c', width: 100, height: 100 }),
    createLayer('ellipse', { name: 'Mặt trời', x: 66, y: 38, width: 80, height: 70, color: '#fb663b' }),
    ...[0, 1, 2, 3].map(i => createLayer('rect', {
      name: 'Đường chân trời', width: 100, height: 0.8 + i * 0.65, y: 54 + i * 5, color: '#13322c',
    })),
    createLayer('text', { text: 'ĐÊM NHẠC  /  19:30', fontSize: 3.2, align: 'left', width: 88, y: 92, height: 6, color: '#f7edce' }),
    createLayer('text', { text: 'Chiều hạ', fontSize: 19, fontFamily: 'Times New Roman', align: 'left', width: 90, y: 73, height: 26, color: '#f7edce' }),
  ];
}
