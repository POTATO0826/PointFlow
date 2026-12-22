import { type CSSProperties, useEffect, useRef } from 'react';
import { Actions, Pointer, TextRoll } from './components/ui';
import { type View, useRound, useStore } from './lib/store';
import { Docs } from './views/Docs';
import { Evidence } from './views/Evidence';
import { Findings } from './views/Findings';
import { Handoff } from './views/Handoff';
import { History } from './views/History';
import { Jira } from './views/Jira';
import { Review } from './views/Review';

const STEPS: [View, string][] = [['evidence', 'Evidence'], ['findings', 'Findings'], ['jira', 'Jira'], ['docs', 'Documentation'], ['handoff', 'Handoff']];
const VIEWS: Record<View, () => React.ReactNode> = { evidence: Evidence, review: Review, findings: Findings, jira: Jira, docs: Docs, handoff: Handoff, history: History };

export function App() {
  const s = useStore();
  const round = useRound();
  useEffect(() => void s.start(), []);
  // Moving to another step puts keyboard and screen reader users at its start.
  const main = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  const shown = useRef(s.view);
  useEffect(() => {
    if (shown.current !== s.view) main.current?.focus();
    // On a narrow screen the steps scroll sideways. Keep the current one in sight.
    const step = nav.current?.querySelector<HTMLElement>('[aria-current]')?.closest('li');
    if (step) nav.current!.scrollLeft = step.offsetLeft - 60;
    shown.current = s.view;
  }, [s.view]);

  if (s.boot === 'loading') return <div className="page"><p className="muted" role="status">Opening PointFlow.</p></div>;
  if (s.boot === 'failed')
    return <div className="page"><div className="body stack"><h1 className="title">PointFlow could not open.</h1><p className="prose">{s.bootError}</p></div><Actions><button className="primary" onClick={() => void s.start()}>Try again</button></Actions></div>;

  const analysed = round?.state.analysis.status === 'done';
  // Jira and Documentation open only when this round asked for them. Historical records remain available via Handoff.
  const asked = (v: View) =>
    v === 'jira' ? round!.round.outputs.includes('jira')
    : v === 'docs' ? round!.round.outputs.includes('confluence')
    : true;
  const available = (v: View) => v === 'evidence' || ((v === 'findings' || v === 'handoff') && !!round) || (analysed && v !== 'findings' && asked(v));
  const Current = VIEWS[s.view];
  const { context } = s.loaded!;
  const simulated = round?.state.analysis.simulated && s.view !== 'evidence' && s.view !== 'history';
  const at = STEPS.findIndex(([v]) => v === (s.view === 'review' ? 'evidence' : s.view));
  // Nothing marked yet and nothing submitted: no steps to show.
  const openSky = s.view === 'evidence' && !s.draft.images.length && !s.draft.previousMarkers.length;
  return (
    <div className={`app${openSky ? ' open-sky' : ''}`}>
      <header className="top">
        <span className="brand">PointFlow</span>
        <span className="context" title={context.title}>{context.product === 'jira' && `${context.key} `}{context.title}</span>
        {s.preview ? <span className="sample">Local preview, fictional data, no AI model</span> : simulated && <span className="sample">Simulated. No AI model has looked at this evidence.</span>}
        {s.ai?.ready === false && <span className="sample">{s.ai.reason}</span>}
        <button className="link" aria-current={s.view === 'history' ? 'page' : undefined} onClick={() => s.go('history')}>History</button>
      </header>
      <nav ref={nav} className={`drop${at < 0 ? ' away' : ''}`} aria-label="Steps" style={{ '--at': Math.max(0, at) } as CSSProperties}>
        <span className="faller"><Pointer cursor={s.view === 'findings'} /></span>
        <ol>{STEPS.map(([v, label], i) => <li key={v}><button disabled={!available(v)} aria-current={i === at ? 'step' : undefined} onClick={() => s.go(v)}><TextRoll>{label}</TextRoll></button></li>)}</ol>
      </nav>
      <main ref={main} tabIndex={-1} className="view" key={`${s.view}-${s.roundId}`}><Current /></main>
      {s.notice && <div className="notice" role="alert">{s.notice}<button className="link" onClick={() => s.notify(null)}>Dismiss</button></div>}
    </div>
  );
}
