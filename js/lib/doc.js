// MOSS Layout 的数据层：坐标换算、编解码、校验、缩放。
//
// 这里没有任何 DOM，纯函数，可以直接用 node 跑单测（tools/test-doc.mjs）。
//
// 内部一律用「左上原点」的 [x1, y1, x2, y2] 加画布宽高；
// 只有写进节点、交给模型时才换成规范的中心原点 / yxyx 形态。
// 规范见 MOSS Layout JSON：
//   { summary:{meta,canvas,caption,palette}, items:[{label,caption,bbox,text?,tags?,palette?}],
//     bbox_coord_space:"abs_centralized", bbox_format:"yxyx" }

export const ALIGN = 16;

/** label 只有这三种，颜色也是按它定的 */
export const LABELS = ['object', 'character', 'text'];

export const LABEL_TEXT = {
  object: 'object',
  character: 'character',
  text: 'text',
};

/** 三种 label 的固定配色：描边更深，填充按 fillAlpha 调透明度 */
export const LABEL_COLORS = {
  object: { hue: 212, name: '蓝' },
  character: { hue: 152, name: '绿' },
  text: { hue: 32, name: '琥珀' },
};

/** 描边 + 填充（fillAlpha 由界面上的「底色」滑杆给） */
export function labelColor(label, fillAlpha = 0.5) {
  const hue = (LABEL_COLORS[label] || LABEL_COLORS.object).hue;
  return {
    fill: `hsla(${hue}, 62%, 88%, ${fillAlpha})`,
    stroke: `hsla(${hue}, 64%, 34%, 0.95)`,
  };
}

