import { describe, expect, it } from 'vitest';
import { JiraService, OPERATION_PROPERTY } from '../src/services/jiraService';
import type { HttpRequest, HttpResponse, SafePath } from '../src/services/ports';
import type { Analysis, JiraDraft, Operation, Output, RoundState, SubmitRound, TaskView } from '../src/shared/schema';
import { ME, PNG, analysis, at, draft, round, setup, submit, type World } from './helpers';

// Lane W boundaries: when PointFlow may write to Jira, and how it recovers when it cannot tell what happened.

const CREATE = '/rest/api/3/issue';
const T2 = { taskId: 'T2', roundId: 'R1' };
const R2 = { taskId: 'T1', roundId: 'R2' };

const posts = (w: World, route = CREATE) => w.atlassian.calls.filter((c) => c.method === 'POST' && c.path === route);
const searches = (w: World) => w.atlassian.calls.filter((c) => c.path === '/rest/api/3/search/jql');
const opOf = (v: TaskView, id = 'jira-create', n = 0): Operation | undefined => v.rounds[n].operations.find((o) => o.id === id);
const issue = (w: World, key: string) => w.atlassian.issues.find((i) => i.key === key)!;
const attached = (w: World, key: string): string[] => issue(w, key).fields.attachment.map((a: { filename: string }) => a.filename).sort();
const draftFor = async (w: World, where: { taskId: string; roundId: string }) => ({ ...(await w.actions.jiraDraft(ME, where)), projectKey: 'APP', issueTypeId: '10001' });
const check = (w: World, where: { taskId: string; roundId: string }) => w.actions.checkOperation(ME, { ...where, operationId: 'jira-create' });

const twoMarkers = (over: Partial<SubmitRound> = {}) =>
  round({
    markers: [...round().markers, { number: 2, imageId: 'img1', region: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } }],
    instructions: [{ id: 'i1', text: 'Export does nothing in Safari. Chrome works.', markers: [1, 2] }],
    assets: [{ marker: 1, assetId: 'a1' }, { marker: 2, assetId: 'a2' }],
    ...over,
  });
const later = (over: Partial<SubmitRound> = {}) =>
  round({
    roundId: 'R2', relation: 'correction', linkedRoundId: 'R1',
    markers: [{ number: 2, imageId: 'img1', region: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } }],
    assets: [{ marker: 2, assetId: 'a2' }],
    instructions: [{ id: 'i1', text: 'It fails in Chrome too.', markers: [2] }],
    ...over,
  });
const conflicted = (over: Partial<Analysis> = {}) =>
  analysis({
    questions: [{ id: 'q1', question: 'Which Safari version?', why: 'Export may depend on it.', markers: [1], options: [], recommended: null }],
    conflicts: [{ id: 'c1', description: 'One instruction puts Export on the toolbar, the other under More.', instructionIds: ['i1', 'i2'], options: ['Toolbar', 'More menu'] }],
    ...over,
  });
const twoInstructions = () =>
  round({ instructions: [{ id: 'i1', text: 'Export is on the toolbar.', markers: [1] }, { id: 'i2', text: 'Export is under More.', markers: [1] }] });

/** Stored state, changed the way a rerun, a legacy record or another lane could leave it. */
async function patchState(w: World, where: { taskId: string; roundId: string }, change: (s: RoundState) => RoundState) {
  const key = `state:${ME}:${where.taskId}:${where.roundId}`;
  await w.kv.set(key, change((await w.kv.get<RoundState>(key))!));
}

type Jira = (p: SafePath, req?: HttpRequest) => Promise<HttpResponse>;
/** Puts a test double in front of the shared fake Jira, which this lane does not edit. */
function around(w: World, wrap: (p: SafePath, req: HttpRequest | undefined, next: Jira) => Promise<HttpResponse>) {
  const next: Jira = w.atlassian.jira;
  w.atlassian.jira = (p, req) => wrap(p, req, next);
}
/** Jira's search index can lag behind a create. Hidden issues exist, but JQL does not find them yet. */
function lagIndex(w: World) {
  const hidden = new Set<string>();
  around(w, async (p, req, next) => {
    const res = await next(p, req);
    if (p.value !== '/rest/api/3/search/jql') return res;
    const body = await res.json();
    return { ...res, json: async (): Promise<any> => ({ ...body, issues: body.issues.filter((i: { key: string }) => !hidden.has(i.key)) }) };
  });
  return hidden;
}
/** Jira creates the issue and answers 201, but the body never arrives intact. */
function loseCreateAnswer(w: World) {
  around(w, async (p, req, next) => {
    const res = await next(p, req);
    if (p.value !== CREATE || req?.method !== 'POST' || res.status !== 201) return res;
    return { ...res, json: async (): Promise<any> => { throw new SyntaxError('Unexpected end of JSON input'); } };
  });
}

