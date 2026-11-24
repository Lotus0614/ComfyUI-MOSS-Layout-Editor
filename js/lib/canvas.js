// 画布：把每个 box 画成一个带 label 的框。
//
// 移植自 MOSS 漫画工坊的 web/components/canvas.mjs，去掉了漫画专用的语义
// （panel / bubble / 角色表 / 竖排），只留「框 + label + 文字预览」。
//
// 交互：
//   Shift + 点击  加选 / 减选
//   Alt + 点击    在被压住的一摞里往下穿一层
//   普通点击      选中最上面那个；点已选中的保持整组
//   8 个手柄      单选框时出现，拖拽改尺寸
//   画布手柄      只在「调整画布」模式里出现，8 个角/边都能拖（32 网格）
//   Ctrl + 滚轮   缩放（由外层接管）

import { html, useRef, useState, useEffect } from './vendor-blend.mjs';
import { CANVAS_ALIGN, labelColor, OPPOSITE_ANCHOR, resolveRatioSize, snapCanvas, viewBoxOf } from './doc.js';

const MIN_SIZE = 40;
const SNAP = 6;

/** 框里显示的正文：text 优先显示要渲染的字符，其余显示 caption */
function bodyOf(item) {
  if (item.label === 'text') return item.text || item.caption || '';
  return item.caption || '';
}

/** 横排折行，整体居中 */
function horizontalLines(text, bbox, fontSize) {
  const [x1, y1, x2, y2] = bbox;
  const perLine = Math.max(1, Math.floor((x2 - x1 - 12) / (fontSize * 1.02)));
  const lines = [];
  for (const raw of String(text || '').split('\n')) {
    const chars = [...raw];
    for (let i = 0; i < chars.length; i += perLine) lines.push(chars.slice(i, i + perLine).join(''));
    if (!chars.length) lines.push('');
  }
  const maxLines = Math.max(1, Math.floor((y2 - y1 - 24) / (fontSize * 1.35)));
  const shown = lines.slice(0, maxLines);
  const startY = (y1 + y2) / 2 - (shown.length * fontSize * 1.35) / 2 + fontSize;
  return shown.map((line, i) => ({ x: (x1 + x2) / 2, y: startY + i * fontSize * 1.35, text: line }));
}

function ItemBox({ item, selected, primary, fillAlpha }) {
  const [x1, y1, x2, y2] = item.bbox;
  const w = Math.max(0, x2 - x1);
  const h = Math.max(0, y2 - y1);
  const color = labelColor(item.label, fillAlpha);
  const fontSize = Math.max(16, Math.min(w / 14, h / 5, 30));
  const body = bodyOf(item);
  const rows = horizontalLines(body, item.bbox, fontSize);
  const tag = `${item.label}`;

  return html`<g>
    <rect
      data-id=${item.id}
      class=${`ml-box ml-${item.label}${selected ? ' sel' : ''}${selected && !primary ? ' sel-multi' : ''}`}
      style=${`fill:${color.fill};stroke:${color.stroke}`}
      x=${x1}
      y=${y1}
      width=${w}
      height=${h}
    />
    <text class="ml-tag" x=${x1 + 6} y=${y1 + 15}>${tag}</text>
    ${rows.map(
      (row) => html`<text class="ml-text" x=${row.x} y=${row.y} font-size=${fontSize} text-anchor="middle">${row.text}</text>`
    )}
  </g>`;
}

