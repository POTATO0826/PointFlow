import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app';
import { ANALYSIS_SYSTEM, analysisText } from '../src/agent/prompts';
import type { AgentProvider, AnalysisInput } from '../src/agent/provider';
import { FakeAtlassian, memoryKv, testClock } from '../src/preview/fakeAtlassian';
import { AnalysisSchema, type Analysis, type SubmitRound } from '../src/shared/schema';
import { validateAnalysis } from '../src/shared/validate';
import type { Job } from '../src/services/ports';
import { ME, PNG, type World, analysis, at, draft, round, setup, submit } from './helpers';

const front = (md: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(md)![1]);
const section = (md: string, title: string) => md.split(`# ${title}\n`)[1]?.split('\n# ')[0] ?? '';
const observe = ({ round: r }: AnalysisInput) => [...r.markers.map((m) => m.number), ...r.referencedMarkers].map((marker) => ({ marker, observation: `Region ${marker}` }));
/** Answers model calls in order, then keeps repeating the last answer. */
const script = (...runs: ((i: AnalysisInput) => Partial<Analysis>)[]) => {
  let n = 0;
  return (i: AnalysisInput) => analysis({ observations: observe(i), ...runs[Math.min(n++, runs.length - 1)](i) });
};
/** Records written before this change carry none of its optional fields. */
function legacy(w: World) {
  for (const [key, value] of w.kv.data) {
    if (!key.startsWith('state:')) continue;
    const s = structuredClone(value) as any;
    s.answers = s.answers.map(({ question: _, ...a }: any) => a);
    s.decisions = s.decisions.map(({ description: _d, instructionIds: _i, ...d }: any) => d);
    for (const q of s.analysis.result?.questions ?? []) delete q.kind;
    w.kv.data.set(key, s);
  }
}

const marker = (number: number) => ({ number, imageId: 'img1', region: { x: 0.1 * number, y: 0.1, w: 0.05, h: 0.05 } });
const first = round({
  markers: [marker(1), marker(2)],
  assets: [{ marker: 1, assetId: 'a1' }, { marker: 2, assetId: 'a2' }],
  instructions: [{ id: 'i1', text: 'R1 ALPHA: Export does nothing in Safari.', markers: [1] }, { id: 'i2', text: 'R1 BRAVO: the logo is blurry.', markers: [2] }],
});
const later = (over: Partial<SubmitRound>) => round({ roundId: 'R2', relation: 'follow_up', linkedRoundId: 'R1', markers: [], assets: [], referencedMarkers: [], instructions: [], ...over });
const findings = () => script(() => ({ taskSummary: 'R1 FINDING about Safari' }), () => ({ taskSummary: 'Later finding' }));

