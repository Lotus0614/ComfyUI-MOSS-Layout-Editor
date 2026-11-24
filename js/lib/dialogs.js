// 弹窗外壳 + 导入弹窗 + 一点提示条。
//
// 全部是自绘 DOM，不依赖 PrimeVue（新版前端正在移除它），
// 只借 ComfyUI 的 CSS 变量配色，所以换主题也能看。

import { html, useState, useEffect, useRef } from './vendor-blend.mjs';
import { alignCanvas, fitDocToContent, parseLayout } from './doc.js';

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
 * 通用弹窗。zIndex 给嵌套弹窗用（导入浮在编辑器上面）。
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

// ---------------------------------------------------------------- 导入
//
// 不再手填宽高：JSON 里带 width/height 就用它（向上对齐到 32），
// 没带就按所有 box 的包围盒自动推一个刚好装得下的画布。

export function ImportDialog({ doc, onApply, onClose }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);

  /** 解析 + 定尺寸。失败就抛，交给调用方显示 */
  const build = (value) => {
    const parsed = parseLayout(value, { width: doc.width, height: doc.height });
    if (parsed.hadSize) {
      const width = alignCanvas(parsed.doc.width);
      const height = alignCanvas(parsed.doc.height);
      const aligned = width !== parsed.doc.width || height !== parsed.doc.height;
      return {
        doc: { ...parsed.doc, width, height },
        warnings: parsed.warnings,
        note: aligned
          ? `JSON 写的是 ${parsed.doc.width} × ${parsed.doc.height}，向上对齐到 32 → ${width} × ${height}`
          : `JSON 里写的 ${width} × ${height}`,
      };
    }
    const next = fitDocToContent(parsed.doc);
    return {
      doc: next,
      warnings: parsed.warnings,
      note: `JSON 没带宽高，按 box 自动推出 ${next.width} × ${next.height}（对齐到 32）`,
    };
  };

  const refresh = (value) => {
    if (!String(value || '').trim()) {
      setError('');
      setPreview(null);
      return;
    }
    try {
      const result = build(value);
      setError('');
      setPreview(result);
    } catch (err) {
      setPreview(null);
      setError(err.message);
    }
  };

  const submit = () => {
    let result;
    try {
      result = build(text);
    } catch (err) {
      setError(err.message);
      return;
    }
    onApply({ doc: result.doc, warnings: result.warnings });
  };

  return html`<${Modal}
    title="导入 MOSS Layout"
    narrow
    zIndex=${10100}
    onClose=${onClose}
    footer=${html`
      <button class="ml-btn" onClick=${onClose}>取消</button>
      <button class="ml-btn primary" disabled=${Boolean(error) || !text.trim()} onClick=${submit}>导入</button>
    `}
  >
    <textarea
      class="ml-textarea tall"
      placeholder="把 MOSS Layout JSON 粘在这里（草稿形态和终稿形态都认）"
      value=${text}
      onInput=${(e) => {
        setText(e.currentTarget.value);
        refresh(e.currentTarget.value);
      }}
    ></textarea>

    ${error ? html`<div class="ml-error">${error}</div>` : null}
    ${!error && preview
      ? html`<div class="ml-import-size"><b>画布</b> <span class="ml-mono">${preview.doc.width} × ${preview.doc.height}</span><span class="ml-import-note">${preview.note}</span></div>`
      : null}
    ${!error && preview?.warnings?.length
      ? html`<div class="ml-warn">${preview.warnings.map((w) => html`<div>· ${w}</div>`)}</div>`
      : null}

    <p class="ml-hint">导入后画布就换成上面的尺寸；想再改就拖画布右边 / 下边 / 右下角。</p>
  </${Modal}>`;
}
