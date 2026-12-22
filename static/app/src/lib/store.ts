import type { ActionResult } from '@core/app';
import * as d from '@core/shared/draft';
import type { Output, Relation, Region, RoundView, SourceImage, TaskView } from '@core/shared/schema';
import { create } from 'zustand';
import { type HostContext, call, hostContext, isPreview } from './api';
import { crop, decode, toBlob } from './image';

export type View = 'evidence' | 'review' | 'findings' | 'jira' | 'docs' | 'handoff' | 'history';
type Loaded = ActionResult<'loadContext'>;
/** One reviewed submission. Dropped whenever the draft changes, and once the submission is stored. */
interface Prepared {
  assets: { marker: number; assetId: string; base64: string; url: string }[];
  /** Full screenshots, cut the first time they are sent, so a resend carries the same bytes under the same id. */
  shots: Record<string, { assetId: string; base64: string }>;
  /** Task and round ids for each distinct payload sent from this review. */
  ids: Record<string, { taskId: string; roundId: string }>;
}

interface State {
  boot: 'loading' | 'ready' | 'failed';
  bootError: string | null;
  preview: boolean;
  host: HostContext | null;
  loaded: Loaded | null;
  ai: ActionResult<'status'> | null;
  view: View;
  notice: string | null;

  draft: d.Draft;
  bitmaps: Record<string, ImageBitmap>;
  activeImage: string | null;
  selection: number[];
  composerOpen: boolean;
  relation: Relation;
  linkedRoundId: string | null;
  prepared: Prepared | null;
  submitting: boolean;

  task: TaskView | null;
  roundId: string | null;
  crops: Record<string, string>;

  start(): Promise<void>;
  go(view: View): void;
  notify(message: string | null): void;
  attempt<T>(work: () => Promise<T>): Promise<T | undefined>;
  addFiles(files: Iterable<File | { name: string; blob: Blob; origin: SourceImage['origin'] }>): Promise<void>;
  setDraft(change: (draft: d.Draft) => d.Draft): void;
  mark(region: Region): void;
  select(numbers: number[], open: boolean): void;
  removeSelected(): void;
  prepare(): void;
  submit(options: SubmitOptions): Promise<void>;
  setTask(task: TaskView, roundId?: string): void;
  refresh(recheck?: boolean): Promise<void>;
  openTask(taskId: string): Promise<void>;
  newRound(relation: Relation, from: RoundView, markers?: number[]): void;
  newTask(): void;
  loadCrop(assetId: string): Promise<void>;
}
export interface SubmitOptions {
  /** The chosen description and comments, exactly as they are sent. Empty when none was chosen. */
  contextText: string;
  /** Whether the title of the issue or page goes with it. */
  useTitle: boolean;
  fullScreenshots: string[];
  outputs: Output[];
}

const uid = () => crypto.randomUUID();
const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');
const freshDraft = { bitmaps: {}, activeImage: null, selection: [], composerOpen: false, prepared: null };