describe('earlier rounds reach the model only when referenced', () => {
  it('sends an unreferenced follow-up no earlier instructions or findings', async () => {
    const w = setup({ analysis: findings() });
    await submit(w, first);
    await submit(w, later({ markers: [marker(3)], assets: [{ marker: 3, assetId: 'a3' }], instructions: [{ id: 'i1', text: 'The totals row is cut off.', markers: [3] }] }));
    const input = w.seen[1];
    expect(input.history).toEqual([]);
    const sent = JSON.stringify(input.history) + analysisText(input);
    for (const leak of ['R1 ALPHA', 'R1 BRAVO', 'R1 FINDING']) expect(sent).not.toContain(leak);
    expect(input.crops.map((c) => c.marker)).toEqual([3]);
  });

  it('sends only the earlier instructions on a referenced marker', async () => {
    const w = setup({ analysis: findings() });
    await submit(w, first);
    await submit(w, later({ referencedMarkers: [1], instructions: [{ id: 'i1', text: 'This now also fails for CSV.', markers: [1] }] }));
    const input = w.seen[1];
    expect(input.history.map((h) => h.round.number)).toEqual([1]);
    const sent = JSON.stringify(input.history) + analysisText(input);
    expect(sent).toContain('R1 ALPHA');
    for (const leak of ['R1 BRAVO', 'R1 FINDING']) expect(sent).not.toContain(leak);
    expect(input.crops.map((c) => c.marker)).toEqual([1]);
  });

  it('sends a correction the round it corrects, and nothing unrelated', async () => {
    const w = setup({ analysis: findings() });
    await submit(w, first);
    await submit(w, later({ markers: [marker(3)], assets: [{ marker: 3, assetId: 'a3' }], instructions: [{ id: 'i1', text: 'R2 CHARLIE: the totals row is cut off.', markers: [3] }] }));
    await submit(w, later({ roundId: 'R3', relation: 'correction', linkedRoundId: 'R1', referencedMarkers: [1], instructions: [{ id: 'i1', text: 'It fails in Chrome too.', markers: [1] }] }));
    const input = w.seen[2];
    expect(input.history.map((h) => h.round.number)).toEqual([1]);
    const sent = JSON.stringify(input.history) + analysisText(input);
    for (const kept of ['R1 ALPHA', 'R1 BRAVO', 'R1 FINDING']) expect(sent).toContain(kept);
    expect(sent).not.toContain('R2 CHARLIE');
  });

  it('restores one marker of a legacy task without replaying the rest, and says nothing in Jira is undone', async () => {
    const w = setup({ analysis: findings() });
    await submit(w, first);
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    await submit(w, later({ relation: 'correction', referencedMarkers: [2], instructions: [{ id: 'i1', text: 'R2 DELTA: make the logo larger instead.', markers: [2] }] }));
    legacy(w);
    await submit(w, later({ roundId: 'R3', relation: 'restoration', linkedRoundId: 'R1', referencedMarkers: [2], instructions: [{ id: 'i1', text: 'Go back to what round 1 asked for this marker.', markers: [2] }] }));
    const input = w.seen[2];
    const sent = JSON.stringify(input.history) + analysisText(input);
    expect(sent).toContain('R1 BRAVO');
    for (const leak of ['R1 ALPHA', 'R1 FINDING', 'R2 DELTA']) expect(sent).not.toContain(leak);
    expect(input.crops.map((c) => c.marker)).toEqual([2]);
    for (const mode of ['quick', 'full'] as const) {
      const md = (await w.actions.exportTask(ME, { taskId: 'T1', mode })).files['handoff.md'];
      expect(md).toContain('Round 3 restores marker 2 from round 1.');
      expect(md).toMatch(/does not undo anything already done in Jira or Confluence[^\n]*APP-42/);
    }
  });
});

