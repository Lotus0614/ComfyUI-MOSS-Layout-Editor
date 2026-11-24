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
    return {
      popTop: p.top,
      popLeft: p.left,
      boxBottom: b.bottom,
      gap: Math.round(p.top - b.bottom),
      inside: p.left >= 0 && p.right <= window.innerWidth,
    };
  })()`);
  check('点框后浮出属性窗', Boolean(popInfo));
  check(
    '浮窗在框下方，间距 8px',
    popInfo && Math.abs(popInfo.gap - 8) <= 1,
    popInfo ? `pop.top=${Math.round(popInfo.popTop)} box.bottom=${Math.round(popInfo.boxBottom)} gap=${popInfo.gap}` : ''
  );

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

  // ---------------------------------------------------------------- 调整画布（模式 + 预览）
  // 先把缩放「适应」回 100%，免得手柄跑到舞台外面
  await evaluate(`(() => { const t = document.querySelector('.ml-view-trigger'); t.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); })()`);
  await sleep(250);
  await evaluate(`[...document.querySelectorAll('.ml-view-pop .ml-btn')].find((b) => b.textContent.includes('适应'))?.click()`);
  await sleep(350);
  await evaluate(`document.querySelector('.ml-view-trigger').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);
  await sleep(250);
  await evaluate(`(() => { const s = document.querySelector('.ml-stage'); if (s) { s.scrollLeft = 0; s.scrollTop = 0; } })()`);

  const chipSize = () =>
    evaluate(`(() => {
      const b = document.querySelector('.ml-ratio-chip b');
      if (!b) return null;
      const [w, h] = b.textContent.split('×').map((s) => Number(s.trim()));
      return { width: w, height: h, text: document.querySelector('.ml-ratio-chip').textContent.replace(/\\s+/g, ' ').trim() };
    })()`);
  const handleAt = (mode) =>
    evaluate(`(() => {
      const el = document.querySelector('.ml-canvas-handle.${mode}');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
      };
    })()`);
  const rectsOf = () =>
    evaluate(`[...document.querySelectorAll('.ml-box')].map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.id, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })`);
  const sameRects = (a, b) =>
    a.length === b.length && a.every((one, i) => Math.abs(one.left - b[i].left) <= 2 && Math.abs(one.top - b[i].top) <= 2);
  const enterAdjust = async () => {
    await evaluate(`document.querySelector('.ml-adjust-btn').click()`);
    await sleep(450);
  };
  const pressBar = async (label) => {
    await evaluate(`[...document.querySelectorAll('.ml-sizebar .ml-btn')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`);
    await sleep(450);
  };

  const baseState = await nodeState();
  const baseChip = await chipSize();
  check(
    '左上角显示宽高和比例',
    baseChip.text.includes(`${baseState.width} × ${baseState.height}`) && /\d+:\d+/.test(baseChip.text),
    baseChip.text
  );
  check('平时画布上没有调整手柄', (await evaluate('document.querySelectorAll(".ml-canvas-handle").length')) === 0);

  const adjustBtn = await evaluate(`(() => {
    const b = document.querySelector('.ml-adjust-btn');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const wrap = document.querySelector('.ml-stage-wrap').getBoundingClientRect();
    return { text: b.textContent.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2, right: r.right, wrapRight: wrap.right, wrapTop: wrap.top, top: r.top };
  })()`);
  check('右上角有「调整画布」按钮', Boolean(adjustBtn) && adjustBtn.text.includes('调整画布'), JSON.stringify(adjustBtn));
  check(
    '按钮在画布区右上角',
    adjustBtn && adjustBtn.right > adjustBtn.wrapRight - 160 && adjustBtn.top - adjustBtn.wrapTop < 60,
    JSON.stringify(adjustBtn)
  );

  await enterAdjust();
  const modeUi = await evaluate(`(() => {
    const bar = document.querySelector('.ml-sizebar');
    const selects = bar ? [...bar.querySelectorAll('select')] : [];
    return {
      handles: document.querySelectorAll('.ml-canvas-handle').length,
      bar: Boolean(bar),
      title: bar?.querySelector('.ml-sizebar-title')?.textContent?.trim() || '',
      ratios: selects[0] ? selects[0].options.length : 0,
      multiples: selects[1] ? selects[1].options.length : 0,
      mp: Boolean(bar?.querySelector('input[type=number]')),
      buttons: bar ? [...bar.querySelectorAll('.ml-btn')].map((b) => b.textContent.trim()) : [],
      chip: document.querySelector('.ml-ratio-chip')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      addDisabled: [...document.querySelectorAll('.ml-toolbar .ml-btn.add')].every((b) => b.disabled),
      rowsDisabled: [...document.querySelectorAll('.ml-side .ml-row')].every((b) => b.disabled),
    };
  })()`);
  check('进入调整模式后出现 8 个手柄', modeUi.handles === 8, `${modeUi.handles} 个`);
  check(
    '上方浮窗有比例 / 分辨率 / 确定取消',
    modeUi.bar && modeUi.ratios === 8 && modeUi.multiples >= 2 && modeUi.mp && modeUi.buttons.includes('确定') && modeUi.buttons.includes('取消'),
    JSON.stringify(modeUi)
  );
  check('左上角标出「调整中」', modeUi.chip.includes('调整中'), modeUi.chip);
  check('调整画布时加框 / 删除按钮变灰', modeUi.addDisabled === true);
  check('调整画布时右栏 box 列表点不动', modeUi.rowsDisabled === true);

  // box 在这个模式下完全不能编辑
  let rects = await rectsOf();
  const firstBox = rects[0];
  await clickAt(firstBox.left + firstBox.width / 2, firstBox.top + firstBox.height / 2);
  await sleep(250);
  check(
    '调整画布时点 box 不选中、不弹浮窗',
    (await evaluate('document.querySelectorAll(".ml-box.sel").length')) === 0 && (await evaluate('!document.querySelector(".ml-pop")'))
  );
  await dragFromTo(firstBox.left + firstBox.width / 2, firstBox.top + firstBox.height / 2, firstBox.left + firstBox.width / 2 + 60, firstBox.top + firstBox.height / 2 + 40);
  const rectsAfterBoxDrag = await rectsOf();
  check(
    '调整画布时 box 拖不动',
    sameRects(rects, rectsAfterBoxDrag) && (await chipSize()).width === baseChip.width,
    `${JSON.stringify(rects[0])} → ${JSON.stringify(rectsAfterBoxDrag[0])}`
  );

  // 拖四条边：对面固定，内容不动，节点数据不动
  rects = await rectsOf();
  const beforeDragState = await nodeState();
  const edgePlan = [
    ['e', 96, 0],
    ['w', -80, 0],
    ['n', 0, -56],
    ['s', 0, 48],
  ];
  let edgesOk = true;
  const edgeDetails = [];
  for (const [mode, dx, dy] of edgePlan) {
    const handle = await handleAt(mode);
    if (!handle?.inside) {
      edgesOk = false;
      edgeDetails.push(`${mode}: 手柄不在可视区 ${JSON.stringify(handle)}`);
      continue;
    }
    const before = await chipSize();
    await dragFromTo(handle.x, handle.y, handle.x + dx, handle.y + dy);
    const after = await chipSize();
    const grew = dx === 0 ? after.height > before.height : after.width > before.width;
    const snapped = (dx === 0 ? after.height : after.width) % 32 === 0;
    const still = sameRects(rects, await rectsOf());
    edgesOk = edgesOk && grew && snapped && still;
    edgeDetails.push(`${mode}: ${before.width}×${before.height} → ${after.width}×${after.height} 内容${still ? '不动' : '动了'}`);
  }
  check('四条边都能拖：变尺寸、32 对齐、内容不动', edgesOk, edgeDetails.join(' | '));
  const previewState = await nodeState();
  check(
    '拖动只是预览，节点数据没变',
    previewState.width === beforeDragState.width && previewState.height === beforeDragState.height,
    `${previewState.width}×${previewState.height} / 预览 ${JSON.stringify(await chipSize())}`
  );

  // 取消 → 回到原样
  await pressBar('取消');
  const afterCancel = await nodeState();
  const cancelChip = await chipSize();
  check(
    '点取消：画布还原、手柄收起',
    afterCancel.width === baseState.width && afterCancel.height === baseState.height
      && cancelChip.width === baseState.width && cancelChip.height === baseState.height
      && (await evaluate('document.querySelectorAll(".ml-canvas-handle").length')) === 0,
    `${cancelChip.width} × ${cancelChip.height}`
  );
  check('取消后「调整画布」按钮回来', await evaluate('Boolean(document.querySelector(".ml-adjust-btn"))'));

  // 浮窗里选比例 + 分辨率：以中心为原点
  await enterAdjust();
  const presetRects = await rectsOf();
  await evaluate(`(() => {
    const sel = document.querySelectorAll('.ml-sizebar select')[0];
    sel.value = '2:3 (Portrait Photo)';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(450);
  const ratioPicked = await chipSize();
  check('选比例后预览尺寸变成 832 × 1248', ratioPicked.width === 832 && ratioPicked.height === 1248, `${ratioPicked.width} × ${ratioPicked.height}`);
  check('选比例时内容不动（以中心为原点）', sameRects(presetRects, await rectsOf()));
  await evaluate(`(() => {
    const input = document.querySelector('.ml-sizebar input[type=number]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '1.5');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(450);
  const mpPicked = await chipSize();
  check('改百万像素后预览变成 1024 × 1536', mpPicked.width === 1024 && mpPicked.height === 1536, `${mpPicked.width} × ${mpPicked.height}`);
  await pressBar('取消');

  // Shift 锁比例
  await enterAdjust();
  const shiftBefore = await chipSize();
  const shiftRatio = shiftBefore.width / shiftBefore.height;
  const seHandle = await handleAt('se');
  await dragFromTo(seHandle.x, seHandle.y, seHandle.x + 90, seHandle.y + 30, 8);
  const shiftAfter = await chipSize();
  check(
    'Shift 拖角保持宽高比',
    Math.abs(shiftAfter.width / shiftAfter.height - shiftRatio) / shiftRatio < 0.02,
    `${shiftAfter.width} × ${shiftAfter.height} vs ${shiftRatio.toFixed(3)}`
  );
  check('Shift 拖的宽也吸附到 32', shiftAfter.width % 32 === 0, `${shiftAfter.width}`);
  await pressBar('取消');

  // 拖动中网格固定 32
  await enterAdjust();
  const gridHandle = await handleAt('se');
  await mouse('mousePressed', gridHandle.x, gridHandle.y);
  for (let i = 1; i <= 4; i += 1) {
    await mouse('mouseMoved', gridHandle.x + i * 14, gridHandle.y + i * 8, { buttons: 1 });
    await sleep(30);
  }
  const gridLinesDuring = await evaluate(`[...document.querySelectorAll('.ml-grid line')].map((l) => {
    const x1 = Number(l.getAttribute('x1'));
    return x1 > 0 ? x1 : Number(l.getAttribute('y1'));
  })`);
  await mouse('mouseReleased', gridHandle.x + 56, gridHandle.y + 32);
  await sleep(300);
  check(
    '拖动时网格固定 32',
    gridLinesDuring.length > 0 && gridLinesDuring.every((v) => v % 32 === 0),
    `${gridLinesDuring.length} 条，首条 ${gridLinesDuring[0]}`
  );
  await pressBar('取消');

  // Ctrl 拖着缩放 box，确定后才生效
  await enterAdjust();
  const ctrlBase = await nodeState();
  const ctrlHandle = await handleAt('se');
  await dragFromTo(ctrlHandle.x, ctrlHandle.y, ctrlHandle.x + 96, ctrlHandle.y + 64, 2);
  const ctrlPreview = await chipSize();
  check(
    'Ctrl 拖着缩放时，预览尺寸也变',
    ctrlPreview.width > ctrlBase.width && ctrlPreview.height > ctrlBase.height,
    `${ctrlBase.width}×${ctrlBase.height} → ${ctrlPreview.width}×${ctrlPreview.height}`
  );
  check('预览期间节点数据还是旧的', (await nodeState()).width === ctrlBase.width);
  await pressBar('确定');
  const ctrlAfter = await nodeState();
  const sx = ctrlAfter.width / ctrlBase.width;
  const sy = ctrlAfter.height / ctrlBase.height;
  const scaledOk = insideBoxes(ctrlBase).every((bbox, index) => {
    const now = insideBoxes(ctrlAfter)[index];
    const want = bbox.map((v, k) => Math.round(v * (k % 2 === 0 ? sx : sy)));
    return want.every((v, k) => Math.abs(v - now[k]) <= 1);
  });
  check(
    '点确定后画布和 box 一起按轴缩放',
    ctrlAfter.width === ctrlPreview.width && ctrlAfter.height === ctrlPreview.height && scaledOk,
    `${ctrlAfter.width} × ${ctrlAfter.height} sx=${sx.toFixed(2)} sy=${sy.toFixed(2)}`
  );
  check('确定后手柄收起', (await evaluate('document.querySelectorAll(".ml-canvas-handle").length')) === 0);
  await evaluate('document.activeElement?.blur(); document.body.focus();');
  await key('z', { ctrl: true });
  await sleep(350);
  const undoneAdjust = await nodeState();
  check(
    '一次调整画布 = 一步历史，Ctrl+Z 能整段撤销',
    undoneAdjust.width === ctrlBase.width && undoneAdjust.height === ctrlBase.height
      && JSON.stringify(insideBoxes(undoneAdjust)) === JSON.stringify(insideBoxes(ctrlBase)),
    `${undoneAdjust.width} × ${undoneAdjust.height}`
  );

  // Esc 等于取消
  await enterAdjust();
  const escHandle = await handleAt('e');
  await dragFromTo(escHandle.x, escHandle.y, escHandle.x + 64, escHandle.y);
  const beforeEsc = await chipSize();
  await key('Escape');
  await sleep(400);
  const afterEsc = await chipSize();
  check(
    'Esc 取消调整（尺寸还原、手柄收起）',
    beforeEsc.width !== afterEsc.width && afterEsc.width === ctrlBase.width
      && (await evaluate('!document.querySelector(".ml-sizebar")')),
    `${beforeEsc.width} → ${afterEsc.width}`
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
    const row = document.querySelector('.ml-side .ml-scale-row');
    const input = row?.querySelector('input[type=number]');
    const size = row?.querySelector('.ml-out-size');
    return {
      scale: payload.scale,
      baseW: payload.width,
      baseH: payload.height,
      hint: size?.textContent?.replace(/\\s+/g, ' ').trim() || '',
      sameRow: Boolean(input && size && Math.abs(input.getBoundingClientRect().top - size.getBoundingClientRect().top) < 8),
      rowCount: document.querySelectorAll('.ml-side .ml-scale-row').length,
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
    '缩放后的分辨率跟输入框在同一行',
    scaleUi.sameRow && scaleUi.rowCount === 1
      && scaleUi.hint.includes(String(beforeScale.width * 2)) && scaleUi.hint.includes(String(beforeScale.height * 2)),
    JSON.stringify(scaleUi)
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

  // ---------------------------------------------------------------- 浮窗翻到上方也要贴着框
  // 把窗口压矮 + 放大画布，框就落在下半屏：下面放不下浮窗，应该翻到上面并且贴着框顶
  await send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 620, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await evaluate(`(() => { const t = document.querySelector('.ml-view-trigger'); t.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true })); })()`);
  await sleep(250);
  await evaluate(`(() => {
    const range = document.querySelector('.ml-view-pop input[type="range"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(range, '2');
    range.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(450);
  await evaluate(`document.querySelector('.ml-view-trigger').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);
  await sleep(300);
  await evaluate(`(() => { const s = document.querySelector('.ml-stage'); if (s) s.scrollTop = s.scrollHeight; })()`);
  await sleep(350);
  const lowerScan = await evaluate(`(() => {
    const stage = document.querySelector('.ml-stage');
    const sr = stage.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('.ml-box')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.id, top: r.top, bottom: r.bottom };
    });
    if (!boxes.length) return null;
    const lowest = boxes.reduce((a, b) => (a.bottom >= b.bottom ? a : b));
    // 把最低那个框滚到舞台底部附近：下面就没地方放浮窗了
    stage.scrollTop += lowest.bottom - (sr.top + sr.height - 24);
    const el = document.querySelector('.ml-box[data-id="' + lowest.id + '"]');
    const r = el.getBoundingClientRect();
    return {
      cx: Math.round(r.left + r.width / 2),
      cy: Math.round(r.top + r.height / 2),
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      innerHeight: window.innerHeight,
    };
  })()`);
  const lower = lowerScan && lowerScan.cy > 40 && lowerScan.cy < lowerScan.innerHeight - 40 ? lowerScan : null;
  if (lower) {
    await clickAt(lower.cx, lower.cy);
    await sleep(350);
    const flipInfo = await evaluate(`(() => {
      const pop = document.querySelector('.ml-pop');
      const box = document.querySelector('.ml-box.sel');
      if (!pop || !box) return null;
      const p = pop.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      return { gap: Math.round(b.top - p.bottom), popTop: Math.round(p.top), flipped: p.top < b.top };
    })()`);
    check(
      '浮窗翻到上方时也贴着框顶（间距 8px）',
      Boolean(flipInfo) && flipInfo.flipped && Math.abs(flipInfo.gap - 8) <= 1 && flipInfo.popTop >= 0,
      JSON.stringify(flipInfo)
    );
  } else {
    check('浮窗翻到上方时也贴着框顶（间距 8px）', false, `没找到靠下的框 ${JSON.stringify(lowerScan)}`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(400);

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
