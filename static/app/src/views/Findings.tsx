import type { Answer, RoundView } from '@core/shared/schema';
import NumberFlow from '@number-flow/react';
import { useEffect, useState } from 'react';
import { Explorer } from '../components/Explorer';
import { Actions, Choice, Crop, Exhibit, markerList, plural } from '../components/ui';
import { call } from '../lib/api';
import { STEP_ACTION, stepsAfterFindings, undecided, useRound, useStore } from '../lib/store';

export function Findings() {
  const r = useRound();
  const s = useStore();
  if (!r) return null;
  const { analysis } = r.state;
  const count = r.round.markers.length + r.round.referencedMarkers.length;

  if (analysis.status === 'queued' || analysis.status === 'running') return <Waiting title={`Reading ${plural(count, 'region')}.`} since={analysis.startedAt} />;
  if (analysis.status === 'failed')
    return (
      <div className="page">
        <div className="body stack">
          <h1 className="title">The analysis did not finish.</h1>
          <p className="prose">{analysis.error}</p>
        </div>
        <Actions note="Your evidence and instructions are saved.">
          <button className="link" onClick={() => s.go('handoff')}>Hand off</button>
          <button className="primary" onClick={() => void s.attempt(async () => s.setTask(await call('retryAnalysis', { taskId: r.round.taskId, roundId: r.round.id })))}>Try again</button>
        </Actions>
      </div>
    );

  const a = analysis.result!;
  const asset = (n: number) => s.task!.rounds.flatMap((x) => x.round.assets).find((x) => x.marker === n)?.assetId;
  // No issue is created while a conflict waits for a decision, so the way forward skips Jira until then.
  const open = undecided(r);
  const waits = r.round.outputs.includes('jira') && open.length > 0 && !r.operations.some((o) => o.id === 'jira-create' && o.status !== 'failed');
  const next = stepsAfterFindings(r.round.outputs, s.host?.product).find((x) => !(waits && x === 'jira'))!;
  return (
    <div className="page">
      <div className="body">
        <h1 className="title" style={{ maxWidth: '26ch' }}>{a.taskSummary}</h1>
        <div className="split">
          <section className="stack fill" style={{ gap: 30 }}>
            <h2>What the evidence shows</h2>
            <div className="exhibits">
              {a.observations.map((o, i) => (
                <Exhibit key={i} n={o.marker} picture={<Crop assetId={asset(o.marker)} marker={o.marker} />}><p className="prose">{o.observation}</p></Exhibit>
              ))}
            </div>
          </section>
          <aside className="stack loose">
            <div className="stack tight">
              <h2>What was reported</h2>
              <p className="prose wrap-text">{a.reportedBehaviour ?? 'No behaviour was reported.'}</p>
              <p className="muted">Not verified by PointFlow.</p>
              {a.expectedBehaviour && <p><span className="muted">Expected: </span>{a.expectedBehaviour}</p>}
              {a.environment.map((e, i) => <p key={i}><span className="muted">{e.label}: </span>{e.value}</p>)}
            </div>
            {a.reproductionSteps.length > 0 && <div className="stack tight"><h2>Steps to reproduce</h2>{a.reproductionSteps.map((x, i) => <p key={i}>{i + 1}. {x}</p>)}</div>}
            {a.unknowns.length > 0 && <div className="stack tight"><h2>Not known</h2>{a.unknowns.map((u, i) => <p key={i}>{u}</p>)}</div>}
          </aside>
        </div>
        {(a.questions.length > 0 || a.conflicts.length > 0) && <Questions key={analysis.attemptId} view={r} />}
      </div>
      <Actions note={waits && `The Jira issue waits for your decision on ${open.length === 1 ? 'the conflict' : `${open.length} conflicts`} above. Skipping does not decide ${open.length === 1 ? 'it' : 'them'}.`}>
        <button className="link" onClick={() => s.newRound('correction', r)}>Correct this round</button>
        <button className="link" onClick={() => s.newRound('follow_up', r)}>Add a follow-up</button>
        <button className="primary" onClick={() => s.go(next)}>{STEP_ACTION[next]}</button>
      </Actions>
    </div>
  );
}

export function Waiting({ title, since }: { title: string; since: string }) {
  const refresh = useStore((s) => s.refresh);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const poll = setInterval(() => void refresh().catch(() => {}), 2000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => (clearInterval(poll), clearInterval(tick));
  }, [refresh]);
  const seconds = Math.max(0, Math.round((now - new Date(since).getTime()) / 1000));
  return (
    <div className="sky">
      <Explorer />
      <div role="status"><h1 className="display">{title}</h1></div>
      <div className="wait-foot">
        <p className="clock" role="timer" aria-label={`${seconds} seconds so far`}><NumberFlow value={Math.floor(seconds / 60)} />:<NumberFlow value={seconds % 60} format={{ minimumIntegerDigits: 2 }} /></p>
        <p className="prose">You can close PointFlow. The result will be under History.</p>
      </div>
    </div>
  );
}

