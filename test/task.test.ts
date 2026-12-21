import { describe, expect, it } from 'vitest';
import { ME, OTHER, PNG, analysis, at, round, setup, submit } from './helpers';

const second = (over = {}) => round({ roundId: 'R2', relation: 'follow_up', linkedRoundId: 'R1', markers: [{ number: 2, imageId: 'img1', region: { x: 0, y: 0, w: 0.5, h: 0.5 } }], assets: [{ marker: 2, assetId: 'a2' }], instructions: [{ id: 'i1', text: 'And this one', markers: [2] }], ...over });

describe('submission', () => {
  it('makes no model or Atlassian call until a round is submitted', async () => {
    const w = setup();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    expect([w.seen.length, w.queue.length, w.atlassian.calls.length]).toEqual([0, 0, 0]);
  });
  it('sends the model only approved crops and text, never the private note', async () => {
    const w = setup();
    const loaded = await w.actions.loadContext(ME, { product: 'jira', id: 'SUP-7' });
    expect(loaded.comments.map((c) => c.author)).toEqual(['Dana (customer)']);
    expect(loaded.hiddenComments).toBe(1);
    await submit(w);
    expect(w.seen[0].crops.map((c) => c.marker)).toEqual([1]);
    expect(JSON.stringify([w.seen, [...w.kv.data]])).not.toContain('PRIVATE NOTE');
  });
  it('treats a repeated submission as the same round and runs the model once', async () => {
    const w = setup();
    await submit(w);
    const again = await submit(w);
    expect(again.rounds).toHaveLength(1);
    expect(w.seen).toHaveLength(1);
  });
  it('ignores a redelivered queue event', async () => {
    const w = setup();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await w.actions.submitRound(ME, { round: round() });
    const job = w.queue[0];
    await w.drain();
    await w.work(job);
    expect(w.seen).toHaveLength(1);
  });
  it('refuses reused, unknown and cropless markers', async () => {
    const w = setup();
    await submit(w, round({ deletedNumbers: [3] }));
    await expect(submit(w, second({ markers: round().markers, assets: round().assets, instructions: round().instructions }))).rejects.toThrow(/permanent/);
    await expect(submit(w, second())).rejects.toThrow(/permanent/); // 2 is below the deleted 3
    await expect(submit(w, second({ markers: [], assets: [], referencedMarkers: [9], instructions: [{ id: 'i', text: 'x', markers: [9] }] }))).rejects.toThrow(/earlier round/);
    await expect(submit(setup(), round({ assets: [] }))).rejects.toThrow(/cropped image/);
  });
  it('accepts several screenshots and reuses the crop of an earlier marker', async () => {
    const w = setup();
    const images = [...round().images, { ...round().images[0], id: 'img2', name: 'error.png' }];
    await submit(w, round({ images, markers: [round().markers[0], { number: 2, imageId: 'img2', region: { x: 0, y: 0, w: 1, h: 1 } }], assets: [{ marker: 1, assetId: 'a1' }, { marker: 2, assetId: 'a2' }] }));
    await submit(w, second({ markers: [], images: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'Enlarge marker 1', markers: [1] }] }));
    expect(w.seen[1].crops.map((c) => c.marker)).toEqual([1]);
    expect(w.seen[1].history[0].round.number).toBe(1);
  });
  it('keeps the original when a correction or restoration follows', async () => {
    const w = setup();
    const before = (await submit(w)).rounds[0].round;
    await submit(w, second({ relation: 'correction' }));
    const v = await submit(w, second({ roundId: 'R3', relation: 'restoration', linkedRoundId: 'R1', markers: [], images: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: before.instructions[0].text, markers: [1] }] }));
    expect(v.rounds[0].round).toEqual(before);
    expect(v.task.rounds.map((r) => [r.number, r.relation, r.linkedRoundId])).toEqual([[1, 'initial', null], [2, 'correction', 'R1'], [3, 'restoration', 'R1']]);
  });
  it('keeps tasks private to their author', async () => {
    const w = setup();
    await submit(w);
    await expect(w.actions.getTask(OTHER, { taskId: 'T1' })).rejects.toThrow(/not found/);
    await expect(w.actions.loadCrop(OTHER, { assetId: 'a1' })).rejects.toThrow(/no longer stored/);
    expect(await w.actions.listTasks(OTHER)).toEqual([]);
  });
  it('rejects files that are not images', async () => {
    await expect(setup().actions.uploadCrop(ME, { assetId: 'a', base64: btoa('<svg onload=alert(1)>') })).rejects.toThrow(/PNG and JPEG/);
  });
  it('stops at the daily limit', async () => {
    const w = setup({ dailyLimit: 1 });
    await submit(w);
    await expect(submit(w, second())).rejects.toThrow(/used its 1 AI/);
  });
});

describe('clarification', () => {
  const asks = analysis({
    questions: [{ id: 'q1', question: 'Which Safari version?', why: 'Narrows it down', markers: [1], options: [], recommended: null }, { id: 'q2', question: 'Any error?', why: 'Severity', markers: [1], options: [], recommended: null }],
    conflicts: [{ id: 'c1', description: 'Smaller and larger', instructionIds: ['i1', 'i1'], options: ['Smaller', 'Larger'] }],
  });
  it('skipping leaves facts unknown, conflicts open, and does not call the model', async () => {
    const w = setup({ analysis: () => asks });
    await submit(w);
    const v = await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'skipped', text: '' }, { questionId: 'q2', status: 'unknown', text: '' }], decisions: [] });
    await w.drain();
    expect(w.seen).toHaveLength(1);
    expect(v.rounds[0].state.decisions).toEqual([]);
    expect((await w.actions.jiraDraft(ME, at)).missing).toContain('Which Safari version?');
    const md = (await w.actions.exportTask(ME, { taskId: 'T1', mode: 'quick' })).files['handoff.md'];
    expect(md).toContain('skipped by the user, which is not agreement');
    expect(md).toContain('conflicting instructions need a decision');
  });
  it('re-runs with the answers when something was answered', async () => {
    const w = setup({ analysis: ({ answers }) => (answers.length ? analysis() : asks) });
    await submit(w);
    await w.actions.respond(ME, { ...at, answers: [{ questionId: 'q1', status: 'answered', text: '18.2' }], decisions: [{ conflictId: 'c1', decision: 'Smaller' }] });
    await w.drain();
    expect(w.seen[1].answers[0]).toMatchObject({ question: 'Which Safari version?', text: '18.2' });
    expect(w.seen[1].decisions[0]).toMatchObject({ conflict: 'Smaller and larger', decision: 'Smaller' });
  });
});

describe('analysis failures', () => {
  it('reports a failure and allows a retry in the same round', async () => {
    let n = 0;
    const w = setup({ analysis: () => { if (n++ === 0) throw new Error('secret internals'); return analysis(); } });
    const v = await submit(w);
    expect(v.rounds[0].state.analysis).toMatchObject({ status: 'failed', error: 'The analysis failed unexpectedly. Try again.' });
    await w.actions.retryAnalysis(ME, at);
    await w.drain();
    const after = await w.actions.getTask(ME, { taskId: 'T1' });
    expect([after.rounds.length, after.rounds[0].state.analysis.status]).toEqual([1, 'done']);
  });
  it('shows an abandoned run as failed', async () => {
    const w = setup();
    await w.actions.uploadCrop(ME, { assetId: 'a1', base64: PNG });
    await w.actions.submitRound(ME, { round: round() });
    w.clock.advance(7 * 60_000);
    expect((await w.actions.getTask(ME, { taskId: 'T1' })).rounds[0].state.analysis.status).toBe('failed');
  });
});
