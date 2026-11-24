// 「调整画布」时贴在画布上方的浮窗：比例 + 百万像素 + 对齐 + 确定 / 取消。
//
// 这里不持状态：值都从 editor 传进来，改了就往回写，editor 再算预览。
// 比例 / 百万像素 / 对齐 / box 是否跟着缩放 会记在 localStorage 里，下次进来还是那套。

import { html } from './vendor-blend.mjs';
import { ASPECT_RATIOS, alignCanvas, resolveSize } from './doc.js';

const PANEL_PREFS_KEY = 'moss.layout.canvasPanel';
const MULTIPLES = [16, 32, 64];

const FALLBACK = { ratio: '16:9 (Widescreen)', megapixels: 1, multiple: 32, scaleBoxes: false };

export function readPanelPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PANEL_PREFS_KEY) || '{}') || {};
    return {
      ratio: ASPECT_RATIOS[raw.ratio] ? raw.ratio : FALLBACK.ratio,
      megapixels: Number(raw.megapixels) > 0 ? Number(raw.megapixels) : FALLBACK.megapixels,
      multiple: MULTIPLES.includes(Number(raw.multiple)) ? Number(raw.multiple) : FALLBACK.multiple,
      scaleBoxes: Boolean(raw.scaleBoxes),
    };
  } catch {
    return { ...FALLBACK };
  }
}

export function writePanelPrefs(patch) {
  try {
    localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify({ ...readPanelPrefs(), ...patch }));
  } catch {
    /* 隐私模式写不了就算了，不影响用 */
  }
}

/** 按这几项算出来的画布尺寸（会再过一道 32 对齐） */
export function panelSize(panel) {
  const size = resolveSize(panel);
  return { width: alignCanvas(size.width), height: alignCanvas(size.height) };
}

export function CanvasSizeBar({ panel, size, onPanel, onConfirm, onCancel }) {
  return html`<div class="ml-sizebar" onPointerDown=${(e) => e.stopPropagation()}>
    <span class="ml-sizebar-title">调整画布</span>

    <label class="ml-sizebar-field">
      <span>比例</span>
      <select
        class="ml-select sm"
        value=${panel.ratio}
        onChange=${(e) => onPanel?.({ ratio: e.currentTarget.value })}
      >
        ${Object.keys(ASPECT_RATIOS).map((key) => html`<option value=${key}>${key}</option>`)}
      </select>
    </label>

    <label class="ml-sizebar-field">
      <span>百万像素</span>
      <input
        class="ml-input"
        type="number"
        step="0.01"
        min="0.05"
        max="16"
        value=${panel.megapixels}
        onInput=${(e) => onPanel?.({ megapixels: Number(e.currentTarget.value) || FALLBACK.megapixels })}
      />
    </label>

    <label class="ml-sizebar-field">
      <span>对齐</span>
      <select
        class="ml-select sm"
        value=${panel.multiple}
        onChange=${(e) => onPanel?.({ multiple: Number(e.currentTarget.value) })}
      >
        ${MULTIPLES.map((n) => html`<option value=${n}>${n}px</option>`)}
      </select>
    </label>

    <label class="ml-sizebar-check" title="勾上以后，选尺寸和拖手柄时 box 都按轴跟着缩放">
      <input
        type="checkbox"
        checked=${panel.scaleBoxes}
        onChange=${(e) => onPanel?.({ scaleBoxes: e.currentTarget.checked })}
      />
      <span>box 跟着缩放</span>
    </label>

    <span class="ml-sizebar-size" title="当前预览尺寸">${size.width} × ${size.height}</span>
    <span class="spacer"></span>
    <button class="ml-btn sm" onClick=${onCancel}>取消</button>
    <button class="ml-btn sm primary" onClick=${onConfirm}>确定</button>
  </div>`;
}
