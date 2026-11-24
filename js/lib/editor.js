// 编辑器主体：左边画布 + 工具栏，右边 summary 与输出倍率。
//
// 状态只在这一个组件里，改完就写回节点的隐藏 widget（见 moss_layout.js），
// 所以工作流一存就带着布局走。
//
// 画布尺寸不弹窗：直接拖画布右边 / 下边 / 右下角，Shift 锁宽高比，Ctrl 连 box 一起缩放。

import { html, render, useState, useEffect, useRef, useMemo, isTypingTarget } from './vendor-blend.mjs';
import LayoutCanvas, { CANVAS_PAD } from './canvas.js';
import { Modal, ImportDialog, toast } from './dialogs.js';
import {
  LABELS,
  autoCanvas,
  buildLayout,
  createItem,
  defaultBboxFor,
  emptyDoc,
  outputSize,
  parseLayout,
  reduceRatio,
  scaleDoc,
  validateDoc,
} from './doc.js';

const GRID_OPTIONS = [1, 2, 4, 8, 16, 32];
const HISTORY_LIMIT = 80;

const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------- 节点读写

function widgetOf(node, name) {
  return node?.widgets?.find((w) => w.name === name) || null;
}

/**
 * 从节点读回文档。
 * 存的是外壳 { width, height, scale, layout_json }：尺寸和提示词绑在同一个值里，
 * 不会出现「widget 改了、排队时还是旧的」这种各说各话。
 * 尺寸原样用（老工作流里可能有非 32 倍数的画布），挪一下手柄就会归到 32。
 */
export function readFromNode(node) {
  const text = String(widgetOf(node, 'layout_json')?.value || '').trim();
  if (!text) {
    return { doc: emptyDoc({ width: 1024, height: 1024 }), warnings: [], empty: true, outputScale: 1 };
  }

  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };

  try {
    const payload = JSON.parse(text);
    const inner = typeof payload?.layout_json === 'string' ? payload.layout_json : null;
    const layout = inner ? JSON.parse(inner) : payload;
    const size = {
      width: num(payload?.width, 1024),
      height: num(payload?.height, 1024),
    };
    const result = parseLayout(JSON.stringify(layout), size);
    const scale = Number(payload?.scale);
    return {
      doc: { ...result.doc, width: size.width, height: size.height },
      warnings: result.warnings,
      empty: false,
      outputScale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    };
  } catch (err) {
    return {
      doc: emptyDoc({ width: 1024, height: 1024 }),
      warnings: [`原有布局读不出来（${err.message}），已换成空白画布`],
      empty: true,
      outputScale: 1,
    };
  }
}

/**
 * 写回节点。存的是「编辑态」：画布尺寸 + 输出倍率 + 按画布尺寸算好的布局。
 * 放大发生在后端输出时（nodes.py），所以编辑器里的画布和坐标永远是真尺寸。
 */
export function writeToNode(node, doc, outputScale = 1) {
  const payload = JSON.stringify({
    width: doc.width,
    height: doc.height,
    scale: Number(outputScale) || 1,
    layout_json: buildLayout(doc),
  });
  const layout = widgetOf(node, 'layout_json');
  if (layout) {
    layout.value = payload;
    // 新版前端还给每个 widget 存了一份 _state；只写 .value 的话，
    // 下一次重绘会用 _state 里的旧值盖回来（排队时就变成老布局）。
    if (layout._state && 'value' in layout._state) layout._state.value = payload;
  }
  if (node) node.__mossPayload = payload;
  node?.__mossRefreshInfo?.();
  node?.setDirtyCanvas?.(true, true);
}

// ---------------------------------------------------------------- 剪贴板

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage || '已复制', 'ok');
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      toast(okMessage || '已复制', 'ok');
      return true;
    } catch {
      toast('复制失败：浏览器不让访问剪贴板', 'bad');
      return false;
    }
  }
}

// ---------------------------------------------------------------- palette

const MAX_PALETTE = 5;