/** What the code before server request ids left behind: an uncertain create, a plain lock and the draft in state. */
async function legacyUncertain(w: World, where: { taskId: string; roundId: string }, d: JiraDraft) {
  const startedAt = w.clock.now().toISOString();
  const key = `op:${ME}:${where.taskId}:${where.roundId}:jira-create`;
  const op: Operation = {
    id: 'jira-create', type: 'jira.create', status: 'uncertain', label: `Create issue in ${d.projectKey}`, attempts: 1, startedAt, finishedAt: startedAt,
    externalKey: null, externalUrl: null, error: 'Jira did not answer in time. The change may or may not have been made.', retryAllowed: false, verified: false,
  };
  await w.kv.set(key, op);
  await w.kv.set(`lock:${key}:1`, startedAt);
  await patchState(w, where, (s) => ({ ...s, jiraDraft: d }));
}
/** An issue as the code before server request ids created it: tagged with the bare, browser-chosen round id. */
async function legacyIssue(w: World, where: { taskId: string; roundId: string }, d: JiraDraft, key: string) {
  const r = (await w.actions.getTask(ME, { taskId: where.taskId })).rounds.find((x) => x.round.id === where.roundId)!.round;
  w.atlassian.issues.push({
    id: String(20000 + w.atlassian.issues.length), key,
    properties: [{ key: OPERATION_PROPERTY, value: { operationId: where.roundId } }],
    fields: { project: { key: d.projectKey }, issuetype: { id: d.issueTypeId }, summary: d.summary, description: JiraService.description(d, r), attachment: [], issuelinks: [] },
  });
}

describe('A · nothing is written to Jira while an instruction conflict is undecided', () => {
  it('blocks creation after Skip, treats a blank decision as none, and allows it once decided', async () => {
    const w = setup({ analysis: () => conflicted() });
    await submit(w, twoInstructions());
    // "Skip all" in Findings sends every question as skipped and no decisions.
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'skipped', text: '' }], decisions: [] });
    const d = await draft(w);
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toMatchObject({ code: 'conflict' });
    // Whitespace passes the schema's min(1), so the write path has to reject it itself.
    await patchState(w, at, (s) => ({ ...s, decisions: [{ conflictId: 'c1', decision: '   ' }] }));
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toMatchObject({ code: 'conflict' });
    expect(posts(w)).toHaveLength(0);

    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'skipped', text: '' }], decisions: [{ conflictId: 'c1', decision: 'More menu' }] });
    await w.drain();
    expect(opOf(await w.actions.createIssue(ME, { ...at, draft: await draft(w) }))).toMatchObject({ status: 'succeeded', externalKey: 'APP-42' });
    expect(posts(w)).toHaveLength(1);
  });

  it('blocks creation until the analysis has finished', async () => {
    const w = setup();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await w.actions.submitRound(ME, { round: round() }); // queued, never drained
    const manual: JiraDraft = {
      projectKey: 'APP', issueTypeId: '10001', summary: 'Export does nothing in Safari', reported: '', expected: '', actual: '', steps: '', environment: '', missing: '', attachMarkers: [1], linkToSource: true,
    };
    await expect(w.actions.createIssue(ME, { ...at, draft: manual })).rejects.toMatchObject({ code: 'conflict' });
    expect(posts(w)).toHaveLength(0);
  });

  it('holds back attachments and the link while a rerun is running or left a conflict undecided', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.linkStatus = 400;
    expect(opOf(await w.actions.createIssue(ME, { ...at, draft: await draft(w) }), 'jira-link')?.status).toBe('failed');
    w.atlassian.linkStatus = 201;
    const links = posts(w, '/rest/api/3/issueLink').length;

    await patchState(w, at, (s) => ({ ...s, analysis: { ...s.analysis, status: 'running' } }));
    await expect(w.actions.retryExtras(ME, at)).rejects.toMatchObject({ code: 'conflict' });
    await patchState(w, at, (s) => ({ ...s, analysis: { ...s.analysis, status: 'done', result: conflicted({ questions: [] }) }, decisions: [] }));
    await expect(w.actions.retryExtras(ME, at)).rejects.toMatchObject({ code: 'conflict' });
    expect(posts(w, '/rest/api/3/issueLink')).toHaveLength(links);

    await patchState(w, at, (s) => ({ ...s, decisions: [{ conflictId: 'c1', decision: 'Toolbar' }] }));
    expect(opOf(await w.actions.retryExtras(ME, at), 'jira-link')?.status).toBe('succeeded');
  });
});

