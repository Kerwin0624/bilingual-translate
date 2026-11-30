const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g;
const KANA_RE = /[\u3040-\u30FF]/;
const LETTER_RE = /\p{L}/u;

export function looksChinese(text: string): boolean {
  if (KANA_RE.test(text)) return false;
  const chars = text.replace(/\s+/g, '');
  if (!chars.length) return false;
  const han = chars.match(HAN_RE);
  return (han ? han.length : 0) / chars.length > 0.5;
}

export function hasLetter(text: string): boolean {
  return LETTER_RE.test(text);
}