/** palette 选色器：一排色块 + 一个「＋」，规范要求 3–5 个大写 #RRGGBB */
function PaletteField({ value, onChange, label = 'palette（可选，按面积从大到小）' }) {
  const list = Array.isArray(value) ? value : [];
  const setAt = (index, hex) => {
    const next = [...list];
    next[index] = String(hex || '').toUpperCase();
    onChange(next);
  };

  return html`<div class="ml-pal">
    <label class="ml-label">${label}</label>
    <div class="ml-pal-row">
      ${list.map(
        (hex, index) => html`<span class="ml-swatch" key=${`${hex}-${index}`}>
          <input
            type="color"
            value=${hex}
            title=${hex}
            onInput=${(e) => setAt(index, e.currentTarget.value)}
          />
          <button
            class="ml-swatch-x"
            title="删掉这个颜色"
            onClick=${() => onChange(list.filter((_, i) => i !== index))}
          >×</button>
        </span>`
      )}
      ${list.length < MAX_PALETTE
        ? html`<button class="ml-btn sm" onClick=${() => onChange([...list, '#FFFFFF'])}>＋ 颜色</button>`
        : null}
    </div>
  </div>`;
}

// ---------------------------------------------------------------- 内联浮窗

function BoxPopover({ item, rect, onPatch, onDelete, onDuplicate, onClose }) {
  if (!item || !rect) return null;
  const width = 360;
  const height = item.label === 'text' ? 430 : 360;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.min(Math.max(8, left), window.innerWidth - width - 8);
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8);

  return html`<div class="ml-pop" style=${`left:${left}px;top:${top}px;width:${width}px`}>
    <div class="ml-pop-head">
      <span class=${`ml-dot ${item.label}`}></span>
      <select
        class="ml-select sm"
        value=${item.label}
        onChange=${(e) => onPatch({ label: e.currentTarget.value })}
      >
        ${LABELS.map((label) => html`<option value=${label}>${label}</option>`)}
      </select>
      <span class="spacer"></span>
      <button class="ml-btn sm" title="复制这个 box" onClick=${onDuplicate}>复制</button>
      <button class="ml-btn sm danger" title="删除这个 box" onClick=${onDelete}>删除</button>
      <button class="ml-x sm" title="收起" onClick=${onClose}>✕</button>
    </div>

    <label class="ml-label">caption（这个元素长什么样）</label>
    <textarea
      class="ml-textarea"
      placeholder="例如：a red ceramic cup on the wooden table"
      value=${item.caption}
      onInput=${(e) => onPatch({ caption: e.currentTarget.value })}
    ></textarea>

    ${item.label === 'text'
      ? html`<label class="ml-label">text（要渲染的确切字符，换行用 \\n）</label>
          <textarea
            class="ml-textarea"
            placeholder="把日常，过成诗。"
            value=${item.text}
            onInput=${(e) => onPatch({ text: e.currentTarget.value })}
          ></textarea>`
      : null}

    <label class="ml-label">tags（可选，逗号分隔）</label>
    <input
      class="ml-input"
      placeholder="ceramic_cup, ui_text"
      value=${(item.tags || []).join(', ')}
      onInput=${(e) =>
        onPatch({ tags: e.currentTarget.value.split(',').map((s) => s.trim()).filter(Boolean) })}
    />

    <${PaletteField} value=${item.palette} onChange=${(palette) => onPatch({ palette })} />
  </div>`;
}

// ---------------------------------------------------------------- 主体

