import { Layers, SlidersHorizontal, ScanFace, Waves, Eraser, Scissors, Crop, Type } from 'lucide-react';

export const EDITOR_TABS = [
  { id: 'color', label: 'Chỉnh màu', compact: 'Màu', icon: SlidersHorizontal, hint: 'Chỉnh ánh sáng, màu sắc và áp dụng bộ màu' },
  { id: 'portrait', label: 'Chân dung', compact: 'Da', icon: ScanFace, hint: 'Làm mịn da và sửa khuyết điểm' },
  { id: 'design', label: 'Thiết kế', compact: 'Ghép', icon: Layers, hint: 'Ghép ảnh, thêm chữ và quản lý lớp' },
  { id: 'liquify', label: 'Nắn bóp', compact: 'Nắn', icon: Waves, hint: 'Chỉnh khuôn mặt và vóc dáng' },
  { id: 'erase', label: 'Xóa vật thể', compact: 'Xóa', icon: Eraser, hint: 'Tô lên vật thể cần xóa' },
  { id: 'background', label: 'Tách nền', compact: 'Nền', icon: Scissors, hint: 'Tách chủ thể hoặc thay phông nền' },
  { id: 'crop', label: 'Cắt & Xoay', compact: 'Cắt', icon: Crop, hint: 'Cắt, xoay và lật ảnh' },
  { id: 'text', label: 'Chữ & Khung', compact: 'Chữ', icon: Type, hint: 'Thêm chữ, logo và khung viền' },
];
