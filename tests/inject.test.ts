import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Injector } from '../src/content/inject.ts';
import { extractUnits } from '../src/content/extract.ts';
import { createDom } from './helpers.ts';

test('段落：占位 → 译文 → 恢复后与原始 HTML 完全一致', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelectorAll('.bt-trans').length, 1);
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'pending');
  injector.setTranslation(units[0]!.id, '你好，世界。');
  const block = document.querySelector('.bt-trans')!;
  assert.equal(block.querySelector('.bt-content')!.textContent, '你好，世界。');
  assert.equal(block.getAttribute('data-bt-state'), 'done');
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('列表项用 child 模式，恢复后一致', () => {
  const { document } = createDom('<ul><li>Item one</li></ul>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('li > .bt-trans') !== null, true);
  assert.equal(document.querySelector('li')!.classList.contains('bt-orig-host'), true);
  assert.equal(document.querySelector('li > span.bt-orig') === null, true);
  injector.setTranslation(units[0]!.id, '第一项');
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('恢复原文时保留页面在翻译期间加上的 class', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  document.querySelector('p')!.classList.add('page-added');
  injector.removeAll();
  assert.equal(document.querySelector('p')!.className, 'page-added');
});

test('表格单元用 child 模式', () => {
  const { document } = createDom('<table><tr><td>Cell text</td></tr></table>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('td > .bt-trans') !== null, true);
});

test('多段译文用换行连接', () => {
  const { document } = createDom('<p>Line one<br>Line two</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.setTranslation(units[0]!.id, '第一行\n第二行');
  assert.equal(document.querySelector('.bt-trans .bt-content')!.textContent, '第一行\n第二行');
});

test('错误状态与重试回到占位', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.setError(units[0]!.id, '翻译失败 · 点击重试');
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'error');
  injector.setPending(units[0]!.id);
  assert.equal(document.querySelector('.bt-trans')!.getAttribute('data-bt-state'), 'pending');
});

test('深色底容器里的译文块用深色主题，浅色底用浅色主题', () => {
  const dark = createDom('<div style="background-color: rgb(17, 17, 17)"><p>Hello world.</p></div>');
  const darkInjector = new Injector(dark.document);
  const darkUnits = extractUnits(dark.document.body).units;
  darkInjector.addPlaceholder(darkUnits[0]!);
  assert.equal(dark.document.querySelector('.bt-trans')!.getAttribute('data-bt-theme'), 'dark');

  const light = createDom('<div style="background-color: rgb(255, 255, 255)"><p>Hello world.</p></div>');
  const lightInjector = new Injector(light.document);
  const lightUnits = extractUnits(light.document.body).units;
  lightInjector.addPlaceholder(lightUnits[0]!);
  assert.equal(light.document.querySelector('.bt-trans')!.getAttribute('data-bt-theme'), 'light');
});

test('flex 容器的子项：译文放进子项内部，不给容器新增子项', () => {
  const { document } = createDom('<div class="row" style="display:flex"><div class="date">Nov 30</div><div class="title">Nvidia Expands</div></div>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  assert.equal(units.length, 2);
  injector.addPlaceholder(units[0]!);
  injector.addPlaceholder(units[1]!);
  assert.equal(document.querySelector('.date > .bt-trans') !== null, true);
  assert.equal(document.querySelector('.title > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('.row > div').length, 2);
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('宿主自身是 flex 容器、父级也是 flex：追加到宿主末尾，不包原始子节点', () => {
  const { document } = createDom('<div class="outer" style="display:flex"><div class="inner" style="display:flex">Some text here</div></div>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('.inner > .bt-trans') !== null, true);
  assert.equal(document.querySelector('.inner > span.bt-orig') === null, true);
  assert.equal(document.querySelector('.inner')!.classList.contains('bt-orig-host'), true);
  injector.removeAll();
  assert.equal(document.querySelectorAll('.bt-trans').length, 0);
});

test('display:flex 的 li：仍然用 child 模式，不在 ul 里插兄弟节点', () => {
  const { document } = createDom('<ul><li style="display:flex">Nav item</li></ul>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('li > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('ul > li').length, 1);
  assert.equal(document.querySelectorAll('ul > .bt-trans').length, 0);
});

test('grid 容器的子项：译文放进子项内部', () => {
  const { document } = createDom('<div class="grid" style="display:grid"><div class="cell">Cell text</div></div>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('.cell > .bt-trans') !== null, true);
  assert.equal(document.querySelectorAll('.grid > div').length, 1);
});

test('辅助单元：行内贴旁边、无深读按钮；正文仍有深读按钮', () => {
  const { document } = createDom('<nav>Home / Newsroom</nav><p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  for (const u of units) injector.addPlaceholder(u);
  const aux = document.querySelector('nav + .bt-trans')!;
  assert.equal(aux.classList.contains('bt-aux'), true);
  assert.equal(aux.getAttribute('data-bt-style'), 'aux');
  assert.equal(aux.querySelector('.bt-deep-chip'), null);
  const main = document.querySelector('p + .bt-trans')!;
  assert.equal(main.classList.contains('bt-aux'), false);
  assert.ok(main.querySelector('.bt-deep-chip'));
});

test('辅助单元在 td 里仍然用 child 模式，恢复后一致', () => {
  const { document } = createDom('<table><tr><td>Cell text</td></tr></table>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelector('td > .bt-trans.bt-aux') !== null, true);
  assert.equal(document.querySelectorAll('tr > .bt-trans').length, 0);
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});

test('重复 addPlaceholder 不重复插入', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  injector.addPlaceholder(units[0]!);
  injector.addPlaceholder(units[0]!);
  assert.equal(document.querySelectorAll('.bt-trans').length, 1);
});

test('仅译文模式切换', () => {
  const { document } = createDom('<p>Hello world.</p>');
  const injector = new Injector(document);
  injector.applyDisplayMode('translation-only');
  assert.equal(document.documentElement.classList.contains('bt-translation-only'), true);
  injector.applyDisplayMode('bilingual');
  assert.equal(document.documentElement.classList.contains('bt-translation-only'), false);
});

test('混合块：bt-wrap 宿主恢复后一致', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  const before = document.body.innerHTML;
  const injector = new Injector(document);
  const { units } = extractUnits(document.body);
  for (const u of units) injector.addPlaceholder(u);
  injector.removeAll();
  assert.equal(document.body.innerHTML, before);
});
