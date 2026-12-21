import { describe, expect, it } from 'vitest';
import { ME, at, draft, round, setup, submit } from './helpers';

const creations = (w: ReturnType<typeof setup>) => w.atlassian.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue').length;
const op = (v: any, id = 'jira-create') => v.rounds[0].operations.find((o: any) => o.id === id);

describe('issue creation', () => {
  it('writes nothing until the user confirms', async () => {
    const w = setup();
    await submit(w);
    await draft(w);
    expect(w.atlassian.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });
  it('creates the edited draft, attaches evidence, links the source and reads it back', async () => {
    const w = setup();
    await submit(w);
    const v = await w.actions.createIssue(ME, { ...at, draft: await draft(w, { summary: 'Edited by me' }) });
    expect(v.rounds[0].operations.map((o) => [o.id, o.status, o.verified, o.externalKey])).toEqual(
      expect.arrayContaining([['jira-create', 'succeeded', true, 'APP-42'], ['jira-attach-1', 'succeeded', true, 'APP-42'], ['jira-link', 'succeeded', true, 'SUP-7']]));
    expect(w.atlassian.issues[1].fields.summary).toBe('Edited by me');
    expect(JSON.stringify(w.atlassian.issues[1].fields.description)).toContain('Safari version');
  });
  it('creates one issue however often it is confirmed', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    await Promise.allSettled([w.actions.createIssue(ME, { ...at, draft: d }), w.actions.createIssue(ME, { ...at, draft: d }), w.actions.createIssue(ME, { ...at, draft: d })]);
    await w.actions.createIssue(ME, { ...at, draft: d });
    expect(creations(w)).toBe(1);
  });
  it('checks permission and required fields before writing', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.canCreate = false;
    await expect(w.actions.createIssue(ME, { ...at, draft: await draft(w) })).rejects.toThrow(/cannot create issues in APP/);
    w.atlassian.canCreate = true;
    w.atlassian.requiredField = 'Severity';
    await expect(w.actions.createIssue(ME, { ...at, draft: await draft(w) })).rejects.toThrow(/requires Severity/);
    await expect(w.actions.createIssue(ME, { ...at, draft: await draft(w, { summary: ' ' }) })).rejects.toThrow(/Add a summary/);
    expect(creations(w)).toBe(0);
  });
  it('allows a retry after a clear rejection', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.createMode = 'reject';
    expect(op(await w.actions.createIssue(ME, { ...at, draft: await draft(w) }))).toMatchObject({ status: 'failed', error: 'Summary is not allowed.' });
    w.atlassian.createMode = 'ok';
    expect(op(await w.actions.createIssue(ME, { ...at, draft: await draft(w) }))).toMatchObject({ status: 'succeeded', attempts: 2 });
  });
  it('keeps the issue when linking fails, and retries only the link', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.linkStatus = 400;
    const v = await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    expect([op(v).status, op(v, 'jira-link').status]).toEqual(['succeeded', 'failed']);
    w.atlassian.linkStatus = 201;
    expect(op(await w.actions.retryExtras(ME, at), 'jira-link').status).toBe('succeeded');
    expect(creations(w)).toBe(1);
    expect(w.atlassian.issues[1].fields.attachment).toHaveLength(1);
  });
  it('puts the source page in the issue when started from Confluence', async () => {
    const w = setup();
    await submit(w, round({ context: { product: 'confluence', id: '81', key: '81', title: 'Export a report', url: 'https://example.atlassian.net/wiki/x', text: '' } }));
    const v = await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
    expect(op(v, 'jira-link')).toBeUndefined();
    expect(JSON.stringify(w.atlassian.issues[1].fields.description)).toContain('https://example.atlassian.net/wiki/x');
  });
});

describe('unknown outcomes', () => {
  it('blocks a blind retry, then finds the issue that was created', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.createMode = 'timeout-after';
    const d = await draft(w);
    expect(op(await w.actions.createIssue(ME, { ...at, draft: d })).status).toBe('uncertain');
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    w.atlassian.createMode = 'ok';
    const v = await w.actions.checkOperation(ME, { ...at, operationId: 'jira-create' });
    expect(op(v)).toMatchObject({ status: 'succeeded', externalKey: 'APP-42' });
    expect(op(v, 'jira-attach-1').status).toBe('succeeded');
    expect(creations(w)).toBe(1);
  });
  it('allows another attempt only once the search index has had time to catch up', async () => {
    const w = setup();
    await submit(w);
    w.atlassian.createMode = 'timeout-before';
    const d = await draft(w);
    await w.actions.createIssue(ME, { ...at, draft: d });
    w.atlassian.createMode = 'ok';
    expect(op(await w.actions.checkOperation(ME, { ...at, operationId: 'jira-create' }))).toMatchObject({ status: 'uncertain', retryAllowed: false });
    await expect(w.actions.createIssue(ME, { ...at, draft: d })).rejects.toThrow(/Check Jira/);
    w.clock.advance(2 * 60_000);
    expect(op(await w.actions.checkOperation(ME, { ...at, operationId: 'jira-create' })).retryAllowed).toBe(true);
    expect(op(await w.actions.createIssue(ME, { ...at, draft: d })).status).toBe('succeeded');
    expect(w.atlassian.issues).toHaveLength(2);
  });
  it('does not call an unconfirmed result applied', async () => {
    const w = setup();
    await submit(w);
    const d = await draft(w);
    w.atlassian.readBack = false;
    await w.actions.createIssue(ME, { ...at, draft: d });
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(files['handoff.md']).toMatch(/target: "APP-42", state: unknown/);
  });
});
