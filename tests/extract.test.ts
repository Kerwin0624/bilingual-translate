import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractUnits, isAuxUnit, nearestBlockAncestor, splitLongSegment } from '../src/content/extract.ts';
import { createDom } from './helpers.ts';

test('抽取段落、标题、列表项并标注类型', () => {
  const { document } = createDom('<h1>Title here</h1><p>Hello world.</p><ul><li>Item one</li></ul>');
  const { units, truncated } = extractUnits(document.body);
  assert.equal(truncated, false);
  assert.deepEqual(units.map((u) => [u.kind, u.segments.join('|')]), [
    ['heading', 'Title here'],
    ['paragraph', 'Hello world.'],
    ['list-item', 'Item one'],
  ]);
});

test('表格单元作为 cell，引用作为 quote', () => {
  const { document } = createDom('<table><tr><td>Cell text</td></tr></table><blockquote>Quoted words</blockquote>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.kind), ['cell', 'quote']);
});

test('br 把一个单元切成多段', () => {
  const { document } = createDom('<p>Line one<br>Line two</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Line one', 'Line two']);
});

test('行内元素文本拼在一起，不多出空格', () => {
  const { document } = createDom('<p>Hello <b>world</b>!</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Hello world!']);
});

test('跳过代码、表单、translate=no、隐藏元素、已是中文、纯数字', () => {
  const { document } = createDom(
    '<pre>code text</pre><p>Keep this</p><input value="x"><p translate="no">Skip me</p>' +
      '<p style="display:none">Hidden text</p><p>中文段落不翻</p><p>2026</p><p>→</p>',
  );
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.segments.join('|')), ['Keep this']);
});

test('容器里的导语包成 btx-wrap，正文段落各自成单元', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  const { units } = extractUnits(document.body);
  assert.equal(units.length, 2);
  assert.equal(units[0]!.el.classList.contains('btx-wrap'), true);
  assert.deepEqual(units.map((u) => u.segments[0]), ['Intro text', 'Body text']);
});

test('行内块之间的空白不会被吞掉', () => {
  const { document } = createDom('<p><span style="display:inline-block">Chip one</span> <span style="display:inline-block">Chip two</span></p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units[0]!.segments, ['Chip one Chip two']);
});

test('宿主里已有译文块时重新抽取不会把原文拆成多段', () => {
  const { document } = createDom('<ul><li>Chief Compliance Officer: <b>NVIDIA</b> has created a new role.</li></ul>');
  const li = document.querySelector('li')!;
  const block = document.createElement('div');
  block.className = 'bt-trans';
  block.textContent = '译文';
  li.appendChild(block);
  const { units } = extractUnits(li, { ignoreMarks: true });
  assert.equal(units.length, 1);
  assert.deepEqual(units[0]!.segments, ['Chief Compliance Officer: NVIDIA has created a new role.']);
});

test('超长段落按句切分', () => {
  const long = `${'A'.repeat(600)}. ${'B'.repeat(600)}.`;
  const { document } = createDom(`<p>${long}</p>`);
  const { units } = extractUnits(document.body);
  assert.equal(units[0]!.segments.length, 2);
});

test('splitLongSegment：单句仍超长时硬切', () => {
  const parts = splitLongSegment('X'.repeat(2500), 1000);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((p) => p.length <= 1000));
});

test('每页上限', () => {
  const { document } = createDom('<p>One text</p><p>Two text</p><p>Three text</p><p>Four text</p><p>Five text</p>');
  const { units, truncated } = extractUnits(document.body, { maxUnits: 3 });
  assert.equal(units.length, 3);
  assert.equal(truncated, true);
});

test('ignoreMarks 再扫描：复用已有 btx-wrap，不再嵌套新的', () => {
  const { document } = createDom('<div>Intro text<p>Body text</p></div>');
  extractUnits(document.body);
  assert.equal(document.querySelectorAll('.btx-wrap').length, 1);
  const again = extractUnits(document.body, { ignoreMarks: true });
  assert.equal(document.querySelectorAll('.btx-wrap').length, 1);
  assert.deepEqual(again.units.map((u) => u.segments[0]).sort(), ['Body text', 'Intro text']);
});

test('辅助区域判定：导航 / 侧栏 / 表头从简，正文与标题保持完整', () => {
  const { document } = createDom(
    '<nav><p>Nav link text</p></nav><aside>Side note text</aside><h2>Section title</h2>' +
      '<p>Body text</p><table><tr><th>Header cell</th></tr></table>',
  );
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => [u.kind, isAuxUnit(u)]), [
    ['paragraph', true],
    ['other', true],
    ['heading', false],
    ['paragraph', false],
    ['cell', true],
  ]);
});

test('nearestBlockAncestor：向上找到最近的块级祖先', () => {
  const { document } = createDom('<div class="box"><span class="inner">Some text</span></div>');
  const span = document.querySelector('.inner')!;
  assert.equal(nearestBlockAncestor(span).className, 'box');
});

test('单元 id 按文档顺序编号，fontSize 取计算字号', () => {
  const { document } = createDom('<p>First text</p><p>Second text</p>');
  const { units } = extractUnits(document.body);
  assert.deepEqual(units.map((u) => u.id), ['u1', 'u2']);
  assert.ok(units[0]!.fontSize > 0);
});
