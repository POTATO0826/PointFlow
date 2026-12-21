import type { ActionResult } from '@core/app';
import { Fragment, useEffect, useState } from 'react';
import { Actions, Check, plural, when } from '../components/ui';
import { call } from '../lib/api';
import { useStore } from '../lib/store';

const relation = { initial: 'First round', follow_up: 'Follow-up', correction: 'Correction', restoration: 'Restoration' };

export function History() {
  const s = useStore();
  const [tasks, setTasks] = useState<ActionResult<'listTasks'> | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => void s.attempt(async () => setTasks(await call('listTasks'))), []);

  return (
    <div className="page">
      <div className="body split">
        <section>
          <h1 className="title" style={{ marginBottom: 18 }}>Your tasks</h1>
          {tasks && !tasks.length && <p className="prose">Nothing yet. Tasks appear here once you submit a round. Only you can see them.</p>}
          {tasks?.map((t) => (
            <button key={t.id} className="file" aria-current={t.id === s.task?.task.id} onClick={() => void s.openTask(t.id).then(() => s.go('history'))}>
              <h2>{t.title}</h2>
              <span className="muted">{t.origin ? `${t.origin.product === 'jira' ? t.origin.key : t.origin.title}, ` : ''}{plural(t.rounds.length, 'round')}, {when(t.updatedAt)}</span>
            </button>
          ))}
        </section>

        {s.task && (
          <section className="rounds" aria-label="Rounds">
          {[...s.task.rounds].reverse().map((r) => {
            const link = s.task!.rounds.find((x) => x.round.id === r.round.linkedRoundId);
            const numbers = [...new Set(r.round.instructions.flatMap((i) => i.markers))].sort((a, b) => a - b);
            return (
              <article key={r.round.id} className="stack">
                <div>
                <h2>Round {r.round.number}</h2>
                <p className="muted">{relation[r.round.relation]}{link && ` of round ${link.round.number}`}, {when(r.round.submittedAt)}</p>
                </div>
                <div className="said">{r.round.instructions.map((i) => <Fragment key={i.id}><span className="muted num">{i.markers.join(', ')}</span><p className="wrap-text">{i.text}</p></Fragment>)}</div>
                {r.operations.filter((o) => o.type === 'jira.create' && o.externalKey).map((o) => <p key={o.id}>Created {o.externalKey}</p>)}
                <div className="row">
                  <button className="link" onClick={() => (useStore.setState({ roundId: r.round.id }), s.go('findings'))}>Open</button>
                  <button className="link" onClick={() => s.newRound('follow_up', r)}>Follow up</button>
                  <button className="link" onClick={() => s.newRound('correction', r)}>Correct</button>
                  <button className="link" onClick={() => (setRestoring(restoring === r.round.id ? null : r.round.id), setPicked([]))}>Restore</button>
                </div>
                {restoring === r.round.id && (
                  <div className="stack" style={{ gap: 12 }}>
                    <p>Which markers should go back to what round {r.round.number} says? The rest stay as they are.</p>
                    {numbers.map((n) => <Check key={n} checked={picked.includes(n)} onChange={() => setPicked(picked.includes(n) ? picked.filter((x) => x !== n) : [...picked, n])}>Marker {n}</Check>)}
                    <button className="link" disabled={!picked.length} onClick={() => s.newRound('restoration', r, picked)}>Continue with a new round</button>
                  </div>
                )}
              </article>
            );
          })}
          </section>
        )}
      </div>
      <Actions><button className="primary" onClick={s.newTask}>Start a new task</button></Actions>
    </div>
  );
}
