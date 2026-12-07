const ESCAPABLE = new Set(['\\', '`', '*', '_', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '>', '~']);

const FENCE = /^```(\S*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^>\s?(.*)$/;
const UL = /^(\s*)[-*+]\s+(.*)$/;
const OL = /^(\s*)\d+[.)]\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function isSafeUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^mailto:/i.test(url);
}

/** 行内解析：转义 → 行内代码 → 链接 → 加粗 → 斜体。文本一律走 createTextNode。 */
function renderInline(doc: Document, src: string, into: Node, allowLink = true): void {
  let i = 0;
  let buf = '';
  const flush = (): void => {
    if (buf) {
      into.appendChild(doc.createTextNode(buf));
      buf = '';
    }
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.has(src[i + 1]!)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        const code = doc.createElement('code');
        code.textContent = src.slice(i + 1, end);
        into.appendChild(code);
        i = end + 1;
        continue;
      }
    }
    if (ch === '[' && allowLink) {
      const close = src.indexOf(']', i + 1);
      if (close > i && src[close + 1] === '(') {
        const paren = src.indexOf(')', close + 2);
        if (paren > close) {
          const label = src.slice(i + 1, close);
          const url = src.slice(close + 2, paren).trim().replace(/^<|>$/g, '');
          if (isSafeUrl(url)) {
            flush();
            const a = doc.createElement('a');
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            renderInline(doc, label, a, false);
            into.appendChild(a);
            i = paren + 1;
            continue;
          }
        }
      }
    }
    if ((ch === '*' || ch === '_') && src[i + 1] === ch) {
      const marker = ch + ch;
      const end = src.indexOf(marker, i + 2);
      if (end > i + 1) {
        flush();
        const strong = doc.createElement('strong');
        renderInline(doc, src.slice(i + 2, end), strong, allowLink);
        into.appendChild(strong);
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const end = src.indexOf(ch, i + 1);
      if (end > i + 1) {
        const inner = src.slice(i + 1, end);
        const boundaryOk = ch === '*' || (!/\w/.test(src[i - 1] ?? '') && !/\w/.test(src[end + 1] ?? ''));
        if (boundaryOk && inner.trim()) {
          flush();
          const em = doc.createElement('em');
          renderInline(doc, inner, em, allowLink);
          into.appendChild(em);
          i = end + 1;
          continue;
        }
      }
    }
    buf += ch;
    i++;
  }
  flush();
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  return lines[idx]!.includes('|') && idx + 1 < lines.length && lines[idx + 1]!.includes('-') && TABLE_SEP.test(lines[idx + 1]!);
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx]!;
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    UL.test(line) ||
    OL.test(line) ||
    isTableStart(lines, idx)
  );
}

/** 把一段 Markdown 渲染成 DOM 片段；不解析 HTML，不使用 innerHTML。 */
export function renderMarkdown(doc: Document, text: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i]!)) {
        body.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = body.join('\n');
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = splitRow(line);
      const aligns = splitRow(lines[i + 1]!).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      const table = doc.createElement('table');
      const thead = doc.createElement('thead');
      const trh = doc.createElement('tr');
      header.forEach((cell, idx) => {
        const th = doc.createElement('th');
        th.style.textAlign = aligns[idx] ?? 'left';
        renderInline(doc, cell, th);
        trh.appendChild(th);
      });
      thead.appendChild(trh);
      const tbody = doc.createElement('tbody');
      for (const row of rows) {
        const tr = doc.createElement('tr');
        header.forEach((_, idx) => {
          const td = doc.createElement('td');
          td.style.textAlign = aligns[idx] ?? 'left';
          renderInline(doc, row[idx] ?? '', td);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      frag.appendChild(table);
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1]!.length);
      const h = doc.createElement(`h${level}`);
      renderInline(doc, heading[2]!, h);
      frag.appendChild(h);
      i++;
      continue;
    }

    if (HR.test(line)) {
      frag.appendChild(doc.createElement('hr'));
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const q = QUOTE.exec(lines[i]!);
        if (!q) break;
        body.push(q[1]!);
        i++;
      }
      const bq = doc.createElement('blockquote');
      const p = doc.createElement('p');
      body.forEach((l, idx) => {
        if (idx) p.appendChild(doc.createElement('br'));
        renderInline(doc, l, p);
      });
      bq.appendChild(p);
      frag.appendChild(bq);
      continue;
    }

    const ul = UL.exec(line);
    const ol = OL.exec(line);
    if (ul || ol) {
      const ordered = !ul;
      const re = ordered ? OL : UL;
      const other = ordered ? UL : OL;
      const baseIndent = (ordered ? ol! : ul!)[1]!.length;
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const m = re.exec(lines[i]!);
        if (!m || other.test(lines[i]!)) break;
        const indent = m[1]!.length;
        if (indent < baseIndent) break;
        if (indent >= baseIndent + 2) {
          const sub = doc.createElement(ordered ? 'ol' : 'ul');
          while (i < lines.length) {
            const sm = re.exec(lines[i]!);
            if (!sm || sm[1]!.length < baseIndent + 2) break;
            const li = doc.createElement('li');
            renderInline(doc, sm[2]!, li);
            sub.appendChild(li);
            i++;
          }
          (list.lastElementChild ?? list).appendChild(sub);
          continue;
        }
        const li = doc.createElement('li');
        renderInline(doc, m[2]!, li);
        list.appendChild(li);
        i++;
      }
      frag.appendChild(list);
      continue;
    }

    const p = doc.createElement('p');
    let first = true;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines, i)) {
      if (!first) p.appendChild(doc.createElement('br'));
      renderInline(doc, lines[i]!, p);
      first = false;
      i++;
    }
    frag.appendChild(p);
  }

  return frag;
}
