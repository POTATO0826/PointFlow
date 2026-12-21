import { describe, expect, it } from 'vitest';
import { wordDiff } from '../static/app/src/lib/diff';

const side = (a: string, b: string, drop: 'old' | 'new') => wordDiff(a, b).filter((p) => p.kind !== drop).map((p) => p.text).join('');

describe('wordDiff', () => {
  it('marks only the words that changed', () => {
    const pieces = wordDiff('Click Export on the toolbar.', 'Click Export in the menu.');
    expect(pieces[0]).toEqual({ kind: 'same', text: 'Click Export ' });
    expect(pieces.filter((p) => p.kind === 'old').map((p) => p.text)).toEqual(['on', 'toolbar.']);
    expect(pieces.filter((p) => p.kind === 'new').map((p) => p.text)).toEqual(['in', 'menu.']);
  });
  it.each([
    ['Click Export on the toolbar.', 'Open More, then click Export.'], ['', 'Added.'], ['Removed.', ''], ['Same.', 'Same.'],
  ])('never loses either wording: %s', (a, b) => {
    expect(side(a, b, 'new')).toBe(a);
    expect(side(a, b, 'old')).toBe(b);
  });
});
