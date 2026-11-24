// MOSS Layout 数据层的自测：纯函数，不依赖 ComfyUI 和浏览器。
//   node tools/test-doc.mjs
import assert from 'node:assert/strict';

import {
  alignCanvas,
  alignSize,
  anchorPoint,
  ASPECT_RATIOS,
  buildLayout,
  emptyDoc,
  fitDocToContent,
  fromMoss,
  normalizePalette,
  OPPOSITE_ANCHOR,
  outputSize,
  parseLayout,
  previewCanvas,
  reduceRatio,
  resolveRatioSize,
  resolveSize,
  snapCanvas,
  toMoss,
  validateDoc,
  viewBoxOf,
} from '../js/lib/doc.js';

const results = [];
const test = (name, fn) => {
  try {
    fn();
    results.push(true);
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push(false);
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
};

const SIZE = { width: 1536, height: 1024 };

// ---------------------------------------------------------------- 坐标

test('左上原点 → 中心原点（yxyx），最小值向下取整、最大值向上取整', () => {
  // 规范里的例子：1536×1024，杯子 [176,224,800,864] → [-288,-592,352,32]
  assert.deepEqual(toMoss([176, 224, 800, 864], SIZE), [-288, -592, 352, 32]);
});

test('中心原点 → 左上原点，能往返', () => {
  const bbox = [100, 200, 700, 900];
  const back = fromMoss(toMoss(bbox, SIZE), SIZE);
  assert.deepEqual(back, bbox);
});

test('小数坐标进 toMoss 会被夹成整数', () => {
  const out = toMoss([10.4, 20.6, 100.2, 200.9], SIZE);
  out.forEach((v) => assert.equal(Number.isInteger(v), true));
});

test('宽高对齐到 16 的倍数', () => {
  assert.equal(alignSize(1000), 1008);
  assert.equal(alignSize(1024), 1024);
  assert.equal(alignSize(3), 16);
  assert.equal(alignSize(0), 16);
});

test('画布尺寸对齐到 32 的倍数，最小 32', () => {
  assert.equal(alignCanvas(1000), 1024);
  assert.equal(alignCanvas(1024), 1024);
  assert.equal(alignCanvas(1200), 1216);
  assert.equal(alignCanvas(31), 32);
  assert.equal(alignCanvas(0), 32);
  assert.equal(alignCanvas(-5), 32);
});

test('宽高比约分到最简', () => {
  assert.equal(reduceRatio(1024, 1024), '1:1');
  assert.equal(reduceRatio(1920, 1080), '16:9');
  assert.equal(reduceRatio(800, 608), '25:19');
  assert.equal(reduceRatio(0, 0), '1:1');
});

test('拖画布吸附：就近取 32 的倍数', () => {
  assert.equal(snapCanvas(1100), 1088);
  assert.equal(snapCanvas(1000), 992);
  assert.equal(snapCanvas(10), 32);
  assert.equal(snapCanvas(0), 32);
});

test('分辨率算法跟官方 ResolutionSelector 一致，结果再对齐到 32', () => {
  const cases = [
    [{ ratio: '1:1 (Square)', megapixels: 1, multiple: 32 }, 1024, 1024],
    [{ ratio: '16:9 (Widescreen)', megapixels: 1, multiple: 32 }, 1376, 768],
    [{ ratio: '9:16 (Portrait Widescreen)', megapixels: 1, multiple: 32 }, 768, 1376],
    [{ ratio: '2:3 (Portrait Photo)', megapixels: 1, multiple: 32 }, 832, 1248],
    [{ ratio: '4:3 (Standard)', megapixels: 2, multiple: 32 }, 1664, 1248],
    [{ ratio: '21:9 (Ultrawide)', megapixels: 1, multiple: 64 }, 1536, 640],
  ];
  for (const [input, wantW, wantH] of cases) {
    const got = resolveSize(input);
    assert.equal(`${got.width}×${got.height}`, `${wantW}×${wantH}`, JSON.stringify(input));
    assert.equal(got.width % 32, 0, `宽要 32 的倍数：${got.width}`);
    assert.equal(got.height % 32, 0, `高要 32 的倍数：${got.height}`);
  }
  assert.equal(Object.keys(ASPECT_RATIOS).length, 8);
});

// ---------------------------------------------------------------- 画布预览

const boxDoc = () => ({
  width: 1024,
  height: 768,
  summary: { caption: 'x', meta: [], canvas: 'single' },
  items: [{ id: 'a', label: 'object', caption: 'c', text: '', tags: [], bbox: [100, 200, 300, 400] }],
});

test('锚点：四角四边加中心', () => {
  assert.deepEqual(anchorPoint('nw', 100, 50), [0, 0]);
  assert.deepEqual(anchorPoint('se', 100, 50), [100, 50]);
  assert.deepEqual(anchorPoint('n', 100, 50), [50, 0]);
  assert.deepEqual(anchorPoint('w', 100, 50), [0, 25]);
  assert.deepEqual(anchorPoint('center', 100, 50), [50, 25]);
  assert.equal(OPPOSITE_ANCHOR.w, 'e');
  assert.equal(OPPOSITE_ANCHOR.nw, 'se');
  assert.equal(OPPOSITE_ANCHOR.s, 'n');
});

test('选比例改尺寸：以中心为原点，内容只平移不缩放', () => {
  const next = previewCanvas(boxDoc(), { width: 1280, height: 960, anchor: 'center' });
  assert.deepEqual([next.tx, next.ty], [128, 96]);
  assert.deepEqual(next.doc.items[0].bbox, [228, 296, 428, 496]);
  assert.equal(next.doc.width, 1280);
});

test('拖右边：左边固定，内容不动', () => {
  const next = previewCanvas(boxDoc(), { width: 1280, height: 768, anchor: 'w' });
  assert.deepEqual([next.tx, next.ty], [0, 0]);
  assert.deepEqual(next.doc.items[0].bbox, [100, 200, 300, 400]);
});

test('拖左边：右边固定，内容整体右移', () => {
  const next = previewCanvas(boxDoc(), { width: 1280, height: 768, anchor: 'e' });
  assert.deepEqual([next.tx, next.ty], [256, 0]);
  assert.deepEqual(next.doc.items[0].bbox, [356, 200, 556, 400]);
});

test('拖动时连 box 一起缩放：绕锚点按轴缩放', () => {
  const next = previewCanvas(boxDoc(), { width: 2048, height: 1536, anchor: 'nw', scale: true });
  assert.deepEqual(next.doc.items[0].bbox, [200, 400, 600, 800]);
  // 绕中心缩放：内容中心不动
  const centered = previewCanvas(boxDoc(), { width: 2048, height: 1536, anchor: 'center', scale: true });
  assert.deepEqual(centered.doc.items[0].bbox, [200, 400, 600, 800]);
});

test('预览用的小数坐标会收敛成整数', () => {
  const next = previewCanvas(boxDoc(), { width: 1100, height: 800, anchor: 'center' });
  next.doc.items[0].bbox.forEach((v) => assert.equal(Number.isInteger(v), true));
});

test('可视范围：画布 + 留白 + 跑出去的框', () => {
  const plain = viewBoxOf({ width: 1024, height: 512, items: [] });
  assert.deepEqual(plain, { x: -96, y: -96, width: 1216, height: 704 });
  const out = viewBoxOf({ width: 1024, height: 512, items: [{ bbox: [-200, -50, 10, 10] }] });
  assert.equal(out.x, -210);
  assert.equal(out.y, -96);
  assert.equal(out.width, 1216 + 114);
});

test('Shift 锁比例：主边吸 32，另一边按比例（16 对齐）', () => {
  // 16:9 的画布，只拖宽：宽吸到 1216，高 = 1216 / (1024/576) = 684 → 688
  const wide = resolveRatioSize(1024, 576, 1216, 576);
  assert.equal(wide.width, 1216);
  assert.equal(wide.height % 16, 0, `高要 16 对齐，收到 ${wide.height}`);
  assert.ok(Math.abs(wide.width / wide.height - 1024 / 576) < 0.02, `${wide.width}×${wide.height}`);

  // 只拖高：高吸 32，宽按比例
  const tall = resolveRatioSize(1024, 576, 1024, 700);
  assert.equal(tall.height, 704);
  assert.ok(Math.abs(tall.width / tall.height - 1024 / 576) < 0.02, `${tall.width}×${tall.height}`);

  // 正方形：两边一致
  const square = resolveRatioSize(1024, 1024, 640, 800);
  assert.deepEqual(square, { width: 640, height: 640 });

  // 拖得太小也夹到 32
  const tiny = resolveRatioSize(1024, 1024, 10, 10);
  assert.deepEqual(tiny, { width: 32, height: 32 });
});

// ---------------------------------------------------------------- 导入自动定尺寸

test('按 box 自动定画布：对齐 32、内容居中、全部落在画布内', () => {
  const doc = {
    width: 1024,
    height: 1024,
    summary: { caption: 'x', meta: [], canvas: 'single' },
    items: [
      { id: 'a', label: 'object', caption: 'c', text: '', tags: [], bbox: [100, 200, 500, 800] },
      { id: 'b', label: 'object', caption: 'c', text: '', tags: [], bbox: [120, 220, 480, 780] },
    ],
  };
  const next = fitDocToContent(doc);
  assert.equal(next.width, 416, `画布宽要 32 对齐，收到 ${next.width}`);
  assert.equal(next.height, 608, `画布高要 32 对齐，收到 ${next.height}`);
  for (const item of next.items) {
    assert.ok(item.bbox[0] >= 0 && item.bbox[1] >= 0, `左上越界 ${item.bbox}`);
    assert.ok(item.bbox[2] <= next.width && item.bbox[3] <= next.height, `右下越界 ${item.bbox}`);
  }
  // 内容居中：左右 / 上下留白相等
  const xs = next.items.map((it) => it.bbox[0]);
  const ys = next.items.map((it) => it.bbox[1]);
  assert.equal(Math.min(...xs), 8);
  assert.equal(Math.min(...ys), 4);
});

test('没有 box 时只把现有尺寸对齐', () => {
  const doc = { width: 1000, height: 1000, summary: { caption: '', meta: [], canvas: 'single' }, items: [] };
  assert.deepEqual(fitDocToContent(doc).width, 1024);
});

test('导入时声明的宽高原样读进来（对齐交给调用方）', () => {
  const draft = {
    width: 1000,
    height: 1000,
    bbox_coord_space: 'abs',
    bbox_format: 'xyxy',
    summary: { caption: 'draft', canvas: 'single' },
    items: [{ label: 'object', caption: 'box', bbox: [10, 20, 110, 220] }],
  };
  const { doc } = parseLayout(JSON.stringify(draft));
  assert.equal(doc.width, 1000);
  assert.equal(alignCanvas(doc.width), 1024);
});

// ---------------------------------------------------------------- 输出

const sampleDoc = () => ({
  width: 1536,
  height: 1024,
  summary: { caption: 'poster', meta: ['poster', 'monochrome'], canvas: 'single' },
  items: [
    { id: 'a', label: 'object', caption: 'a cup', text: '', tags: ['ceramic_cup'], bbox: [176, 224, 800, 864] },
    { id: 'b', label: 'text', caption: 'title', text: '把日常，过成诗。', tags: [], bbox: [928, 272, 1408, 448] },
    { id: 'c', label: 'character', caption: 'a girl', text: '', tags: [], bbox: [100, 100, 300, 300] },
  ],
});

test('终稿：单行、键顺序固定、不带 width/height', () => {
  const text = buildLayout(sampleDoc());
  assert.equal(text.includes('\n'), false, '必须是单行');
  const keys = Object.keys(JSON.parse(text));
  assert.deepEqual(keys, ['summary', 'items', 'bbox_coord_space', 'bbox_format']);
  assert.equal(JSON.parse(text).width, undefined);
  assert.equal(JSON.parse(text).height, undefined);
  assert.equal(text.includes('"bbox_coord_space":"abs_centralized"'), true);
  assert.equal(text.includes('"bbox_format":"yxyx"'), true);
});

test('summary 的键顺序是 meta → canvas → caption', () => {
  const summary = JSON.parse(buildLayout(sampleDoc())).summary;
  assert.deepEqual(Object.keys(summary), ['meta', 'canvas', 'caption']);
});

test('item 的键顺序是 label → caption → bbox → text → tags', () => {
  const items = JSON.parse(buildLayout(sampleDoc())).items;
  assert.deepEqual(Object.keys(items[0]), ['label', 'caption', 'bbox', 'tags']);
  assert.deepEqual(Object.keys(items[1]), ['label', 'caption', 'bbox', 'text']);
});

test('只有 text 项才写 text 字段，空 tags 不出现', () => {
  const items = JSON.parse(buildLayout(sampleDoc())).items;
  assert.equal('text' in items[0], false, 'object 不该有 text');
  assert.equal(items[1].text, '把日常，过成诗。');
  assert.equal('tags' in items[2], false, '空 tags 不该出现');
});

test('meta 为空时不写 meta', () => {
  const doc = sampleDoc();
  doc.summary.meta = [];
  const summary = JSON.parse(buildLayout(doc)).summary;
  assert.deepEqual(Object.keys(summary), ['canvas', 'caption']);
});

// ---------------------------------------------------------------- 导入

test('导入终稿形态：负坐标能反解回左上原点', () => {
  const text = buildLayout(sampleDoc());
  // 终稿不带 width/height，尺寸由外部（当前画布）提供，这里给它原来的 1536×1024
  const { doc, centralized } = parseLayout(text, { width: 1536, height: 1024 });
  assert.equal(centralized, true);
  assert.deepEqual(doc.items[0].bbox, [176, 224, 800, 864]);
  assert.equal(doc.width, 1536, '没有 width 时用外部给的尺寸');
  assert.equal(doc.summary.caption, 'poster');
});

test('导入终稿时换了画布尺寸，坐标会整体偏移（符合中心原点的定义）', () => {
  const text = buildLayout(sampleDoc());
  const { doc } = parseLayout(text, { width: 1024, height: 1024 });
  // x 少了 (1536-1024)/2 = 256
  assert.deepEqual(doc.items[0].bbox, [-80, 224, 544, 864]);
});

test('导入草稿形态：带 width/height，坐标直接用', () => {
  const draft = {
    width: 1024,
    height: 1536,
    bbox_coord_space: 'abs',
    bbox_format: 'xyxy',
    summary: { caption: 'draft', canvas: 'single' },
    items: [{ label: 'object', caption: 'box', bbox: [10, 20, 110, 220] }],
  };
  const { doc, hadSize } = parseLayout(JSON.stringify(draft));
  assert.equal(hadSize, true);
  assert.equal(doc.width, 1024);
  assert.equal(doc.height, 1536);
  assert.deepEqual(doc.items[0].bbox, [10, 20, 110, 220]);
});

test('没有标记时靠负坐标推断', () => {
  const guess = parseLayout(
    JSON.stringify({ summary: { caption: 'x' }, items: [{ label: 'text', caption: 'c', text: 't', bbox: [-10, -20, 10, 20] }] }),
    { width: 100, height: 100 }
  );
  assert.equal(guess.centralized, true);
});

test('label 不认识就跳过并给提醒', () => {
  const text = JSON.stringify({
    summary: { caption: 'x' },
    items: [
      { label: 'panel', caption: 'wrong', bbox: [0, 0, 10, 10] },
      { label: 'object', caption: 'ok', bbox: [0, 0, 10, 10] },
    ],
  });
  const { doc, warnings } = parseLayout(text, SIZE);
  assert.equal(doc.items.length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /panel/);
});

test('不是 JSON / items 为空 / 一个 box 都不剩，都要报错', () => {
  assert.throws(() => parseLayout('不是 json', SIZE), /不是合法 JSON/);
  assert.throws(() => parseLayout(JSON.stringify({ summary: { caption: 'x' }, items: [] }), SIZE), /items 不能为空/);
  assert.throws(
    () => parseLayout(JSON.stringify({ items: [{ label: 'nope', caption: 'x', bbox: [0, 0, 1, 1] }] }), SIZE),
    /一个能用的 box 都没有/
  );
});

// ---------------------------------------------------------------- 校验

test('空 caption / 空 items 报 error', () => {
  const doc = emptyDoc({ width: 100, height: 100 });
  const list = validateDoc(doc);
  assert.equal(list.some((one) => one.level === 'error' && /caption/.test(one.message)), true);
  assert.equal(list.some((one) => one.level === 'error' && /box/.test(one.message)), true);
});

test('text 项缺 text 是 error，越界是 warn', () => {
  const doc = sampleDoc();
  doc.summary.caption = 'ok';
  doc.items[1].text = '';
  doc.items[2].bbox = [-50, -50, 200, 200];
  const list = validateDoc(doc);
  assert.equal(list.some((one) => one.level === 'error' && /text/.test(one.message)), true);
  assert.equal(list.some((one) => one.level === 'warn' && /超出画布/.test(one.message)), true);
});

// ---------------------------------------------------------------- 自动定尺寸

test('中心原点 JSON 没有宽高时，自动定尺寸与传入的 fallback 无关', () => {
  const text = buildLayout(sampleDoc());
  const fitA = fitDocToContent(parseLayout(text, { width: 1024, height: 1024 }).doc);
  const fitB = fitDocToContent(parseLayout(text, { width: 800, height: 600 }).doc);
  assert.equal(fitA.width, fitB.width);
  assert.equal(fitA.height, fitB.height);
  assert.deepEqual(fitA.items.map((it) => it.bbox), fitB.items.map((it) => it.bbox));
});


// ---------------------------------------------------------------- palette

test('palette 会写进 summary 和 item，且是大写 #RRGGBB', () => {
  const doc = sampleDoc();
  doc.summary.palette = ['#f2e8da', '#8a7a66'];
  doc.items[0].palette = ['#1f3d2b'];
  const out = JSON.parse(buildLayout(doc));
  assert.deepEqual(out.summary.palette, ['#F2E8DA', '#8A7A66']);
  assert.deepEqual(out.items[0].palette, ['#1F3D2B']);
  assert.equal('palette' in out.items[2], false, '空的 palette 不该出现');
});

test('palette 去重、丢掉不合规的、最多 5 个', () => {
  assert.deepEqual(normalizePalette(['#ffffff', '#FFFFFF', 'red', '#12345', '#000000']), ['#FFFFFF', '#000000']);
  assert.equal(normalizePalette(Array.from({ length: 8 }, (_, i) => '#' + String(i).repeat(6))).length, 5);
  assert.deepEqual(normalizePalette(undefined), []);
});

test('导入时 palette 会读回来', () => {
  const doc = sampleDoc();
  doc.summary.palette = ['#AABBCC'];
  doc.items[0].palette = ['#112233', '#445566'];
  const { doc: back } = parseLayout(buildLayout(doc), { width: 1536, height: 1024 });
  assert.deepEqual(back.summary.palette, ['#AABBCC']);
  assert.deepEqual(back.items[0].palette, ['#112233', '#445566']);
});

test('palette 里有非法色值要报 error', () => {
  const doc = sampleDoc();
  doc.summary.caption = 'ok';
  doc.items[0].palette = ['#GGGGGG'];
  const list = validateDoc(doc);
  assert.equal(list.some((one) => one.level === 'error' && /palette/.test(one.message)), true);
});

// ---------------------------------------------------------------- 输出倍率

test('输出倍率只改尺寸，并按 16 对齐', () => {
  const doc = { width: 800, height: 1200 };
  assert.deepEqual(outputSize(doc, 1), { width: 800, height: 1200 });
  assert.deepEqual(outputSize(doc, 2), { width: 1600, height: 2400 });
  // 1200 × 0.5 = 600 → 向上对齐成 608
  assert.deepEqual(outputSize(doc, 0.5), { width: 400, height: 608 });
});

test('输出倍率填错时退回原尺寸', () => {
  const doc = { width: 800, height: 1200 };
  assert.deepEqual(outputSize(doc, 0), { width: 800, height: 1200 });
  assert.deepEqual(outputSize(doc, 'abc'), { width: 800, height: 1200 });
});
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