describe('decisions, open conflicts and skipped facts survive reruns', () => {
  const three = round({
    instructions: [
      { id: 'i1', text: 'Make the Export button smaller and keep it red.', markers: [1] },
      { id: 'i2', text: 'Make the Export button larger.', markers: [1] },
      { id: 'i3', text: 'Make the Export button blue.', markers: [1] },
    ],
  });
  const size = { id: 'c1', description: 'One instruction asks for a smaller Export button, another for a larger one.', instructionIds: ['i1', 'i2'], options: ['Smaller', 'Larger'] };
  const colour = { id: 'c2', description: 'One instruction keeps the button red, another makes it blue.', instructionIds: ['i1', 'i3'], options: ['Red', 'Blue'] };
  const bold = { id: 'c1', description: 'Two instructions disagree about bold text.', instructionIds: ['i2', 'i3'], options: ['Bold', 'Regular'] };
  const version = { id: 'q1', kind: 'fact' as const, question: 'Which Safari version?', why: 'Narrows it down.', markers: [1], options: [], recommended: null };
  const pdf = { id: 'q2', kind: 'fact' as const, question: 'Does PDF export fail too?', why: 'Decides the scope.', markers: [1], options: ['Yes', 'No'], recommended: null };
  const macos = { id: 'q1', kind: 'fact' as const, question: 'Which macOS version?', why: 'Narrows it down.', markers: [1], options: [], recommended: null };
  const partly = { ...at, answers: [{ questionId: 'q1', status: 'answered', text: '18.2' }, { questionId: 'q2', status: 'skipped', text: '' }], decisions: [{ conflictId: 'c1', decision: 'Smaller' }] };
  const stateOf = async (w: World) => (await w.actions.getTask(ME, at)).rounds[0].state;

  it('keeps an undecided conflict open when a rerun leaves it out, and the decided one with its wording in both exports', async () => {
    const w = setup({ analysis: script(() => ({ questions: [version, pdf], conflicts: [size, colour] }), () => ({ questions: [], conflicts: [], unknowns: [] })) });
    await submit(w, three);
    await w.actions.respond(ME, partly);
    await w.drain();
    const state = await stateOf(w);
    expect(w.seen).toHaveLength(2);
    expect(state.decisions).toEqual([{ conflictId: 'c1', decision: 'Smaller', description: size.description, instructionIds: ['i1', 'i2'] }]);
    expect(state.analysis.result!.conflicts).toEqual([colour]);
    expect(state.answers).toEqual([
      { questionId: 'q1', status: 'answered', text: '18.2', question: 'Which Safari version?' },
      { questionId: 'q2', status: 'skipped', text: '', question: 'Does PDF export fail too?' },
    ]);
    expect((await w.actions.jiraDraft(ME, at)).missing).toContain('Does PDF export fail too?');
    for (const mode of ['quick', 'full'] as const) {
      const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode });
      const conflicts = section(files['findings/round-1.md'], 'Conflicting instructions');
      expect(conflicts).toMatch(new RegExp(`${size.description}[^\\n]*i1, i2[^\\n]*Smaller`));
      expect(conflicts).toMatch(new RegExp(`UNDECIDED: ${colour.description}`));
      const asked = section(files['findings/round-1.md'], 'Clarifications');
      expect(asked).toMatch(/Which Safari version\?[^\n]*18\.2/);
      expect(asked).toMatch(/Does PDF export fail too\?[^\n]*skipped/);
      const handoff = files['handoff.md'];
      expect(section(handoff, 'Completed')).toMatch(new RegExp(`${size.description}[^\\n]*Smaller`));
      expect(section(handoff, 'Needs a person')).toContain(colour.description);
      expect(section(handoff, 'Pending')).toMatch(/Does PDF export fail too\?[^\n]*skipped/);
    }
  });

  it('never lets an old id answer a new question or decide a new conflict', async () => {
    const w = setup({ analysis: script(() => ({ questions: [version, pdf], conflicts: [size, colour] }), () => ({ questions: [macos], conflicts: [bold], unknowns: [] })) });
    await submit(w, three);
    await w.actions.respond(ME, partly);
    await w.drain();
    const state = await stateOf(w);
    const open = state.analysis.result!.conflicts.filter((c) => !state.decisions.some((d) => d.conflictId === c.id));
    expect(open.map((c) => c.description)).toEqual([colour.description, bold.description]);
    expect(state.analysis.result!.questions.map((q) => q.question)).toEqual(['Which macOS version?']);
    expect(state.answers.some((a) => a.questionId === state.analysis.result!.questions[0].id)).toBe(false);
    const { missing } = await w.actions.jiraDraft(ME, at);
    expect(missing).toContain('Which macOS version?');
    expect(missing).toContain('Does PDF export fail too?');
  });

  it('accepts the saved decisions that the page sends again', async () => {
    const w = setup({ analysis: script(() => ({ questions: [version, pdf], conflicts: [size, colour] }), () => ({ questions: [macos], conflicts: [], unknowns: [] })) });
    await submit(w, three);
    await w.actions.respond(ME, partly);
    await w.drain();
    const shown = (await stateOf(w)).analysis.result!;
    const colourId = shown.conflicts.find((c) => c.description === colour.description)!.id;
    // The page sends every decision it holds, including c1, which is no longer among the open conflicts.
    await w.actions.respond(ME, { ...at, answers: [{ questionId: shown.questions[0].id, status: 'unknown', text: '' }], decisions: [{ conflictId: 'c1', decision: 'Smaller' }, { conflictId: colourId, decision: 'Red' }] });
    await w.drain();
    const state = await stateOf(w);
    expect(state.decisions.map((d) => [d.description, d.decision])).toEqual([[size.description, 'Smaller'], [colour.description, 'Red']]);
    expect(w.seen).toHaveLength(3);
    expect(w.seen[2].decisions.map((d) => [d.conflict, d.decision])).toEqual([[size.description, 'Smaller'], [colour.description, 'Red']]);
    // Saving the same choices again is no new information, so the model is not called.
    await w.actions.respond(ME, { ...at, answers: [], decisions: [{ conflictId: 'c1', decision: 'Smaller' }, { conflictId: colourId, decision: 'Red' }] });
    await w.drain();
    expect(w.seen).toHaveLength(3);
  });

  it('rejects a blank decision', async () => {
    const w = setup({ analysis: script(() => ({ conflicts: [size] })) });
    await submit(w, three);
    await expect(w.actions.respond(ME, { ...at, answers: [], decisions: [{ conflictId: 'c1', decision: '   ' }] })).rejects.toThrow(/decision/i);
    expect((await stateOf(w)).decisions).toEqual([]);
  });

  it('keeps decisions, skipped facts and the open conflict through a failed run and a retry', async () => {
    let n = 0;
    const w = setup({
      analysis: (i) => {
        n += 1;
        if (n === 1) return analysis({ observations: observe(i), questions: [version], conflicts: [size, colour] });
        if (n === 2) throw new Error('model timed out');
        return analysis({ observations: observe(i), questions: [], conflicts: [], unknowns: [] });
      },
    });
    await submit(w, three);
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'skipped', text: '' }], decisions: [{ conflictId: 'c1', decision: 'Smaller' }] });
    await w.drain();
    expect((await stateOf(w)).analysis.status).toBe('failed');
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    const state = await stateOf(w);
    expect(state.analysis.status).toBe('done');
    expect(state.decisions.map((d) => [d.description, d.decision])).toEqual([[size.description, 'Smaller']]);
    expect(state.analysis.result!.conflicts).toEqual([colour]);
    expect(w.seen[2].answers).toEqual([expect.objectContaining({ question: 'Which Safari version?', status: 'skipped' })]);
    expect((await w.actions.jiraDraft(ME, at)).missing).toContain('Which Safari version?');
  });

  it('does not let a run that a retry replaced overwrite the newer one', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const w = setup({
      analysis: async (i) => {
        if (n++ > 0) return analysis({ observations: observe(i), taskSummary: 'New run' });
        await gate;
        return analysis({ observations: observe(i), taskSummary: 'Old run' });
      },
    });
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await w.actions.submitRound(ME, { round: round() });
    const slow = w.work(w.queue.shift()!);
    while (!w.seen.length) await new Promise((r) => setTimeout(r, 0));
    w.clock.advance(7 * 60_000);
    await w.actions.retryAnalysis(ME, at);
    release();
    await slow;
    await w.drain();
    const { analysis: a } = await stateOf(w);
    expect([a.status, a.result?.taskSummary]).toEqual(['done', 'New run']);
    expect(w.seen).toHaveLength(2);
  });

  it('exports a decision stored before this change', async () => {
    const w = setup({ analysis: script(() => ({ conflicts: [size] }), () => ({ conflicts: [] })) });
    await submit(w, three);
    await w.actions.respond(ME, { ...at, answers: [], decisions: [{ conflictId: 'c1', decision: 'Smaller' }] });
    await w.drain();
    legacy(w);
    const md = (await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' })).files['findings/round-1.md'];
    expect(section(md, 'Conflicting instructions')).toMatch(/conflict c1[^\n]*not recorded[^\n]*Smaller/);
  });
});