function Editor({ node, onClose, initial }) {
  const [doc, setDoc] = useState(initial.doc);
  const [outputScale, setOutputScale] = useState(String(initial.outputScale ?? 1));
  const [selection, setSelection] = useState(null);
  const [grid, setGrid] = useState(4);
  const [fillAlpha, setFillAlpha] = useState(0.5);
  const [zoom, setZoom] = useState(1);
  const [showGrid, setShowGrid] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  const [canvasDrag, setCanvasDrag] = useState(null);
  const [fit, setFit] = useState(0.3);
  const [popRect, setPopRect] = useState(null);
  const [viewOpen, setViewOpen] = useState(false);
  const viewTimer = useRef(null);
  // Shift 多选时先把浮窗收起来，别让它盖住下一个要点的框
  const [popSuppressed, setPopSuppressed] = useState(false);

  const docRef = useRef(doc);
  docRef.current = doc;
  const history = useRef([]);
  const redoStack = useRef([]);
  const clipboard = useRef([]);
  const stageRef = useRef(null);
  const wrapRef = useRef(null);
  // 拖画布时按下那一刻的文档：每帧都从它重算，不累积舍入误差
  const canvasBase = useRef(null);

  const warnings = useMemo(() => validateDoc(doc), [doc]);
  const errors = warnings.filter((w) => w.level === 'error');

  // 任何改动都同步回节点的隐藏 widget
  useEffect(() => {
    writeToNode(node, doc, Number(outputScale) || 1);
  }, [doc, outputScale, node]);

  const dragging = Boolean(canvasDrag);

  // 适应窗口：容器变了、画布尺寸变了都重算。
  // 拖画布的这段时间里冻结：比例一变，指针和画布就对不上了。
  useEffect(() => {
    if (dragging) return undefined;
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => {
      const box = el.getBoundingClientRect();
      // 画布外还有一圈留白，算适应比例时一起算进去，免得框贴着边
      const fitScale = Math.min(
        (box.width - 24) / (doc.width + CANVAS_PAD * 2),
        (box.height - 24) / (doc.height + CANVAS_PAD * 2)
      );
      setFit(Math.max(0.05, Number.isFinite(fitScale) ? fitScale : 0.3));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc.width, doc.height, dragging]);

  const scale = fit * zoom;

  // ---------------------------------------------------------------- 历史

  const pushHistory = () => {
    const snap = JSON.stringify(docRef.current);
    if (history.current[history.current.length - 1] === snap) return;
    history.current.push(snap);
    if (history.current.length > HISTORY_LIMIT) history.current.shift();
    redoStack.current = [];
  };

  const mutate = (updater) => {
    pushHistory();
    setDoc((cur) => (typeof updater === 'function' ? updater(cur) : { ...cur, ...updater }));
  };

  const undo = () => {
    const snap = history.current.pop();
    if (!snap) {
      toast('没有可撤销的操作');
      return;
    }
    redoStack.current.push(JSON.stringify(docRef.current));
    setDoc(JSON.parse(snap));
    setSelection(null);
  };

  const redo = () => {
    const snap = redoStack.current.pop();
    if (!snap) {
      toast('没有可重做的操作');
      return;
    }
    history.current.push(JSON.stringify(docRef.current));
    setDoc(JSON.parse(snap));
    setSelection(null);
  };

  // ---------------------------------------------------------------- 增删改

  const addBox = (label) => {
    const index = docRef.current.items.length;
    const item = createItem(label, defaultBboxFor(label, docRef.current, index), {
      caption: '',
      text: '',
    });
    mutate((cur) => ({ ...cur, items: [...cur.items, item] }));
    setSelection({ id: item.id, ids: [item.id], kind: label });
  };

  const patchItem = (id, patch) => {
    mutate((cur) => ({
      ...cur,
      items: cur.items.map((it) => (it.id === id ? { ...it, ...patch } : it)),
    }));
  };

  const removeItems = (ids) => {
    const drop = new Set(ids || []);
    if (!drop.size) return;
    mutate((cur) => ({ ...cur, items: cur.items.filter((it) => !drop.has(it.id)) }));
    setSelection(null);
  };

  /** 清空所有 box（写进历史，Ctrl+Z 能撤回来） */
  const clearAll = () => {
    const count = docRef.current.items.length;
    if (!count) return;
    mutate((cur) => ({ ...cur, items: [] }));
    setSelection(null);
    setPopSuppressed(false);
    toast(`已清空 ${count} 个 box（Ctrl+Z 可撤销）`);
  };

  const duplicateItems = (ids) => {
    const picked = docRef.current.items.filter((it) => (ids || []).includes(it.id));
    if (!picked.length) return;
    const copies = picked.map((it) => ({
      ...clone(it),
      id: createItem(it.label, it.bbox).id,
      bbox: [it.bbox[0] + 20, it.bbox[1] + 20, it.bbox[2] + 20, it.bbox[3] + 20],
    }));
    mutate((cur) => ({ ...cur, items: [...cur.items, ...copies] }));
    setSelection({ id: copies[copies.length - 1].id, ids: copies.map((c) => c.id), kind: copies[0].label });
  };

  /** 粘贴：用剪贴板里的内容重新造一份，不依赖原来的 box 还在不在 */
  const pasteClipboard = () => {
    const src = clipboard.current;
    if (!src.length) return;
    const copies = src.map((it) => ({
      ...clone(it),
      id: createItem(it.label, it.bbox).id,
      bbox: [it.bbox[0] + 20, it.bbox[1] + 20, it.bbox[2] + 20, it.bbox[3] + 20],
    }));
    mutate((cur) => ({ ...cur, items: [...cur.items, ...copies] }));
    setSelection({ id: copies[copies.length - 1].id, ids: copies.map((c) => c.id), kind: copies[0].label });
    toast(`已粘贴 ${copies.length} 个 box`, 'ok');
  };

  const selectedIds = selection?.ids?.length ? selection.ids : selection?.id ? [selection.id] : [];
  const selectedItem = selectedIds.length === 1 ? doc.items.find((it) => it.id === selectedIds[0]) : null;

  /** 右栏列表里那一行的摘要：text 项显示要渲染的字，其余显示 caption */
  const boxPreview = (item) => {
    const body = item.label === 'text' ? item.text || item.caption : item.caption;
    const flat = String(body || '').replace(/\s+/g, ' ').trim();
    return flat || '（未填写）';
  };

  /** 点列表：选中对应框，并把它滚进视野 */
  const pickFromList = (item) => {
    setSelection({ id: item.id, ids: [item.id], kind: item.label });
    setPopSuppressed(false);
    requestAnimationFrame(() => {
      const stage = stageRef.current;
      const el = stage?.querySelector(`rect[data-id="${item.id}"]`);
      if (!stage || !el) return;
      const area = stage.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      const outside =
        box.top < area.top || box.bottom > area.bottom || box.left < area.left || box.right > area.right;
      if (outside) {
        stage.scrollBy({
          left: box.left - area.left - (area.width - box.width) / 2,
          top: box.top - area.top - (area.height - box.height) / 2,
        });
      }
    });
  };

  // ---------------------------------------------------------------- 视图菜单
  // 鼠标从按钮移到弹层之间有一条缝，不留缓冲的话一进去就关掉。
  const openViewMenu = () => {
    clearTimeout(viewTimer.current);
    setViewOpen(true);
  };
  const closeViewMenuSoon = () => {
    clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => setViewOpen(false), 260);
  };
  useEffect(() => () => clearTimeout(viewTimer.current), []);

  // ---------------------------------------------------------------- 浮窗位置

  useEffect(() => {
    if (!selectedItem || !stageRef.current) {
      setPopRect(null);
      return undefined;
    }
    const update = () => {
      const el = stageRef.current?.querySelector(`rect[data-id="${selectedItem.id}"]`);
      if (!el) {
        setPopRect(null);
        return;
      }
      setPopRect(el.getBoundingClientRect());
    };
    update();
    const stage = stageRef.current;
    stage.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      stage.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [selectedItem?.id, doc, scale]);

  // ---------------------------------------------------------------- 键盘

  // 逻辑要一直拿到最新的状态，但监听必须只注册一次：
  // 反复注册会把我们的监听排到弹窗外壳后面，Esc 就变成先关弹窗了。
  const apiRef = useRef(null);
  apiRef.current = { selection, selectedIds, undo, redo, removeItems, pasteClipboard, setSelection };

  useEffect(() => {
    const onKey = (e) => {
      const api = apiRef.current;
      const mod = e.ctrlKey || e.metaKey;
      const key = String(e.key || '').toLowerCase();

      // Esc：先收浮窗，收完了才轮到关弹窗
      // （这条分支只在浮窗开着的时候抢先生效；弹窗自己的 Esc 由 Modal 的 onEsc 处理）
      if (e.key === 'Escape') {
        if (!api.selection) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        api.setSelection(null);
        return;
      }

      // 正在打字就把快捷键还给输入框：Ctrl+Z 撤的是文字
      if (isTypingTarget(e.target)) return;

      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        api.undo();
        return;
      }
      if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault();
        e.stopPropagation();
        api.redo();
        return;
      }
      if (mod && key === 'c') {
        if (!api.selectedIds.length) return;
        clipboard.current = docRef.current.items.filter((it) => api.selectedIds.includes(it.id)).map(clone);
        e.preventDefault();
        e.stopPropagation();
        toast(`已复制 ${clipboard.current.length} 个 box`, 'ok');
        return;
      }
      if (mod && key === 'v') {
        if (!clipboard.current.length) return;
        e.preventDefault();
        e.stopPropagation();
        api.pasteClipboard();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!api.selectedIds.length) return;
        e.preventDefault();
        e.stopPropagation();
        api.removeItems(api.selectedIds);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // ---------------------------------------------------------------- 画布尺寸（拖拽）
  //
  // 尺寸不再弹窗：拖画布右边 / 下边 / 右下角。拖动期间把纸面的左/上边钉在原位，
  // 画布只往右下长，这样指针位移和尺寸变化是 1:1 的（否则居中会把边拖着走）。

  /** 量一下纸面现在离舞台左上角有多远，换算成 margin 钉住 */
  const measureAnchor = () => {
    const stage = stageRef.current;
    const paper = stage?.querySelector('.ml-paper');
    if (!stage || !paper) return null;
    const sr = stage.getBoundingClientRect();
    const pr = paper.getBoundingClientRect();
    const cs = getComputedStyle(stage);
    const left = pr.left - sr.left + stage.scrollLeft - (parseFloat(cs.paddingLeft) || 0);
    const top = pr.top - sr.top + stage.scrollTop - (parseFloat(cs.paddingTop) || 0);
    return { left: Math.max(0, Math.round(left)), top: Math.max(0, Math.round(top)) };
  };

  const startCanvasDrag = () => {
    pushHistory();
    canvasBase.current = clone(docRef.current);
    setCanvasDrag({ anchor: measureAnchor(), modifiers: { shift: false, ctrl: false } });
  };

  const resizeCanvas = ({ width, height, scaleBoxes, modifiers }) => {
    const base = canvasBase.current;
    if (!base) return;
    setDoc(scaleDoc(base, { width, height }, scaleBoxes ? 'axis' : 'none'));
    setCanvasDrag((cur) => (cur ? { ...cur, modifiers: { ...modifiers } } : cur));
  };

  const endCanvasDrag = () => {
    canvasBase.current = null;
    setCanvasDrag(null);
  };

  /** 右侧「倍率」：只在输出时放大，画布本身不变 */
  const outSize = outputSize(doc, Number(outputScale) || 1);

  const applyImport = ({ doc: nextDoc, warnings: warns }) => {
    mutate(() => nextDoc);
    setImportOpen(false);
    setSelection(null);
    if (warns?.length) warns.forEach((w) => toast(w, 'bad'));
    else toast(`导入 ${nextDoc.items.length} 个 box`, 'ok');
  };

  // ---------------------------------------------------------------- 渲染

  return html`<${Modal}
    title="MOSS Layout Editor"
    wide
    onClose=${onClose}
    onEsc=${() => {
      if (selection) {
        setSelection(null);
        setPopSuppressed(false);
        return;
      }
      onClose();
    }}
    bodyClass="ml-editor-body"
    actions=${html`
      <button class="ml-btn sm" onClick=${() => setImportOpen(true)}>导入</button>
      <button class="ml-btn sm" onClick=${() => copyText(buildLayout(doc), '提示词已复制')}>复制提示词</button>
    `}
  >
    <div class="ml-stage-wrap" ref=${wrapRef}>
      <div class="ml-ratio-chip" title="拖动画布右边 / 下边 / 右下角可以改尺寸">
        <b>${doc.width} × ${doc.height}</b>
        <span class="ml-ratio">${reduceRatio(doc.width, doc.height)}</span>
        ${dragging
          ? html`<span class="ml-ratio-mod">
              ${canvasDrag?.modifiers?.shift ? '锁比例' : ''}
              ${canvasDrag?.modifiers?.ctrl ? '缩放 box' : ''}
            </span>`
          : null}
      </div>
      <div
        class="ml-stage"
        ref=${stageRef}
        onWheel=${(e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          setZoom((z) => Math.min(3, Math.max(0.3, Number((z - Math.sign(e.deltaY) * 0.1).toFixed(2)))));
        }}
      >
        <${LayoutCanvas}
          doc=${doc}
          scale=${scale}
          grid=${grid}
          fillAlpha=${fillAlpha}
          showBoxes
          showGrid=${showGrid}
          selection=${selection}
          paperAnchor=${canvasDrag?.anchor || null}
          onSelect=${(next, meta) => {
            setSelection(next);
            setPopSuppressed(Boolean(meta?.shift));
          }}
          onBegin=${pushHistory}
          onChange=${(list) => {
            const map = new Map(list.map((one) => [one.id, one.bbox]));
            setDoc((cur) => ({
              ...cur,
              items: cur.items.map((it) => (map.has(it.id) ? { ...it, bbox: map.get(it.id) } : it)),
            }));
          }}
          onCommit=${() => {}}
          onCanvasBegin=${startCanvasDrag}
          onCanvasResize=${resizeCanvas}
          onCanvasEnd=${endCanvasDrag}
        />
      </div>

      <div class="ml-toolbar">
        ${LABELS.map(
          (label) => html`<button class=${`ml-btn sm add ${label}`} onClick=${() => addBox(label)}>
            <span class="ml-plus">+</span>${label}
          </button>`
        )}
        <button class="ml-btn sm" disabled=${!selectedIds.length} onClick=${() => removeItems(selectedIds)}>删除</button>
        <span class="ml-sep"></span>
        <div
          class="ml-view"
          onPointerEnter=${openViewMenu}
          onPointerLeave=${closeViewMenuSoon}
        >
          <span
            class="ml-view-trigger"
            onClick=${() => (viewOpen ? setViewOpen(false) : openViewMenu())}
          >视图 ▾</span>
          ${viewOpen
            ? html`<div
                class="ml-view-pop"
                onPointerEnter=${openViewMenu}
                onPointerLeave=${closeViewMenuSoon}
              >
                <label class="ml-pop-row">
                  <span>缩放</span>
                  <input type="range" min="0.3" max="3" step="0.05" value=${zoom}
                    onInput=${(e) => setZoom(Number(e.currentTarget.value))} />
                  <span class="ml-mono">${Math.round(zoom * 100)}%</span>
                  <button class="ml-btn sm" onClick=${() => setZoom(1)}>适应</button>
                </label>
                <label class="ml-pop-row">
                  <span>底色</span>
                  <input type="range" min="0" max="1" step="0.05" value=${fillAlpha}
                    onInput=${(e) => setFillAlpha(Number(e.currentTarget.value))} />
                  <span class="ml-mono">${Math.round(fillAlpha * 100)}%</span>
                </label>
                <label class="ml-pop-row">
                  <span>网格</span>
                  <select class="ml-select sm" value=${grid}
                    onChange=${(e) => setGrid(Number(e.currentTarget.value))}>
                    ${GRID_OPTIONS.map((n) => html`<option value=${n}>${n}px</option>`)}
                  </select>
                  <label class="ml-pop-row tight">
                    <input type="checkbox" checked=${showGrid}
                      onChange=${(e) => setShowGrid(e.currentTarget.checked)} />
                    <span>显示网格</span>
                  </label>
                </label>
              </div>`
            : null}
        </div>
      </div>

      <div class="ml-hintbar">
        <span><b>Ctrl</b>滚轮 缩放</span>
        <span><b>Shift</b>点击 多选</span>
        <span><b>Alt</b>点击 穿透</span>
        <span><b>拖画布边</b> 改尺寸（Shift 锁比例 · Ctrl 缩放 box）</span>
        <span><b>Ctrl+Z</b> 撤销</span>
        <span><b>Del</b> 删除</span>
        <span class="ml-count">${doc.items.length} 个 box</span>
      </div>
    </div>

    <aside class="ml-side">
      <label class="ml-label">summary.caption（整张图的描述）</label>
      <textarea
        class="ml-textarea"
        placeholder="一句话说清整张图：风格、光线、排版"
        value=${doc.summary.caption}
        onInput=${(e) => mutate((cur) => ({ ...cur, summary: { ...cur.summary, caption: e.currentTarget.value } }))}
      ></textarea>

      <label class="ml-label">summary.meta（可选，逗号分隔）</label>
      <input
        class="ml-input"
        placeholder="poster, monochrome"
        value=${(doc.summary.meta || []).join(', ')}
        onInput=${(e) =>
          mutate((cur) => ({
            ...cur,
            summary: {
              ...cur.summary,
              meta: e.currentTarget.value.split(',').map((s) => s.trim()).filter(Boolean),
            },
          }))}
      />

      <label class="ml-label">summary.canvas</label>
      <select
        class="ml-select"
        value=${doc.summary.canvas}
        onChange=${(e) => mutate((cur) => ({ ...cur, summary: { ...cur.summary, canvas: e.currentTarget.value } }))}
      >
        <option value="single">single（一幅画面）</option>
        <option value="multi_panel">multi_panel（切成多格）</option>
        <option value="collage">collage（拼贴）</option>
      </select>
      <span class="ml-hint">自动判断是 ${autoCanvas(doc.items)}</span>

      <${PaletteField}
        value=${doc.summary.palette}
        label="summary.palette（可选，整图主色）"
        onChange=${(palette) => mutate((cur) => ({ ...cur, summary: { ...cur.summary, palette } }))}
      />

      <div class="ml-side-block">
        <span class="ml-hint">输出时 width / height 会一起给出来；改画布拖右边 / 下边 / 右下角</span>

        <div class="ml-scale-row">
          <span class="ml-label">输出倍率</span>
          <input
            class="ml-input"
            type="number"
            step="0.1"
            min="0.1"
            max="8"
            value=${outputScale}
            placeholder="1"
            title="只影响输出：提示词坐标和宽高按这个倍率放大，画布本身不变"
            onInput=${(e) => setOutputScale(e.currentTarget.value)}
          />
          <span class="ml-mono">×</span>
        </div>
        <span class="ml-hint">
          只影响输出：${doc.width} × ${doc.height} → <b class="ml-mono">${outSize.width} × ${outSize.height}</b>，画布本身不变
        </span>
      </div>

      ${warnings.length
        ? html`<div class="ml-check">
            ${warnings.map(
              (one) => html`<div class=${`ml-check-row ${one.level}`}>
                <span class="ml-check-dot"></span>${one.message}
              </div>`
            )}
          </div>`
        : html`<div class="ml-check ok">检查通过：${doc.items.length} 个 box</div>`}
      ${errors.length
        ? html`<div class="ml-hint bad">有 ${errors.length} 个错误，排队时会被后端拦下</div>`
        : null}

      <div class="ml-side-block">
        <div class="ml-list-head">
          <span>所有 box</span>
          <span class="ml-mono">${doc.items.length}</span>
          <span class="spacer"></span>
          <button
            class="ml-btn sm"
            disabled=${!doc.items.length}
            title="删掉画布上所有 box（Ctrl+Z 可撤销）"
            onClick=${clearAll}
          >清空</button>
        </div>
        ${doc.items.length
          ? html`<div class="ml-list">
              ${doc.items.map(
                (item, index) => html`<button
                  class=${`ml-row ${item.label}${selectedIds.includes(item.id) ? ' on' : ''}`}
                  title=${boxPreview(item)}
                  onClick=${() => pickFromList(item)}
                >
                  <span class="ml-row-no">${index + 1}</span>
                  <span class="ml-row-label">${item.label}</span>
                  <span class="ml-row-text">${boxPreview(item)}</span>
                </button>`
              )}
            </div>`
          : html`<span class="ml-hint">还没有 box</span>`}
      </div>
    </aside>

    ${selection && selectedItem && !popSuppressed
      ? html`<${BoxPopover}
          item=${selectedItem}
          rect=${popRect}
          onPatch=${(patch) => patchItem(selectedItem.id, patch)}
          onDelete=${() => removeItems([selectedItem.id])}
          onDuplicate=${() => duplicateItems([selectedItem.id])}
          onClose=${() => setSelection(null)}
        />`
      : null}

    ${importOpen
      ? html`<${ImportDialog} doc=${doc} onApply=${applyImport} onClose=${() => setImportOpen(false)} />`
      : null}
  </${Modal}>`;
}

// ---------------------------------------------------------------- 打开弹窗

/**
 * 打开编辑器。数据进出都走节点的隐藏 widget，关掉就是在关一个 DOM 节点而已。
 */
export function openEditor(node, { onClose } = {}) {
  if (!node) return null;
  if (node.__mossEditorHost) {
    node.__mossEditorHost.remove();
    node.__mossEditorHost = null;
  }

  const initial = readFromNode(node);
  const host = document.createElement('div');
  host.className = 'ml-host';
  document.body.appendChild(host);
  node.__mossEditorHost = host;

  const close = () => {
    render(null, host);
    host.remove();
    if (node.__mossEditorHost === host) node.__mossEditorHost = null;
    node.setDirtyCanvas?.(true, true);
    onClose?.();
  };

  render(html`<${Editor} node=${node} initial=${initial} onClose=${close} />`, host);
  return { close };
}
