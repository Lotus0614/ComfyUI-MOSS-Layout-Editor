// 端到端：真的在 ComfyUI 页面里建节点、点按钮、摆 box、改尺寸、导入、导出。
//
// 需要：ComfyUI 跑在 CFY_URL（默认 http://127.0.0.1:8188）、本机有 Chrome。
//   node tools/e2e.mjs
//
// 判据全是断言（DOM 结构、节点 widget、graphToPrompt 的结果），不靠看截图。

import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CFY = process.env.CFY_URL || 'http://127.0.0.1:8188';
const PORT = Number(process.env.CDP_PORT || 9347);
const PROFILE = new URL('../.e2e-profile', import.meta.url).pathname.replace(/^\//, '');

const results = [];
const check = (name, pass, detail = '') => {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  → ${detail}` : ''}`);
};

await rm(PROFILE, { recursive: true, force: true }).catch(() => {});
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--disable-gpu', '--window-size=1680,1050', 'about:blank'],
  { stdio: 'ignore' }
);

for (let i = 0; i < 200; i += 1) {
  try {
    if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
  } catch {
    /* 等 chrome */
  }
  await sleep(100);
}

const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

let nextId = 0;
const pending = new Map();
const listeners = new Map();
ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  for (const fn of listeners.get(message.method) || []) fn(message.params);
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluate 失败');
  }
  return result.result.value;
};

const mouse = async (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });

async function clickAt(x, y, modifiers = 0) {
  await mouse('mousePressed', x, y, { modifiers });
  await mouse('mouseReleased', x, y, { modifiers });
  await sleep(120);
}

async function dragFromTo(x1, y1, x2, y2, modifiers = 0) {
  await mouse('mousePressed', x1, y1, { modifiers });
  for (let i = 1; i <= 6; i += 1) {
    await mouse('mouseMoved', x1 + ((x2 - x1) * i) / 6, y1 + ((y2 - y1) * i) / 6, { buttons: 1, modifiers });
    await sleep(24);
  }
  await mouse('mouseReleased', x2, y2, { modifiers });
  await sleep(160);
}

async function key(keyName, { ctrl = false, shift = false } = {}) {
  const modifiers = (ctrl ? 2 : 0) | (shift ? 8 : 0);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, key: keyName, code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName, windowsVirtualKeyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, key: keyName });
  await sleep(200);
}

async function typeText(text) {
  for (const ch of text) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    await sleep(16);
  }
}

const boxRects = () =>
  evaluate(`[...document.querySelectorAll('.ml-box')].map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.id, left: r.left, top: r.top, width: r.width, height: r.height, fill: el.style.fill, stroke: el.style.stroke }; })`);

// 终稿形态（中心原点 yxyx）→ 左上原点的 [x1,y1,x2,y2]，好直接和画布尺寸比
const insideBoxes = (s) =>
  (s.doc?.items || []).map(({ bbox: [y1, x1, y2, x2] }) => [
    x1 + s.width / 2,
    y1 + s.height / 2,
    x2 + s.width / 2,
    y2 + s.height / 2,
  ]);