/** All open questions at once. Leaving one unanswered keeps it unknown. */
function Questions({ view }: { view: RoundView }) {
  const s = useStore();
  const { questions, conflicts } = view.state.analysis.result!;
  const saved = view.state.answers;
  // Only conflicts in these findings can be decided. One a rerun no longer reports is not sent again.
  const live = (id: string) => conflicts.some((c) => c.id === id);
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(saved.filter((a) => a.status === 'answered').map((a) => [a.questionId, a.text])));
  const [unknown, setUnknown] = useState<string[]>(() => saved.filter((a) => a.status === 'unknown').map((a) => a.questionId));
  const [decisions, setDecisions] = useState<Record<string, string>>(() => Object.fromEntries(view.state.decisions.filter((d) => live(d.conflictId)).map((d) => [d.conflictId, d.decision])));
  const [busy, setBusy] = useState(false);
  const responded = saved.length > 0;
  const pending = undecided(view).length;

  const send = async (skipAll: boolean) => {
    setBusy(true);
    const list: Answer[] = questions.map((q) => {
      const text = answers[q.id]?.trim() ?? '';
      if (!skipAll && text) return { questionId: q.id, status: 'answered', text };
      return { questionId: q.id, status: !skipAll && unknown.includes(q.id) ? 'unknown' : 'skipped', text: '' };
    });
    const chosen = skipAll ? [] : Object.entries(decisions).filter(([id, v]) => v && live(id)).map(([conflictId, decision]) => ({ conflictId, decision }));
    await s.attempt(async () => s.setTask(await call('respond', { taskId: view.round.taskId, roundId: view.round.id, answers: list, decisions: chosen })));
    setBusy(false);
  };
  const instruction = (id: string) => view.round.instructions.find((i) => i.id === id);

  return (
    <section>
      <h2>{conflicts.length ? 'Needs your decision' : responded ? 'Your answers' : 'Worth answering'}</h2>
      {conflicts.map((c) => (
        <div key={c.id} className="ask">
          <div className="stack tight">
            <p className="prose">{c.description}</p>
            {c.instructionIds.map((id) => instruction(id)).filter(Boolean).map((i) => <p key={i!.id} className="muted">{markerList(i!.markers)}: {i!.text}</p>)}
          </div>
          <div className="options" role="group" aria-label="Decision">
            {c.options.map((o) => <Choice key={o} on={decisions[c.id] === o} onClick={() => setDecisions({ ...decisions, [c.id]: decisions[c.id] === o ? '' : o })}>{o}</Choice>)}
          </div>
        </div>
      ))}
      {questions.map((q) => (
        <div key={q.id} className="ask">
          <div className="stack tight">
            <p className="prose">{q.question}</p>
            <p className="muted">{q.markers.length > 0 && `${markerList(q.markers)}. `}{q.why}</p>
          </div>
          <div className="stack fill tight">
            <div className="options" role="group" aria-label="Suggested answers">
              {q.options.map((o) => <Choice key={o} on={answers[q.id] === o} onClick={() => (setAnswers({ ...answers, [q.id]: o }), setUnknown(unknown.filter((x) => x !== q.id)))}>{o}{q.recommended === o && ' (suggested)'}</Choice>)}
              <Choice on={unknown.includes(q.id)} onClick={() => (setUnknown(unknown.includes(q.id) ? unknown.filter((x) => x !== q.id) : [...unknown, q.id]), setAnswers({ ...answers, [q.id]: '' }))}>I don't know</Choice>
            </div>
            <label className="field"><input value={answers[q.id] ?? ''} placeholder="Type an answer" aria-label={q.question} maxLength={2000} onChange={(e) => (setAnswers({ ...answers, [q.id]: e.target.value }), setUnknown(unknown.filter((x) => x !== q.id)))} /></label>
          </div>
        </div>
      ))}
      <div className="row">
        <button className="link" disabled={busy || (!Object.values(answers).some((v) => v.trim()) && !Object.values(decisions).some(Boolean) && !unknown.length)} onClick={() => void send(false)}>{busy ? 'Saving' : 'Save answers'}</button>
        {!responded && questions.length > 0 && <button className="link" disabled={busy} onClick={() => void send(true)}>Skip all</button>}
        {responded && !Object.values(answers).some(Boolean) && <span className="muted">Skipped. These stay marked as unknown.{pending > 0 && ` ${pending === 1 ? 'The conflict still needs' : 'The conflicts still need'} your decision.`}</span>}
      </div>
    </section>
  );
}
