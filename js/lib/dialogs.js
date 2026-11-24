// 弹窗外壳 + 画布尺寸弹窗 + 导入弹窗 + 一点提示条。
//
// 全部是自绘 DOM，不依赖 PrimeVue（新版前端正在移除它），
// 只借 ComfyUI 的 CSS 变量配色，所以换主题也能看。

import { html, useState, useEffect, useRef, useCallback } from './vendor-blend.mjs';
import {
  ALIGN,
  ASPECT_RATIOS,
  alignSize,
  parseLayout,
  resolveSize,
  scaleDoc,
} from './doc.js';

// ---------------------------------------------------------------- 样式注入

let styleInjected = false;

export function injectStyle(cssText) {
  if (styleInjected) return;
  styleInjected = true;
  const el = document.createElement('style');
  el.id = 'moss-layout-style';
  el.textContent = cssText;
  document.head.appendChild(el);
}

// ---------------------------------------------------------------- 提示条

export function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `ml-toast ${kind}`;
  el.textContent = text;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('on'));
  setTimeout(() => {
    el.classList.remove('on');
    setTimeout(() => el.remove(), 220);
  }, 2400);
}

// ---------------------------------------------------------------- Esc 只交给最上层

let escStack = [];

function useEsc(active, handler) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const idRef = useRef({});

  useEffect(() => {
    if (!active) return undefined;
    const id = idRef.current;
    escStack.push(id);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (escStack[escStack.length - 1] !== id) return;
      e.preventDefault();
      e.stopPropagation();
      handlerRef.current?.();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      escStack = escStack.filter((one) => one !== id);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [active]);
}

// ---------------------------------------------------------------- 外壳

/**
 * 通用弹窗。zIndex 给嵌套弹窗用（尺寸 / 导入 浮在编辑器上面）。
 */
export function Modal({ title, onClose, onEsc, children, footer, actions, wide = false, narrow = false, zIndex = 10000, bodyClass = '' }) {
  // Esc 交给最上层：传了 onEsc 就用它（编辑器要「先收浮窗再关弹窗」）
  useEsc(true, () => (onEsc ? onEsc() : onClose?.()));

  return html`<div class="ml-overlay" style=${`z-index:${zIndex}`} onPointerDown=${(e) => {
    if (e.target === e.currentTarget) onClose?.();
  }}>
    <div class=${`ml-modal${wide ? ' wide' : ''}${narrow ? ' narrow' : ''}`} onPointerDown=${(e) => e.stopPropagation()}>
      <header class="ml-modal-head">
        <span class="ml-modal-title">${title}</span>
        <span class="spacer"></span>
        ${actions}
        <button class="ml-x" title="关闭 (Esc)" onClick=${onClose}>✕</button>
      </header>
      <div class=${`ml-modal-body ${bodyClass}`}>${children}</div>
      ${footer ? html`<footer class="ml-modal-foot">${footer}</footer>` : null}
    </div>
  </div>`;
}

function Field({ label, hint, children }) {
  return html`<div class="ml-field">
    <label class="ml-label">${label}</label>
    ${children}
    ${hint ? html`<span class="ml-hint">${hint}</span>` : null}
  </div>`;
}

// ---------------------------------------------------------------- 尺寸弹窗的偏好

const SIZE_PREFS_KEY = 'moss.layout.sizePrefs';
const MULTIPLES = [8, 16, 32, 64];
const MODES = ['axis', 'uniform', 'none'];

/** 上次用过的「比例 / 百万像素 / 对齐 / 缩放方式」。尺寸弹窗和导入弹窗共用一份 */
export function readSizePrefs() {
  const fallback = { ratio: '16:9 (Widescreen)', megapixels: 1, multiple: ALIGN, mode: 'axis' };
  try {
    const raw = JSON.parse(localStorage.getItem(SIZE_PREFS_KEY) || '{}') || {};
    return {
      ratio: ASPECT_RATIOS[raw.ratio] ? raw.ratio : fallback.ratio,
      megapixels: Number(raw.megapixels) > 0 ? Number(raw.megapixels) : fallback.megapixels,
      multiple: MULTIPLES.includes(Number(raw.multiple)) ? Number(raw.multiple) : fallback.multiple,
      mode: MODES.includes(raw.mode) ? raw.mode : fallback.mode,
    };
  } catch {
    return fallback;
  }
}

