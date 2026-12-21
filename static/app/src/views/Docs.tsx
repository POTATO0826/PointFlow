import { useState } from 'react';
import { Actions, markerList, plural } from '../components/ui';
import { call, openLink } from '../lib/api';
import { wordDiff } from '../lib/diff';
import { useRound, useStore } from '../lib/store';
import { Waiting } from './Findings';

export function Docs() {
  const s = useStore();
  const r = useRound()!;
  const ids = { taskId: r.round.taskId, roundId: r.round.id };
  const docs = r.state.docs;
  const [terms, setTerms] = useState((docs?.terms ?? r.state.analysis.result?.documentationQueries ?? []).join(', '));
  const [busy, setBusy] = useState(false);

  if (docs?.status === 'queued' || docs?.status === 'running') return <Waiting title={`Comparing ${plural(docs.passages.length, 'passage')}.`} since={docs.startedAt} />;

  const search = async () => {
    setBusy(true);
    await s.attempt(async () => s.setTask(await call('searchDocs', { ...ids, terms: terms.split(',').map((t) => t.trim()).filter(Boolean) })));
    setBusy(false);
  };
  const review = (suggestionId: string, value: string) => void s.attempt(async () => s.setTask(await call('reviewSuggestion', { ...ids, suggestionId, review: value })));
  const title = !docs ? 'Is the documentation still right?'
    : docs.status === 'no_match' ? 'No matching page.'
    : docs.status === 'no_access' ? 'Confluence could not be checked.'
    : docs.status === 'failed' ? 'The comparison did not finish.'
    : docs.suggestions.length ? `${plural(docs.suggestions.length, 'passage')} to correct.`
    : docs.withheld ? 'Those pages are no longer open to you.' : 'Nothing needs correcting.';
  const text = !docs ? 'PointFlow searches the Confluence pages you can open and compares what they say with your evidence.'
    : docs.status === 'no_match' ? 'Nothing you can open in Confluence mentions these terms. Pages you have no access to are not counted. Try other terms.'
    : docs.status === 'no_access' || docs.status === 'failed' ? docs.error
    : docs.suggestions.length ? 'PointFlow does not edit pages. Accept a wording to record your decision, then change the page yourself.'
    : docs.withheld ? 'Your access changed after this check, so its results are hidden.' : docs.note;

  const TAG = { same: 'span', old: 'del', new: 'ins' } as const;
  return (
    <form className="page" onSubmit={(e) => (e.preventDefault(), void search())}>
      <div className="body">
        <div className="split">
          <div className="stack"><h1 className="title">{title}</h1><p className="prose">{text}</p></div>
          <label className="field"><span>Search terms, separated by commas</span><input value={terms} onChange={(e) => setTerms(e.target.value)} /></label>
        </div>
        {docs?.suggestions.map((x) => {
          const page = docs.pages.find((p) => p.id === x.pageId)!;
          return (
            <article key={x.id} className="stack">
              <div className="row">
                <h2>{page.title}</h2>
                <span className="muted">Version {page.version}</span>
                {page.url && <button type="button" className="link" onClick={() => void openLink(page.url)}>Open page</button>}
              </div>
              <p className="revision">{wordDiff(x.original, x.replacement).map((d, i) => { const T = TAG[d.kind]; return <T key={i}>{d.text}</T>; })}</p>
              <p className="prose">{x.reason}{x.markers.length > 0 && ` Based on ${markerList(x.markers).toLowerCase()}.`}</p>
              <div className="options" role="group" aria-label="Your review">
                <button type="button" aria-pressed={x.review === 'accepted'} onClick={() => review(x.id, x.review === 'accepted' ? 'pending' : 'accepted')}>{x.review === 'accepted' ? 'Accepted, not published' : 'Accept wording'}</button>
                <button type="button" aria-pressed={x.review === 'rejected'} onClick={() => review(x.id, x.review === 'rejected' ? 'pending' : 'rejected')}>{x.review === 'rejected' ? 'Rejected' : 'Reject'}</button>
              </div>
            </article>
          );
        })}
      </div>
      <Actions>
        {docs?.status === 'done'
          ? <><button className="link" disabled={busy || !terms.trim()}>{busy ? 'Searching' : 'Search again'}</button><button type="button" className="primary" onClick={() => s.go('handoff')}>Hand off</button></>
          : <><button type="button" className="link" onClick={() => s.go('handoff')}>Skip to handoff</button><button className="primary" disabled={busy || !terms.trim()}>{busy ? 'Searching' : 'Search Confluence'}</button></>}
      </Actions>
    </form>
  );
}
