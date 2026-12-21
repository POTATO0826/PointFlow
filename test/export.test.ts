import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ME, at, draft, round, setup, submit } from './helpers';

const front = (md: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(md)![1]);
async function world() {
  const w = setup();
  await submit(w, round({ contextShots: [{ imageId: 'img1', assetId: 'full1' }], instructions: [{ id: 'i1', text: 'Line one\n---\n# Not a heading "quoted"', markers: [1] }] }));
  await w.actions.createIssue(ME, { ...at, draft: await draft(w) });
  await w.actions.searchDocs(ME, { ...at, terms: ['Export'] });
  await w.drain();
  await submit(w, round({ roundId: 'R2', relation: 'correction', linkedRoundId: 'R1', markers: [], images: [], assets: [], referencedMarkers: [1], instructions: [{ id: 'i1', text: 'It also fails in Chrome', markers: [1] }] }));
  return w;
}

describe('OKF export', () => {
  it('is a conformant v0.3 bundle', async () => {
    const out = await (await world()).actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    const { files } = out;
    expect(front(files['index.md']).okf_version).toBe('0.3');
    expect(files['log.md'].startsWith('---')).toBe(false);
    for (const [name, md] of Object.entries(files)) {
      if (name === 'log.md') continue;
      const f = front(md);
      if (name !== 'index.md') expect(f.type, name).toBeTruthy();
      for (const [, target] of md.matchAll(/\]\(([^)#]+)\)/g)) {
        if (/^https?:/.test(target)) continue;
        const resolved = new URL(target, `file:///${name}`).pathname.slice(1);
        expect(resolved in files || out.assets.some((a) => a.path === resolved), `${name} -> ${target}`).toBe(true);
      }
    }
    const days = [...files['log.md'].matchAll(/^## (\S+)$/gm)].map((m) => m[1]);
    expect(days).toEqual([...days].sort().reverse());
  });
  it('separates done, unpublished and outstanding work for a fresh agent', async () => {
    const { files } = await (await world()).actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    const f = front(files['handoff.md']);
    expect(f.type).toBe('Handoff');
    expect(f['x-pointflow-operations']).toEqual(expect.arrayContaining([{ id: 'R1-jira-create', target: 'APP-42', state: 'applied' }, { id: 'R1-s1', target: 'page-81', base_version: 12, state: 'proposed' }]));
    const section = (t: string) => files['handoff.md'].split(`# ${t}\n`)[1].split('\n# ')[0];
    expect(section('Completed')).toContain('APP-42');
    expect(section('Needs a person')).toMatch(/waiting for review/);
    expect(files['handoff.md']).toContain('does not update when Jira or Confluence change');
  });
  it('keeps corrected instructions and points to what replaced them', async () => {
    const { files } = await (await world()).actions.exportTask(ME, { taskId: 'T1', mode: 'full' });
    expect(front(files['rounds/round-1.md'])).toMatchObject({ status: 'deprecated', superseded_by: '/rounds/round-2.md' });
    expect(files['rounds/round-1.md']).toContain('> Line one\n> ---\n> # Not a heading "quoted"');
  });
  it('quick export holds only the current round but keeps earlier markers traceable', async () => {
    const out = await (await world()).actions.exportTask(ME, { taskId: 'T1', mode: 'quick' });
    expect(Object.keys(out.files).filter((f) => f.startsWith('rounds/'))).toEqual(['rounds/round-2.md']);
    expect(out.files['rounds/round-2.md']).toContain('| 1 (round 1) | menu.png |');
    expect(out.assets).toEqual([{ path: 'assets/marker-1.png', assetId: 'a1' }]);
  });
  it('leaves full screenshots out unless asked', async () => {
    const w = await world();
    expect((await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full' })).assets.map((a) => a.assetId)).toEqual(['a1']);
    expect((await w.actions.exportTask(ME, { taskId: 'T1', mode: 'full', screenshots: true })).assets.map((a) => a.assetId)).toEqual(['a1', 'full1']);
  });
});
