import type { Group, Instruction, Marker, Region, SourceImage } from './schema';

/**
 * Evidence being prepared, before submission. Pure data and pure functions:
 * nothing here can reach the network, which is how "no AI call while drawing" stays true.
 */
export interface Draft {
  images: SourceImage[];
  markers: Marker[];
  groups: Group[];
  instructions: Instruction[];
  /** Next number to hand out. Only ever goes up, so deleted numbers are never reused. */
  nextMarker: number;
  deletedNumbers: number[];
  /** Markers from earlier rounds that can be pointed at from this one. */
  previousMarkers: number[];
}

export const emptyDraft = (nextMarker = 1, previousMarkers: number[] = []): Draft => ({
  images: [],
  markers: [],
  groups: [],
  instructions: [],
  nextMarker,
  deletedNumbers: [],
  previousMarkers,
});

const sorted = (ns: Iterable<number>) => [...new Set(ns)].sort((a, b) => a - b);
export const sameMarkers = (a: number[], b: number[]) => sorted(a).join() === sorted(b).join();

export const addImage = (d: Draft, image: SourceImage): Draft => ({ ...d, images: [...d.images, image] });

export function addMarker(d: Draft, imageId: string, region: Region): { draft: Draft; number: number } {
  if (!d.images.some((i) => i.id === imageId)) throw new Error('Unknown screenshot');
  const number = d.nextMarker;
  return { number, draft: { ...d, markers: [...d.markers, { number, imageId, region }], nextMarker: number + 1 } };
}

export function deleteMarkers(d: Draft, numbers: number[]): Draft {
  const gone = new Set(numbers.filter((n) => d.markers.some((m) => m.number === n)));
  if (!gone.size) return d;
  const keep = (ns: number[]) => ns.filter((n) => !gone.has(n));
  return {
    ...d,
    markers: d.markers.filter((m) => !gone.has(m.number)),
    // An instruction shared with a surviving marker stays; one that lost every marker goes.
    instructions: d.instructions.map((i) => ({ ...i, markers: keep(i.markers) })).filter((i) => i.markers.length),
    groups: d.groups.map((g) => ({ ...g, markers: keep(g.markers) })).filter((g) => g.markers.length > 1),
    deletedNumbers: sorted([...d.deletedNumbers, ...gone]),
  };
}

export function removeImage(d: Draft, imageId: string): Draft {
  const next = deleteMarkers(d, d.markers.filter((m) => m.imageId === imageId).map((m) => m.number));
  return { ...next, images: next.images.filter((i) => i.id !== imageId) };
}

const known = (d: Draft, n: number) => d.markers.some((m) => m.number === n) || d.previousMarkers.includes(n);

export function addInstruction(d: Draft, id: string, text: string, markers: number[]): Draft {
  const targets = sorted(markers).filter((n) => known(d, n));
  if (!text.trim() || !targets.length) return d;
  return { ...d, instructions: [...d.instructions, { id, text: text.trim(), markers: targets }] };
}

export const editInstruction = (d: Draft, id: string, text: string): Draft => ({
  ...d,
  instructions: text.trim()
    ? d.instructions.map((i) => (i.id === id ? { ...i, text: text.trim() } : i))
    : d.instructions.filter((i) => i.id !== id),
});

export const removeInstruction = (d: Draft, id: string): Draft => editInstruction(d, id, '');

/** A marker belongs to at most one group; regrouping moves it. */
export function groupMarkers(d: Draft, id: string, markers: number[]): Draft {
  const members = sorted(markers).filter((n) => d.markers.some((m) => m.number === n));
  if (members.length < 2) return d;
  const rest = d.groups
    .map((g) => ({ ...g, markers: g.markers.filter((n) => !members.includes(n)) }))
    .filter((g) => g.markers.length > 1);
  return { ...d, groups: [...rest, { id, markers: members }] };
}

export const ungroup = (d: Draft, id: string): Draft => ({ ...d, groups: d.groups.filter((g) => g.id !== id) });

export const instructionsFor = (d: Draft, n: number) => d.instructions.filter((i) => i.markers.includes(n));
export const referencedPrevious = (d: Draft) =>
  sorted(d.instructions.flatMap((i) => i.markers)).filter((n) => d.previousMarkers.includes(n));

/** Why the draft cannot be submitted yet, or null when it can. */
export function submissionProblem(d: Draft): string | null {
  if (!d.markers.length && !referencedPrevious(d).length) return 'Mark at least one region.';
  if (!d.instructions.length) return 'Add an instruction to at least one marker.';
  const silent = d.markers.filter((m) => !instructionsFor(d, m.number).length).map((m) => m.number);
  if (silent.length) return `Add an instruction to marker ${silent.join(', ')}, or delete it.`;
  return null;
}