const nodeState = () =>
  evaluate(`(() => {
    const n = window.__mossNode;
    const raw = String(n.widgets.find((x) => x.name === 'layout_json')?.value || '');
    let doc = null;
    let size = { width: 0, height: 0 };
    try {
      const payload = JSON.parse(raw);
      size = { width: payload.width, height: payload.height };
      doc = JSON.parse(payload.layout_json);
    } catch {}
    return { width: size.width, height: size.height, doc, info: n.__mossInfoEl?.textContent || '', raw };
  })()`);

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  try {
    await send('Browser.grantPermissions', {
      origin: CFY,
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
    });
  } catch {
    /* 老版本 chrome 没有这个权限名，复制那条用例会退化成只验 toast */
  }

  const loaded = new Promise((resolve) => listeners.set('Page.loadEventFired', [resolve]));
  await send('Page.navigate', { url: `${CFY}/` });
  await loaded;
  for (let i = 0; i < 200; i += 1) {
    if (await evaluate('Boolean(window.app?.graph && window.MossLayoutEditor)')) break;
    await sleep(150);
  }
  await sleep(1200);

  check('扩展已加载', await evaluate('typeof window.MossLayoutEditor === "object"'));

  // ---------------------------------------------------------------- 建节点
  const created = await evaluate(`(() => {
    const LiteGraph = window.LiteGraph || window.app.LiteGraph;
    const node = LiteGraph.createNode("MossLayoutEditor");
    window.app.graph.add(node);
    node.pos = [80, 80];
    window.__mossNode = node;
    const w = node.widgets.find((x) => x.name === "layout_json");
    return {
      hidden: typeof w?.computeSize === 'function' && w.computeSize()[1] <= 0,
      button: Boolean(node.widgets.find((x) => x.type === "button" && x.name.includes("打开"))),
      info: node.__mossInfoEl?.textContent || "",
    };
  })()`);
  check('数据 widget 藏起来了', created.hidden === true);
  check('节点上有「打开布局编辑器」按钮', created.button);
  check('节点上显示「尚未编辑」', created.info.includes('尚未编辑'), created.info);

  // ---------------------------------------------------------------- 打开弹窗
  await evaluate(`window.__mossNode.widgets.find((x) => x.type === "button" && x.name.includes("打开")).callback()`);
  for (let i = 0; i < 60; i += 1) {
    if (await evaluate('Boolean(document.querySelector(".ml-modal"))')) break;
    await sleep(100);
  }
  check('弹窗已出现', await evaluate('Boolean(document.querySelector(".ml-modal.wide"))'));
  check('弹窗里有画布', await evaluate('Boolean(document.querySelector(".ml-paper svg"))'));
  check('右侧有 summary 输入', await evaluate('Boolean(document.querySelector(".ml-side textarea"))'));

  // ---------------------------------------------------------------- 加三种 box
  await evaluate(`[...document.querySelectorAll('.ml-toolbar .ml-btn.add')].forEach((b) => b.click())`);
  await sleep(400);
  let boxes = await boxRects();
  check('加了 3 个 box', boxes.length === 3, `${boxes.length} 个`);
  const fills = new Set(boxes.map((b) => b.fill));
  check('三种 label 颜色各不相同', fills.size === 3, [...fills].join(' | '));
  check('画布上出现手柄（单选）', await evaluate('document.querySelectorAll(".ml-handle").length > 0'));

  // ---------------------------------------------------------------- 内联浮窗
  boxes = await boxRects();
  const first = boxes[0];
  await clickAt(first.left + first.width / 2, first.top + first.height / 2);
  await sleep(250);
  const popInfo = await evaluate(`(() => {
    const pop = document.querySelector('.ml-pop');
    const box = document.querySelector('.ml-box[data-id="' + (window.__lastSel || '') + '"]');
    const sel = document.querySelector('.ml-box.sel');
    if (!pop || !sel) return null;
    const p = pop.getBoundingClientRect();
    const b = sel.getBoundingClientRect();
    return { popTop: p.top, popLeft: p.left, boxBottom: b.bottom, inside: p.left >= 0 && p.right <= window.innerWidth };
  })()`);
  check('点框后浮出属性窗', Boolean(popInfo));
  check('浮窗在框下方', popInfo && popInfo.popTop >= popInfo.boxBottom - 2, popInfo ? `pop ${Math.round(popInfo.popTop)} vs box ${Math.round(popInfo.boxBottom)}` : '');

  await evaluate(`(() => { const t = document.querySelector('.ml-pop textarea'); t.focus(); t.value = 'a ceramic cup'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  let state = await nodeState();
  const captionHit = (state.doc?.items || []).filter((it) => it.caption === 'a ceramic cup').length;
  check('浮窗里写的 caption 进了节点数据', captionHit === 1, `命中 ${captionHit} 条`);

  // 浮窗里的 palette 选色器
  const palUi = await evaluate(`(() => {
    const box = document.querySelector('.ml-pop .ml-pal');
    return { has: Boolean(box), add: Boolean(box?.querySelector('.ml-btn')), colors: box ? box.querySelectorAll('input[type=color]').length : -1 };
  })()`);
  check('浮窗里有 palette 选色器', palUi.has && palUi.add, JSON.stringify(palUi));
  if (palUi.colors === 0) {
    await evaluate(`document.querySelector('.ml-pop .ml-pal .ml-btn').click()`);
    await sleep(250);
  }
  await evaluate(`(() => {
    const input = document.querySelector('.ml-pop .ml-pal input[type=color]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '#123456');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(300);
  const palState = await nodeState();
  const palHit = (palState.doc?.items || []).some((it) => (it.palette || []).includes('#123456'));
  check('选的颜色写进了 palette', palHit, JSON.stringify((palState.doc?.items || []).map((it) => it.palette)));
  const laid = JSON.parse((await nodeState()).raw || '{}');
  check('palette 出现在终稿提示词里', String(laid.layout_json || '').includes('"palette":["#123456"]'));

  // ---------------------------------------------------------------- 输入框里 Ctrl+Z 不能撤画布
  await evaluate(`(() => { const t = document.querySelector('.ml-pop textarea'); t.focus(); })()`);
  const beforeUndo = (await nodeState()).doc.items.length;
  await key('z', { ctrl: true });
  const afterUndo = (await nodeState()).doc.items.length;
  check('输入框里 Ctrl+Z 不动画布', beforeUndo === afterUndo, `${beforeUndo} → ${afterUndo}`);

  // ---------------------------------------------------------------- 撤销 / 重做 / 拖动
  await evaluate('document.activeElement?.blur()');
  // 浮窗是 fixed 定位，可能盖住下面的框：先把选区清掉
  await key('Escape');
  await sleep(150);
  check('Esc 先收起浮窗（弹窗还在）', await evaluate('!document.querySelector(".ml-pop") && Boolean(document.querySelector(".ml-modal"))'));

  // 拖动：把第一个框往下挪
  const before = await nodeState();
  boxes = await boxRects();
  await clickAt(boxes[1].left + boxes[1].width / 2, boxes[1].top + boxes[1].height / 2);
  boxes = await boxRects();
  const selId = await evaluate('document.querySelector(".ml-box.sel")?.dataset.id');
  const sel = boxes.find((b) => b.id === selId);
  if (sel) {
    await dragFromTo(sel.left + sel.width / 2, sel.top + sel.height / 2, sel.left + sel.width / 2 + 40, sel.top + sel.height / 2 + 30);
  }
  const after = await nodeState();
  check('拖动会改坐标', JSON.stringify(before.doc.items) !== JSON.stringify(after.doc.items));

  // 撤销 / 重做
  await evaluate('document.activeElement?.blur(); document.body.focus();');
  const beforeUndoCount = (await nodeState()).doc.items.length;
  await key('z', { ctrl: true });
  const undone = await nodeState();
  check('焦点不在输入框时 Ctrl+Z 撤销', JSON.stringify(undone.doc.items) === JSON.stringify(before.doc.items), `items=${undone.doc.items.length}`);
  await key('z', { ctrl: true, shift: true });
  const redone = await nodeState();
  check('Ctrl+Shift+Z 重做', JSON.stringify(redone.doc.items) === JSON.stringify(after.doc.items));
  void beforeUndoCount;

  // ---------------------------------------------------------------- 缩放 / 网格
  const paperBefore = await evaluate('document.querySelector(".ml-paper").getBoundingClientRect().width');
  await evaluate(`(() => { const s = [...document.querySelectorAll('.ml-view-pop input[type="range"]')][0] || null; })()`);
  await evaluate(`window.__setZoom = (v) => { const range = document.querySelector('.ml-view-pop input[type="range"]'); };`);
  // 直接用界面上的滑杆：先打开视图菜单
  await evaluate(`(() => { const t = document.querySelector('.ml-view-trigger'); t && t.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); })()`);
  await sleep(250);
  const hasViewPop = await evaluate('Boolean(document.querySelector(".ml-view-pop"))');
  if (hasViewPop) {
    await evaluate(`(() => {
      const range = document.querySelector('.ml-view-pop input[type="range"]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(range, '1.5');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(300);
    const paperAfter = await evaluate('document.querySelector(".ml-paper").getBoundingClientRect().width');
    check('缩放滑杆能放大画布', paperAfter > paperBefore + 2, `${Math.round(paperBefore)} → ${Math.round(paperAfter)}`);

    await evaluate(`(() => {
      const select = document.querySelector('.ml-view-pop select');
      select.value = '16';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    const gridLines = await evaluate('document.querySelectorAll(".ml-grid line").length');
    check('网格能画出来', gridLines > 0, `${gridLines} 条线`);
    await evaluate(`document.querySelector('.ml-view-trigger').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);
  } else {
    check('缩放滑杆能放大画布', false, '视图菜单没打开');
    check('网格能画出来', false, '视图菜单没打开');
  }

  // ---------------------------------------------------------------- 视图菜单不该「一移进去就消失」
  await evaluate(`(() => {
    const trigger = document.querySelector('.ml-view-trigger');
    trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
  })()`);
  await sleep(200);
  check('视图菜单能打开', await evaluate('Boolean(document.querySelector(".ml-view-pop"))'));
  await evaluate(`(() => {
    const pop = document.querySelector('.ml-view-pop');
    const view = document.querySelector('.ml-view');
    // 模拟「鼠标从按钮移进弹层」：先离开按钮，紧接着进入弹层
    view.dispatchEvent(new PointerEvent('pointerleave'));
    pop.dispatchEvent(new PointerEvent('pointerenter'));
  })()`);
  await sleep(450);
  check('鼠标移进弹层后不会自己关掉', await evaluate('Boolean(document.querySelector(".ml-view-pop"))'));
  await evaluate(`document.querySelector('.ml-view-pop').dispatchEvent(new PointerEvent('pointerleave'))`);
  await sleep(500);
  check('鼠标离开后才关', await evaluate('!document.querySelector(".ml-view-pop")'));

  // ---------------------------------------------------------------- 画布尺寸：直接拖
  check(
    '没有「修改画布」按钮了',
    await evaluate(`![...document.querySelectorAll('.ml-side .ml-btn')].some((b) => b.textContent.includes('修改画布'))`)
  );

  // 先把缩放「适应」回 100%，否则手柄会跑到舞台外面点不到
  await evaluate(`(() => { const t = document.querySelector('.ml-view-trigger'); t.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); })()`);
  await sleep(250);
  await evaluate(`[...document.querySelectorAll('.ml-view-pop .ml-btn')].find((b) => b.textContent.includes('适应'))?.click()`);
  await sleep(350);
  await evaluate(`document.querySelector('.ml-view-trigger').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);
  await sleep(250);
  await evaluate(`(() => { const s = document.querySelector('.ml-stage'); if (s) { s.scrollLeft = 0; s.scrollTop = 0; } })()`);

  const handleAt = (mode) =>
    evaluate(`(() => {
      const el = document.querySelector('.ml-canvas-handle.${mode}');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight };
    })()`);
  const handles = { e: await handleAt('e'), s: await handleAt('s'), se: await handleAt('se') };
  check('画布右 / 下 / 右下三个手柄都在', Boolean(handles.e && handles.s && handles.se), JSON.stringify(handles));
  check(
    '三个手柄都在可视区里（能点到）',
    [handles.e, handles.s, handles.se].every((h) => h && h.inside === true),
    JSON.stringify(handles)
  );

  const chipText = () =>
    evaluate(`document.querySelector('.ml-ratio-chip')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`);
  const sizeBefore = await nodeState();
  const chip = await chipText();
  check(
    '左上角显示宽高和比例',
    chip.includes(`${sizeBefore.width} × ${sizeBefore.height}`) && /\d+:\d+/.test(chip),
    chip
  );

  // 撤销一次拖拽
  const undoDrag = async (times = 1) => {
    await evaluate('document.activeElement?.blur(); document.body.focus();');
    for (let i = 0; i < times; i += 1) await key('z', { ctrl: true });
    await sleep(250);
  };

  // 拖右边 → 改宽，box 不动
  await dragFromTo(handles.e.x, handles.e.y, handles.e.x + 128, handles.e.y);
  const afterWidth = await nodeState();
  check(
    '拖右边改宽度，吸附到 32',
    afterWidth.width > sizeBefore.width && afterWidth.width % 32 === 0,
    `${sizeBefore.width} → ${afterWidth.width}`
  );
  check('拖画布不会动 box', JSON.stringify(insideBoxes(afterWidth)) === JSON.stringify(insideBoxes(sizeBefore)));
  check('左上角的数字跟着变', (await chipText()).includes(`${afterWidth.width} × ${afterWidth.height}`), await chipText());
  await undoDrag(1);
  const backFromWidth = await nodeState();
  check(
    '一段拖拽只占一步历史，Ctrl+Z 能还原',
    backFromWidth.width === sizeBefore.width && backFromWidth.height === sizeBefore.height,
    `${backFromWidth.width} × ${backFromWidth.height}`
  );

  // 拖下边 → 改高
  const sHandle = await handleAt('s');
  await dragFromTo(sHandle.x, sHandle.y, sHandle.x, sHandle.y + 80);
  const afterHeight = await nodeState();
  check(
    '拖下边改高度，吸附到 32',
    afterHeight.height > sizeBefore.height && afterHeight.height % 32 === 0,
    `${sizeBefore.height} → ${afterHeight.height}`
  );
  await undoDrag(1);

  // Shift：锁比例 + 拖拽中网格固定 32
  const ratioState = await nodeState();
  const ratio = ratioState.width / ratioState.height;
  const seHandle = await handleAt('se');
  await mouse('mousePressed', seHandle.x, seHandle.y, { modifiers: 8 });
  for (let i = 1; i <= 4; i += 1) {
    await mouse('mouseMoved', seHandle.x + i * 18, seHandle.y + i * 8, { buttons: 1, modifiers: 8 });
    await sleep(30);
  }
  const duringDrag = await evaluate(`(() => {
    const chipEl = document.querySelector('.ml-ratio-chip');
    const lines = [...document.querySelectorAll('.ml-grid line')].map((l) => {
      const x1 = Number(l.getAttribute('x1'));
      return x1 > 0 ? x1 : Number(l.getAttribute('y1'));
    });
    return { chip: chipEl?.textContent?.replace(/\\s+/g, ' ').trim() || '', lines };
  })()`);
  check(
    '拖画布时网格固定 32',
    duringDrag.lines.length > 0 && duringDrag.lines.every((v) => v % 32 === 0),
    `${duringDrag.lines.length} 条，首条 ${duringDrag.lines[0]}`
  );
  check('拖画布时左上角提示「锁比例」', duringDrag.chip.includes('锁比例'), duringDrag.chip);
  await mouse('mouseReleased', seHandle.x + 72, seHandle.y + 32, { modifiers: 8 });
  await sleep(250);
  const afterShift = await nodeState();
  check(
    'Shift 拖画布保持宽高比',
    Math.abs(afterShift.width / afterShift.height - ratio) / ratio < 0.02,
    `${afterShift.width} × ${afterShift.height} vs ${ratio.toFixed(3)}`
  );
  check('Shift 拖的宽也吸附到 32', afterShift.width % 32 === 0, `${afterShift.width}`);
  await undoDrag(1);

  // Ctrl：所有 box 按轴缩放
  const boxesScale = (before, after) => {
    const sx = after.width / before.width;
    const sy = after.height / before.height;
    const from = insideBoxes(before);
    const to = insideBoxes(after);
    const ok = from.every((bbox, index) => {
      const now = to[index] || [];
      const want = bbox.map((v, k) => Math.round(v * (k % 2 === 0 ? sx : sy)));
      return want.every((v, k) => Math.abs(v - now[k]) <= 1);
    });
    return { ok, sx, sy };
  };

  const ctrlBefore = await nodeState();
  const ctrlHandle = await handleAt('se');
  await dragFromTo(ctrlHandle.x, ctrlHandle.y, ctrlHandle.x + 96, ctrlHandle.y + 64, 2);
  const ctrlAfter = await nodeState();
  const ctrlScaled = boxesScale(ctrlBefore, ctrlAfter);
  check(
    'Ctrl 拖画布：所有 box 按轴跟着缩放',
    ctrlScaled.ok && ctrlAfter.width !== ctrlBefore.width,
    `sx=${ctrlScaled.sx.toFixed(2)} sy=${ctrlScaled.sy.toFixed(2)} ${ctrlBefore.width}×${ctrlBefore.height} → ${ctrlAfter.width}×${ctrlAfter.height}`
  );
  await undoDrag(1);

  // Ctrl + Shift：锁比例和缩放一起生效
  const bothBefore = await nodeState();
  const bothRatio = bothBefore.width / bothBefore.height;
  const bothHandle = await handleAt('se');
  await dragFromTo(bothHandle.x, bothHandle.y, bothHandle.x + 90, bothHandle.y + 30, 10);
  const bothAfter = await nodeState();
  const bothScaled = boxesScale(bothBefore, bothAfter);
  check(
    'Ctrl+Shift 锁比例和缩放同时生效',
    bothScaled.ok && Math.abs(bothAfter.width / bothAfter.height - bothRatio) / bothRatio < 0.02,
    `${bothAfter.width} × ${bothAfter.height} sx=${bothScaled.sx.toFixed(2)}`
  );
  await undoDrag(1);
  const settled = await nodeState();
  check(
    '撤销后回到拖动前的尺寸',
    settled.width === sizeBefore.width && settled.height === sizeBefore.height,
    `${settled.width} × ${settled.height}`
  );

  // ---------------------------------------------------------------- 导入（不用填宽高）
  const draft = JSON.stringify({
    width: 800,
    height: 1200,
    bbox_coord_space: 'abs',
    bbox_format: 'xyxy',
    summary: { caption: '导入进来的海报', canvas: 'single' },
    items: [
      { label: 'object', caption: 'cup', bbox: [20, 30, 300, 400] },
      { label: 'text', caption: 'title', text: '你好', bbox: [320, 30, 700, 200] },
    ],
  });
  await evaluate(`[...document.querySelectorAll('.ml-modal-head .ml-btn')].find((b) => b.textContent.trim() === '导入').click()`);
  await sleep(300);
  const importUi = await evaluate(`(() => {
    const modal = [...document.querySelectorAll('.ml-modal')].pop();
    return {
      numbers: modal.querySelectorAll('input[type=number]').length,
      selects: modal.querySelectorAll('select').length,
      hint: modal.textContent.includes('拖画布'),
    };
  })()`);
  check('导入弹窗里不再有宽高输入框', importUi.numbers === 0 && importUi.selects === 0, JSON.stringify(importUi));
  check('导入弹窗说明画布怎么来', importUi.hint === true);

  await evaluate(`(() => {
    const area = [...document.querySelectorAll('.ml-modal')].pop().querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, ${JSON.stringify(draft)});
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);
  const previewBox = await evaluate(
    `[...document.querySelectorAll('.ml-modal')].pop().querySelector('.ml-import-size')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`
  );
  check('导入弹窗里能预览画布尺寸（宽高向上对齐 32）', previewBox.includes('800 × 1216'), previewBox);
  await evaluate(`[...[...document.querySelectorAll('.ml-modal')].pop().querySelectorAll('.ml-modal-foot .ml-btn')].find((b) => b.textContent.includes('导入')).click()`);
  await sleep(500);
  state = await nodeState();
  check('导入后 box 数正确', state.doc.items.length === 2, `${state.doc.items.length} 个`);
  check('导入后画布尺寸对齐到 32', state.width === 800 && state.height === 1216, `${state.width} × ${state.height}`);
  check('导入后 caption 正确', state.doc.summary.caption === '导入进来的海报', state.doc.summary.caption);

  // 中心原点、没有宽高的 JSON：按 box 自动定画布
  const noSize = JSON.stringify({
    summary: { caption: '没有宽高的海报', canvas: 'multi_panel' },
    items: [
      { label: 'object', caption: 'cup', bbox: [-280, -200, 260, 180] },
      { label: 'character', caption: 'girl', bbox: [-180, 120, 300, 460] },
    ],
    bbox_coord_space: 'abs_centralized',
    bbox_format: 'yxyx',
  });
  await evaluate(`[...document.querySelectorAll('.ml-modal-head .ml-btn')].find((b) => b.textContent.trim() === '导入').click()`);
  await sleep(300);
  await evaluate(`(() => {
    const area = [...document.querySelectorAll('.ml-modal')].pop().querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, ${JSON.stringify(noSize)});
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);
  const autoPreview = await evaluate(
    `[...document.querySelectorAll('.ml-modal')].pop().querySelector('.ml-import-size')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`
  );
  check('没带宽高时提示「按 box 自动推出」', autoPreview.includes('自动推出'), autoPreview);
  await evaluate(`[...[...document.querySelectorAll('.ml-modal')].pop().querySelectorAll('.ml-modal-foot .ml-btn')].find((b) => b.textContent.includes('导入')).click()`);
  await sleep(500);
  state = await nodeState();
  const autoBoxes = insideBoxes(state);
  check('自动推的画布对齐 32', state.width % 32 === 0 && state.height % 32 === 0, `${state.width} × ${state.height}`);
  check(
    '自动推的画布正好装下所有 box',
    autoBoxes.every(([x1, y1, x2, y2]) => x1 >= 0 && y1 >= 0 && x2 <= state.width && y2 <= state.height),
    JSON.stringify({ boxes: autoBoxes, size: [state.width, state.height] })
  );
  check(
    '自动推的尺寸跟 box 一样大（不留多余空白，只补到 32）',
    state.width === 672 && state.height === 608 && JSON.stringify(autoBoxes) === JSON.stringify([[6, 14, 386, 554], [326, 114, 666, 594]]),
    `${state.width} × ${state.height} / boxes ${JSON.stringify(autoBoxes)}`
  );

  // ---------------------------------------------------------------- 右侧「输出倍率」：只影响输出
  const beforeScale = await nodeState();
  await evaluate(`(() => {
    const input = document.querySelector('.ml-side .ml-scale-row input[type=number]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '2');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(500);
  const afterScale = await nodeState();
  const scaleUi = await evaluate(`(() => {
    const payload = JSON.parse(window.__mossNode.widgets.find((w) => w.name === 'layout_json').value);
    return {
      scale: payload.scale,
      baseW: payload.width,
      baseH: payload.height,
      hint: document.querySelector('.ml-side .ml-scale-row + .ml-hint')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      boxes: document.querySelectorAll('.ml-box').length,
    };
  })()`);
  check('倍率不影响画布本身', afterScale.width === beforeScale.width && afterScale.height === beforeScale.height, `${afterScale.width}×${afterScale.height}`);
  check(
    '倍率记进了节点数据',
    Number(scaleUi.scale) === 2 && scaleUi.baseW === beforeScale.width && scaleUi.baseH === beforeScale.height,
    JSON.stringify(scaleUi)
  );
  check(
    '右侧提示里能看到输出尺寸',
    scaleUi.hint.includes(String(beforeScale.width * 2)) && scaleUi.hint.includes(String(beforeScale.height * 2)),
    scaleUi.hint
  );
  check('画布上的框数量不变', scaleUi.boxes === beforeScale.doc.items.length, `${scaleUi.boxes} 个`);

  // 改回 1 倍，后面的用例继续按真实尺寸断言
  await evaluate(`(() => {
    const input = document.querySelector('.ml-side .ml-scale-row input[type=number]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '1');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(400);

  // ---------------------------------------------------------------- 多选（两个框离得很开，点得准）
  await evaluate('document.activeElement?.blur()');
  if (await evaluate('Boolean(document.querySelector(".ml-pop"))')) await key('Escape');
  // 先「适应」一下，保证两个框都在可视区里（否则点到画布外面）
  await evaluate(`(() => {
    const trigger = document.querySelector('.ml-view-trigger');
    trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
  })()`);
  await sleep(250);
  await evaluate(`[...document.querySelectorAll('.ml-view-pop .ml-btn')].find((b) => b.textContent.includes('适应'))?.click()`);
  await sleep(300);
  boxes = await boxRects();
  check('导入的两个框都在', boxes.length === 2, `${boxes.length} 个`);
  await evaluate(`window.__shiftLog = [];
    document.addEventListener('pointerdown', (e) => {
      window.__shiftLog.push({ shift: e.shiftKey, id: e.target?.getAttribute?.('data-id') || e.target?.tagName });
    }, true);`);
  await clickAt(boxes[0].left + boxes[0].width / 2, boxes[0].top + boxes[0].height / 2, 8 /* shift */);
  await sleep(140);
  await clickAt(boxes[1].left + boxes[1].width / 2, boxes[1].top + boxes[1].height / 2, 8 /* shift */);
  await sleep(220);
  const shiftLog = await evaluate('JSON.stringify(window.__shiftLog)');
  const selCount = await evaluate('document.querySelectorAll(".ml-box.sel").length');
  check('Shift 点击多选到 2 个', selCount === 2, `${selCount} 个选中 / 事件=${shiftLog}`);
  check('多选时不弹浮窗', await evaluate('!document.querySelector(".ml-pop")'));

  // ---------------------------------------------------------------- 存进工作流的数据
  const stored = await evaluate(`(() => {
    const n = window.__mossNode;
    const values = n.serialize().widgets_values || [];
    let payload = null;
    let inner = null;
    try {
      payload = JSON.parse(values[0]);
      inner = JSON.parse(payload.layout_json);
    } catch {}
    return {
      width: payload?.width,
      height: payload?.height,
      inner,
      saved: JSON.stringify(values),
    };
  })()`);
  check('存进工作流的布局是终稿形态', stored.inner?.bbox_coord_space === 'abs_centralized');
  const live = await nodeState();
  check(
    '存进工作流的尺寸和画布一致',
    stored.width === live.width && stored.height === live.height,
    `${stored.width}×${stored.height} vs ${live.width}×${live.height}`
  );
  check('按钮/信息条没有混进保存的数据', !stored.saved.includes('moss_info'), stored.saved.slice(0, 40));

  // ---------------------------------------------------------------- 右栏 box 列表
  const list = await evaluate(`(() => {
    const rows = [...document.querySelectorAll('.ml-side .ml-row')];
    return {
      count: rows.length,
      texts: rows.map((r) => r.querySelector('.ml-row-text')?.textContent || ''),
      labels: rows.map((r) => r.querySelector('.ml-row-label')?.textContent || ''),
      borderColors: rows.map((r) => getComputedStyle(r).borderLeftColor),
      ellipsis: rows.length ? getComputedStyle(rows[0].querySelector('.ml-row-text')).textOverflow : '',
    };
  })()`);
  const liveCount = (await nodeState()).doc.items.length;
  check('右栏列出所有 box', list.count === liveCount, `${list.count} 行 / 画布 ${liveCount} 个`);
  check('列表按类型上色', new Set(list.borderColors).size >= 2, list.borderColors.join(' | '));
  check('长内容用省略号截断', list.ellipsis === 'ellipsis', list.ellipsis);

  // 点第二行，画布上应该选中对应的框
  await evaluate(`document.querySelectorAll('.ml-side .ml-row')[1].click()`);
  await sleep(400);
  const picked = await evaluate(`(() => {
    const sel = document.querySelector('.ml-box.sel');
    const rows = [...document.querySelectorAll('.ml-side .ml-row')];
    return {
      selected: Boolean(sel),
      rowOn: rows.findIndex((r) => r.classList.contains('on')),
      popped: Boolean(document.querySelector('.ml-pop')),
    };
  })()`);
  check('点列表能选中对应的框', picked.selected && picked.rowOn === 1, JSON.stringify(picked));
  check('选中后浮窗跟着打开', picked.popped === true);

  // ---------------------------------------------------------------- 清空 / 撤销
  const cleared = await evaluate(`(async () => {
    const btn = [...document.querySelectorAll('.ml-side .ml-list-head .ml-btn')].find((b) => b.textContent.trim() === '清空');
    if (!btn) return { error: '没找到清空按钮' };
    btn.click();
    await new Promise((r) => setTimeout(r, 400));
    return {
      rows: document.querySelectorAll('.ml-side .ml-row').length,
      boxes: document.querySelectorAll('.ml-box').length,
      hint: document.body.textContent.includes('还没有 box'),
    };
  })()`);
  check('清空按钮清掉了所有 box', cleared.rows === 0 && cleared.boxes === 0, JSON.stringify(cleared));
  check('空列表有提示', cleared.hint === true);

  await evaluate('document.activeElement?.blur(); document.body.focus();');
  await key('z', { ctrl: true });
  await sleep(400);
  const restored = await evaluate(`({ rows: document.querySelectorAll('.ml-side .ml-row').length, boxes: document.querySelectorAll('.ml-box').length })`);
  check('清空能 Ctrl+Z 撤销', restored.rows === 2 && restored.boxes === 2, JSON.stringify(restored));
  await evaluate(`[...document.querySelectorAll('.ml-modal-head .ml-btn')].find((b) => b.textContent.includes('复制提示词')).click()`);
  await sleep(500);
  const clip = await evaluate('navigator.clipboard.readText().catch(() => "")');
  const widgetLayout = await evaluate(
    `(() => { try { return JSON.parse(window.__mossNode.widgets.find((w) => w.name === 'layout_json').value).layout_json; } catch { return ''; } })()`
  );
  check('复制进剪贴板的内容 = 最终的 MOSS Layout', clip === widgetLayout && clip.length > 20, clip ? `${clip.length} 字符` : '剪贴板读不到（权限）');

  // ---------------------------------------------------------------- 画布外的框也要画出来
  const outside = JSON.stringify({
    width: 800,
    height: 1200,
    bbox_coord_space: 'abs',
    bbox_format: 'xyxy',
    summary: { caption: '越界的框', canvas: 'single' },
    items: [
      { label: 'object', caption: 'left out', bbox: [-240, 100, 80, 300] },
      { label: 'object', caption: 'inside', bbox: [300, 400, 600, 700] },
    ],
  });
  await evaluate(`[...document.querySelectorAll('.ml-modal-head .ml-btn')].find((b) => b.textContent.trim() === '导入').click()`);
  await sleep(300);
  await evaluate(`(() => {
    const area = [...document.querySelectorAll('.ml-modal')].pop().querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, ${JSON.stringify(outside)});
    area.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(350);
  await evaluate(`[...[...document.querySelectorAll('.ml-modal')].pop().querySelectorAll('.ml-modal-foot .ml-btn')].find((b) => b.textContent.includes('导入')).click()`);
  await sleep(600);

  const geom = await evaluate(`(() => {
    const svg = document.querySelector('.ml-paper svg');
    const canvas = document.querySelector('.ml-canvas-bg').getBoundingClientRect();
    const boxes = [...document.querySelectorAll('.ml-box')].map((el) => {
      const r = el.getBoundingClientRect();
      return { caption: el.textContent, left: r.left, top: r.top, width: r.width, height: r.height };
    });
    return {
      viewBox: svg.getAttribute('viewBox'),
      canvasLeft: canvas.left,
      canvasWidth: canvas.width,
      boxes,
      stageScrollable: (() => { const s = document.querySelector('.ml-stage'); return s.scrollWidth > s.clientWidth + 1; })(),
    };
  })()`);
  const outsideBox = geom.boxes.find((b) => b.width > 0 && b.left < geom.canvasLeft - 2);
  check('跑出画布左边的框仍然渲染出来', Boolean(outsideBox), `框 left=${outsideBox ? Math.round(outsideBox.left) : '?'} / 画布 left=${Math.round(geom.canvasLeft)}`);
  check('SVG 视野包含画布外区域', Number(String(geom.viewBox).split(' ')[0]) < 0, `viewBox=${geom.viewBox}`);
  const hitTest = await evaluate(`(() => {
    const boxes = [...document.querySelectorAll('.ml-box')];
    if (!boxes.length) return null;
    // 取最靠左的那个框（就是跑出画布的那个）
    const target = boxes.reduce((a, b) => (a.getBoundingClientRect().left <= b.getBoundingClientRect().left ? a : b));
    const r = target.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { hitClass: String(hit?.className?.baseVal ?? hit?.className ?? ''), left: Math.round(r.left) };
  })()`);
  check(
    '画布外的框在屏幕上真的能点到（没被裁掉）',
    Boolean(hitTest && hitTest.hitClass.includes('ml-box')),
    `命中 ${hitTest?.hitClass} / left=${hitTest?.left}`
  );

  const serialized = await evaluate(`(() => { const s = window.__mossNode.serialize(); return { values: s.widgets_values, hasLayout: JSON.stringify(s.widgets_values || []).includes('abs_centralized') }; })()`);
  check('工作流序列化里带着布局', serialized.hasLayout);

  await evaluate(`document.querySelector('.ml-modal-head .ml-x').click()`);
  await sleep(300);
  check('关闭后弹窗消失', (await evaluate('document.querySelectorAll(".ml-modal").length')) === 0);
  const closedInfo = await evaluate(`window.__mossNode.__mossInfoEl.textContent`);
  check('关闭后节点信息条更新', closedInfo.includes('2 个 box'), closedInfo);
} finally {
  await rm(PROFILE, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} 通过`);
ws.close();
chrome.kill();
process.exit(passed === results.length ? 0 : 1);
