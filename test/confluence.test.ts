import { describe, expect, it } from 'vitest';
import { storageToBlocks } from '../src/services/text';
import { ME, at, round, setup, submit } from './helpers';

const docs = (v: any) => v.rounds[0].state.docs;
async function check(w: ReturnType<typeof setup>, terms = ['Export'], r = round()) {
  await submit(w, r);
  await w.actions.searchDocs(ME, { ...at, terms });
  await w.drain();
  return docs(await w.actions.getTask(ME, { taskId: 'T1' }));
}

describe('documentation review', () => {
  it('proposes a change against a versioned passage and never writes to Confluence', async () => {
    const w = setup();
    const d = await check(w);
    expect(d.suggestions[0]).toMatchObject({ pageId: '81', original: 'Click Export on the toolbar.', review: 'pending' });
    expect(d.pages.find((p: any) => p.id === '81').version).toBe(12);
    await w.actions.reviewSuggestion(ME, { ...at, suggestionId: 's1', review: 'accepted' });
    expect(w.atlassian.calls.filter((c) => c.product === 'confluence' && c.method !== 'GET')).toEqual([]);
    expect((await w.actions.exportTask(ME, { taskId: 'T1', mode: 'quick' })).files['handoff.md']).toContain('NOT published');
  });
  it('never exposes a restricted page', async () => {
    const w = setup();
    await check(w);
    const out = JSON.stringify([await w.actions.getTask(ME, { taskId: 'T1' }), await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' })]);
    expect(out).not.toMatch(/Acquisition|announcement/);
  });
  it('withholds stored passages once access is revoked', async () => {
    const w = setup();
    await check(w);
    w.atlassian.pages[0].restricted = true;
    const { files } = await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(JSON.stringify(files)).not.toMatch(/Export a report|Click Export/);
    expect(files['handoff.md']).toContain('1 documentation page(s) left out');
    expect(docs(await w.actions.getTask(ME, { taskId: 'T1', recheck: true })).suggestions).toEqual([]);
  });
  it('tells no match apart from no access', async () => {
    expect((await check(setup(), ['Zebra'])).status).toBe('no_match');
    const denied = setup();
    denied.atlassian.searchStatus = 403;
    expect(await check(denied)).toMatchObject({ status: 'no_access', error: expect.stringMatching(/cannot search/) });
    const absent = setup();
    absent.atlassian.searchStatus = 404;
    expect((await check(absent)).error).toMatch(/not connected/);
  });
  it('always checks the page the user started from', async () => {
    const w = setup();
    const d = await check(w, ['report'], round({ context: { product: 'confluence', id: '82', key: '82', title: 'x', url: '', text: '' } }));
    expect(w.atlassian.calls.some((c) => c.path.startsWith('/wiki/api/v2/pages/82?'))).toBe(true);
    expect(d.status).toBe('done');
  });
  it('cannot be tricked into a different query', async () => {
    const w = setup();
    await check(w, ['a" OR space = "SECRET']);
    const cql = new URLSearchParams(w.atlassian.calls.find((c) => c.path.includes('/search'))!.path.split('?')[1]).get('cql');
    expect(cql).toBe('type = page AND (text ~ "a  OR space =  SECRET")');
  });
  it('reads storage format as text', () => {
    expect(storageToBlocks('<ac:structured-macro><ac:parameter ac:name="t">hide</ac:parameter><ac:rich-text-body><p>A &amp; B<br/>next</p></ac:rich-text-body></ac:structured-macro><ul><li>Three</li></ul>')).toEqual(['A & B next', 'Three']);
  });
});
