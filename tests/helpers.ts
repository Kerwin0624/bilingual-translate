import { JSDOM } from 'jsdom';

export function createDom(html: string): { window: Window & typeof globalThis; document: Document } {
  const dom = new JSDOM(`<!doctype html><html lang="en"><body>${html}</body></html>`, {
    pretendToBeVisual: true,
    url: 'https://example.com/article',
  });
  return { window: dom.window as unknown as Window & typeof globalThis, document: dom.window.document };
}
