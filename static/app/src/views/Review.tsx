import { referencedPrevious } from '@core/shared/draft';
import type { Output } from '@core/shared/schema';
import { useState } from 'react';
import { Actions, Check, Crop, Exhibit, markerList, plural } from '../components/ui';
import { useStore } from '../lib/store';

/** The last stop before anything leaves the browser. What is listed here is what gets sent. */
export function Review() {
  const s = useStore();
  const { draft, prepared, loaded, ai } = s;
  const [useTitle, setUseTitle] = useState(true);
  const [useBody, setUseBody] = useState(false);
  const [comments, setComments] = useState<string[]>([]);
  const [full, setFull] = useState<string[]>([]);
  const [outputs, setOutputs] = useState<Output[]>(['jira', 'confluence']);
  if (!prepared) return null;

  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  const chosen = loaded?.comments.filter((c) => comments.includes(c.id)) ?? [];
  const contextText = [useBody ? loaded?.context.text : '', ...chosen.map((c) => `Comment by ${c.author}: ${c.text}`)].filter(Boolean).join('\n\n').slice(0, 20000);
  const includeContext = useTitle || contextText.length > 0;
  const earlier = referencedPrevious(draft);
  const where = loaded?.context.product === 'jira' ? loaded.context.key : 'This page';

  return (
    <div className="page">
      <div className="body">
        <h1 className="title">This is what gets sent.</h1>
        <div className="split">
          <section className="exhibits">
            {prepared.assets.map((a) => {
              const group = draft.groups.find((g) => g.markers.includes(a.marker));
              return (
                <Exhibit key={a.assetId} n={a.marker} picture={<img className="crop" src={a.url} alt={`Marked region ${a.marker}`} />}>
                  {draft.instructions.filter((i) => i.markers.includes(a.marker)).map((i) => (
                    <p key={i.id} className="wrap-text">{i.text}{i.markers.length > 1 && <span className="muted"> Shared by {markerList(i.markers).toLowerCase()}.</span>}</p>
                  ))}
                  {group && <p className="muted">Grouped with {group.markers.filter((n) => n !== a.marker).join(', ')}</p>}
                </Exhibit>
              );
            })}
            {earlier.map((n) => {
              const from = s.task!.rounds.find((r) => r.round.markers.some((m) => m.number === n))!.round;
              return (
                <Exhibit key={n} n={n} picture={<Crop assetId={from.assets.find((a) => a.marker === n)?.assetId} marker={n} />}>
                  {draft.instructions.filter((i) => i.markers.includes(n)).map((i) => <p key={i.id} className="wrap-text">{i.text}</p>)}
                  <p className="muted">From round {from.number}</p>
                </Exhibit>
              );
            })}
          </section>

          <aside className="stack loose fill">
            <div className="stack tight">
              <h2>What should come back?</h2>
              <Check checked={outputs.includes('jira')} onChange={() => setOutputs(toggle(outputs, 'jira'))}>A Jira issue draft</Check>
              <Check checked={outputs.includes('confluence')} onChange={() => setOutputs(toggle(outputs, 'confluence'))}>Documentation that needs correcting</Check>
              <p className="muted">Findings and an export always come back. Nothing is created without your approval.</p>
            </div>
            {loaded && (
              <div className="stack tight">
                <h2>Include as context</h2>
                <Check checked={useTitle} onChange={() => setUseTitle(!useTitle)}>{where}: {loaded.context.title}</Check>
                {loaded.context.text && (
                  <Check checked={useBody} onChange={() => setUseBody(!useBody)}>
                    {loaded.context.product === 'jira' ? 'Description' : 'Page text'}
                    <span className="muted wrap-text">{'\n'}{loaded.context.text.slice(0, 220)}{loaded.context.text.length > 220 && '…'}</span>
                  </Check>
                )}
                {loaded.comments.map((c) => (
                  <Check key={c.id} checked={comments.includes(c.id)} onChange={() => setComments(toggle(comments, c.id))}>
                    {c.author}<span className="muted wrap-text">{'\n'}{c.text.slice(0, 220)}{c.text.length > 220 && '…'}</span>
                  </Check>
                ))}
                {loaded.hiddenComments > 0 && <p className="muted">{plural(loaded.hiddenComments, 'internal comment')} left out. {loaded.hiddenComments === 1 ? 'It is' : 'They are'} never sent.</p>}
              </div>
            )}
            {draft.images.length > 0 && (
              <div className="stack tight">
                <h2>Send full screenshots too?</h2>
                {draft.images.map((i) => <Check key={i.id} checked={full.includes(i.id)} disabled={!full.includes(i.id) && full.length >= 5} onChange={() => setFull(toggle(full, i.id))}>{i.name}</Check>)}
                <p className="muted">Otherwise only the marked regions are sent.</p>
              </div>
            )}
          </aside>
        </div>
      </div>
      <Actions note={ai?.ready && `${ai.simulated ? 'Simulation is on, so no AI model will be used.' : `Goes to ${ai.name.startsWith('pi/claude') ? 'Anthropic' : 'OpenAI'} and is stored with this task.`}${s.task && s.relation !== 'initial' ? ' Earlier rounds are included.' : ''}`}>
        <button className="link" disabled={s.submitting} onClick={() => s.go('evidence')}>Keep editing</button>
        <button className="primary" disabled={s.submitting} onClick={() => void s.submit({ contextText, includeContext, fullScreenshots: full, outputs })}>{s.submitting ? 'Sending' : 'Submit for analysis'}</button>
      </Actions>
    </div>
  );
}
