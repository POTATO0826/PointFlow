import { describe, expect, it } from 'vitest';
import { validateAnalysis, validateDocReview } from '../src/shared/validate';
import { analysis, round } from './helpers';

const r = round();
describe('AI output', () => {
  it('accepts a well-formed analysis', () => expect(validateAnalysis(analysis(), r).taskSummary).toMatch(/Safari/));
  it.each([
    ['free text', 'Here is your analysis'],
    ['a marker that was never submitted', analysis({ observations: [{ marker: 1, observation: 'x' }, { marker: 7, observation: 'x' }] })],
    ['a marker left undescribed', analysis({ observations: [] })],
    ['an invented instruction id', analysis({ conflicts: [{ id: 'c1', description: 'x', instructionIds: ['i1', 'i99'], options: ['a', 'b'] }] })],
    ['a recommendation outside the options', analysis({ questions: [{ id: 'q1', question: 'x', why: 'x', markers: [], options: ['a'], recommended: 'b' }] })],
  ])('rejects %s', (_, raw) => expect(() => validateAnalysis(raw, r)).toThrow());

  const passages = [{ id: 'p1', pageId: '81', text: 'Click Export on the toolbar.' }];
  const s = { passageId: 'p1', originalQuote: 'Click Export', replacement: 'Open More, then Export', reason: 'x', markers: [1] };
  it('accepts an exact quote', () => expect(validateDocReview({ suggestions: [s], note: null }, passages, [1]).suggestions).toHaveLength(1));
  it.each([['an invented quote', { ...s, originalQuote: 'Press Download' }], ['an unknown passage', { ...s, passageId: 'p9' }], ['no change', { ...s, replacement: 'Click  Export' }]])('rejects %s', (_, bad) =>
    expect(() => validateDocReview({ suggestions: [bad], note: null }, passages, [1])).toThrow());
});