describe('B · Jira is written only when the round asked for an issue', () => {
  for (const outputs of [['confluence'], []] as Output[][]) {
    it(`refuses to create an issue when the outputs are ${JSON.stringify(outputs)}`, async () => {
      const w = setup();
      await submit(w, round({ outputs }));
      await expect(w.actions.createIssue(ME, { ...at, draft: await draft(w) })).rejects.toMatchObject({ name: 'UserError', message: expect.stringMatching(/Jira was not selected/) });
      expect(posts(w)).toHaveLength(0);
    });
  }
});

describe('G3 · one task gets one issue, whichever round asks for it', () => {
  it('a correction round cannot silently file a second issue', async () => {
    const w = setup();
    await submit(w);
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    await submit(w, later());
    await expect(w.actions.createIssue(ME, { ...R2, draft: await draftFor(w, R2) })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('APP-42') });
    expect(posts(w)).toHaveLength(1);
  });

  it('an unconfirmed create in round 1 also holds back round 2', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.createMode = 'timeout-after';
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    w.atlassian.createMode = 'ok';
    await submit(w, later());
    await expect(w.actions.createIssue(ME, { ...R2, draft: await draftFor(w, R2) })).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/round 1/i) });
    expect(posts(w)).toHaveLength(1);
  });

  it('an earlier round cannot create one after a later round did', async () => {
    const w = setup();
    await submit(w);
    await submit(w, later());
    await w.actions.createIssue(ME, { ...R2, draft: await draftFor(w, R2) });
    await expect(w.actions.createIssue(ME, { ...at, draft: await draft(w) })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('APP-42') });
    expect(posts(w)).toHaveLength(1);
  });

  it('a clearly rejected attempt in round 1 does not hold back round 2', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.createMode = 'reject';
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    w.atlassian.createMode = 'ok';
    await submit(w, later());
    expect(opOf(await w.actions.createIssue(ME, { ...R2, draft: await draftFor(w, R2) }), 'jira-create', 1)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42' });
  });
});