describe('Jira draft after new findings', () => {
  const version = { id: 'q1', kind: 'fact' as const, question: 'Which Safari version?', why: 'Narrows it down.', markers: [1], options: [], recommended: null };
  const asked = () => script(() => ({ questions: [version] }), () => ({ taskSummary: 'Export fails in Safari 18.2' }));

  it('drops a draft that was never sent once answers change the findings', async () => {
    const w = setup({ analysis: asked() });
    await submit(w);
    w.atlassian.createMode = 'reject';
    await w.actions.createIssue(ME, { ...at, draft: await draft(w, { summary: 'Old summary' }) });
    expect((await w.actions.getTask(ME, at)).rounds[0].state.jiraDraft?.summary).toBe('Old summary');
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'answered', text: '18.2' }], decisions: [] });
    await w.drain();
    expect((await w.actions.getTask(ME, at)).rounds[0].state.jiraDraft).toBeNull();
    expect((await w.actions.jiraDraft(ME, at)).summary).toBe('Export fails in Safari 18.2');
  });

  it('keeps the approved content of an issue that was created', async () => {
    const w = setup({ analysis: asked() });
    await submit(w);
    await w.actions.createIssue(ME, { ...at, draft: await draft(w, { summary: 'Old summary' }) });
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'answered', text: '18.2' }], decisions: [] });
    await w.drain();
    expect((await w.actions.getTask(ME, at)).rounds[0].state.jiraDraft?.summary).toBe('Old summary');
  });
});

