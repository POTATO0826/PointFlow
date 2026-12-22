import type { JiraDraft, Operation, RoundView } from '@core/shared/schema';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Actions, Check, Crop, OutLink, Pin } from '../components/ui';
import { call, openLink } from '../lib/api';
import { STEP_ACTION, nextStep, stepsAfterFindings, undecided, useRound, useStore } from '../lib/store';

const FIELDS = [['reported', 'Reported behaviour'], ['expected', 'Expected behaviour'], ['actual', 'What the evidence shows'], ['steps', 'Steps to reproduce, one per line'], ['environment', 'Environment'], ['missing', 'Not known yet']] as const;
const stateText = { pending: 'In progress', succeeded: 'Done', failed: 'Failed', uncertain: 'Unknown' };

/** Creates in other rounds of this task that filed the issue, or may have. Confirmed ones first. */
const elsewhere = (rounds: RoundView[], roundId: string) =>
  rounds
    .flatMap(({ round, operations }) => (round.id === roundId ? [] : operations.filter((o) => o.id === 'jira-create' && o.status !== 'failed').map((op) => ({ round, op }))))
    .sort((a, b) => Number(b.op.status === 'succeeded') - Number(a.op.status === 'succeeded'));

/** Why nothing can be created from this round, and where to go instead. */
const Stop = ({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) => (
  <div className="page">
    <div className="body stack"><h1 className="title">{title}</h1>{children}</div>
    <Actions>{actions}</Actions>
  </div>
);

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
  const done = r.state.analysis.status === 'done';
  const wanted = r.round.outputs.includes('jira');
  const other = elsewhere(s.task!.rounds, r.round.id);
  const open = undecided(r);
  // No new issue from this round: it did not ask for one, another round has one, or a conflict waits for a decision.
  const blocked = !wanted || other.length > 0 || open.length > 0;

  useEffect(() => {
    // Rebuilt when the findings change, so a draft never outlives the evidence behind it.
    setDraft(null);
    if (blocked || !done) return;
    let current = true;
    void s.attempt(async () => {
      const [fresh, list] = await Promise.all([call('jiraDraft', ids), call('jiraProjects', {})]);
      if (!current) return;
      const own = s.loaded?.context.product === 'jira' ? s.loaded.context.key.split('-')[0] : '';
      // The draft stored with the last create attempt is reused, unless the findings were redone after that attempt.
      const saved = create && create.startedAt >= r.state.analysis.startedAt ? r.state.jiraDraft : null;
      setProjects(list);
      setDraft(saved ?? { ...fresh, projectKey: list.some((p) => p.key === own) ? own : (list[0]?.key ?? ''), issueTypeId: '' });
    });
    return () => void (current = false);
  }, [r.round.id, attempt, done, blocked]);

  const project = draft?.projectKey;
  useEffect(() => {
    if (!project) return;
    let current = true;
    void s.attempt(async () => {
      const list = await call('jiraIssueTypes', { projectKey: project });
      if (!current) return;
      setTypes(list);
      setDraft((d) => d && { ...d, issueTypeId: list.some((t) => t.id === d.issueTypeId) ? d.issueTypeId : ((list.find((t) => t.name === 'Bug') ?? list.find((t) => t.name === 'Task') ?? list.find((t) => t.name !== 'Epic') ?? list[0])?.id ?? '') });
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

  const next = nextStep(r.round.outputs, s.host?.product, 'jira');
  const forward = <button className="primary" onClick={() => s.go(next)}>{STEP_ACTION[next]}</button>;
  const earlier = other[0];
  const elsewhereText = earlier && (earlier.op.status === 'succeeded' ? `Round ${earlier.round.number} already created ${earlier.op.externalKey}.` : `Round ${earlier.round.number} may already have created the issue.`);

  const back = <button className="link" onClick={() => s.go('findings')}>Back to findings</button>;
  if (!wanted) {
    const onward = stepsAfterFindings(r.round.outputs, s.host?.product).find((x) => x !== 'jira')!;
    return (
      <Stop title="This round did not ask for a Jira issue." actions={<>{back}<button className="primary" onClick={() => s.go(onward)}>{STEP_ACTION[onward]}</button></>}>
        <p className="prose">Nothing is created or retried from it. Any earlier record stays available in Handoff.</p>
      </Stop>
    );
  }

  if (create?.status === 'succeeded' || create?.status === 'uncertain' || create?.status === 'pending') {
    const made = create.status === 'succeeded';
    const stuck = r.operations.some((o) => o.type !== 'jira.create' && o.status === 'failed');
    // Jira refuses to finish or retry while the findings are unsettled.
    const held = !done ? 'Wait for the analysis to finish.' : open.length ? 'Decide the conflicting instructions in Findings first.' : null;
    const refused = elsewhereText || held;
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
        <Actions note={(made && stuck && held) || (!made && create.retryAllowed && refused) || undefined}>
          {stuck && made && <button className="link" disabled={busy || !!held} onClick={() => void run(() => call('retryExtras', ids))}>Retry what failed</button>}
          {made && <OutLink onClick={() => void openLink(create.externalUrl!)}>Open {create.externalKey}</OutLink>}
          {made ? forward
            : create.retryAllowed ? <button className="primary" disabled={busy || !draft || !!refused} onClick={() => void run(() => call('createIssue', { ...ids, draft }))}>Create the issue</button>
            : <button className="primary" disabled={busy} onClick={() => void run(() => call('checkOperation', { ...ids, operationId: create.id }))}>{busy ? 'Checking' : 'Check Jira'}</button>}
        </Actions>
      </div>
    );
  }
  if (earlier) {
    const made = earlier.op.status === 'succeeded';
    return (
      <Stop
        title={made ? `${earlier.op.externalKey} already exists for this task.` : elsewhereText!}
        actions={<>{made && earlier.op.externalUrl ? <OutLink onClick={() => void openLink(earlier.op.externalUrl!)}>Open {earlier.op.externalKey}</OutLink> : <button className="link" onClick={() => (useStore.setState({ roundId: earlier.round.id }), s.go('jira'))}>Go to round {earlier.round.number}</button>}{forward}</>}
      >
        <p className="prose">
          {made ? `Round ${earlier.round.number} created it, so PointFlow does not create a second issue for this task. If this round changes the report, update ${earlier.op.externalKey} in Jira.`
            : `Jira has not confirmed what happened there. Check it in round ${earlier.round.number} first, so you do not end up with two issues.`}
        </p>
      </Stop>
    );
  }
  if (open.length)
    return (
      <Stop title="Decide the conflicting instructions first." actions={<><button className="link" onClick={() => s.go('findings')}>Decide in Findings</button>{forward}</>}>
        <p className="prose">PointFlow creates the issue only after each conflict has your decision. Skipping does not count as one.</p>
        {open.map((c) => <p key={c.id} className="muted wrap-text">{c.description}</p>)}
      </Stop>
    );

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
              {source && <Check checked={draft.linkToSource} onChange={() => set('linkToSource', !draft.linkToSource)}>{source.product === 'jira' ? `Link to ${source.key}` : source.title ? `Mention the page "${source.title}"` : 'Mention the source page'}</Check>}
            </div>
          </div>
        </div>
      </div>
      <Actions note={create?.status === 'failed' ? `Jira refused the last attempt: ${create.error}` : `Everyone who can see issues in ${draft.projectKey} will see this.`}>
        <button className="primary" disabled={busy || !draft.issueTypeId || !done}>{busy ? 'Creating' : `Create in ${draft.projectKey}`}</button>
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