describe('C · every create carries a unique server identity, and recovery accepts only its own issue', () => {
  it('happy path: exactly one create, tagged with an id that was stored before the request left', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    const before = JSON.stringify([...w.kv.data.values()]);
    let storedFirst = false;
    around(w, async (p, req, next) => {
      if (p.value === CREATE && req?.method === 'POST') {
        const id = `"${(req.json as any).properties[0].value.operationId}"`;
        storedFirst = !before.includes(id) && JSON.stringify([...w.kv.data.values()]).includes(id);
      }
      return next(p, req);
    });
    const v = await w.actions.createIssue(ME, { ...at, draft: d });

    expect(w.atlassian.calls.filter((c) => c.method === 'POST').map((c) => c.path).sort()).toEqual([CREATE, `${CREATE}/APP-42/attachments`, '/rest/api/3/issueLink']);
    const sent = (posts(w)[0].json as any).properties;
    expect(sent).toEqual([{ key: OPERATION_PROPERTY, value: { operationId: expect.any(String) } }]);
    expect(sent[0].value.operationId).not.toBe('R1'); // the round id is chosen by the browser and is not unique
    expect(storedFirst).toBe(true);
    expect(searches(w)).toHaveLength(0);
    expect(v.rounds[0].operations.map((o) => [o.id, o.status, o.verified]).sort()).toEqual([['jira-attach-1', 'succeeded', true], ['jira-create', 'succeeded', true], ['jira-link', 'succeeded', true]]);
  });

  it('two tasks with the same round id and summary: recovery for T2 finds only T2’s issue', async () => {
    const w = setup();
    await submit(w);
    await submit(w, round({ taskId: 'T2', assets: [{ marker: 1, assetId: 'b1' }] }));
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) }); // T1 -> APP-42
    const d2 = await draftFor(w, T2);
    expect(d2.summary).toBe(issue(w, 'APP-42').fields.summary);
    w.atlassian.createMode = 'timeout-after'; // T2 -> APP-43, but the answer is lost
    expect(opOf(await w.actions.createIssue(ME, { ...T2, draft: d2 }))?.status).toBe('uncertain');
    w.atlassian.createMode = 'ok';

    const v = await check(w, T2);
    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-43', verified: true });
    expect(opOf(v, 'jira-attach-1')).toMatchObject({ status: 'succeeded', externalKey: 'APP-43' });
    expect(opOf(v, 'jira-link')).toMatchObject({ status: 'succeeded', externalKey: 'SUP-7' });
    expect(attached(w, 'APP-42')).toEqual(['pointflow-marker-1.png']);
    expect(attached(w, 'APP-43')).toEqual(['pointflow-marker-1.png']);
    expect(issue(w, 'APP-42').fields.issuelinks).toHaveLength(1);
    expect(posts(w)).toHaveLength(2);
  });

  it('a request that never reached Jira is never matched to another task’s issue', async () => {
    const w = setup();
    await submit(w);
    await submit(w, round({ taskId: 'T2', assets: [{ marker: 1, assetId: 'b1' }] }));
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) }); // T1 -> APP-42
    w.atlassian.createMode = 'timeout-before';
    await w.actions.createIssue(ME, { ...T2, draft: await draftFor(w, T2) });
    w.atlassian.createMode = 'ok';

    expect(opOf(await check(w, T2))).toMatchObject({ status: 'uncertain', externalKey: null, retryAllowed: false });
    expect(attached(w, 'APP-42')).toEqual(['pointflow-marker-1.png']);
    expect(issue(w, 'APP-42').fields.issuelinks).toHaveLength(1);
  });

  it('an ambiguous search is never attached, linked or used to create again', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    w.atlassian.createMode = 'timeout-after';
    await w.actions.createIssue(ME, { ...at, draft: d });
    w.atlassian.createMode = 'ok';
    // Something else now carries the same operation id, so the search returns two issues.
    w.atlassian.issues.push({ ...structuredClone(issue(w, 'APP-42')), id: '10099', key: 'APP-99' });

    let v = await check(w, at);
    expect(opOf(v)).toMatchObject({ status: 'uncertain', retryAllowed: false, externalKey: null });
    expect(opOf(v)?.error).toMatch(/APP-42.*APP-99/);
    w.clock.advance(5 * 60_000);
    v = await check(w, at);
    expect(opOf(v)).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    expect(v.rounds[0].operations.map((o) => o.id)).toEqual(['jira-create']);
    expect([attached(w, 'APP-42'), attached(w, 'APP-99')]).toEqual([[], []]);
    expect(posts(w)).toHaveLength(1);
    expect(posts(w, '/rest/api/3/issueLink')).toHaveLength(0);
  });

  it('delayed indexing: waits under 90 s, allows a retry after it, and uses a late-indexed issue instead of writing again', async () => {
    const w = setup();
    await submit(w);
    const hidden = lagIndex(w);
    const d = await draft(w);
    w.atlassian.createMode = 'timeout-after';
    await w.actions.createIssue(ME, { ...at, draft: d });
    w.atlassian.createMode = 'ok';
    hidden.add('APP-42');

    w.clock.advance(30_000);
    expect(opOf(await check(w, at))).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    w.clock.advance(90_000);
    expect(opOf(await check(w, at))).toMatchObject({ status: 'uncertain', retryAllowed: true });

    hidden.delete('APP-42'); // the index catches up just before the user tries again
    const v = await w.actions.createIssue(ME, { ...at, draft: d });
    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42', verified: true });
    expect(opOf(v, 'jira-attach-1')?.status).toBe('succeeded');
    expect(posts(w)).toHaveLength(1);
    expect(w.atlassian.issues).toHaveLength(2);
  });

  it('double confirmation with different drafts sends one create and keeps the first confirmation’s snapshot', async () => {
    const w = setup();
    await submit(w, twoMarkers());
    let reached!: () => void;
    let release!: () => void;
    const atJira = new Promise<void>((r) => (reached = r));
    const held = new Promise<void>((r) => (release = r));
    around(w, async (p, req, next) => {
      if (p.value === CREATE && req?.method === 'POST') {
        reached();
        await held;
      }
      return next(p, req);
    });
    const base = await draft(w);
    const first = w.actions.createIssue(ME, { ...at, draft: { ...base, summary: 'First confirmation', attachMarkers: [1, 2] } });
    await atJira;
    await expect(w.actions.createIssue(ME, { ...at, draft: { ...base, summary: 'Second confirmation', attachMarkers: [2] } })).rejects.toThrow(/in progress/);
    release();
    const v = await first;

    expect(posts(w)).toHaveLength(1);
    expect(issue(w, 'APP-42').fields.summary).toBe('First confirmation');
    expect(v.rounds[0].state.jiraDraft).toMatchObject({ summary: 'First confirmation', attachMarkers: [1, 2] });
    expect(attached(w, 'APP-42')).toEqual(['pointflow-marker-1.png', 'pointflow-marker-2.png']);
  });

  it('a blocked retry with an edited attachment selection keeps the approved snapshot', async () => {
    const w = setup();
    await submit(w, twoMarkers());
    const approved = await draft(w); // attaches markers 1 and 2
    w.atlassian.createMode = 'timeout-after';
    await w.actions.createIssue(ME, { ...at, draft: approved });
    w.atlassian.createMode = 'ok';
    await expect(w.actions.createIssue(ME, { ...at, draft: { ...approved, summary: 'Edited after the timeout', attachMarkers: [2] } })).rejects.toThrow(/Check Jira/);
    expect((await w.actions.getTask(ME, { taskId: 'T1' })).rounds[0].state.jiraDraft).toEqual(approved);

    const v = await check(w, at);
    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42' });
    expect(attached(w, 'APP-42')).toEqual(['pointflow-marker-1.png', 'pointflow-marker-2.png']);
  });

  it('a clearly rejected create can be retried with an edited attachment selection', async () => {
    const w = setup();
    await submit(w, twoMarkers());
    const first = await draft(w);
    w.atlassian.createMode = 'reject';
    expect(opOf(await w.actions.createIssue(ME, { ...at, draft: first }))).toMatchObject({ status: 'failed', retryAllowed: true });
    w.atlassian.createMode = 'ok';
    const edited = { ...first, attachMarkers: [2] };
    const v = await w.actions.createIssue(ME, { ...at, draft: edited });

    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42', attempts: 2 });
    expect(v.rounds[0].state.jiraDraft).toEqual(edited);
    expect(attached(w, 'APP-42')).toEqual(['pointflow-marker-2.png']);
    expect(w.atlassian.issues).toHaveLength(2);
  });

  it('an accepted create whose answer is lost is unknown, not failed', async () => {
    const w = setup();
    await submit(w);
    loseCreateAnswer(w);
    const d = await draft(w);
    expect(opOf(await w.actions.createIssue(ME, { ...at, draft: d }))).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    expect(opOf(await check(w, at))).toMatchObject({ status: 'succeeded', externalKey: 'APP-42', verified: true });
    expect(posts(w)).toHaveLength(1);
  });
});