export function writeSizePrefs(patch) {
  try {
    localStorage.setItem(SIZE_PREFS_KEY, JSON.stringify({ ...readSizePrefs(), ...patch }));
  } catch {
    /* 隐私模式写不了就算了，不影响用 */
  }
}

// ---------------------------------------------------------------- 画布尺寸

const SCALE_MODES = [
  ['axis', '按轴缩放（x、y 各自倍率）'],
  ['uniform', '等比缩放（保持形状）'],
  ['none', '不缩放（框原地不动）'],
];

/**
 * 宽高输入 + 「按分辨率算」。画布尺寸弹窗和导入弹窗共用这一份，
 * 免得两处各写一遍（也免得两边算出来的数不一样）。
 * 比例 / 百万像素 / 对齐 会记在 localStorage 里，下次打开还是上次那套。
 */
export function SizeControls({ width, height, setWidth, setHeight, children }) {
  const prefs = readSizePrefs();
  const [ratio, setRatio] = useState(prefs.ratio);
  const [megapixels, setMegapixels] = useState(prefs.megapixels);
  const [multiple, setMultiple] = useState(prefs.multiple);

  const computed = resolveSize({ ratio, megapixels, multiple });

  const pickRatio = (value) => {
    setRatio(value);
    writeSizePrefs({ ratio: value });
  };
  const pickMegapixels = (value) => {
    setMegapixels(value);
    writeSizePrefs({ megapixels: value });
  };
  const pickMultiple = (value) => {
    setMultiple(value);
    writeSizePrefs({ multiple: value });
  };

  return html`<div>
    <div class="ml-size-grid">
      <${Field} label="宽" hint="自动对齐到 16 的倍数">
        <input class="ml-input" type="number" step=${ALIGN} min=${ALIGN} value=${width}
          onInput=${(e) => setWidth(Number(e.currentTarget.value) || 0)} />
      </${Field}>
      <${Field} label="高" hint="自动对齐到 16 的倍数">
        <input class="ml-input" type="number" step=${ALIGN} min=${ALIGN} value=${height}
          onInput=${(e) => setHeight(Number(e.currentTarget.value) || 0)} />
      </${Field}>
    </div>

    <div class="ml-divider"><span>或者按分辨率算</span></div>

    <div class="ml-size-grid three">
      <${Field} label="比例">
        <select class="ml-select" value=${ratio} onChange=${(e) => pickRatio(e.currentTarget.value)}>
          ${Object.keys(ASPECT_RATIOS).map((key) => html`<option value=${key}>${key}</option>`)}
        </select>
      </${Field}>
      <${Field} label="百万像素">
        <input class="ml-input" type="number" step="0.01" min="0.1" max="16" value=${megapixels}
          onInput=${(e) => pickMegapixels(Number(e.currentTarget.value) || 1)} />
      </${Field}>
      <${Field} label="对齐">
        <select class="ml-select" value=${multiple} onChange=${(e) => pickMultiple(Number(e.currentTarget.value))}>
          ${MULTIPLES.map((n) => html`<option value=${n}>${n}px</option>`)}
        </select>
      </${Field}>
    </div>

    <div class="ml-calc-row">
      <span class="ml-calc">算出来 <b>${computed.width} × ${computed.height}</b></span>
      <button
        class="ml-btn sm"
        onClick=${() => {
          setWidth(computed.width);
          setHeight(computed.height);
        }}
      >用这组尺寸</button>
    </div>

    ${children}
  </div>`;
}