let seq = 0;
export function uid(prefix = 'box') {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}`;
}

export const canvasColors = (label, alpha) => labelColor(label, alpha);

// ---------------------------------------------------------------- 尺寸

export function alignSize(value) {
  const n = Math.round(Number(value) || 0);
  if (!Number.isFinite(n) || n <= 0) return ALIGN;
  return Math.max(ALIGN, Math.ceil(n / ALIGN) * ALIGN);
}

/** 官方 ResolutionSelector 的比例表，一字不差 */
export const ASPECT_RATIOS = {
  '1:1 (Square)': [1, 1],
  '2:3 (Portrait Photo)': [2, 3],
  '3:2 (Photo)': [3, 2],
  '3:4 (Portrait Standard)': [3, 4],
  '4:3 (Standard)': [4, 3],
  '9:16 (Portrait Widescreen)': [9, 16],
  '16:9 (Widescreen)': [16, 9],
  '21:9 (Ultrawide)': [21, 9],
};

/**
 * 按官方 ResolutionSelector 的算法算宽高：
 *   scale = sqrt(mp * 1024 * 1024 / (w_ratio * h_ratio))
 *   side  = round(side * scale / multiple) * multiple
 */
export function resolveSize({ ratio = '1:1 (Square)', megapixels = 1.0, multiple = ALIGN } = {}) {
  const [w, h] = ASPECT_RATIOS[ratio] || ASPECT_RATIOS['1:1 (Square)'];
  const step = Math.max(1, Math.round(Number(multiple) || ALIGN));
  const mp = Math.max(0.01, Number(megapixels) || 1);
  const scale = Math.sqrt((mp * 1024 * 1024) / (w * h));
  return {
    width: Math.max(step, Math.round((w * scale) / step) * step),
    height: Math.max(step, Math.round((h * scale) / step) * step),
  };
}

// ---------------------------------------------------------------- 坐标

/** 左上原点 → 规范的中心原点（yxyx，最小向下取整、最大向上取整） */
export function toMoss(bbox, size) {
  const [x1, y1, x2, y2] = bbox;
  const dx = size.width / 2;
  const dy = size.height / 2;
  const l = Math.floor(Math.min(x1, x2));
  const t = Math.floor(Math.min(y1, y2));
  const r = Math.ceil(Math.max(x1, x2));
  const b = Math.ceil(Math.max(y1, y2));
  return [t - dy, l - dx, b - dy, r - dx];
}

/** 中心原点（yxyx）→ 左上原点 */
export function fromMoss(mossBbox, size) {
  const [a, c, d, e] = mossBbox;
  const dx = size.width / 2;
  const dy = size.height / 2;
  return [c + dx, a + dy, e + dx, d + dy];
}

export function normalizeBbox(bbox, size = { width: 1024, height: 1024 }) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return [0, 0, size.width, size.height];
  const nums = bbox.map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
  const [x1, y1, x2, y2] = nums;
  return [
    Math.round(Math.min(x1, x2)),
    Math.round(Math.min(y1, y2)),
    Math.round(Math.max(x1, x2)),
    Math.round(Math.max(y1, y2)),
  ];
}

// ---------------------------------------------------------------- 文档

export function emptyDoc(size = { width: 1024, height: 1024 }) {
  return {
    width: alignSize(size.width),
    height: alignSize(size.height),
    summary: { caption: '', meta: [], canvas: 'single' },
    items: [],
  };
}

export function createItem(label = 'object', bbox, patch = {}) {
  return {
    id: uid(),
    label: LABELS.includes(label) ? label : 'object',
    caption: '',
    text: '',
    tags: [],
    palette: [],
    bbox: normalizeBbox(bbox),
    ...patch,
  };
}

// ---------------------------------------------------------------- palette

const HEX = /^#[0-9A-F]{6}$/;

/** 统一成大写 #RRGGBB；不合规的丢掉 */
export function normalizePalette(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const hex = String(raw || '').trim().toUpperCase();
    if (!HEX.test(hex)) continue;
    if (out.includes(hex)) continue;
    out.push(hex);
  }
  return out.slice(0, 5);
}

export const isValidHex = (value) => HEX.test(String(value || '').trim().toUpperCase());

/** 新建 box 的落点：错开一点，免得叠在一起看不见 */
export function defaultBboxFor(label, size, index = 0) {
  const step = Math.round(Math.min(size.width, size.height) * 0.06) + index * 18;
  if (label === 'text') {
    const w = Math.round(size.width * 0.4);
    const h = Math.round(size.height * 0.1);
    return [step + 40, step + 40, step + 40 + w, step + 40 + h];
  }
  const w = Math.round(size.width * 0.45);
  const h = Math.round(size.height * 0.35);
  return [step + 40, step + 40, step + 40 + w, step + 40 + h];
}

// ---------------------------------------------------------------- 输出倍率

/** 输出时的实际尺寸：画布 × 倍率，再对齐到 16 */
export function outputSize(doc, scale = 1) {
  const k = Number(scale);
  if (!Number.isFinite(k) || k <= 0) return { width: doc.width, height: doc.height };
  return {
    width: alignSize(doc.width * k),
    height: alignSize(doc.height * k),
  };
}

// ---------------------------------------------------------------- 输出

/** 自动推一个 canvas 值：多 box 就是 multi_panel */
export function autoCanvas(items) {
  return (items || []).length > 1 ? 'multi_panel' : 'single';
}

/**
 * 生成交给模型的单行 JSON。
 * 键顺序固定：summary → items → bbox_coord_space → bbox_format；不带 width / height。
 */
export function buildLayout(doc) {
  const size = { width: doc.width, height: doc.height };
  const summary = {};
  const meta = (doc.summary?.meta || []).map((s) => String(s).trim()).filter(Boolean);
  if (meta.length) summary.meta = meta;
  summary.canvas = doc.summary?.canvas || autoCanvas(doc.items);
  summary.caption = String(doc.summary?.caption || '').trim();
  const summaryPalette = normalizePalette(doc.summary?.palette);
  if (summaryPalette.length) summary.palette = summaryPalette;

  const items = (doc.items || []).map((item) => {
    const out = {
      label: item.label,
      caption: String(item.caption || '').trim(),
      bbox: toMoss(item.bbox, size),
    };
    if (item.label === 'text' && item.text) out.text = String(item.text);
    const tags = (item.tags || []).map((s) => String(s).trim()).filter(Boolean);
    if (tags.length) out.tags = tags;
    const palette = normalizePalette(item.palette);
    if (palette.length) out.palette = palette;
    return out;
  });

  return JSON.stringify({
    summary,
    items,
    bbox_coord_space: 'abs_centralized',
    bbox_format: 'yxyx',
  });
}

/** 给「复制」按钮：同样的内容，但换行缩进方便人看 */
export function prettyLayout(doc) {
  return JSON.stringify(JSON.parse(buildLayout(doc)), null, 2);
}

// ---------------------------------------------------------------- 导入

/**
 * 解析一段 JSON。
 * 认两种形态：
 *   终稿：bbox_coord_space = "abs_centralized" / bbox_format = "yxyx"（不带宽高）
 *   草稿：bbox_coord_space = "abs" / bbox_format = "xyxy"（带 width / height）
 * 不认识标记时靠「有没有负坐标」猜。
 */
export function parseLayout(text, fallbackSize = { width: 1024, height: 1024 }) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('先粘一段 MOSS Layout JSON 进来');

  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new Error(`不是合法 JSON：${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('最外层必须是一个 JSON 对象');
  }
  if (!Array.isArray(data.items) || !data.items.length) {
    throw new Error('items 不能为空：至少要有一个 box');
  }

  const warnings = [];
  const declared = data.bbox_coord_space;
  const looksCentral = Array.isArray(data.items?.[0]?.bbox)
    && data.items[0].bbox.some((v) => Number(v) < 0);
  const centralized = declared === 'abs_centralized' || declared === 'yxyx' || (declared === undefined && looksCentral);

  const hasSize = Number(data.width) > 0 && Number(data.height) > 0;
  const size = {
    width: alignSize(hasSize ? data.width : fallbackSize.width),
    height: alignSize(hasSize ? data.height : fallbackSize.height),
  };

  const items = [];
  data.items.forEach((item, index) => {
    const label = LABELS.includes(item?.label) ? item.label : null;
    if (!label) {
      warnings.push(`第 ${index + 1} 个 box 的 label「${item?.label}」不认识，已跳过`);
      return;
    }
    let bbox;
    try {
      bbox = centralized
        ? normalizeBbox(fromMoss(item.bbox, size), size)
        : normalizeBbox(item.bbox, size);
    } catch {
      warnings.push(`第 ${index + 1} 个 box 的 bbox 读不出来，已跳过`);
      return;
    }
    items.push({
      id: uid(),
      label,
      caption: String(item.caption ?? ''),
      text: String(item.text ?? ''),
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
      palette: normalizePalette(item.palette),
      bbox,
    });
  });
  if (!items.length) throw new Error('一个能用的 box 都没有：label 只有 object / character / text 三种');

  const doc = {
    width: size.width,
    height: size.height,
    summary: {
      caption: String(data.summary?.caption ?? ''),
      meta: Array.isArray(data.summary?.meta) ? data.summary.meta.map(String) : [],
      canvas: ['single', 'multi_panel', 'collage'].includes(data.summary?.canvas)
        ? data.summary.canvas
        : autoCanvas(items),
      palette: normalizePalette(data.summary?.palette),
    },
    items,
  };

  return { doc, size, warnings, hadSize: hasSize, centralized };
}

