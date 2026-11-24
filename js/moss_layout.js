// 扩展入口：给 MOSS Layout Editor 节点挂一个按钮，按钮打开可视化编辑器。
//
// 数据全在节点的 layout_json 这个 socketless STRING widget 里（形如
// {"width":1024,"height":1536,"layout_json":"{…}"}），随工作流一起保存。
// 只用一个 widget 是有意的：尺寸和提示词绑在同一个值里，排队时不会各说各话。

import { app } from "../../scripts/app.js";
import { openEditor, readFromNode } from "./lib/editor.js";
import { injectStyle, toast } from "./lib/dialogs.js";

const NODE_ID = "MossLayoutEditor";
const DATA_WIDGET = "layout_json";
const STYLE_URL = new URL("./style.css", import.meta.url).href;

async function loadStyle() {
  try {
    const res = await fetch(STYLE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    injectStyle(await res.text());
  } catch (err) {
    console.warn("[MOSS Layout] 样式没加载出来：", err);
  }
}

const dataWidget = (node) => node.widgets?.find((w) => w.name === DATA_WIDGET) || null;

/** 节点上那行小字：画布尺寸 + 输出倍率 + box 数量 */
function infoText(node) {
  const raw = String(dataWidget(node)?.value || "").trim();
  if (!raw) return "尚未编辑";
  try {
    const payload = JSON.parse(raw);
    const layout = JSON.parse(payload.layout_json || raw);
    const count = Array.isArray(layout.items) ? layout.items.length : 0;
    const caption = String(layout.summary?.caption || '').trim();
    const width = Number(payload.width) || 0;
    const height = Number(payload.height) || 0;
    const scale = Number(payload.scale) || 1;
    const tail = scale !== 1
      ? `${width} × ${height} ×${scale} → 输出 ${Math.ceil((width * scale) / 16) * 16} × ${Math.ceil((height * scale) / 16) * 16}`
      : `${width} × ${height}`;
    return `${tail} · ${count} 个 box${caption ? '' : ' · caption 空'}`;
  } catch {
    return "布局解析失败";
  }
}

function refreshInfo(node) {
  const el = node.__mossInfoEl;
  if (!el) return;
  el.textContent = infoText(node);
}

function setupNode(node) {
  const widget = dataWidget(node);
  if (widget) {
    // 用「尺寸归零 + 不绘制」隐藏，而不是 widget.hidden：
    // hidden 的 widget 在某些前端版本里会在重绘时被 store 里的旧值盖回去。
    widget.computeSize = () => [0, -4];
    widget.draw = () => {};
    widget.serializeValue = () => String(node.__mossPayload ?? widget.value ?? '');
    // 排队前再压一次：确保送出去的一定是编辑器里最后一份
    widget.beforeQueued = () => {
      const payload = node.__mossPayload;
      if (!payload) return;
      widget.value = payload;
      if (widget._state && 'value' in widget._state) widget._state.value = payload;
    };
  }

  node.addWidget(
    "button",
    "打开布局编辑器…",
    null,
    () => openEditor(node, { onClose: () => refreshInfo(node) }),
    { serialize: false }
  );

  // 节点上的一行状态；拿不到 addDOMWidget 就不放，不影响功能
  if (typeof node.addDOMWidget === "function") {
    const el = document.createElement("div");
    el.className = "ml-node-info";
    el.textContent = infoText(node);
    node.__mossInfoEl = el;
    node.__mossRefreshInfo = () => refreshInfo(node);
    node.addDOMWidget("moss_info", "moss_layout_info", el, { serialize: false });
  }

  // 按钮和箱子有点窄，给个下限
  const size = node.size || [200, 80];
  node.size = [Math.max(size[0], 300), Math.max(size[1], 110)];
  refreshInfo(node);
}

app.registerExtension({
  name: "MOSS.Layout.Editor",

  async init() {
    // 加载失败时这一行不会出现：浏览器控制台里会先报一条模块错误
    console.log("[MOSS Layout] 扩展已加载");
    await loadStyle();
  },

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_ID) return;
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);
      try {
        setupNode(this);
      } catch (err) {
        console.error("[MOSS Layout] 节点初始化失败：", err);
        toast(`节点初始化失败：${err.message}`, "bad");
      }
    };
  },

  async loadedGraphNode(node) {
    if (node?.comfyClass !== NODE_ID) return;
    refreshInfo(node);
  },
});

// 方便控制台/测试里直接调
window.MossLayoutEditor = { openEditor, readFromNode, infoText };