describe('C · records from before server request ids are reconciled, never trusted blindly', () => {
  it('a legacy uncertain record never takes another task’s issue, and refuses an ambiguous match', async () => {
    const w = setup();
    await submit(w);
    await submit(w, round({ taskId: 'T2', assets: [{ marker: 1, assetId: 'b1' }] }));
    const d1 = await draft(w);
    const d2 = await draftFor(w, T2);
    await legacyIssue(w, at, d1, 'APP-50'); // T1's issue, tagged with the bare round id R1
    await legacyUncertain(w, T2, d2); // T2's answer was lost and its request never reached Jira

    expect(opOf(await check(w, T2))).toMatchObject({ status: 'uncertain', retryAllowed: false, externalKey: null });
    w.clock.advance(5 * 60_000);
    expect(opOf(await check(w, T2))).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...T2, draft: d2 })).rejects.toThrow(/Check Jira/);

    await legacyIssue(w, T2, d2, 'APP-51'); // now both tasks' issues answer to R1
    expect(opOf(await check(w, T2))).toMatchObject({ status: 'uncertain', retryAllowed: false, externalKey: null });
    expect([attached(w, 'APP-50'), attached(w, 'APP-51')]).toEqual([[], []]);
    expect(posts(w)).toHaveLength(0);
    expect(posts(w, '/rest/api/3/issueLink')).toHaveLength(0);
  });

  it('a legacy uncertain record is matched to its own issue after a consistent read-back', async () => {
    const w = setup();
    await submit(w, round({ taskId: 'T2', assets: [{ marker: 1, assetId: 'b1' }] }));
    const d2 = await draftFor(w, T2);
    await legacyIssue(w, T2, d2, 'APP-51');
    await legacyUncertain(w, T2, d2);

    const v = await check(w, T2);
    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-51', verified: true });
    expect(attached(w, 'APP-51')).toEqual(['pointflow-marker-1.png']);
  });
});

