export type Piece = { kind: 'same' | 'old' | 'new'; text: string };

/** Word-level difference between two passages, for reading a correction in place. */
export function wordDiff(before: string, after: string): Piece[] {
  const a = before.match(/\s+|[^\s]+/g) ?? [];
  const b = after.match(/\s+|[^\s]+/g) ?? [];
  // Very long passages are shown whole: the table below grows with both lengths.
  if (a.length * b.length > 1_000_000) return [{ kind: 'old', text: before }, { kind: 'same', text: '\n' }, { kind: 'new', text: after }];
  const w = b.length + 1;
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  const out: Piece[] = [];
  const push = (kind: Piece['kind'], text: string) => {
    const last = out[out.length - 1];
    if (last?.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) push('same', (j++, a[i++]));
    else if (i < a.length && (j === b.length || best[(i + 1) * w + j] >= best[i * w + j + 1])) push('old', a[i++]);
    else push('new', b[j++]);
  }
  return out;
}
