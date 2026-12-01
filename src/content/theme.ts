export type Theme = 'light' | 'dark';

/** 沿祖先找到第一个不透明底色，按亮度判断深浅；找不到按浅色。 */
export function detectTheme(el: Element): Theme {
  const win = el.ownerDocument.defaultView;
  if (!win) return 'light';
  let cur: Element | null = el;
  while (cur) {
    const match = win.getComputedStyle(cur).backgroundColor.match(/rgba?\(([^)]+)\)/);
    if (match) {
      const parts = match[1]!.split(',').map((s) => parseFloat(s));
      const alpha = parts.length > 3 ? parts[3]! : 1;
      if (alpha > 0.5) {
        const luminance = (0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!) / 255;
        return luminance < 0.4 ? 'dark' : 'light';
      }
    }
    cur = cur.parentElement;
  }
  return 'light';
}