export function SizeDialog({ doc, onApply, onClose }) {
  const [width, setWidth] = useState(doc.width);
  const [height, setHeight] = useState(doc.height);
  const [mode, setMode] = useState(() => readSizePrefs().mode);

  const nextW = alignSize(width);
  const nextH = alignSize(height);
  const sx = nextW / doc.width;
  const sy = nextH / doc.height;
  const changed = nextW !== doc.width || nextH !== doc.height;

  const pickMode = (value) => {
    setMode(value);
    writeSizePrefs({ mode: value });
  };

  return html`<${Modal}
    title="画布尺寸"
    narrow
    zIndex=${10100}
    onClose=${onClose}
    footer=${html`
      <button class="ml-btn" onClick=${onClose}>取消</button>
      <button
        class="ml-btn primary"
        onClick=${() => onApply({ width: nextW, height: nextH, mode })}
      >确定</button>
    `}
  >
    <${SizeControls} width=${width} height=${height} setWidth=${setWidth} setHeight=${setHeight}>
      <div class="ml-divider"><span>现有 ${doc.items.length} 个 box 怎么处理</span></div>

      <select class="ml-select" value=${mode} onChange=${(e) => pickMode(e.currentTarget.value)}>
        ${SCALE_MODES.map(([value, label]) => html`<option value=${value}>${label}</option>`)}
      </select>

      <p class="ml-preview">
        ${changed
          ? `画布会变成 ${nextW} × ${nextH}，box 按 x${sx.toFixed(2)} / y${sy.toFixed(2)} ${
              mode === 'none' ? '不缩放' : mode === 'uniform' ? '等比缩放' : '按轴缩放'
            }`
          : '尺寸没变，box 不会动'}
      </p>
    </${SizeControls}>
  </${Modal}>`;
}

// ---------------------------------------------------------------- 导入

export function ImportDialog({ doc, onApply, onClose }) {
  const [text, setText] = useState('');
  const [width, setWidth] = useState(doc.width);
  const [height, setHeight] = useState(doc.height);
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState([]);
  const parsedRef = useRef(null);

  // 边打边试解析：能解析就顺手把 JSON 里带的宽高填进来
  const tryParse = useCallback(
    (value) => {
      if (!String(value || '').trim()) {
        parsedRef.current = null;
        setError('');
        setWarnings([]);
        return;
      }
      try {
        const result = parseLayout(value, { width, height });
        parsedRef.current = result;
        setError('');
        setWarnings(result.warnings || []);
        if (result.hadSize) {
          setWidth(result.size.width);
          setHeight(result.size.height);
        }
      } catch (err) {
        parsedRef.current = null;
        setWarnings([]);
        setError(err.message);
      }
    },
    [width, height]
  );

  const submit = () => {
    let result;
    try {
      result = parseLayout(text, { width, height });
    } catch (err) {
      setError(err.message);
      return;
    }
    // 输入框里的宽高优先：JSON 里带了就自动填过，用户也可能手动改
    const targetW = alignSize(width);
    const targetH = alignSize(height);
    const base = result.doc;
    const next =
      targetW === base.width && targetH === base.height
        ? base
        : scaleDoc(base, { width: targetW, height: targetH }, 'axis');
    onApply({ doc: next, warnings: result.warnings });
  };

  return html`<${Modal}
    title="导入 MOSS Layout"
    narrow
    zIndex=${10100}
    onClose=${onClose}
    footer=${html`
      <button class="ml-btn" onClick=${onClose}>取消</button>
      <button class="ml-btn primary" disabled=${Boolean(error)} onClick=${submit}>导入</button>
    `}
  >
    <textarea
      class="ml-textarea tall"
      placeholder="把 MOSS Layout JSON 粘在这里（草稿形态和终稿形态都认）"
      value=${text}
      onInput=${(e) => {
        setText(e.currentTarget.value);
        tryParse(e.currentTarget.value);
      }}
    ></textarea>

    ${error ? html`<div class="ml-error">${error}</div>` : null}
    ${!error && warnings.length
      ? html`<div class="ml-warn">${warnings.map((w) => html`<div>· ${w}</div>`)}</div>`
      : null}

    <${SizeControls} width=${width} height=${height} setWidth=${setWidth} setHeight=${setHeight}>
      <p class="ml-hint">JSON 里带 width / height 的话会自动填进来，也可以自己改。</p>
    </${SizeControls}>
  </${Modal}>`;
}
