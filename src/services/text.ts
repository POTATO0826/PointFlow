/** Plain text from Jira's Atlassian Document Format. */
export function adfToText(node: any): string {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote'].includes(node.type) ? `${inner.trimEnd()}\n` : inner;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', rarr: '→' };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

/** Readable blocks from Confluence storage format, in page order. Used as text only, never rendered as HTML. */
export function storageToBlocks(html: string): string[] {
  return html
    .replace(/<ac:parameter[^>]*>[\s\S]*?<\/ac:parameter>/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .split(/<\/?(?:p|li|ul|ol|h[1-6]|tr|td|th|table|div|blockquote|pre|ac:[\w-]+|ri:[\w-]+)\b[^>]*>/gi)
    .map((b) => decode(b.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())
    .filter((b) => b.length > 2);
}

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'when', 'into', 'page', 'user', 'users', 'not']);
export const keywords = (terms: string[]) => [
  ...new Set(terms.flatMap((t) => t.toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length > 2 && !STOP.has(w))),
];

export const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

// ---- Atlassian Document Format builders
const text = (t: string) => ({ type: 'text', text: t });
const paragraph = (t: string) => ({ type: 'paragraph', content: t ? [text(t)] : [] });
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
export const adfSection = (title: string, body: string, list?: 'bulletList' | 'orderedList') => {
  const rows = lines(body);
  if (!rows.length) return [];
  const heading = { type: 'heading', attrs: { level: 3 }, content: [text(title)] };
  return list
    ? [heading, { type: list, content: rows.map((r) => ({ type: 'listItem', content: [paragraph(r)] })) }]
    : [heading, ...rows.map(paragraph)];
};
export const adfDoc = (...blocks: object[][]) => ({ type: 'doc', version: 1, content: blocks.flat() });
