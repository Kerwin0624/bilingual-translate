import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/shared/markdown.ts';
import { createDom } from './helpers.ts';

function render(text: string): HTMLElement {
  const { document } = createDom('');
  const host = document.createElement('div');
  host.appendChild(renderMarkdown(document, text));
  return host;
}

test('段落：连续行合成一个 p，行间插入 br', () => {
  const host = render('第一行\n第二行');
  assert.equal(host.querySelectorAll('p').length, 1);
  assert.equal(host.querySelectorAll('br').length, 1);
  assert.equal(host.textContent, '第一行第二行');
});

test('行内：加粗、斜体、行内代码', () => {
  const host = render('**粗** 与 *斜* 与 `code`');
  assert.equal(host.querySelector('strong')?.textContent, '粗');
  assert.equal(host.querySelector('em')?.textContent, '斜');
  assert.equal(host.querySelector('code')?.textContent, 'code');
});

test('行内：转义与未闭合标记保持字面', () => {
  const host = render('\\*\\*不加粗\\*\\* 与 **未闭合');
  assert.equal(host.querySelector('strong'), null);
  assert.equal(host.textContent, '**不加粗** 与 **未闭合');
});

test('标题、分割线、引用', () => {
  const host = render('# 一级\n\n---\n\n> 引用一\n> 引用二');
  assert.equal(host.querySelector('h1')?.textContent, '一级');
  assert.equal(host.querySelectorAll('hr').length, 1);
  assert.equal(host.querySelector('blockquote')?.textContent, '引用一引用二');
});

test('列表：无序、有序与一层嵌套', () => {
  const host = render('- 一\n- 二\n  - 二之一\n\n1. 甲\n2. 乙');
  assert.equal(host.querySelectorAll('ul').length, 2);
  assert.equal(host.querySelector('ul > li')?.textContent, '一');
  assert.equal(host.querySelector('ul ul li')?.textContent, '二之一');
  assert.equal(host.querySelectorAll('ol > li').length, 2);
});

test('围栏代码块：内容原样，未闭合到文本末尾', () => {
  const host = render('```ts\nconst a = **1**;\n```');
  assert.equal(host.querySelector('pre code')?.textContent, 'const a = **1**;');
  assert.equal(host.querySelector('pre code strong'), null);
  const open = render('```\n未闭合');
  assert.equal(open.querySelector('pre code')?.textContent, '未闭合');
});

test('表格：表头、对齐与数据行', () => {
  const host = render('| 列 | 值 |\n| :--- | ---: |\n| a | 1 |\n| b | 2 |');
  const table = host.querySelector('table');
  assert.ok(table);
  assert.equal(table.querySelectorAll('thead th').length, 2);
  assert.equal(table.querySelectorAll('tbody tr').length, 2);
  assert.equal((table.querySelector('thead th') as HTMLElement).style.textAlign, 'left');
  assert.equal((table.querySelectorAll('thead th')[1] as HTMLElement).style.textAlign, 'right');
  assert.equal(table.querySelector('tbody td')?.textContent, 'a');
});

test('没有分隔行的竖线文本不当成表格', () => {
  const host = render('这是 | 竖线 | 文本');
  assert.equal(host.querySelector('table'), null);
  assert.equal(host.querySelector('p')?.textContent, '这是 | 竖线 | 文本');
});

test('链接：安全协议带 target 与 rel，危险协议降级为文本', () => {
  const host = render('[官网](https://example.com) 与 [坏](javascript:alert(1))');
  const a = host.querySelector('a');
  assert.equal(a?.getAttribute('href'), 'https://example.com');
  assert.equal(a?.getAttribute('target'), '_blank');
  assert.equal(a?.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(host.querySelectorAll('a').length, 1);
  assert.equal(host.textContent?.includes('javascript:alert(1)'), true);
});

test('恶意内容只变成文本', () => {
  const host = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
  assert.equal(host.querySelector('script'), null);
  assert.equal(host.querySelector('img'), null);
  assert.equal(host.textContent?.includes('<script>alert(1)</script>'), true);
  assert.equal(host.textContent?.includes('<img src=x onerror=alert(1)>'), true);
});