describe('the approved snapshot outlives later edits', () => {
  it('a confirmed issue keeps its approved draft, and its extras still follow it after the editable draft is cleared', async () => {
    const w = setup();
    await submit(w);
    const approved = await draft(w);
    w.atlassian.linkStatus = 400;
    await w.actions.createIssue(ME, { ...at, draft: approved });
    const again = await w.actions.createIssue(ME, { ...at, draft: { ...approved, summary: 'Changed later', linkToSource: false } });
    expect(again.rounds[0].state.jiraDraft).toEqual(approved);
    expect(posts(w)).toHaveLength(1);

    // A rerun may clear the editable draft. The issue that already exists still gets what was approved.
    await patchState(w, at, (s) => ({ ...s, jiraDraft: null }));
    w.atlassian.linkStatus = 201;
    expect(opOf(await w.actions.retryExtras(ME, at), 'jira-link')).toMatchObject({ status: 'succeeded', externalKey: 'SUP-7' });
  });
});

describe('review regressions (W1, W2, W3, U1)', () => {
  it('W1: two concurrent creates across R1 and R2 let only one round win creation', async () => {
    const w = setup();
    await submit(w);
    await submit(w, later({ markers: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'Clarify', markers: [1] }] }));
    const d1 = { ...(await draft(w)), attachMarkers: [], linkToSource: false };
    const d2 = { ...(await draftFor(w, R2)), attachMarkers: [], linkToSource: false };
    const results = await Promise.allSettled([
      w.actions.createIssue(ME, { ...at, draft: d1 }),
      w.actions.createIssue(ME, { ...R2, draft: d2 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(posts(w)).toHaveLength(1);
    expect(w.atlassian.issues).toHaveLength(2);
  });

  it('W2: a KV failure while saving a succeeded create stays uncertain and recovers instead of creating a duplicate', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    const realSet = w.kv.set;
    let failedOnce = false;
    w.kv.set = async (key, value) => {
      if (!failedOnce && key === `op:${ME}:T1:R1:jira-create` && (value as Operation).status === 'succeeded') {
        failedOnce = true;
        throw new Error('KV write failed');
      }
      return realSet(key, value);
    };
    const v = await w.actions.createIssue(ME, { ...at, draft: d });
    expect(opOf(v)).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    expect(posts(w)).toHaveLength(1);
    const recovered = await check(w, at);
    expect(opOf(recovered)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42', verified: true });
    expect(posts(w)).toHaveLength(1);
  });

  it('W3: incomplete JQL or empty readback fields never allow retry or mark verified', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    w.atlassian.createMode = 'timeout-after';
    await w.actions.createIssue(ME, { ...at, draft: d });
    w.atlassian.createMode = 'ok';
    w.clock.advance(92_000);

    around(w, async (p, req, next) => {
      if (p.value === '/rest/api/3/search/jql') {
        return { status: 200, contentType: 'application/json', json: async () => ({}) as any, base64: async () => '' };
      }
      return next(p, req);
    });
    expect(opOf(await check(w, at))).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    expect(posts(w)).toHaveLength(1);

    // Restore JQL, but return empty fields on issue readback.
    const w2 = setup();
    await submit(w2);
    const d2 = await draft(w2);
    w2.atlassian.createMode = 'timeout-after';
    await w2.actions.createIssue(ME, { ...at, draft: d2 });
    w2.atlassian.createMode = 'ok';
    around(w2, async (p, req, next) => {
      if (p.value.startsWith('/rest/api/3/issue/APP-42?')) {
        return { status: 200, contentType: 'application/json', json: async () => ({ fields: {} }) as any, base64: async () => '' };
      }
      return next(p, req);
    });
    expect(opOf(await check(w2, at))).toMatchObject({ status: 'uncertain', retryAllowed: false, verified: false });
    expect(attached(w2, 'APP-42')).toEqual([]);
    expect(posts(w2, '/rest/api/3/issueLink')).toHaveLength(0);
  });

  it('U1: retryExtras refuses to post attachments or links for a round that excluded Jira', async () => {
    const w = setup();
    await submit(w, round({ outputs: [] }));
    const d = await draft(w);
    await patchState(w, at, (s) => ({ ...s, jiraDraft: d }));
    await w.kv.set(`op:${ME}:T1:R1:jira-create`, {
      id: 'jira-create', type: 'jira.create', status: 'succeeded', label: 'Create issue in APP', attempts: 1,
      startedAt: w.clock.now().toISOString(), finishedAt: w.clock.now().toISOString(),
      externalKey: 'APP-42', externalUrl: '/browse/APP-42', error: null, retryAllowed: false, verified: true,
    });
    await expect(w.actions.retryExtras(ME, at)).rejects.toMatchObject({ name: 'UserError', message: expect.stringMatching(/Jira was not selected/) });
    expect(posts(w, '/rest/api/3/issueLink')).toHaveLength(0);
  });

  it('W1-R2: a rejected same-round confirmation cannot release another in-flight request’s task claim', async () => {
    const w = setup();
    await submit(w);
    await submit(w, later({ markers: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'Fix', markers: [1] }] }));
    let hitPerm!: () => void;
    let resumePerm!: () => void;
    const permPaused = new Promise<void>((r) => (hitPerm = r));
    const permGate = new Promise<void>((r) => (resumePerm = r));
    around(w, async (p, req, next) => {
      if (p.value.startsWith('/rest/api/3/mypermissions?projectKey=APP')) {
        hitPerm();
        await permGate;
      }
      if (p.value.startsWith('/rest/api/3/mypermissions?projectKey=DENY')) {
        return { status: 200, contentType: 'application/json', json: async () => ({ permissions: { CREATE_ISSUES: { havePermission: false } } }) as any, base64: async () => '' };
      }
      return next(p, req);
    });
    const d1 = { ...(await draft(w)), attachMarkers: [], linkToSource: false };
    const r1First = w.actions.createIssue(ME, { ...at, draft: d1 });
    await permPaused;
    await expect(w.actions.createIssue(ME, { ...at, draft: { ...d1, projectKey: 'DENY' } })).rejects.toMatchObject({ code: 'conflict' });
    await expect(w.actions.createIssue(ME, { ...R2, draft: { ...(await draftFor(w, R2)), attachMarkers: [], linkToSource: false } })).rejects.toMatchObject({ code: 'conflict' });
    resumePerm();
    const v = await r1First;
    expect(opOf(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42' });
    expect(posts(w)).toHaveLength(1);
  });

  it('W2-R2: a known accepted create whose KV save failed stays recovered even if JQL returns empty after 92 s', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    const realSet = w.kv.set;
    let failedOnce = false;
    w.kv.set = async (key, value) => {
      if (!failedOnce && key === `op:${ME}:T1:R1:jira-create` && (value as Operation).status === 'succeeded') {
        failedOnce = true;
        throw new Error('KV write failed');
      }
      return realSet(key, value);
    };
    const afterCreate = await w.actions.createIssue(ME, { ...at, draft: d });
    expect(opOf(afterCreate)).toMatchObject({ status: 'uncertain', externalKey: 'APP-42', retryAllowed: false });
    w.clock.advance(92_000);
    around(w, async (p, req, next) => {
      if (p.value === '/rest/api/3/search/jql') {
        return { status: 200, contentType: 'application/json', json: async () => ({ issues: [] }) as any, base64: async () => '' };
      }
      return next(p, req);
    });
    const checked = await check(w, at);
    expect(opOf(checked)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42', verified: true });
    expect(posts(w)).toHaveLength(1);
  });
});
