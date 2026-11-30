export interface ObserverHandlers {
  onAdded(nodes: Node[]): void;
  onTextChanged(node: Text): void;
}

export interface DomObserver {
  disconnect(): void;
}

const TEXT_NODE = 3;

export function createDomObserver(
  root: Element,
  handlers: ObserverHandlers,
  isOwnNode: (node: Node) => boolean,
  debounceMs = 400,
): DomObserver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const added: Node[] = [];
  const changed: Text[] = [];
  const flush = () => {
    timer = null;
    const nodes = added.splice(0);
    const texts = changed.splice(0);
    if (nodes.length) handlers.onAdded(nodes);
    for (const node of texts) handlers.onTextChanged(node);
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
      }
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  return {
    disconnect() {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    },
  };
}
