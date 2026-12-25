import React from 'react';
import { EDITOR_TABS } from './editor-tools';

export default function LeftNav({ activeTab, onSelectTab }) {
  return (
    <nav
      aria-label="Công cụ chỉnh ảnh"
      className="order-last flex min-w-0 shrink-0 overflow-x-auto border-t border-[#343537] bg-[#191a1c] px-1 pb-[env(safe-area-inset-bottom)] md:order-first md:w-[92px] md:flex-col md:overflow-x-hidden md:overflow-y-auto md:border-t-0 md:border-r md:px-0 md:py-2"
    >
      {EDITOR_TABS.map(({ id, icon: Icon, label, compact, hint }) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            aria-pressed={active}
            aria-label={label}
            title={hint}
            className={`relative flex min-h-14 min-w-[12.5%] md:min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-400 md:min-h-12 md:flex-[0_1_4rem] md:gap-1.5 md:text-xs ${
              active
                ? 'bg-amber-400/8 text-amber-400 before:absolute before:inset-x-2 before:top-0 before:h-0.5 before:bg-current md:before:inset-x-auto md:before:inset-y-2 md:before:left-0 md:before:h-auto md:before:w-0.5'
                : 'text-neutral-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Icon aria-hidden="true" className="size-5" strokeWidth={active ? 2 : 1.65} />
            <span className="sm:hidden">{compact}</span>
            <span className="hidden sm:block">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
