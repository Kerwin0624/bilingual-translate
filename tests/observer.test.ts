import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDomObserver } from '../src/content/observer.ts';
import { createDom } from './helpers.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('新增节点防抖后回调，忽略插件自身节点', async () => {
  const { document } = createDom('<p>Hello world.</p>');
  const added: Node[][] = [];
  const observer = createDomObserver(
    document.body,
    { onAdded: (nodes) => added.push(nodes), onTextChanged: () => {} },
    (n) => Boolean((n as Element).closest?.('.bt-trans, #bt-widget-host')),
    10,
  );
  const p = document.createElement('p');
  p.textContent = 'New paragraph';
  document.body.appendChild(p);
  const own = document.createElement('div');
  own.className = 'bt-trans';
  document.body.appendChild(own);
  await wait(40);
  assert.equal(added.length, 1);
  assert.equal(added[0]!.includes(p), true);
  assert.equal(added[0]!.includes(own), false);
  observer.disconnect();
});

test('文本改写触发 onTextChanged', async () => {
  const { document } = createDom('<p>Hello world.</p>');
  const changed: Text[] = [];
  const observer = createDomObserver(
    document.body,
    { onAdded: () => {}, onTextChanged: (node) => changed.push(node) },
    () => false,
    10,
  );
  document.querySelector('p')!.firstChild!.nodeValue = 'Changed text';
  await wait(40);
  assert.equal(changed.length, 1);
  observer.disconnect();
});
