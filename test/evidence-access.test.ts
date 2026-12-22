import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { AgentProvider, AnalysisInput } from '../src/agent/provider';
import { FakeAtlassian, memoryKv, testClock } from '../src/preview/fakeAtlassian';
import type { HttpResponse, Job, KV } from '../src/services/ports';
import type { Output, SourceContext, SubmitRound } from '../src/shared/schema';
import { ME, OTHER, PNG, analysis, round } from './helpers';

/** Like the shared test world, but every passage that mentions Export gets a suggestion, so pages 81 and 82 both have one. */
function world() {
  const kv = memoryKv();
  const atlassian = new FakeAtlassian();
  const queue: Job[] = [];
  const seen: AnalysisInput[] = [];
  const provider: AgentProvider = {
    name: 'pi/test-model',
    simulated: false,
    analyse: async (input) => (seen.push(input), analysis()),
    reviewDocs: async ({ passages }) => ({
      suggestions: passages
        .filter((p) => p.text.includes('Export'))
        .map((p) => ({ passageId: p.id, originalQuote: p.text, replacement: `${p.text} It is under More.`, reason: 'Marker 1 shows Export under More.', markers: [1] })),
      note: null,
    }),
  };
  const app = createApp({ kv, client: atlassian, clock: testClock(), provider: () => provider, push: async (j) => void queue.push(j), dailyLimit: 100 });
  const drain = async () => {
    while (queue.length) await app.work(queue.shift()!);
  };
  return { ...app, kv, atlassian, seen, drain };
}
type World = ReturnType<typeof world>;

async function submit(w: World, r: SubmitRound = round()) {
  for (const a of [...r.assets, ...r.contextShots]) await w.actions.uploadCrop(ME, { assetId: a.assetId, base64: PNG });
  await w.actions.submitRound(ME, { round: r });
  await w.drain();
}

const at = { taskId: 'T1', roundId: 'R1' };
const response = (status: number, contentType = 'application/json', base64 = ''): HttpResponse => ({ status, contentType, json: async <T>() => ({}) as T, base64: async () => base64 });

// ------------------------------------------------------------------ E · immutable crops

const JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD';
// Crops are stored in chunks of 200,000 characters. These span two chunks.
const BIG = `iVBORw0KGgo${'A'.repeat(299_989)}`;
const BIG_TAIL = `${BIG.slice(0, 200_000)}${'B'.repeat(100_000)}`; // same first chunk, different second chunk
const BIG_JPEG = `/9j/${'C'.repeat(299_996)}`;
const mediaType = (b64: string) => (b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png');
const assetRecords = (w: World) => JSON.stringify([...w.kv.data].filter(([k]) => k.startsWith('asset:')));

/** Every storage call waits a turn, so two uploads interleave call by call, as concurrent requests can. */
function interleave(kv: KV) {
  for (const name of ['get', 'set', 'create'] as const) {
    const real = kv[name] as (...args: unknown[]) => Promise<unknown>;
    Object.assign(kv, { [name]: async (...args: unknown[]) => (await new Promise((r) => setTimeout(r, 0)), real(...args)) });
  }
}

describe('stored crops never change once saved (E)', () => {
  it('accepts an identical retry and refuses different bytes under the same id', async () => {
    const w = world();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    const stored = assetRecords(w);
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG })).resolves.toEqual({ ok: true });
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: JPEG })).rejects.toMatchObject({ name: 'UserError', code: 'conflict' });
    expect(assetRecords(w)).toBe(stored);
    expect(await w.actions.loadCrop(ME, { assetId: 'a1' })).toEqual({ mediaType: 'image/png', base64: PNG });
  });

  it('keeps ids apart per user', async () => {
    const w = world();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await w.actions.uploadCrop(OTHER, { assetId: 'a1', base64: JPEG });
    expect((await w.actions.loadCrop(ME, { assetId: 'a1' })).base64).toBe(PNG);
    expect((await w.actions.loadCrop(OTHER, { assetId: 'a1' })).base64).toBe(JPEG);
  });

  it.each([
    ['a PNG and a JPEG', BIG, BIG_JPEG],
    ['two images that only differ after the first chunk', BIG, BIG_TAIL],
  ])('lets exactly one of two racing uploads win: %s', async (_, first, second) => {
    const w = world();
    interleave(w.kv);
    const results = await Promise.allSettled([first, second].map((base64) => w.actions.uploadCrop(ME, { assetId: 'a1', base64 })));
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason).toMatchObject({ code: 'conflict' });
    const winner = results[0].status === 'fulfilled' ? first : second;
    expect(await w.actions.loadCrop(ME, { assetId: 'a1' })).toEqual({ mediaType: mediaType(winner), base64: winner });
  });

  it('lets identical racing uploads both succeed', async () => {
    const w = world();
    interleave(w.kv);
    await expect(Promise.all([1, 2].map(() => w.actions.uploadCrop(ME, { assetId: 'a1', base64: BIG })))).resolves.toEqual([{ ok: true }, { ok: true }]);
    expect((await w.actions.loadCrop(ME, { assetId: 'a1' })).base64).toBe(BIG);
  });

  it('never publishes an interrupted upload, and only the same bytes can finish it', async () => {
    const w = world();
    // Storage fails once on the second chunk, as if the request died half way through.
    let failed = false;
    for (const name of ['set', 'create'] as const) {
      const real = w.kv[name] as (key: string, value: unknown) => Promise<unknown>;
      Object.assign(w.kv, {
        [name]: async (key: string, value: unknown) => {
          if (!failed && key === `asset:${ME}:a1:1`) {
            failed = true;
            throw new Error('Storage unavailable');
          }
          return real(key, value);
        },
      });
    }
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: BIG })).rejects.toThrow('Storage unavailable');
    await expect(w.actions.loadCrop(ME, { assetId: 'a1' })).rejects.toMatchObject({ code: 'not_found' });
    await expect(w.actions.submitRound(ME, { round: round() })).rejects.toThrow(/did not finish uploading/);
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: BIG_JPEG })).rejects.toMatchObject({ code: 'conflict' });
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: BIG })).resolves.toEqual({ ok: true });
    expect(await w.actions.loadCrop(ME, { assetId: 'a1' })).toEqual({ mediaType: 'image/png', base64: BIG });
    await w.actions.submitRound(ME, { round: round() });
    await w.drain();
    expect(w.seen[0].crops[0].asset).toEqual({ mediaType: 'image/png', base64: BIG });
  });

  it('keeps crops saved by the previous version readable and unchangeable', async () => {
    const w = world();
    // The layout written before this change: chunks, then { mediaType, chunks }.
    await w.kv.set(`asset:${ME}:old:0`, BIG.slice(0, 200_000));
    await w.kv.set(`asset:${ME}:old:1`, BIG.slice(200_000));
    await w.kv.set(`asset:${ME}:old`, { mediaType: 'image/png', chunks: 2 });
    // An old upload that stopped before its record was written.
    await w.kv.set(`asset:${ME}:half:0`, BIG.slice(0, 200_000));
    await expect(w.actions.uploadCrop(ME, { assetId: 'old', base64: BIG })).resolves.toEqual({ ok: true });
    await expect(w.actions.uploadCrop(ME, { assetId: 'old', base64: BIG_TAIL })).rejects.toMatchObject({ code: 'conflict' });
    await expect(w.actions.uploadCrop(ME, { assetId: 'old', base64: PNG })).rejects.toMatchObject({ code: 'conflict' });
    expect(await w.actions.loadCrop(ME, { assetId: 'old' })).toEqual({ mediaType: 'image/png', base64: BIG });
    await expect(w.actions.uploadCrop(ME, { assetId: 'half', base64: BIG })).resolves.toEqual({ ok: true });
    expect((await w.actions.loadCrop(ME, { assetId: 'half' })).base64).toBe(BIG);
  });

  it('retries the analysis and exports with the original crop after a refused replacement', async () => {
    const w = world();
    await submit(w);
    await expect(w.actions.uploadCrop(ME, { assetId: 'a1', base64: JPEG })).rejects.toMatchObject({ code: 'conflict' });
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    expect(w.seen.map((i) => i.crops[0].asset)).toEqual([{ mediaType: 'image/png', base64: PNG }, { mediaType: 'image/png', base64: PNG }]);
    expect((await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' })).assets).toEqual([{ path: 'assets/marker-1.png', assetId: 'a1' }]);
    expect(await w.actions.loadCrop(ME, { assetId: 'a1' })).toEqual({ mediaType: 'image/png', base64: PNG });
  });

  it('uses only browser-safe code, because the local preview runs these services in the browser', () => {
    for (const file of ['../src/app.ts', '../src/services/evidenceService.ts', '../src/services/confluenceService.ts'])
      expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).not.toMatch(/from ['"]node:|require\(|\bBuffer\b|\bprocess\./);
  });
});

// ------------------------------------------------------------------ B · documentation only when chosen

describe('Confluence is searched only when documentation was chosen (B)', () => {
  it.each<[Output[]]>([[['jira']], [[]]])('refuses to search for outputs %j', async (outputs) => {
    const w = world();
    await submit(w, round({ outputs }));
    await expect(w.actions.searchDocs(ME, { ...at, terms: ['Export'] })).rejects.toMatchObject({ name: 'UserError' });
    expect(w.atlassian.calls.filter((c) => c.product === 'confluence')).toEqual([]);
    expect((await w.actions.getTask(ME, { taskId: 'T1' })).rounds[0].state.docs).toBeNull();
  });
});

// ------------------------------------------------------------------ F · revoked access

const PAGE: SourceContext = {
  product: 'confluence', id: '81', key: '81', title: 'Export a report',
  url: 'https://example.atlassian.net/wiki/spaces/HELP/pages/81', text: 'Open the report. Click Export on the toolbar. Choose CSV or PDF.',
};
/** Text only page 81 can supply: its title, its link, its body and the passage the search found. */
const PAGE_81 = /Export a report|Click Export on the toolbar|spaces\/HELP\/pages\/81/;
const PAGE_82 = /Release notes 3\.1|Export button was added/;
const json = (v: unknown) => JSON.stringify(v);

/** A task started from page 81, with a documentation review that found pages 81 and 82. */
async function fromPage81() {
  const w = world();
  await submit(w, round({ context: PAGE }));
  await w.actions.searchDocs(ME, { ...at, terms: ['Export'] });
  await w.drain();
  return w;
}
const revoke = (w: World) => void (w.atlassian.pages[0].restricted = true);
const restore = (w: World) => void (w.atlassian.pages[0].restricted = false);
const stored = (w: World) => [...w.kv.data].filter(([k]) => /^(task|round|state):/.test(k)).map(([k, v]: [string, any]) => [k, k.startsWith('task:') ? { ...v, exports: [] } : v]);

describe('revoked Confluence access (F)', () => {
  it('hides a revoked page from every task view, whatever recheck says', async () => {
    const w = await fromPage81();
    expect(json(await w.actions.getTask(ME, { taskId: 'T1' }))).toMatch(PAGE_81);
    revoke(w);
    for (const recheck of [false, true, undefined]) {
      const v = await w.actions.getTask(ME, { taskId: 'T1', recheck });
      expect(json(v), `recheck ${recheck}`).not.toMatch(PAGE_81);
      expect(json(v)).toMatch(PAGE_82);
      expect(v.rounds[0].state.docs).toMatchObject({ withheld: 1, pages: [expect.objectContaining({ id: '82' })] });
      expect(v.rounds[0].round.context).toMatchObject({ product: 'confluence', id: '81', url: '', text: '' });
      expect(v.task.origin).toMatchObject({ product: 'confluence', key: '81', url: '' });
    }
  });

  it('hides it from action responses and refuses to review its suggestion', async () => {
    const w = await fromPage81();
    const { suggestions } = (await w.actions.getTask(ME, { taskId: 'T1' })).rounds[0].state.docs!;
    const on81 = suggestions.find((s) => s.pageId === '81')!.id;
    const on82 = suggestions.find((s) => s.pageId === '82')!.id;
    revoke(w);
    for (const v of [
      await w.actions.reviewSuggestion(ME, { ...at, suggestionId: on82, review: 'accepted' }),
    ])
      expect(json(v)).not.toMatch(PAGE_81);
    await expect(w.actions.respond(ME, { ...at, answers: [], decisions: [] })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(w.actions.retryAnalysis(ME, at)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(w.actions.reviewSuggestion(ME, { ...at, suggestionId: on81, review: 'accepted' })).rejects.toMatchObject({ code: 'forbidden' });
    restore(w);
    const after = (await w.actions.getTask(ME, { taskId: 'T1' })).rounds[0].state.docs!.suggestions;
    expect(after.map((s) => [s.pageId, s.review])).toEqual(expect.arrayContaining([['81', 'pending'], ['82', 'accepted']]));
  });

  it('will not name a revoked page in a new Jira issue', async () => {
    const w = await fromPage81();
    const draft = { ...(await w.actions.jiraDraft(ME, at)), projectKey: 'APP', issueTypeId: '10001' };
    revoke(w);
    expect(draft.linkToSource).toBe(true);
    await expect(w.actions.jiraDraft(ME, at)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(w.actions.createIssue(ME, { ...at, draft })).rejects.toMatchObject({ code: 'forbidden' });
    expect(w.atlassian.calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect(json(await w.actions.createIssue(ME, { ...at, draft: { ...draft, linkToSource: false } }))).not.toMatch(PAGE_81);
    expect(json(w.atlassian.issues.at(-1))).not.toMatch(PAGE_81);
  });

  it('withholds derived task titles, findings, exports and retries when source page content was copied into analysis (P1)', async () => {
    const kv = memoryKv();
    const atlassian = new FakeAtlassian();
    const queue: Job[] = [];
    const seen: AnalysisInput[] = [];
    const titleCanary = 'CANARY_TITLE_81_SECRET';
    const bodyCanary = 'CANARY_BODY_81_SECRET';
    const canaryPage: SourceContext = { ...PAGE, title: titleCanary, text: bodyCanary };
    const provider: AgentProvider = {
      name: 'pi/test-model',
      simulated: false,
      analyse: async (input) => {
        seen.push(input);
        return analysis({ taskSummary: `Summary of ${titleCanary}`, reportedBehaviour: `Body: ${bodyCanary}` });
      },
      reviewDocs: async () => ({ suggestions: [], note: null }),
    };
    const app = createApp({ kv, client: atlassian, clock: testClock(), provider: () => provider, push: async (j) => void queue.push(j), dailyLimit: 100 });
    await app.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await app.actions.submitRound(ME, { round: round({ context: canaryPage }) });
    while (queue.length) await app.work(queue.shift()!);
    expect(seen).toHaveLength(1);

    atlassian.pages[0].restricted = true;
    for (const recheck of [false, true]) {
      const v = await app.actions.getTask(ME, { taskId: 'T1', recheck });
      expect(json(v)).not.toContain(titleCanary);
      expect(json(v)).not.toContain(bodyCanary);
    }
    expect(json(await app.actions.listTasks(ME))).not.toContain(titleCanary);
    for (const mode of ['quick', 'full'] as const) {
      const exp = await app.actions.exportTask(ME, { taskId: 'T1', mode });
      expect(json(exp.files), mode).not.toContain(titleCanary);
      expect(json(exp.files), mode).not.toContain(bodyCanary);
    }
    await expect(app.actions.retryAnalysis(ME, at)).rejects.toMatchObject({ code: 'forbidden' });
    expect(seen).toHaveLength(1);

    // Restoring access brings back the original title and findings unchanged.
    atlassian.pages[0].restricted = false;
    const restored = await app.actions.getTask(ME, { taskId: 'T1' });
    expect(restored.task.title).toContain(titleCanary);
    expect(restored.rounds[0].state.analysis.result?.reportedBehaviour).toContain(bodyCanary);
  });

  it('P1-R2: withholds revoked text copied into answers/decisions, blocks R2 correction linked to revoked R1, and keeps refused respond immutable', async () => {
    const kv = memoryKv();
    const atlassian = new FakeAtlassian();
    const queue: Job[] = [];
    const seen: AnalysisInput[] = [];
    const titleCanary = 'CANARY_Q1_TITLE_81';
    const bodyCanary = 'CANARY_C1_BODY_81';
    const canaryPage: SourceContext = { ...PAGE, title: titleCanary, text: bodyCanary };
    const provider: AgentProvider = {
      name: 'pi/test-model',
      simulated: false,
      analyse: async (input) => {
        seen.push(input);
        return analysis({
          taskSummary: `About ${titleCanary}`,
          questions: [{ id: 'q1', question: `Question about ${titleCanary}?`, why: 'Scope', markers: [1], options: ['Safari', 'Chrome'], recommended: null }],
          conflicts: [{ id: 'c1', description: `Conflict on ${bodyCanary}`, instructionIds: ['i1', 'i2'], options: ['Keep', 'Change'] }],
        });
      },
      reviewDocs: async () => ({ suggestions: [], note: null }),
    };
    const app = createApp({ kv, client: atlassian, clock: testClock(), provider: () => provider, push: async (j) => void queue.push(j), dailyLimit: 100 });
    await app.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await app.actions.submitRound(ME, {
      round: round({
        context: canaryPage,
        instructions: [{ id: 'i1', text: 'Keep', markers: [1] }, { id: 'i2', text: 'Change', markers: [1] }],
      }),
    });
    while (queue.length) await app.work(queue.shift()!);
    await app.actions.respond(ME, {
      ...at,
      answers: [{ questionId: 'q1', status: 'skipped', text: '' }],
      decisions: [{ conflictId: 'c1', decision: 'Keep' }],
    });
    while (queue.length) await app.work(queue.shift()!);

    // Revoke page 81.
    atlassian.pages[0].restricted = true;
    const v = await app.actions.getTask(ME, { taskId: 'T1' });
    expect(json(v)).not.toContain(titleCanary);
    expect(json(v)).not.toContain(bodyCanary);
    expect(v.rounds[0].state.answers).toEqual([]);
    expect(v.rounds[0].state.decisions).toEqual([]);
    for (const mode of ['quick', 'full'] as const) {
      const exp = await app.actions.exportTask(ME, { taskId: 'T1', mode });
      expect(json(exp.files), mode).not.toContain(titleCanary);
      expect(json(exp.files), mode).not.toContain(bodyCanary);
    }

    // Refused respond must not mutate stored answers (P2 #2).
    const beforeRaw = JSON.stringify(kv.data.get(`state:${ME}:T1:R1`));
    await expect(app.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'answered', text: 'Chrome' }], decisions: [] })).rejects.toMatchObject({ code: 'forbidden' });
    expect(JSON.stringify(kv.data.get(`state:${ME}:T1:R1`))).toBe(beforeRaw);

    // Submitting R2 correction linked to revoked R1 with null context is blocked before analysis runs.
    const runsBefore = seen.length;
    await expect(
      app.actions.submitRound(ME, {
        round: round({ roundId: 'R2', relation: 'correction', linkedRoundId: 'R1', markers: [], assets: [], referencedMarkers: [1], context: null, instructions: [{ id: 'i1', text: 'Fix', markers: [1] }] }),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(seen).toHaveLength(runsBefore);
  });

  it('P2-R2: reviewSuggestion refuses rounds that excluded documentation', async () => {
    const w = world();
    await submit(w, round({ outputs: ['jira'] }));
    const key = `state:${ME}:T1:R1`;
    const cur = await w.kv.get<any>(key);
    await w.kv.set(key, {
      ...cur,
      docs: {
        status: 'done', attemptId: 'd1', terms: ['Export'], startedAt: '2026-12-21T08:00:00Z', finishedAt: '2026-12-21T08:00:01Z',
        provider: 'pi/test-model', simulated: false, pages: [{ id: '82', title: 'Release notes 3.1', version: 2, url: '/wiki/82' }],
        passages: [{ id: 'p1', pageId: '82', text: 'Export' }],
        suggestions: [{ id: 's1', passageId: 'p1', pageId: '82', original: 'Export', replacement: 'More > Export', reason: 'Update', markers: [1], review: 'pending', reviewedAt: null }],
        note: null, error: null, withheld: 0,
      },
    });
    await expect(w.actions.reviewSuggestion(ME, { ...at, suggestionId: 's1', review: 'accepted' })).rejects.toMatchObject({ name: 'UserError' });
  });

  it('hides it from quick and full exports', async () => {
    const w = await fromPage81();
    revoke(w);
    for (const mode of ['quick', 'full']) {
      const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode });
      expect(json(files), mode).not.toMatch(PAGE_81);
      expect(json(files)).toMatch(PAGE_82);
      expect(files['handoff.md']).toContain('1 documentation page(s) left out');
    }
  });

  it('hides it from the task list', async () => {
    const w = await fromPage81();
    expect(json(await w.actions.listTasks(ME))).toMatch(PAGE_81);
    revoke(w);
    const [task] = await w.actions.listTasks(ME);
    expect(json(task)).not.toMatch(PAGE_81);
    expect(task.origin).toMatchObject({ product: 'confluence', key: '81', url: '' });
  });

  it.each<[string, () => number]>([
    ['the check throws', () => { throw new Error('socket hang up'); }],
    ['Confluence answers 503', () => 503],
  ])('withholds everything from Confluence when %s', async (_, fail) => {
    const w = await fromPage81();
    const real = w.atlassian.confluence;
    w.atlassian.confluence = async (p, req) => (p.value.startsWith('/wiki/api/v2/pages/') ? response(fail()) : real(p, req));
    const seen = [
      await w.actions.getTask(ME, { taskId: 'T1', recheck: false }),
      await w.actions.getTask(ME, { taskId: 'T1', recheck: true }),
      await w.actions.listTasks(ME),
      (await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' })).files,
    ];
    await expect(w.actions.respond(ME, { ...at, answers: [], decisions: [] })).rejects.toMatchObject({ code: 'forbidden' });
    for (const v of seen) {
      expect(json(v)).not.toMatch(PAGE_81);
      expect(json(v)).not.toMatch(PAGE_82);
    }
    expect((seen[0] as Awaited<ReturnType<World['actions']['getTask']>>).rounds[0].state.docs).toMatchObject({ pages: [], passages: [], suggestions: [], withheld: 2 });
  });

  it('shows the stored history again, unchanged, once access is restored', async () => {
    const w = await fromPage81();
    const before = await w.actions.getTask(ME, { taskId: 'T1' });
    const records = stored(w);
    revoke(w);
    await w.actions.getTask(ME, { taskId: 'T1', recheck: true });
    await w.actions.getTask(ME, { taskId: 'T1', recheck: false });
    await w.actions.listTasks(ME);
    await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(stored(w)).toEqual(records);
    restore(w);
    const after = await w.actions.getTask(ME, { taskId: 'T1' });
    expect(after.rounds).toEqual(before.rounds);
    expect(after.task.origin).toEqual({ product: 'confluence', key: '81', title: PAGE.title, url: PAGE.url });
    expect(await w.actions.loadCrop(ME, { assetId: 'a1' })).toEqual({ mediaType: 'image/png', base64: PNG });
  });

  it('checks each page once per request and remembers nothing between requests', async () => {
    const w = await fromPage81();
    const checks = () => w.atlassian.calls.filter((c) => c.path === '/wiki/api/v2/pages/81').length;
    const start = checks();
    await w.actions.getTask(ME, { taskId: 'T1' });
    expect(checks()).toBe(start + 1);
    await w.actions.getTask(ME, { taskId: 'T1' });
    expect(checks()).toBe(start + 2);
  });

  it('makes no Confluence call for a task without Confluence content', async () => {
    const w = world();
    await submit(w, round({ outputs: ['jira'] }));
    await w.actions.getTask(ME, { taskId: 'T1' });
    await w.actions.listTasks(ME);
    await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(w.atlassian.calls.filter((c) => c.product === 'confluence')).toEqual([]);
  });
});

// ------------------------------------------------------------------ Confluence attachment type

describe('Confluence attachments', () => {
  const serve = (w: World, contentType: string, base64: string) => {
    const real = w.atlassian.confluence;
    w.atlassian.confluence = async (p, req) => (p.value.endsWith('/download') ? response(200, contentType, base64) : real(p, req));
  };
  it.each([
    ['an HTML page', 'text/html', btoa('<html><body>Sign in</body></html>')],
    ['HTML labelled as a PNG', 'image/png', btoa('<html></html>')],
    ['an empty body', 'image/png', ''],
  ])('refuses %s', async (_, contentType, base64) => {
    const w = world();
    serve(w, contentType, base64);
    await expect(w.actions.loadAttachment(ME, { product: 'confluence', id: '81:9001' })).rejects.toMatchObject({ name: 'UserError', message: expect.stringMatching(/PNG and JPEG/) });
  });
  it('reports the type the bytes show, whatever the header says', async () => {
    const w = world();
    serve(w, 'application/octet-stream', PNG);
    expect(await w.actions.loadAttachment(ME, { product: 'confluence', id: '81:9001' })).toEqual({ mediaType: 'image/png', base64: PNG });
    serve(w, 'image/png', JPEG);
    expect(await w.actions.loadAttachment(ME, { product: 'confluence', id: '81:9001' })).toEqual({ mediaType: 'image/jpeg', base64: JPEG });
  });
});
