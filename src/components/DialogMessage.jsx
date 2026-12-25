import React, { useEffect, useRef } from 'react';

/** Stands in for a dialog that is still loading, or could not be loaded. */
export default function DialogMessage({ onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Thông báo"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto rounded-xl border border-[#404144] bg-[#191a1c] p-5 text-sm text-neutral-100 shadow-2xl backdrop:bg-black/75"
    >
      <div className="space-y-4">
        {children}
        <button type="button" onClick={onClose} className="block min-h-11 rounded-lg bg-[#343537] px-4">Đóng</button>
      </div>
    </dialog>
  );
}