// ---------------------------------------------------------------- 校验

/** 返回 [{level:'error'|'warn', message}]，给右栏实时提示用 */
export function validateDoc(doc) {
  const out = [];
  const size = { width: doc.width, height: doc.height };
  if (!String(doc.summary?.caption || '').trim()) {
    out.push({ level: 'error', message: 'summary.caption 是空的：整张图的描述写在这里' });
  }
  if (!doc.items?.length) out.push({ level: 'error', message: '还没有任何 box' });

  const badSummary = (doc.summary?.palette || []).filter((hex) => !isValidHex(hex));
  if (badSummary.length) {
    out.push({ level: 'error', message: `summary.palette 里的「${badSummary[0]}」不是 #RRGGBB` });
  }

  doc.items?.forEach((item, index) => {
    const name = `第 ${index + 1} 个 box`;
    if (!String(item.caption || '').trim()) {
      out.push({ level: 'warn', message: `${name} 没写 caption` });
    }
    if (item.label === 'text' && !String(item.text || '')) {
      out.push({ level: 'error', message: `${name} 是 text，但没写要显示的文字` });
    }
    const [x1, y1, x2, y2] = item.bbox;
    if (!(x1 < x2 && y1 < y2)) {
      out.push({ level: 'error', message: `${name} 的框是反的（要 x1<x2 且 y1<y2）` });
      return;
    }
    if (x1 < 0 || y1 < 0 || x2 > size.width || y2 > size.height) {
      out.push({ level: 'warn', message: `${name} 超出画布，出图时会被裁掉` });
    }
    const bad = (item.palette || []).filter((hex) => !isValidHex(hex));
    if (bad.length) {
      out.push({ level: 'error', message: `${name} 的 palette 里「${bad[0]}」不是 #RRGGBB` });
    }
  });
  return out;
}

export const blocking = (list) => list.filter((one) => one.level === 'error');

// ---------------------------------------------------------------- 缩放

/**
 * 换画布尺寸时怎么处理现有 box。
 *   axis    按轴各自缩放（默认）：x * newW/oldW, y * newH/oldH
 *   uniform 等比：取较小的倍率，绕画布中心缩放，框的形状不变
 *   none    只改画布，框原地不动
 */
export function scaleDoc(doc, nextSize, mode = 'axis') {
  const size = { width: alignSize(nextSize.width), height: alignSize(nextSize.height) };
  const oldW = doc.width || size.width;
  const oldH = doc.height || size.height;
  if (mode === 'none' || !doc.items?.length) return { ...doc, ...size };

  const sx = size.width / oldW;
  const sy = size.height / oldH;
  const s = Math.min(sx, sy);
  const cx = size.width / 2;
  const cy = size.height / 2;
  const ocx = oldW / 2;
  const ocy = oldH / 2;

  const items = doc.items.map((item) => {
    const [x1, y1, x2, y2] = item.bbox;
    let bbox;
    if (mode === 'uniform') {
      bbox = [
        Math.round((x1 - ocx) * s + cx),
        Math.round((y1 - ocy) * s + cy),
        Math.round((x2 - ocx) * s + cx),
        Math.round((y2 - ocy) * s + cy),
      ];
    } else {
      bbox = [
        Math.round(x1 * sx),
        Math.round(y1 * sy),
        Math.round(x2 * sx),
        Math.round(y2 * sy),
      ];
    }
    return { ...item, bbox };
  });

  return { ...doc, ...size, items };
}
