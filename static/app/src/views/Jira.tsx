import type { JiraDraft, Operation } from '@core/shared/schema';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Actions, Check, Crop, OutLink, Pin } from '../components/ui';
import { call, openLink } from '../lib/api';
import { useRound, useStore } from '../lib/store';

const FIELDS = [['reported', 'Reported behaviour'], ['expected', 'Expected behaviour'], ['actual', 'What the evidence shows'], ['steps', 'Steps to reproduce, one per line'], ['environment', 'Environment'], ['missing', 'Not known yet']] as const;
const stateText = { pending: 'In progress', succeeded: 'Done', failed: 'Failed', uncertain: 'Unknown' };

export function Jira() {
  const s = useStore();
  const r = useRound()!;
  const ids = { taskId: r.round.taskId, roundId: r.round.id };
  const [draft, setDraft] = useState<JiraDraft | null>(null);
  const [projects, setProjects] = useState<{ key: string; name: string }[] | null>(null);
  const [types, setTypes] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const create = r.operations.find((o) => o.id === 'jira-create');
  const attempt = r.state.analysis.attemptId;

  useEffect(() => {
    void s.attempt(async () => {
      const [fresh, list] = await Promise.all([call('jiraDraft', ids), call('jiraProjects', {})]);
      const own = s.loaded?.context.product === 'jira' ? s.loaded.context.key.split('-')[0] : '';
      const saved = r.state.jiraDraft;
      setProjects(list);
      setDraft(saved ?? { ...fresh, projectKey: list.some((p) => p.key === own) ? own : (list[0]?.key ?? ''), issueTypeId: '' });
    });
    // Rebuilt when the findings change, so a draft never outlives the evidence behind it.
  }, [r.round.id, attempt]);

  const project = draft?.projectKey;
  useEffect(() => {
    if (!project) return;
    let current = true;
    void s.attempt(async () => {
      const list = await call('jiraIssueTypes', { projectKey: project });
      if (!current) return;
      setTypes(list);
      setDraft((d) => d && { ...d, issueTypeId: list.some((t) => t.id === d.issueTypeId) ? d.issueTypeId : ((list.find((t) => t.name === 'Bug') ?? list[0])?.id ?? '') });
    });
    return () => void (current = false);
  }, [project]);

  const run = async (work: () => Promise<Parameters<typeof s.setTask>[0]>) => {
    setBusy(true);
    await s.attempt(async () => s.setTask(await work()));
    // A refused or interrupted request may still have changed the stored status.
    await s.refresh().catch(() => {});
    setBusy(false);
  };

  // The form can be scrolled far down when the outcome replaces it, so start the outcome at its top.
  const outcome = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = outcome.current?.closest<HTMLElement>('.view');
    if (!view) return;
    view.scrollTop = 0;
    view.focus({ preventScroll: true });
  }, [create?.status]);

  if (create?.status === 'succeeded' || create?.status === 'uncertain' || create?.status === 'pending') {
    const made = create.status === 'succeeded';
    const stuck = r.operations.some((o) => o.type !== 'jira.create' && o.status === 'failed');
    return (
      <div className="page" ref={outcome}>
        <div className="body">
          <h1 className={made ? 'display' : 'title'}>{made ? `${create.externalKey} is in Jira.` : create.status === 'pending' ? 'Creating the issue.' : 'Jira did not confirm the issue.'}</h1>
          <p className="prose">
            {made ? (create.verified ? 'PointFlow read the issue back to confirm it.' : 'Jira accepted the issue, but reading it back did not work. Open it to check.')
              : create.status === 'uncertain' ? 'It may or may not exist. Check before trying again, so you do not end up with two.' : 'This usually takes a few seconds.'}
          </p>
          <div style={{ maxWidth: 640 }}>{r.operations.map((o) => <Row key={o.id} op={o} busy={busy} onCheck={() => void run(() => call('checkOperation', { ...ids, operationId: o.id }))} />)}</div>
        </div>
        <Actions>
          {stuck && made && <button className="link" disabled={busy} onClick={() => void run(() => call('retryExtras', ids))}>Retry what failed</button>}
          {made && <OutLink onClick={() => void openLink(create.externalUrl!)}>Open {create.externalKey}</OutLink>}
          {made ? <button className="primary" onClick={() => s.go(r.round.outputs.includes('confluence') ? 'docs' : 'handoff')}>{r.round.outputs.includes('confluence') ? 'Check documentation' : 'Hand off'}</button>
            : create.retryAllowed ? <button className="primary" disabled={busy || !draft} onClick={() => void run(() => call('createIssue', { ...ids, draft }))}>Create the issue</button>
            : <button className="primary" disabled={busy} onClick={() => void run(() => call('checkOperation', { ...ids, operationId: create.id }))}>{busy ? 'Checking' : 'Check Jira'}</button>}
        </Actions>
      </div>
    );
  }
  if (!draft || !projects) return <div className="page"><p className="muted" role="status">Loading your projects.</p></div>;
  if (!projects.length) return <div className="page"><div className="body stack"><h1 className="title">No project to create in.</h1><p className="prose">Your Jira account cannot create issues in any project on this site. You can still export the findings.</p></div><Actions><button className="primary" onClick={() => s.go('handoff')}>Hand off</button></Actions></div>;

  const set = <K extends keyof JiraDraft>(k: K, v: JiraDraft[K]) => setDraft({ ...draft, [k]: v });
  const source = r.round.context;
  return (
    <form className="page" onSubmit={(e) => (e.preventDefault(), void run(() => call('createIssue', { ...ids, draft })))}>
      <div className="body">
        <h1 className="title">Check the issue, then create it.</h1>
        <div className="split">
          <div className="stack fill" style={{ gap: 30 }}>
            <label className="field big"><span>Summary</span><textarea required rows={1} maxLength={255} value={draft.summary} onChange={(e) => set('summary', e.target.value.replace(/\n/g, ' '))} /></label>
            {FIELDS.map(([k, label]) => <label key={k} className="field"><span>{label}</span><textarea rows={1} value={draft[k]} placeholder="Left out if empty" onChange={(e) => set(k, e.target.value)} /></label>)}
          </div>
          <div className="stack loose fill">
            <div className="pair">
              <label className="field"><span>Project</span><select value={draft.projectKey} onChange={(e) => set('projectKey', e.target.value)}>{projects.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.key})</option>)}</select></label>
              <label className="field"><span>Issue type</span><select value={draft.issueTypeId} onChange={(e) => set('issueTypeId', e.target.value)}>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
            </div>
            <div className="stack fill">
              <h2>Attach</h2>
              {r.round.markers.map((m) => (
                <Check key={m.number} checked={draft.attachMarkers.includes(m.number)} onChange={() => set('attachMarkers', draft.attachMarkers.includes(m.number) ? draft.attachMarkers.filter((n) => n !== m.number) : [...draft.attachMarkers, m.number])}>
                  <span className="strip"><Crop assetId={r.round.assets.find((a) => a.marker === m.number)?.assetId} marker={m.number} /><Pin n={m.number} /></span>
                </Check>
              ))}
              {source && <Check checked={draft.linkToSource} onChange={() => set('linkToSource', !draft.linkToSource)}>{source.product === 'jira' ? `Link to ${source.key}` : `Mention the page "${source.title}"`}</Check>}
            </div>
          </div>
        </div>
      </div>
      <Actions note={create?.status === 'failed' ? `Jira refused the last attempt: ${create.error}` : `Everyone who can see issues in ${draft.projectKey} will see this.`}>
        <button className="primary" disabled={busy || !draft.issueTypeId || r.state.analysis.status !== 'done'}>{busy ? 'Creating' : `Create in ${draft.projectKey}`}</button>
      </Actions>
    </form>
  );
}

function Row({ op, busy, onCheck }: { op: Operation; busy: boolean; onCheck: () => void }) {
  return (
    <div className={`state${op.status === 'failed' ? ' bad' : op.status === 'uncertain' ? ' unsure' : ''}`}>
      <span>{op.status === 'succeeded' && !op.verified ? 'Unconfirmed' : stateText[op.status]}</span>
      <span>
        {op.label}
        {op.error && <span className="muted"><br />{op.error}</span>}
        {op.status === 'uncertain' && op.type !== 'jira.create' && !op.retryAllowed && <><br /><button className="link" disabled={busy} onClick={onCheck}>Check Jira</button></>}
      </span>
    </div>
  );
}
