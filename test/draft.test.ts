import { describe, expect, it } from 'vitest';
import * as d from '../src/shared/draft';

const region = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
const image = (id: string) => ({ id, name: `${id}.png`, origin: 'upload' as const, width: 100, height: 100 });
const mark = (s: d.Draft, img: string) => d.addMarker(s, img, region).draft;
const three = () => mark(mark(mark(d.addImage(d.addImage(d.emptyDraft(), image('a')), image('b')), 'a'), 'a'), 'a');
const numbers = (s: d.Draft) => s.markers.map((m) => m.number);

describe('markers', () => {
  it('numbers in creation order across screenshots', () => {
    const s = mark(mark(mark(d.addImage(d.addImage(d.emptyDraft(), image('a')), image('b')), 'a'), 'b'), 'a');
    expect(s.markers.map((m) => [m.number, m.imageId])).toEqual([[1, 'a'], [2, 'b'], [3, 'a']]);
  });
  it('never reuses a deleted number, including on another screenshot', () => {
    const s = mark(d.deleteMarkers(three(), [2]), 'b');
    expect(numbers(s)).toEqual([1, 3, 4]);
    expect(s.deletedNumbers).toEqual([2]);
    expect(numbers(mark(d.deleteMarkers(s, [4]), 'a'))).toEqual([1, 3, 5]);
  });
  it('continues numbering from earlier rounds', () => expect(numbers(mark(d.addImage(d.emptyDraft(5, [1, 4]), image('a')), 'a'))).toEqual([5]));
  it('removing a screenshot retires only its own markers', () => {
    const s = d.removeImage(mark(three(), 'b'), 'a');
    expect(numbers(s)).toEqual([4]);
    expect(s.deletedNumbers).toEqual([1, 2, 3]);
  });
});

describe('instructions and groups', () => {
  it('lets a marker have several instructions and an instruction several markers', () => {
    const s = d.addInstruction(d.addInstruction(three(), 'i1', 'Make smaller', [1, 3]), 'i2', 'Recolour', [1]);
    expect(d.instructionsFor(s, 1).map((i) => i.id)).toEqual(['i1', 'i2']);
    expect(d.instructionsFor(s, 3).map((i) => i.id)).toEqual(['i1']);
  });
  it('keeps a shared instruction for the markers that remain', () => {
    const s = d.deleteMarkers(d.addInstruction(d.addInstruction(three(), 'i1', 'Shared', [1, 2]), 'i2', 'Only two', [2]), [2]);
    expect(s.instructions).toEqual([{ id: 'i1', text: 'Shared', markers: [1] }]);
  });
  it('moves a regrouped marker and dissolves groups of one', () => {
    const s = d.groupMarkers(d.groupMarkers(three(), 'g1', [1, 2]), 'g2', [2, 3]);
    expect(s.groups).toEqual([{ id: 'g2', markers: [2, 3] }]);
    expect(d.deleteMarkers(s, [3]).groups).toEqual([]);
  });
  it('can point at markers from earlier rounds', () => {
    const s = d.addInstruction(d.emptyDraft(4, [1, 2]), 'i1', 'Enlarge slightly', [1, 9]);
    expect(d.referencedPrevious(s)).toEqual([1]);
    expect(d.submissionProblem(s)).toBeNull();
  });
  it('explains what is missing before submission', () => {
    expect(d.submissionProblem(d.emptyDraft())).toMatch(/Mark at least one/);
    expect(d.submissionProblem(three())).toMatch(/Add an instruction/);
    expect(d.submissionProblem(d.addInstruction(three(), 'i1', 'x', [1]))).toBe('Add an instruction to marker 2, 3, or delete it.');
  });
});
