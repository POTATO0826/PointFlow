import { useEffect } from 'react';
import { Logo } from './components/ui';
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

  if (s.boot === 'loading') return <div className="wrap"><p className="muted" role="status">Opening PointFlow.</p></div>;
  if (s.boot === 'failed')
    return <div className="wrap stack"><h1 className="title">PointFlow could not open.</h1><p className="prose">{s.bootError}</p><button className="primary" onClick={() => void s.start()}>Try again</button></div>;

  const analysed = round?.state.analysis.status === 'done';
  const available = (v: View) => v === 'evidence' || (v === 'findings' && !!round) || (analysed && v !== 'findings');
  const Current = VIEWS[s.view];
  const { context } = s.loaded!;
  const simulated = round?.state.analysis.simulated && s.view !== 'evidence' && s.view !== 'history';
  return (
    <div className="app">
      <header className="nav">
        <span className="brand"><Logo />PointFlow</span>
        <span className="nav-context" title={context.title}>{context.product === 'jira' && `${context.key} `}{context.title}</span>
        <nav className="steps" aria-label="Steps">
          {STEPS.map(([v, label]) => <button key={v} disabled={!available(v)} aria-current={s.view === v || (v === 'evidence' && s.view === 'review') ? 'page' : undefined} onClick={() => s.go(v)}>{label}</button>)}
          <button aria-current={s.view === 'history' ? 'page' : undefined} onClick={() => s.go('history')}>History</button>
        </nav>
      </header>
      <div className="band">
        {s.preview && <p>Local preview with fictional data. Nothing reaches Atlassian or an AI model.</p>}
        {!s.preview && simulated && <p>Simulated. No AI model has looked at this evidence.</p>}
        {s.ai?.ready === false && <p>{s.ai.reason}</p>}
        {s.notice && <div className="notice" role="alert">{s.notice}<button className="link" onClick={() => s.notify(null)}>Dismiss</button></div>}
      </div>
      <main className="view" key={`${s.view}-${s.roundId}`}><Current /></main>
    </div>
  );
}