export const useStore = create<State>((set, get) => ({
  boot: 'loading', bootError: null, preview: false, host: null, loaded: null, ai: null, view: 'evidence', notice: null,
  draft: d.emptyDraft(), ...freshDraft, relation: 'initial', linkedRoundId: null, submitting: false,
  task: null, roundId: null, crops: {},

  async start() {
    set({ boot: 'loading', bootError: null });
    try {
      const host = await hostContext();
      const [loaded, ai, preview] = await Promise.all([call('loadContext', { product: host.product, id: host.contentId, siteUrl: host.siteUrl }), call('status'), isPreview()]);
      set({ host, loaded, ai, preview, boot: 'ready' });
    } catch (e) {
      set({ boot: 'failed', bootError: messageOf(e) });
    }
  },
  go: (view) => set({ view, notice: null }),
  notify: (notice) => set({ notice }),
  async attempt(work) {
    set({ notice: null });
    try {
      return await work();
    } catch (e) {
      set({ notice: messageOf(e) });
      return undefined;
    }
  },

  async addFiles(files) {
    for (const f of files) {
      await get().attempt(async () => {
        const blob = f instanceof File ? f : f.blob;
        const bitmap = await decode(blob);
        if (get().draft.images.length >= 20) throw new Error('A round can hold 20 screenshots.');
        const id = uid();
        const image: SourceImage = { id, name: f.name.slice(0, 255), origin: f instanceof File ? 'upload' : f.origin, width: bitmap.width, height: bitmap.height };
        set((s) => ({ draft: d.addImage(s.draft, image), bitmaps: { ...s.bitmaps, [id]: bitmap }, activeImage: id, selection: [], composerOpen: false }));
      });
    }
  },
  setDraft: (change) => set((s) => ({ draft: change(s.draft), prepared: null })),
  mark(region) {
    const { activeImage, draft } = get();
    if (!activeImage) return;
    if (draft.markers.length >= 40) return set({ notice: 'A round can hold 40 markers. Submit this one, then continue in a follow-up.' });
    const next = d.addMarker(draft, activeImage, region);
    set({ draft: next.draft, selection: [next.number], composerOpen: true, prepared: null, notice: null });
  },
  select: (selection, composerOpen) => set({ selection, composerOpen: composerOpen && selection.length > 0 }),
  removeSelected: () => set((s) => ({ draft: d.deleteMarkers(s.draft, s.selection), selection: [], composerOpen: false, prepared: null })),

  /**
   * Crops are cut locally so the review shows exactly the bytes that would be sent. A draft that has not changed since
   * the last review keeps its crops and ids, so going back to look and returning is still the same submission.
   */
  prepare() {
    const { draft, bitmaps, prepared } = get();
    const problem = d.submissionProblem(draft);
    if (problem) return set({ notice: problem });
    if (prepared) return set({ view: 'review', notice: null });
    try {
      const assets = draft.markers.map((m) => ({ marker: m.number, assetId: uid(), ...crop(bitmaps[m.imageId], m.region) }));
      set({ prepared: { assets, shots: {}, ids: {} }, view: 'review', notice: null });
    } catch (e) {
      set({ notice: messageOf(e) });
    }
  },

  async submit({ contextText, useTitle, fullScreenshots, outputs }) {
    const s = get();
    const prepared = s.prepared;
    if (!prepared || s.submitting) return;
    set({ submitting: true });
    await s.attempt(async () => {
      const used = new Set(s.draft.markers.map((m) => m.imageId));
      const source = s.loaded?.context;
      // Only what was ticked leaves the browser: no title unless chosen, and no source at all when nothing from it was.
      const context = source && (useTitle || contextText) ? { ...source, title: useTitle ? source.title : '', text: contextText } : null;
      const round = {
        relation: s.task ? s.relation : ('initial' as const),
        linkedRoundId: s.task ? s.linkedRoundId : null,
        images: s.draft.images.filter((i) => used.has(i.id) || fullScreenshots.includes(i.id)),
        markers: s.draft.markers,
        deletedNumbers: s.draft.deletedNumbers,
        groups: s.draft.groups,
        instructions: s.draft.instructions,
        referencedMarkers: d.referencedPrevious(s.draft),
        context,
        outputs,
      };
      // Resending exactly this payload, say after an answer was lost, reuses its ids, so the server returns the round it
      // already stored instead of adding a second one. Any change to what is sent gets new ids.
      const key = JSON.stringify([round, fullScreenshots]);
      const ids = prepared.ids[key] ?? { taskId: s.task?.task.id ?? uid(), roundId: uid() };
      const shots = fullScreenshots.map((imageId) => {
        const shot = prepared.shots[imageId] ?? { assetId: uid(), base64: crop(s.bitmaps[imageId], { x: 0, y: 0, w: 1, h: 1 }).base64 };
        return { imageId, ...shot };
      });
      set({ prepared: { ...prepared, ids: { ...prepared.ids, [key]: ids }, shots: { ...prepared.shots, ...Object.fromEntries(shots.map(({ imageId, ...shot }) => [imageId, shot])) } } });
      await Promise.all([...prepared.assets, ...shots].map((a) => call('uploadCrop', { assetId: a.assetId, base64: a.base64 })));
      const task = await call('submitRound', {
        round: {
          ...ids,
          ...round,
          assets: prepared.assets.map(({ marker, assetId }) => ({ marker, assetId })),
          contextShots: shots.map(({ imageId, assetId }) => ({ imageId, assetId })),
        },
      });
      const crops = Object.fromEntries(prepared.assets.map((a) => [a.assetId, a.url]));
      set((x) => ({ crops: { ...x.crops, ...crops } }));
      get().setTask(task, ids.roundId);
      set({ view: 'findings', ...freshDraft, draft: d.emptyDraft(task.task.nextMarker, task.rounds.flatMap((r) => r.round.markers.map((m) => m.number))), relation: 'follow_up', linkedRoundId: ids.roundId });
    });
    set({ submitting: false });
  },

  setTask: (task, roundId) => set((s) => ({ task, roundId: roundId ?? s.roundId ?? task.rounds[task.rounds.length - 1].round.id })),
  async refresh(recheck = false) {
    const id = get().task?.task.id;
    if (!id) return;
    const task = await call('getTask', { taskId: id, recheck });
    if (get().task?.task.id === id) set({ task });
  },
  async openTask(taskId) {
    await get().attempt(async () => {
      const task = await call('getTask', { taskId, recheck: true });
      const last = task.rounds[task.rounds.length - 1].round;
      set({ task, roundId: last.id, view: 'findings', ...freshDraft, draft: d.emptyDraft(task.task.nextMarker, task.rounds.flatMap((r) => r.round.markers.map((m) => m.number))), relation: 'follow_up', linkedRoundId: last.id });
    });
  },
  /** Later rounds never touch earlier ones. Restoring copies the chosen instructions into a new linked round. */
  newRound(relation, from, markers = []) {
    const { task } = get();
    if (!task) return;
    let draft = d.emptyDraft(task.task.nextMarker, task.rounds.flatMap((r) => r.round.markers.map((m) => m.number)));
    for (const i of from.round.instructions) {
      const targets = i.markers.filter((n) => markers.includes(n));
      if (targets.length) draft = d.addInstruction(draft, uid(), i.text, targets);
    }
    set({ ...freshDraft, draft, relation, linkedRoundId: from.round.id, view: 'evidence', notice: null });
  },
  newTask: () => set({ ...freshDraft, draft: d.emptyDraft(), relation: 'initial', linkedRoundId: null, task: null, roundId: null, view: 'evidence', notice: null }),
  async loadCrop(assetId) {
    if (get().crops[assetId] !== undefined) return;
    set((s) => ({ crops: { ...s.crops, [assetId]: '' } }));
    try {
      const a = await call('loadCrop', { assetId });
      set((s) => ({ crops: { ...s.crops, [assetId]: `data:${a.mediaType};base64,${a.base64}` } }));
    } catch {
      /* The row still shows its marker number and text. */
    }
  },
}));