describe('the model that answered', () => {
  /** Like the OpenAI provider: starts with the preferred model and moves on when the account cannot use it. */
  const fallingBack = (): AgentProvider => {
    let model = 'pi/gpt-5.6-sol';
    return {
      get name() { return model; },
      simulated: false,
      analyse: async (i) => ((model = 'pi/gpt-5'), analysis({ observations: observe(i) })),
      reviewDocs: async () => ((model = 'pi/gpt-5'), { suggestions: [], note: 'Nothing to change.' }),
    };
  };
  function world(provider: () => AgentProvider): World {
    const kv = memoryKv();
    const clock = testClock();
    const atlassian = new FakeAtlassian();
    const queue: Job[] = [];
    const app = createApp({ kv, client: atlassian, clock, provider, push: async (j) => void queue.push(j), dailyLimit: 100 });
    return { ...app, kv, clock, atlassian, queue, seen: [], drain: async () => { while (queue.length) await app.work(queue.shift()!); } };
  }

  it.each([
    ['built on every call', () => fallingBack],
    ['built once', () => { const one = fallingBack(); return () => one; }],
  ])('is recorded after a fallback, with a provider %s', async (_, make) => {
    const w = world(make());
    await submit(w);
    await w.actions.searchDocs(ME, { ...at, terms: ['Export'] });
    await w.drain();
    const { state } = (await w.actions.getTask(ME, at)).rounds[0];
    expect([state.analysis.provider, state.docs?.provider]).toEqual(['pi/gpt-5', 'pi/gpt-5']);
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(front(files['findings/round-1.md']).generated.by).toBe('pi/gpt-5');
  });
});

describe('recommendations', () => {
  const r = round();
  const ask = (over: object) =>
    analysis({ questions: [{ id: 'q1', question: 'Which browser was it?', why: 'Decides the scope.', markers: [1], options: ['Safari', 'Chrome'], recommended: 'Safari', ...over }] as Analysis['questions'] });

  it.each([['a factual question', { kind: 'fact' }], ['a question without a kind', {}]])('rejects a recommendation on %s', (_, over) =>
    expect(() => validateAnalysis(ask(over), r)).toThrow(/preference/));
  it('accepts a recommended option for a preference', () =>
    expect(validateAnalysis(ask({ kind: 'preference', question: 'Which wording should the guide use?' }), r).questions[0]).toMatchObject({ kind: 'preference', recommended: 'Safari' }));
  it('still rejects a preference recommendation outside the options', () => expect(() => validateAnalysis(ask({ kind: 'preference', recommended: 'Edge' }), r)).toThrow(/one of options/));
  it('accepts a neutral factual question', () => expect(validateAnalysis(ask({ kind: 'fact', recommended: null }), r).questions[0].recommended).toBeNull());
  it('asks the model to label every question', () => {
    const item = (z.toJSONSchema(AnalysisSchema) as any).properties.questions.items;
    expect(item.properties.kind.enum).toEqual(['fact', 'preference']);
    expect(ANALYSIS_SYSTEM).toContain('"preference"');
  });
});

describe('handoff continuity', () => {
  it('carries the existing issue and the unpublished guide edit into a quick export after a correction', async () => {
    const w = setup();
    await submit(w);
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    await w.actions.searchDocs(ME, { ...at, terms: ['Export'] });
    await w.drain();
    await w.actions.reviewSuggestion(ME, { ...at, suggestionId: 's1', review: 'accepted' });
    await submit(w, round({ roundId: 'R2', relation: 'correction', linkedRoundId: 'R1', markers: [], images: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'CSV fails, PDF works.', markers: [1] }] }));
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'quick' });
    expect(Object.keys(files).filter((f) => f.startsWith('rounds/'))).toEqual(['rounds/round-2.md']);
    const md = files['handoff.md'];
    expect(section(md, 'Completed')).toContain('Round 1 (not in this export): Create issue in APP (APP-42), confirmed by reading it back.');
    expect(section(md, 'Needs a person')).toContain('Round 1 (not in this export): change to "Export a report" was accepted in review but NOT published.');
    expect(section(md, 'Needs a person')).not.toContain('Round 2: a Jira issue was requested but has not been approved or created.');
    expect(section(md, 'Needs a person')).toMatch(/Round 2: a Jira issue was requested, but this task already has APP-42 from round 1/);
    expect(front(md)['x-pointflow-operations']).toEqual(
      expect.arrayContaining([{ id: 'R1-jira-create', target: 'APP-42', state: 'applied' }, { id: 'R1-s1', target: 'page-81', base_version: 12, state: 'proposed' }]),
    );
    expect(md).toMatch(/Do not create another Jira issue[^\n]*/);
    expect(md).toMatch(/already has APP-42 from round 1\. Do not create another Jira issue/);
  });

  it('does not call an issue created when Jira did not confirm it', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.readBack = false;
    await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    for (const mode of ['quick', 'full'] as const) {
      const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode });
      const f = front(files['jira/round-1.md']);
      expect(f.status).toBe('draft');
      expect(f.description).not.toMatch(/^Created as/);
      expect(f.description).toMatch(/did not confirm/);
      expect(files['jira/round-1.md']).toContain('| Create issue in APP | unknown | APP-42 |');
      expect(section(files['handoff.md'], 'Uncertain')).toContain('APP-42');
    }
  });

  it('leaves out a title the user did not include', async () => {
    const w = setup();
    await submit(w, round({ context: { ...round().context!, title: '', text: 'The customer wrote: Export fails in Safari.' } }));
    const prompt = analysisText(w.seen[0]);
    expect(prompt).toContain('<source_context>\njira SUP-7\nThe customer wrote');
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(section(files['rounds/round-1.md'], 'Source context')).toMatch(/^\nJira SUP-7 \(https:\/\/example\.atlassian\.net\/browse\/SUP-7\)\. Title not included by the user\./);
    expect(files['handoff.md']).toContain('Started from Jira SUP-7 (https://example.atlassian.net/browse/SUP-7).');
    expect(files['handoff.md']).not.toContain('""');
  });
});

