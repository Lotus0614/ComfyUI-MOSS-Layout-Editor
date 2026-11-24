// 前端小底层：preact + htm 绑成 html``，再加一个键盘判定。
//
// 用 .mjs 后缀是有意的：ComfyUI 只自动加载 WEB_DIRECTORY 里的 *.js，
// .mjs 不会被当成扩展单独 import 一遍。

import { h, render } from './vendor/preact.mjs';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from './vendor/preact-hooks.mjs';
import htm from './vendor/htm.mjs';

export const html = htm.bind(h);
export { h, render, useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo };

/**
 * 焦点是不是在一个「正在打字」的控件里。
 * 是的话，Ctrl+Z / 退格 这类快捷键要让给浏览器自己的撤销，别抢过来用。
 * 滑杆、勾选框、取色器不接收文字，撤销照旧归画布。
 */
export function isTypingTarget(target) {
  const tag = (target?.tagName || '').toLowerCase();
  if (tag === 'textarea' || target?.isContentEditable) return true;
  if (tag !== 'input') return false;
  const type = (target.type || 'text').toLowerCase();
  return !['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset'].includes(type);
}
