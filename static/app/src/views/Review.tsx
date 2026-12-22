import { referencedPrevious } from '@core/shared/draft';
import type { Output } from '@core/shared/schema';
import { Fragment, useState } from 'react';
import { Actions, Check, Crop, Exhibit, markerList, plural } from '../components/ui';
import { useStore } from '../lib/store';

/** Context text is capped at this length, so the review shows where a long selection would be cut. */
const CONTEXT_LIMIT = 20000;

/** The chosen texts joined the way they are sent, and how much of each one fits under the cap. */
function outgoing(parts: { id: string; text: string }[]) {
  const kept: Record<string, string> = {};
  let at = 0;
  for (const p of parts) {
    kept[p.id] = p.text.slice(0, Math.max(0, CONTEXT_LIMIT - at));
    at += p.text.length + 2;
  }
  return { text: parts.map((p) => p.text).join('\n\n').slice(0, CONTEXT_LIMIT), kept };
}

/** The start of a text that is not chosen. None of it is sent. */
const Glimpse = ({ text }: { text: string }) => <span className="muted wrap-text">{'\n'}{text.slice(0, 220)}{text.length > 220 && '…'}</span>;

/** A chosen text in full, as it is sent. Outside the label, so reading or selecting it never unticks the box. */
const Outgoing = ({ text, kept }: { text: string; kept: string }) => (
  <div className="stack tight" style={{ paddingLeft: 34 }}>
    {kept && <p className="wrap-text">{kept}</p>}
    {kept.length < text.length && <p className="muted">{kept ? 'The rest is not sent' : 'None of this is sent'}, because context is limited to {CONTEXT_LIMIT.toLocaleString('en')} characters.</p>}
  </div>
);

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
  const said = (c: { author: string; text: string }) => `Comment by ${c.author}: ${c.text}`;
  const chosen = loaded?.comments.filter((c) => comments.includes(c.id)) ?? [];
  const sent = outgoing([...(useBody && loaded?.context.text ? [{ id: 'body', text: loaded.context.text }] : []), ...chosen.map((c) => ({ id: c.id, text: said(c) }))]);
  const sendsSource = !!loaded && (useTitle || sent.text.length > 0);
  const earlier = referencedPrevious(draft);
  const where = loaded?.context.product === 'jira' ? loaded.context.key : 'This page';
  const source = loaded?.context.product === 'jira' ? loaded.context.key : 'the page';
  const files = draft.images.filter((i) => draft.markers.some((m) => m.imageId === i.id) || full.includes(i.id)).map((i) => i.name);
  // An earlier round goes along only when this round points at its markers, or corrects or restores it.
  const history = !s.task || s.relation === 'initial' ? null : s.task.rounds.flatMap(({ round }) => {
    const why: string[] = [];
    if (round.id === s.linkedRoundId && s.relation === 'correction') why.push('corrects it');
    if (round.id === s.linkedRoundId && s.relation === 'restoration') why.push('restores from it');
    const pointed = round.markers.map((m) => m.number).filter((n) => earlier.includes(n));
    if (pointed.length) why.push(`points at ${markerList(pointed).toLowerCase()}`);
    return why.length ? [`Round ${round.number} is sent too, because this round ${why.join(' and ')}.`] : [];
  });
  const disclosure = !history ? '' : history.length ? ` ${history.join(' ')}` : ' Earlier rounds are not sent.';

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
                  <>
                    <Check checked={useBody} onChange={() => setUseBody(!useBody)}>
                      {loaded.context.product === 'jira' ? 'Description' : 'Page text'}
                      {!useBody && <Glimpse text={loaded.context.text} />}
                    </Check>
                    {useBody && <Outgoing text={loaded.context.text} kept={sent.kept.body} />}
                  </>
                )}
                {loaded.comments.map((c) => (
                  <Fragment key={c.id}>
                    <Check checked={comments.includes(c.id)} onChange={() => setComments(toggle(comments, c.id))}>
                      {c.author}
                      {!comments.includes(c.id) && <Glimpse text={c.text} />}
                    </Check>
                    {comments.includes(c.id) && <Outgoing text={said(c)} kept={sent.kept[c.id]} />}
                  </Fragment>
                ))}
                {loaded.hiddenComments > 0 && <p className="muted">{plural(loaded.hiddenComments, 'internal comment')} left out. {loaded.hiddenComments === 1 ? 'It is' : 'They are'} never sent.</p>}
                <p className="muted">{!sendsSource ? `Nothing from ${source} is sent.` : useTitle ? `The link to ${source} is sent too.` : `The title is left out. The link to ${source} is still sent.`}</p>
              </div>
            )}
            {draft.images.length > 0 && (
              <div className="stack tight">
                <h2>Send full screenshots too?</h2>
                {draft.images.map((i) => <Check key={i.id} checked={full.includes(i.id)} disabled={!full.includes(i.id) && full.length >= 5} onChange={() => setFull(toggle(full, i.id))}>{i.name}</Check>)}
                <p className="muted">Otherwise only the marked regions are sent{files.length > 0 && `, with the file ${files.length === 1 ? 'name' : 'names'} ${files.join(', ')}`}.</p>
              </div>
            )}
          </aside>
        </div>
      </div>
      <Actions note={ai?.ready && `${ai.simulated ? 'Simulation is on, so no AI model will be used.' : `Goes to ${ai.name.startsWith('pi/claude') ? 'Anthropic' : 'OpenAI'} and is stored with this task.`}${disclosure}`}>
        <button className="link" disabled={s.submitting} onClick={() => s.go('evidence')}>Keep editing</button>
        <button className="primary" disabled={s.submitting} onClick={() => void s.submit({ contextText: sent.text, useTitle, fullScreenshots: full, outputs })}>{s.submitting ? 'Sending' : 'Submit for analysis'}</button>
      </Actions>
    </div>
  );
}
