import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { WidgetPos } from '../src/shared/types.ts';
import { Widget } from '../src/content/widget.ts';
import { createDom } from './helpers.ts';

function setup() {
  const { document, window } = createDom('<p>Hello world.</p>');
  const calls: { toggle: number; mode: string; always: boolean; settings: number; pos: WidgetPos | null } = {
    toggle: 0, mode: '', always: false, settings: 0, pos: null,
  };
  const widget = new Widget(document, {
    onToggle: () => { calls.toggle++; },
    onModeChange: (mode) => { calls.mode = mode; },
    onAlwaysTranslateChange: (on) => { calls.always = on; },
    onOpenSettings: () => { calls.settings++; },
    onPositionChange: (pos) => { calls.pos = pos; },
  });
  const root = widget.host.shadowRoot!;
  const q = <T extends Element>(sel: string) => root.querySelector(sel) as T;
  const pointer = (type: string, x: number, y: number) => {
    const ev = new window.Event(type, { bubbles: true });
    Object.assign(ev, { clientX: x, clientY: y, pointerId: 1 });
    return ev;
  };
  return { document, window, widget, calls, q, pointer };
}

test('挂在 documentElement 上、不进 body、带 Shadow DOM', () => {
  const { document, widget } = setup();
  assert.equal(document.documentElement.contains(widget.host), true);
  assert.equal(document.body.contains(widget.host), false);
  assert.ok(widget.host.shadowRoot);
});

test('点击圆钮与主按钮都触发 onToggle', () => {
  const { calls, q } = setup();
  q<HTMLButtonElement>('.ball').click();
  q<HTMLButtonElement>('.btn.primary').click();
  assert.equal(calls.toggle, 2);
});

test('状态：翻译中显示进度，完成后主按钮变「显示原文」并出现绿点', () => {
  const { widget, q } = setup();
  assert.equal(q('.w').getAttribute('data-status'), 'idle');
  assert.equal(q('.btn.primary').textContent, '翻译本页');
  widget.update({ status: 'translating', done: 3, total: 10 });
  assert.equal(q('.w').getAttribute('data-status'), 'translating');
  assert.equal(q('.count').textContent, '3/10');
  widget.update({ status: 'done' });
  assert.equal(q('.w').getAttribute('data-status'), 'done');
  assert.equal(q('.btn.primary').textContent, '显示原文');
  assert.ok(q('.logo'));
});

test('模式按钮触发 onModeChange 并高亮当前模式', () => {
  const { widget, calls, q } = setup();
  widget.update({ mode: 'translation-only' });
  const buttons = Array.from(q('.seg').querySelectorAll('button'));
  assert.equal(buttons[0]!.classList.contains('on'), false);
  assert.equal(buttons[1]!.classList.contains('on'), true);
  buttons[0]!.click();
  assert.equal(calls.mode, 'bilingual');
});

test('「总是翻译此网站」勾选触发回调', () => {
  const { calls, q } = setup();
  const input = q<HTMLInputElement>('.check input');
  input.click();
  assert.equal(calls.always, true);
  assert.equal(input.checked, true);
});

test('设置入口触发 onOpenSettings；错误信息可见', () => {
  const { widget, calls, q } = setup();
  q<HTMLButtonElement>('.link').click();
  assert.equal(calls.settings, 1);
  widget.update({ status: 'error', message: 'API Key 无效' });
  assert.equal(q('.msg').textContent, 'API Key 无效');
});

test('默认右侧居中', () => {
  const { q } = setup();
  assert.equal(q('.w').getAttribute('data-pos'), 'right-middle');
});

test('拖动圆钮：贴到最近的边缘并回调位置', () => {
  const { widget, calls, q, pointer } = setup();
  const ball = q('.ball');
  ball.dispatchEvent(pointer('pointerdown', 1000, 300));
  ball.dispatchEvent(pointer('pointermove', 200, 420));
  ball.dispatchEvent(pointer('pointerup', 200, 420));
  // jsdom 没有布局：圆钮矩形为 0，按最左、最上贴边
  assert.equal(calls.pos!.side, 'left');
  assert.equal(calls.pos!.top, 8);
  assert.equal(q('.w').getAttribute('data-pos'), 'custom');
  widget.update({ custom: { side: 'right', top: 120 } });
  const wrap = q<HTMLElement>('.w');
  assert.equal(wrap.style.right, '8px');
  assert.equal(wrap.style.left, 'auto');
  assert.equal(wrap.style.top, '120px');
});

test('只按下松开不移动：不算拖动，不改位置', () => {
  const { calls, q, pointer } = setup();
  const ball = q('.ball');
  ball.dispatchEvent(pointer('pointerdown', 1000, 300));
  ball.dispatchEvent(pointer('pointerup', 1000, 300));
  assert.equal(calls.pos, null);
  assert.equal(calls.toggle, 0);
});

test('位置可切换；destroy 移除宿主', () => {
  const { widget, q } = setup();
  widget.update({ position: 'bottom-left' });
  assert.equal(q('.w').getAttribute('data-pos'), 'bottom-left');
  widget.destroy();
  assert.equal(widget.host.isConnected, false);
});
