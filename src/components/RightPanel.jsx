import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { EDITOR_TABS } from './editor-tools';
import ColorPanel from './panels/ColorPanel';
import PortraitPanel from './panels/PortraitPanel';
import LiquifyPanel from './panels/LiquifyPanel';
import ErasePanel from './panels/ErasePanel';
import BackgroundPanel from './panels/BackgroundPanel';
import CropPanel from './panels/CropPanel';
import TextFramePanel from './panels/TextFramePanel';
import RawNotice from './panels/RawNotice';
import { coversPage } from '../engine/layers';
import { lazyPart } from './lazyPart';
import './editor-controls.css';

const DesignPanel = lazyPart(() => import('./panels/DesignPanel'), 'Thiết kế'); // the largest panel

const PANELS = {
  color: ColorPanel,
  design: DesignPanel,
  portrait: PortraitPanel,
  liquify: LiquifyPanel,
  erase: ErasePanel,
  background: BackgroundPanel,
  crop: CropPanel,
  text: TextFramePanel,
};

const PHOTO_TABS = ['color', 'portrait', 'liquify', 'erase', 'background']; // these change the photo below the layers

export default function RightPanel({ activeTab, hasImage, mobilePanelOpen, onCloseMobilePanel, ...panelProps }) {
  useEffect(() => {
    if (hasImage) DesignPanel.preload(); // ready by the time it is opened
  }, [hasImage]);
  if (!hasImage) return null;

  const Panel = PANELS[activeTab];
  const { layers, canvasWidth, canvasHeight, onRetouchCopy, onSelectTab } = panelProps;
  const hiddenByRaw = PHOTO_TABS.includes(activeTab) && layers.some(layer => layer.rawName && coversPage(layer, canvasWidth, canvasHeight));

  return (
    <aside
      className={`${mobilePanelOpen ? 'flex' : 'hidden'} editor-controls shrink-0 flex-col max-h-[40dvh] overflow-hidden border-t border-[#343537] bg-[#191a1c] md:flex md:h-full md:max-h-none md:w-[310px] xl:w-[340px] md:border-t-0 md:border-l`}
      aria-label="Bảng điều chỉnh ảnh"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-[#343537] pl-4 pr-2 md:hidden">
        <h2 className="text-sm font-semibold text-slate-100">{EDITOR_TABS.find((tab) => tab.id === activeTab)?.label}</h2>
        <button
          type="button"
          onClick={onCloseMobilePanel}
          className="grid size-11 place-items-center rounded-lg text-slate-300 hover:bg-[#343537]"
          aria-label="Đóng bảng điều chỉnh"
        >
          <X className="size-[18px]" />
        </button>
      </div>
      <div key={activeTab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 space-y-5 md:p-4 xl:p-5">
        {hiddenByRaw && <RawNotice onCopy={() => onRetouchCopy(activeTab)} onOpenRaw={() => onSelectTab('design')} />}
        {Panel && <Panel {...panelProps} />}
      </div>
    </aside>
  );
}
