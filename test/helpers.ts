import { type AppDeps, createApp } from '../src/app';
import type { AgentProvider, AnalysisInput } from '../src/agent/provider';
import { FakeAtlassian, memoryKv, testClock } from '../src/preview/fakeAtlassian';
import type { Analysis, DocReviewOutput, SubmitRound } from '../src/shared/schema';
import type { Job } from '../src/services/ports';

export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
export const ME = '712020:aaaa';
export const OTHER = '712020:bbbb';

export const analysis = (over: Partial<Analysis> = {}): Analysis => ({
  taskSummary: 'Export does nothing in Safari',
  observations: [{ marker: 1, observation: 'A menu item labelled "Export" is visible under "More".' }],
  reportedBehaviour: 'The customer says clicking Export in Safari produces no download.',
  expectedBehaviour: null,
  reproductionSteps: [],
  environment: [{ label: 'Browser', value: 'Safari (reported)' }],
  unknowns: ['Safari version'],
  questions: [],
  conflicts: [],
  documentationQueries: ['Export'],
  ...over,
});

export function setup(over: { analysis?: (i: AnalysisInput) => Analysis | Promise<Analysis>; docs?: DocReviewOutput; dailyLimit?: number } = {}) {
  const kv = memoryKv();
  const clock = testClock();
  const atlassian = new FakeAtlassian();
  const queue: Job[] = [];
  const seen: AnalysisInput[] = [];
  const provider: AgentProvider = {
    name: 'pi/test-model',
    simulated: false,
    analyse: async (i) => (seen.push(i), (over.analysis ?? (({ round }) => analysis({ observations: [...round.markers.map((m) => m.number), ...round.referencedMarkers].map((marker) => ({ marker, observation: `Region ${marker}` })) })))(i)),
    reviewDocs: async ({ passages }) => {
      const hit = passages.find((p) => p.text.includes('Click Export'));
      const suggestion = { passageId: hit?.id ?? '', originalQuote: 'Click Export on the toolbar.', replacement: 'Open More, then select Export.', reason: 'The marked menu shows Export under More.', markers: [1] };
      return over.docs ?? { suggestions: hit ? [suggestion] : [], note: null };
    },
  };
  const deps: AppDeps = { kv, client: atlassian, clock, provider: () => provider, push: async (j) => void queue.push(j), dailyLimit: over.dailyLimit ?? 100 };
  const app = createApp(deps);
  const drain = async () => {
    while (queue.length) await app.work(queue.shift()!);
  };
  return { ...app, kv, clock, atlassian, queue, seen, drain };
}
export type World = ReturnType<typeof setup>;

export const round = (over: Partial<SubmitRound> = {}): SubmitRound => ({
  taskId: 'T1', roundId: 'R1', relation: 'initial', linkedRoundId: null,
  images: [{ id: 'img1', name: 'menu.png', origin: 'upload', width: 1200, height: 800 }],
  markers: [{ number: 1, imageId: 'img1', region: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } }],
  deletedNumbers: [], groups: [],
  instructions: [{ id: 'i1', text: 'Export does nothing in Safari. Chrome works.', markers: [1] }],
  referencedMarkers: [], assets: [{ marker: 1, assetId: 'a1' }], contextShots: [],
  context: { product: 'jira', id: '10007', key: 'SUP-7', title: 'Customer cannot export the monthly report', url: 'https://example.atlassian.net/browse/SUP-7', text: '' },
  outputs: ['jira', 'confluence'],
  ...over,
});

export async function submit(w: World, r = round(), who = ME) {
  for (const a of [...r.assets, ...r.contextShots]) await w.actions.uploadCrop(who, { assetId: a.assetId, base64: PNG });
  await w.actions.submitRound(who, { round: r });
  await w.drain();
  return w.actions.getTask(who, { taskId: r.taskId });
}
export const at = { taskId: 'T1', roundId: 'R1' };
export async function draft(w: World, over = {}) {
  return { ...(await w.actions.jiraDraft(ME, at)), projectKey: 'APP', issueTypeId: '10001', ...over };
}