describe('review regressions (H1–H5)', () => {
  it('H1: preserves distinct conflicts that share identical wording on different instructions', async () => {
    const four = round({
      instructions: [
        { id: 'i1', text: 'Grow left', markers: [1] },
        { id: 'i2', text: 'Shrink left', markers: [1] },
        { id: 'i3', text: 'Grow right', markers: [1] },
        { id: 'i4', text: 'Shrink right', markers: [1] },
      ],
    });
    const left = { id: 'c1', description: 'Conflicting size instructions', instructionIds: ['i1', 'i2'], options: ['Grow left', 'Shrink left'] };
    const right = { id: 'c2', description: 'Conflicting size instructions', instructionIds: ['i3', 'i4'], options: ['Grow right', 'Shrink right'] };
    const w = setup({ analysis: script(() => ({ conflicts: [left, right] }), () => ({ conflicts: [] })) });
    await submit(w, four);
    expect((await w.actions.getTask(ME, at)).rounds[0].state.analysis.result!.conflicts).toHaveLength(2);
    await w.actions.respond(ME, { ...at, answers: [], decisions: [{ conflictId: 'c1', decision: 'Grow left' }] });
    await w.drain();
    const remaining = (await w.actions.getTask(ME, at)).rounds[0].state.analysis.result!.conflicts;
    expect(remaining).toEqual([right]);
  });

  it('H2: ignores blank legacy decisions on retry and export so the conflict stays open', async () => {
    const pair = round({ instructions: [{ id: 'i1', text: 'Grow', markers: [1] }, { id: 'i2', text: 'Shrink', markers: [1] }] });
    const c1 = { id: 'c1', description: 'Size conflict', instructionIds: ['i1', 'i2'], options: ['Grow', 'Shrink'] };
    const w = setup({ analysis: script(() => ({ conflicts: [c1] }), () => ({ conflicts: [] })) });
    await submit(w, pair);
    const key = `state:${ME}:T1:R1`;
    const cur = await w.kv.get<any>(key);
    await w.kv.set(key, { ...cur, decisions: [{ conflictId: 'c1', decision: '   ' }] });
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    const state = (await w.actions.getTask(ME, at)).rounds[0].state;
    expect(state.analysis.result!.conflicts).toEqual([c1]);
    const full = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(section(full.files['findings/round-1.md'], 'Conflicting instructions')).toContain('UNDECIDED: Size conflict');
    expect(section(full.files['handoff.md'], 'Completed')).not.toContain('resolved conflict');
  });

  it('H3: allocates unique question ids when a rerun reuses an answered id alongside q2', async () => {
    const q1Old = { id: 'q1', kind: 'fact' as const, question: 'Browser?', why: 'Scope', markers: [1], options: ['Safari'], recommended: null };
    const q1New = { id: 'q1', kind: 'fact' as const, question: 'OS?', why: 'Scope', markers: [1], options: ['macOS'], recommended: null };
    const q2New = { id: 'q2', kind: 'fact' as const, question: 'Version?', why: 'Scope', markers: [1], options: ['18.2'], recommended: null };
    const w = setup({ analysis: script(() => ({ questions: [q1Old] }), () => ({ questions: [q1New, q2New] })) });
    await submit(w);
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'answered', text: 'Safari' }], decisions: [] });
    await w.drain();
    const qs = (await w.actions.getTask(ME, at)).rounds[0].state.analysis.result!.questions;
    expect(qs.map((q) => q.question)).toEqual(['OS?', 'Version?']);
    expect(new Set(qs.map((q) => q.id)).size).toBe(2);
    expect(qs.map((q) => q.id)).not.toContain('q1');
  });

  it('H4: marker reference includes only the round that owns the marker, not an intervening round', async () => {
    const w = setup({ analysis: findings() });
    await submit(w, first);
    await submit(w, later({ roundId: 'R2', relation: 'follow_up', linkedRoundId: 'R1', referencedMarkers: [1], instructions: [{ id: 'i1', text: 'R2 PRIVATE NOTE ON M1', markers: [1] }] }));
    await submit(w, later({ roundId: 'R3', relation: 'follow_up', linkedRoundId: 'R1', referencedMarkers: [1], instructions: [{ id: 'i1', text: 'R3 follow-up on M1', markers: [1] }] }));
    const input = w.seen[2];
    expect(input.history.map((h) => h.round.number)).toEqual([1]);
    const sent = JSON.stringify(input.history) + analysisText(input);
    expect(sent).toContain('R1 ALPHA');
    expect(sent).not.toContain('R2 PRIVATE NOTE ON M1');
  });

  it('H5: a superseded worker paused inside KV set cannot revert the newer result or title', async () => {
    let paused!: () => void;
    let release!: () => void;
    const hitSet = new Promise<void>((r) => (paused = r));
    const holdSet = new Promise<void>((r) => (release = r));
    let runs = 0;
    const w = setup({
      analysis: (i) => analysis({ observations: observe(i), taskSummary: runs++ === 0 ? 'Result 1' : 'Result 2' }),
    });
    const realSet = w.kv.set;
    let firstAttemptId = '';
    let held = false;
    w.kv.set = async (key, value) => {
      if (!held && key === `state:${ME}:T1:R1` && (value as any)?.analysis?.status === 'done' && (value as any)?.analysis?.attemptId === firstAttemptId) {
        held = true;
        paused();
        await holdSet;
      }
      return realSet(key, value);
    };
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    const submitted = await w.actions.submitRound(ME, { round: round() });
    firstAttemptId = submitted.rounds[0].state.analysis.attemptId;
    const worker1 = w.work(w.queue.shift()!);
    await hitSet;

    w.clock.advance(361_000);
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    const afterRun2 = await w.actions.getTask(ME, at);
    expect(afterRun2.task.title).toBe('Result 2');
    const secondAttemptId = afterRun2.rounds[0].state.analysis.attemptId;

    release();
    await worker1;

    const finalTask = await w.actions.getTask(ME, at);
    expect(finalTask.task.title).toBe('Result 2');
    expect(finalTask.rounds[0].state.analysis.attemptId).toBe(secondAttemptId);
    expect(finalTask.rounds[0].state.analysis.result?.taskSummary).toBe('Result 2');
  });

  it('H5-R2: a superseded attempt 1 paused inside KV set cannot erase a later conflict decision after attempt 3', async () => {
    let paused!: () => void;
    let release!: () => void;
    const hitSet = new Promise<void>((r) => (paused = r));
    const holdSet = new Promise<void>((r) => (release = r));
    const c1 = { id: 'c1', description: 'Size conflict', instructionIds: ['i1', 'i2'], options: ['Grow', 'Shrink'] };
    const pair = round({ instructions: [{ id: 'i1', text: 'Grow', markers: [1] }, { id: 'i2', text: 'Shrink', markers: [1] }] });
    let runs = 0;
    const w = setup({
      analysis: (i) => {
        const n = ++runs;
        if (n === 1) return analysis({ observations: observe(i), taskSummary: 'Result 1' });
        if (n === 2) return analysis({ observations: observe(i), taskSummary: 'Result 2', conflicts: [c1] });
        return analysis({ observations: observe(i), taskSummary: 'Result 3', conflicts: [] });
      },
    });
    const realSet = w.kv.set;
    let firstAttemptId = '';
    let held = false;
    w.kv.set = async (key, value) => {
      if (!held && key === `state:${ME}:T1:R1` && (value as any)?.analysis?.status === 'done' && (value as any)?.analysis?.attemptId === firstAttemptId) {
        held = true;
        paused();
        await holdSet;
      }
      return realSet(key, value);
    };
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    const submitted = await w.actions.submitRound(ME, { round: pair });
    firstAttemptId = submitted.rounds[0].state.analysis.attemptId;
    const worker1 = w.work(w.queue.shift()!);
    await hitSet;

    w.clock.advance(361_000);
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    await w.actions.respond(ME, { ...at, answers: [], decisions: [{ conflictId: 'c1', decision: 'Grow' }] });
    await w.drain();
    const afterRun3 = await w.actions.getTask(ME, at);
    expect(afterRun3.rounds[0].state.decisions).toHaveLength(1);
    const thirdAttemptId = afterRun3.rounds[0].state.analysis.attemptId;

    release();
    await worker1;

    const finalTask = await w.actions.getTask(ME, at);
    expect(finalTask.rounds[0].state.analysis.attemptId).toBe(thirdAttemptId);
    expect(finalTask.rounds[0].state.analysis.result?.taskSummary).toBe('Result 3');
    expect(finalTask.rounds[0].state.decisions).toEqual([expect.objectContaining({ conflictId: 'c1', decision: 'Grow' })]);
    const quick = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'quick' });
    expect(quick.files['handoff.md']).toContain('Grow');
  });

  it('QA-1: Quick export after a correction carries earlier decisions, answers, skipped facts, failed operations, undecided conflicts and accepted wording', async () => {
    const q1 = { id: 'q1', kind: 'fact' as const, question: 'Which browser failed?', why: 'Scope', markers: [1], options: ['Safari', 'Chrome'], recommended: null };
    const q2 = { id: 'q2', kind: 'fact' as const, question: 'Which OS version?', why: 'Scope', markers: [1], options: [], recommended: null };
    const c1 = { id: 'c1', description: 'Toolbar vs More menu', instructionIds: ['i1', 'i2'], options: ['Toolbar', 'More menu'] };
    const c2 = { id: 'c2', description: 'Button colour conflict', instructionIds: ['i1', 'i2'], options: ['Red', 'Blue'] };
    const r1 = round({ instructions: [{ id: 'i1', text: 'Move Export to toolbar.', markers: [1] }, { id: 'i2', text: 'Keep Export in More.', markers: [1] }] });
    const w = setup({ analysis: script(() => ({ questions: [q1, q2], conflicts: [c1, c2] }), () => ({ questions: [], conflicts: [c2] })) });
    await submit(w, r1);
    await w.actions.respond(ME, {
      ...at,
      answers: [{ questionId: 'q1', status: 'answered', text: 'Safari 18.2' }, { questionId: 'q2', status: 'skipped', text: '' }],
      decisions: [{ conflictId: 'c1', decision: 'Toolbar' }],
    });
    await w.drain();
    // Seed a failed link operation and an accepted doc suggestion on round 1.
    await w.kv.set(`op:${ME}:T1:R1:jira-link`, {
      id: 'jira-link', type: 'jira.link', status: 'failed', label: 'Link to SUP-7', attempts: 1,
      startedAt: w.clock.now().toISOString(), finishedAt: w.clock.now().toISOString(),
      externalKey: null, externalUrl: null, error: 'Linking is disabled.', retryAllowed: true, verified: false,
    });
    await w.actions.searchDocs(ME, { ...at, terms: ['Export'] });
    await w.drain();
    await w.actions.reviewSuggestion(ME, { ...at, suggestionId: 's1', review: 'accepted' });
    await submit(w, round({ roundId: 'R2', relation: 'correction', linkedRoundId: 'R1', markers: [], images: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'CSV fails, PDF works.', markers: [1] }] }));
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'quick' });
    const md = files['handoff.md'];
    expect(section(md, 'Completed')).toContain('Toolbar vs More menu');
    expect(section(md, 'Completed')).toContain('Toolbar');
    expect(section(md, 'Completed')).toContain('Which browser failed? Answer: Safari 18.2');
    expect(section(md, 'Pending')).toContain('Which OS version?');
    expect(section(md, 'Failed')).toContain('Link to SUP-7');
    expect(section(md, 'Needs a person')).toContain('Button colour conflict');
    expect(section(md, 'Needs a person')).toContain('Open More, then select Export.');
  });
});
