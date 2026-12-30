// Turns the model's Markdown into plain data. chat.js builds the page from it using text only, never HTML.

/** Returns pieces: strings, { code }, { bold: pieces } and { italic }. */
function parseInline(text) {
  const out = [];
  let end = 0;
  for (const m of text.matchAll(/(`+)(.+?)\1(?!`)|\*\*(?!\s)(.+?)\*\*|(?<![\w*])\*(?![\s*])([^*\n]+?)\*(?![\w*])/gs)) {
    if (m.index > end) out.push(text.slice(end, m.index));
    out.push(m[1] ? { code: m[2].trim() } : m[3] ? { bold: parseInline(m[3]) } : { italic: m[4] });
    end = m.index + m[0].length;
  }
  if (end < text.length) out.push(text.slice(end));
  return out;
}

/** Returns blocks: code, heading, list, table, rule and text. Unfinished input is fine, so it can run while a reply streams. */
function parseMarkdown(source) {
  const lines = source.split(/\r?\n/);
  const blocks = [];
  const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => parseInline(c.trim().replace(/\\\|/g, '|')));
  let open; // The list or text block that the next line may continue.

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/.exec(line))) {
      const body = [];
      while (++i < lines.length && !(lines[i].trim().startsWith(m[2]) && !lines[i].trim().slice(m[2].length))) {
        body.push(lines[i].startsWith(m[1]) ? lines[i].slice(m[1].length) : lines[i].trimStart());
      }
      blocks.push({ type: 'code', language: m[3], text: body.join('\n').trimEnd() });
      open = undefined;
    } else if ((m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(line))) {
      blocks.push({ type: 'heading', content: parseInline(m[2]) });
      open = undefined;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: 'rule' });
      open = undefined;
    } else if ((m = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(.*)$/.exec(line))) {
      if (open?.type !== 'list') blocks.push(open = { type: 'list', items: [] });
      open.items.push({ indent: m[1].replace(/\t/g, '    ').length, number: m[3] ? Number(m[3]) : undefined, text: m[4] });
    } else if (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('|')) {
      const rows = [];
      const head = cells(line);
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      i--;
      blocks.push({ type: 'table', head, rows });
      open = undefined;
    } else if (!line.trim()) {
      if (open?.type === 'text') open = undefined; // A list carries on after a blank line.
      else if (open) open.gap = true;
    } else if (open?.type === 'list' && (!open.gap || /^\s/.test(line))) {
      open.items.at(-1).text += '\n' + line.trim();
    } else {
      if (open?.type !== 'text') blocks.push(open = { type: 'text', text: '' });
      open.text += (open.text && '\n') + line;
    }
  }
  for (const b of blocks) {
    if (b.type === 'text') b.content = parseInline(b.text);
    if (b.type === 'list') for (const item of b.items) item.content = parseInline(item.text);
  }
  return blocks;
}

if (typeof module !== 'undefined') module.exports = { parseMarkdown, parseInline };