export default function LayoutCanvas({
  doc,
  scale,
  grid = 4,
  fillAlpha = 0.5,
  showBoxes = true,
  showGrid = true,
  selection,
  locked = false,
  showCanvasHandles = false,
  scaleBoxes = false,
  paperAnchor = null,
  onSelect,
  onBegin,
  onChange,
  onCommit,
  onCanvasBegin,
  onCanvasResize,
  onCanvasEnd,
}) {
  const W = doc.width;
  const H = doc.height;
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const canvasDragRef = useRef(null);
  const [guides, setGuides] = useState([]);
  const [canvasDragging, setCanvasDragging] = useState(false);

  // 可视范围 = 画布 + 一圈留白 + 所有跑到外面的框。
  // 这样框拖出画布也不会被 SVG 视口裁掉，仍然能看到、能拖回来。
  const view = viewBoxOf(doc);
  const vx1 = view.x;
  const vy1 = view.y;
  const viewW = view.width;
  const viewH = view.height;

  function pointOf(event) {
    const rect = svgRef.current.getBoundingClientRect();
    return {
      x: vx1 + ((event.clientX - rect.left) / rect.width) * viewW,
      y: vy1 + ((event.clientY - rect.top) / rect.height) * viewH,
    };
  }

  function edges() {
    const xs = [0, W / 2, W];
    const ys = [0, H / 2, H];
    for (const item of doc.items) {
      xs.push(item.bbox[0], item.bbox[2]);
      ys.push(item.bbox[1], item.bbox[3]);
    }
    return { xs, ys };
  }

  function snap(value, candidates) {
    let best = value;
    let dist = SNAP + 1;
    for (const c of candidates) {
      const d = Math.abs(value - c);
      if (d < dist) {
        dist = d;
        best = c;
      }
    }
    return dist <= SNAP ? best : value;
  }

  function idsOf(sel) {
    if (!sel) return [];
    if (Array.isArray(sel.ids) && sel.ids.length) return sel.ids;
    return sel.id ? [sel.id] : [];
  }

  /** 指针压着的所有元素，上面的排前面（items 里越靠后画得越上） */
  function stackAt(pt) {
    return [...doc.items]
      .reverse()
      .filter((it) => pt.x >= it.bbox[0] && pt.x <= it.bbox[2] && pt.y >= it.bbox[1] && pt.y <= it.bbox[3]);
  }

  function onCanvasDown(event) {
    if (event.button !== 0) return;
    // 调整画布模式下 box 一律不可编辑：点哪儿都不选中、不拖动
    if (locked) return;
    if (!showBoxes) {
      onSelect?.(null, { shift: event.shiftKey });
      return;
    }
    const hits = stackAt(pointOf(event));
    const held = idsOf(selection);

    if (!hits.length) {
      if (!event.shiftKey) onSelect?.(null, { shift: false });
      return;
    }

    let target;
    if (event.altKey) {
      const index = hits.findIndex((it) => it.id === selection?.id);
      target = hits[(index + 1) % hits.length];
    } else {
      target = hits.find((it) => held.includes(it.id)) || hits[0];
    }

    let ids;
    if (event.shiftKey) {
      ids = held.includes(target.id) ? held.filter((id) => id !== target.id) : [...held, target.id];
      if (!ids.length) {
        onSelect?.(null, { shift: true });
        return;
      }
    } else if (held.includes(target.id)) {
      ids = held;
    } else {
      ids = [target.id];
    }

    const primary = ids.includes(selection?.id) ? selection.id : target.id;
    // 多选状态下单击（没有拖动）收敛成单个
    const collapse = !event.shiftKey && !event.altKey && ids.length > 1 ? target.id : null;
    onSelect?.({ kind: target.label, id: primary, ids }, { shift: event.shiftKey, alt: event.altKey });
    onBegin?.();
    startDrag(event, ids, 'move', primary, collapse);
  }

  function startDrag(event, ids, mode, primary, collapse = null) {
    const origin = {};
    for (const id of ids) {
      const item = doc.items.find((it) => it.id === id);
      if (item) origin[id] = [...item.bbox];
    }
    if (!origin[primary]) return;
    dragRef.current = { ids: Object.keys(origin), primary, mode, start: pointOf(event), origin, moved: false, collapse };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  }

  function onMove(event) {
    const drag = dragRef.current;
    if (!drag) return;
    const base = drag.origin[drag.primary];
    if (!base) return;
    const pt = pointOf(event);
    const dx = pt.x - drag.start.x;
    const dy = pt.y - drag.start.y;
    const step = Math.max(1, Number(grid) || 1);
    const round = (v) => Math.round(v / step) * step;

    if (drag.mode === 'move') {
      const moved = [base[0] + dx, base[1] + dy, base[2] + dx, base[3] + dy];
      const { xs, ys } = edges();
      const ox = snap(moved[0], xs) - moved[0];
      const oy = snap(moved[1], ys) - moved[1];
      setGuides(
        Math.abs(ox) > 0.5 || Math.abs(oy) > 0.5
          ? [
              ...(Math.abs(ox) > 0.5 ? [{ x: moved[0] + ox, y1: 0, y2: H }] : []),
              ...(Math.abs(oy) > 0.5 ? [{ y: moved[1] + oy, x1: 0, x2: W }] : []),
            ]
          : []
      );
      drag.moved = true;
      onChange?.(
        drag.ids.map((id) => {
          const b = drag.origin[id];
          return { id, bbox: [b[0] + dx + ox, b[1] + dy + oy, b[2] + dx + ox, b[3] + dy + oy].map(round) };
        })
      );
      return;
    }

    // 手柄：只改一个
    const [x1, y1, x2, y2] = base;
    const bbox = [x1, y1, x2, y2];
    if (drag.mode.includes('w')) bbox[0] = x1 + dx;
    if (drag.mode.includes('e')) bbox[2] = x2 + dx;
    if (drag.mode.includes('n')) bbox[1] = y1 + dy;
    if (drag.mode.includes('s')) bbox[3] = y2 + dy;
    if (bbox[2] - bbox[0] < MIN_SIZE) {
      if (drag.mode.includes('w')) bbox[0] = bbox[2] - MIN_SIZE;
      else bbox[2] = bbox[0] + MIN_SIZE;
    }
    if (bbox[3] - bbox[1] < MIN_SIZE) {
      if (drag.mode.includes('n')) bbox[1] = bbox[3] - MIN_SIZE;
      else bbox[3] = bbox[1] + MIN_SIZE;
    }

    drag.moved = true;
    onChange?.([{ id: drag.primary, bbox: bbox.map(round) }]);
  }

  function onUp() {
    const drag = dragRef.current;
    window.removeEventListener('pointermove', onMove);
    setGuides([]);
    dragRef.current = null;
    if (!drag) return;
    if (drag.moved) return onCommit?.();
    if (drag.collapse) {
      const item = doc.items.find((it) => it.id === drag.collapse);
      if (item) onSelect?.({ kind: item.label, id: item.id, ids: [item.id] }, { shift: false });
    }
  }

  useEffect(() => () => window.removeEventListener('pointermove', onMove), []);

  // ---------------------------------------------------------------- 画布尺寸（调整模式）
  //
  // 8 个角/边都能拖：对面那条边 / 角固定不动（anchor），内容跟着锚点走，
  // 所以拖左边就是往左长、内容不动。全程用「按下那一刻」的尺寸和 scale 算，
  // 视图缩放一变也不会跑偏。

  function beginCanvasResize(event, mode) {
    if (event.button !== 0) return;
    event.stopPropagation();
    canvasDragRef.current = {
      mode,
      start: { x: event.clientX, y: event.clientY },
      base: { width: W, height: H },
      scale: Number(scale) || 1,
      scaleBoxes: Boolean(scaleBoxes),
      modifiers: { shift: Boolean(event.shiftKey), ctrl: Boolean(event.ctrlKey || event.metaKey) },
    };
    onCanvasBegin?.();
    setCanvasDragging(true);
    window.addEventListener('pointermove', onCanvasMove);
    window.addEventListener('pointerup', onCanvasUp, { once: true });
    window.addEventListener('pointercancel', onCanvasUp, { once: true });
  }

  function onCanvasMove(event) {
    const drag = canvasDragRef.current;
    if (!drag) return;
    const mode = drag.mode;
    const dx = (event.clientX - drag.start.x) / drag.scale;
    const dy = (event.clientY - drag.start.y) / drag.scale;
    const wide = mode.includes('e') || mode.includes('w');
    const tall = mode.includes('n') || mode.includes('s');
    const targetW = mode.includes('e') ? drag.base.width + dx : mode.includes('w') ? drag.base.width - dx : drag.base.width;
    const targetH = mode.includes('s') ? drag.base.height + dy : mode.includes('n') ? drag.base.height - dy : drag.base.height;

    let width = wide ? snapCanvas(targetW) : drag.base.width;
    let height = tall ? snapCanvas(targetH) : drag.base.height;
    const shift = Boolean(event.shiftKey);
    const ctrl = Boolean(event.ctrlKey || event.metaKey);
    if (shift) {
      const locked = resolveRatioSize(drag.base.width, drag.base.height, targetW, targetH);
      width = locked.width;
      height = locked.height;
    }

    drag.modifiers = { shift, ctrl };
    onCanvasResize?.({
      width,
      height,
      anchor: OPPOSITE_ANCHOR[mode] || 'center',
      scaleBoxes: ctrl || drag.scaleBoxes,
      modifiers: drag.modifiers,
    });
  }

  function onCanvasUp() {
    const drag = canvasDragRef.current;
    window.removeEventListener('pointermove', onCanvasMove);
    window.removeEventListener('pointerup', onCanvasUp);
    window.removeEventListener('pointercancel', onCanvasUp);
    canvasDragRef.current = null;
    setCanvasDragging(false);
    if (drag) onCanvasEnd?.();
  }

  useEffect(
    () => () => {
      window.removeEventListener('pointermove', onCanvasMove);
      window.removeEventListener('pointerup', onCanvasUp);
      window.removeEventListener('pointercancel', onCanvasUp);
    },
    []
  );

  const handles = (bbox) => {
    const [x1, y1, x2, y2] = bbox;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    return [
      ['nw', x1, y1],
      ['n', mx, y1],
      ['ne', x2, y1],
      ['e', x2, my],
      ['se', x2, y2],
      ['s', mx, y2],
      ['sw', x1, y2],
      ['w', x1, my],
    ];
  };

  const selIds = idsOf(selection);
  const primaryId = selection?.id || selIds[selIds.length - 1] || null;
  const selectedItem = primaryId ? doc.items.find((it) => it.id === primaryId) : null;

  // 拖画布尺寸时网格固定 32，其余时候跟着「视图」里的设置
  const gridStep = canvasDragging ? CANVAS_ALIGN : grid;
  const gridLines = [];
  if (showGrid && gridStep >= 8 && scale * gridStep >= 6) {
    for (let x = gridStep; x < W; x += gridStep) gridLines.push({ x1: x, y1: 0, x2: x, y2: H });
    for (let y = gridStep; y < H; y += gridStep) gridLines.push({ x1: 0, y1: y, x2: W, y2: y, horizontal: true });
  }

  // 调整画布时把纸面钉住（覆盖 margin:auto），画布才会跟着指针动，而不是自己乱跑
  const anchor = paperAnchor ? `;margin-left:${paperAnchor.left}px;margin-top:${paperAnchor.top}px` : '';
  const canvasHandles = [
    ['nw', 0, 0],
    ['n', W / 2, 0],
    ['ne', W, 0],
    ['e', W, H / 2],
    ['se', W, H],
    ['s', W / 2, H],
    ['sw', 0, H],
    ['w', 0, H / 2],
  ];
  const grab = 18 / Math.max(0.05, scale);

  return html`<div class="ml-paper" style=${`width:${viewW * scale}px;height:${viewH * scale}px${anchor}`}>
    <svg
      ref=${svgRef}
      class=${locked ? 'locked' : ''}
      viewBox=${`${vx1} ${vy1} ${viewW} ${viewH}`}
      width=${viewW * scale}
      height=${viewH * scale}
      onPointerDown=${onCanvasDown}
    >
      <rect class="ml-canvas-bg" x="0" y="0" width=${W} height=${H} fill="#ffffff" />
      <rect class=${`ml-canvas-edge${canvasDragging || showCanvasHandles ? ' dragging' : ''}`} x="0" y="0" width=${W} height=${H} />

      ${gridLines.length
        ? html`<g class="ml-grid">${gridLines.map((g) => html`<line x1=${g.x1} y1=${g.y1} x2=${g.x2} y2=${g.y2} />`)}</g>`
        : null}

      ${showBoxes
        ? doc.items.map(
            (item) => html`<${ItemBox}
              key=${item.id}
              item=${item}
              selected=${selIds.includes(item.id)}
              primary=${item.id === primaryId}
              fillAlpha=${fillAlpha}
            />`
          )
        : null}

      ${guides.map((g) =>
        g.x !== undefined
          ? html`<line class="ml-guide" x1=${g.x} y1=${g.y1} x2=${g.x} y2=${g.y2} />`
          : html`<line class="ml-guide" x1=${g.x1} y1=${g.y} x2=${g.x2} y2=${g.y} />`
      )}

      ${!locked && showBoxes && selectedItem && selIds.length === 1
        ? handles(selectedItem.bbox).map(
            ([mode, x, y]) =>
              html`<rect
                class=${`ml-handle ${mode}`}
                x=${x - 6}
                y=${y - 6}
                width="12"
                height="12"
                onPointerDown=${(e) => {
                  e.stopPropagation();
                  startDrag(e, [selectedItem.id], mode, selectedItem.id);
                }}
              />`
          )
        : null}

      ${showCanvasHandles
        ? canvasHandles.map(
            ([mode, x, y]) =>
              html`<rect
                class=${`ml-canvas-handle ${mode}`}
                x=${x - grab / 2}
                y=${y - grab / 2}
                width=${grab}
                height=${grab}
                onPointerDown=${(e) => beginCanvasResize(e, mode)}
              />`
          )
        : null}
    </svg>
  </div>`;
}
