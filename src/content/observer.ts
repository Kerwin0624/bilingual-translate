export interface ObserverHandlers {
  onAdded(nodes: Node[]): void;
  onTextChanged(node: Text): void;
  onAttributes(el: Element): void;
}

export interface DomObserver {
  disconnect(): void;
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

export function createDomObserver(
  root: Element,
  handlers: ObserverHandlers,
  isOwnNode: (node: Node) => boolean,
  debounceMs = 400,
  maxWaitMs = 2000,
): DomObserver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstAt = 0;
  const added: Node[] = [];
  const changed: Text[] = [];
  const attrs: Element[] = [];
  const flush = () => {
    timer = null;
    firstAt = 0;
    const nodes = added.splice(0);
    const texts = changed.splice(0);
    const elements = attrs.splice(0);
    if (nodes.length) handlers.onAdded(nodes);
    for (const node of texts) handlers.onTextChanged(node);
    for (const el of elements) handlers.onAttributes(el);
  };
  const schedule = () => {
    const now = Date.now();
    if (!firstAt) firstAt = now;
    if (timer) clearTimeout(timer);
    // 页面持续变化时不能被无限推迟：距首次变化超过 maxWait 就立刻处理
    if (now - firstAt >= maxWaitMs) {
      flush();
      return;
    }
    timer = setTimeout(flush, debounceMs);
  };
  const win = root.ownerDocument.defaultView;
  if (!win) throw new Error('no window');
  const observer = new win.MutationObserver((records) => {
    for (const record of records) {
      if (isOwnNode(record.target)) continue;
      if (record.type === 'childList') {
        for (const node of Array.from(record.addedNodes)) if (!isOwnNode(node)) added.push(node);
      } else if (record.type === 'characterData' && record.target.nodeType === TEXT_NODE) {
        changed.push(record.target as Text);
      } else if (record.type === 'attributes' && record.target.nodeType === ELEMENT_NODE) {
        attrs.push(record.target as Element);
      }
    }
    if (added.length || changed.length || attrs.length) schedule();
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden'],
  });
  return {
    disconnect() {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    },
  };
}