export const useRound = (): RoundView | null => useStore((s) => s.task?.rounds.find((r) => r.round.id === s.roundId) ?? null);

/** A step after the findings. Only the outputs a round asked for are offered; the handoff always is. */
export type Step = 'jira' | 'docs' | 'handoff';
export const STEP_ACTION: Record<Step, string> = { jira: 'Draft the Jira issue', docs: 'Check documentation', handoff: 'Hand off' };
export function stepsAfterFindings(outputs: Output[], product: HostContext['product'] | undefined): Step[] {
  const asked: Step[] = [];
  if (outputs.includes('jira')) asked.push('jira');
  if (outputs.includes('confluence')) asked.push('docs');
  // Opened from a Confluence page, the documentation is checked before an issue is drafted.
  if (product === 'confluence') asked.reverse();
  return [...asked, 'handoff'];
}
/** Where the primary button of a step leads. */
export function nextStep(outputs: Output[], product: HostContext['product'] | undefined, from: Step): Step {
  const steps = stepsAfterFindings(outputs, product);
  const at = steps.indexOf(from);
  return at < 0 ? 'handoff' : (steps[at + 1] ?? 'handoff');
}
/** Conflicts in the current findings without a decision. Skipping leaves them undecided. */
export const undecided = (view: RoundView) =>
  (view.state.analysis.result?.conflicts ?? []).filter((c) => !view.state.decisions.some((x) => x.conflictId === c.id && x.decision.trim()));
export const fromAttachment = async (product: string, a: { id: string; name: string }) => {
  const file = await call('loadAttachment', { product, id: a.id });
  return { name: a.name, blob: toBlob(file.base64, file.mediaType), origin: product as 'jira' | 'confluence' };
};
