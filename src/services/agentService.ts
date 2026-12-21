import type { AnalysisState, DocReviewState, RoundState } from '../shared/schema';
import type { AgentProvider } from '../agent/provider';
import type { ConfluenceService } from './confluenceService';
import type { EvidenceService } from './evidenceService';
import { type Clock, type Job, type KV, UserError } from './ports';
import type { TaskService } from './taskService';

const STALE_MS = 6 * 60_000;
type Where = { accountId: string; taskId: string; roundId: string };

export class AgentService {
  constructor(
    private kv: KV,
    private clock: Clock,
    private tasks: TaskService,
    private evidence: EvidenceService,
    private confluence: ConfluenceService,
    /** Built on first use so a missing key is reported on submission, not on page load. */
    private provider: () => AgentProvider,
    private push: (job: Job) => Promise<void>,
    private dailyLimit: number,
  ) {}

  describe() {
    const { name, simulated } = this.provider();
    return { name, simulated };
  }

  /** Caps model calls per site per day, because the app owner pays for them. */
  async reserve() {
    const key = `usage:${this.clock.now().toISOString().slice(0, 10)}`;
    const used = (await this.kv.get<number>(key)) ?? 0;
    if (used >= this.dailyLimit) throw new UserError(`This site has used its ${this.dailyLimit} AI requests for today. It resets at midnight UTC.`, 'unavailable');
    await this.kv.set(key, used + 1);
  }

  async startAnalysis(w: Where, attemptId?: string) {
    const { name, simulated } = this.describe();
    const id = attemptId ?? this.clock.id();
    if (!attemptId) {
      const { analysis } = await this.tasks.state(w.accountId, w.taskId, w.roundId);
      if (this.current(analysis).status === 'running') throw new UserError('An analysis is already running.', 'conflict');
      await this.reserve();
      await this.patchAnalysis(w, (a) => ({ ...a, status: 'queued', attemptId: id, startedAt: this.now(), finishedAt: null, provider: name, simulated, error: null }));
    }
    await this.push({ kind: 'analysis', ...w, attemptId: id });
  }

  /** Searches Confluence as the user, stores the passages, then queues the comparison. */
  async startDocs(w: Where, terms: string[]): Promise<RoundState> {
    const { name, simulated } = this.describe();
    const state = await this.tasks.state(w.accountId, w.taskId, w.roundId);
    if (!state.analysis.result) throw new UserError('Wait for the analysis to finish.');
    if (state.docs && ['queued', 'running'].includes(this.current(state.docs).status)) throw new UserError('A documentation check is already running.', 'conflict');
    const { context } = await this.tasks.round(w.accountId, w.taskId, w.roundId);
    const found = await this.confluence.search(terms, context?.product === 'confluence' ? context.id : undefined);
    const base: DocReviewState = {
      status: 'queued', attemptId: this.clock.id(), terms, startedAt: this.now(), finishedAt: null, provider: name, simulated,
      pages: [], passages: [], suggestions: [], note: null, error: null, withheld: 0,
    };
    const docs: DocReviewState =
      found.outcome === 'found'
        ? { ...base, pages: found.pages, passages: found.passages }
        : { ...base, status: found.outcome, finishedAt: this.now(), error: found.outcome === 'no_access' ? found.reason : null };
    if (docs.status === 'queued') await this.reserve();
    const next = await this.tasks.patchState(w.accountId, w.taskId, w.roundId, (s) => ({ ...s, docs }));
    if (docs.status === 'queued') await this.push({ kind: 'docs', ...w, attemptId: docs.attemptId });
    return next;
  }

  async reviewSuggestion(w: Where, suggestionId: string, review: 'accepted' | 'rejected' | 'pending') {
    return this.tasks.patchState(w.accountId, w.taskId, w.roundId, (s) => {
      if (!s.docs?.suggestions.some((x) => x.id === suggestionId)) throw new UserError('Suggestion not found.', 'not_found');
      const suggestions = s.docs.suggestions.map((x) => (x.id === suggestionId ? { ...x, review, reviewedAt: review === 'pending' ? null : this.now() } : x));
      return { ...s, docs: { ...s.docs, suggestions } };
    });
  }

  /** Queue consumer. Runs without a user session, so it only touches what was approved and stored earlier. */
  async work(job: Job): Promise<void> {
    const state = await this.tasks.state(job.accountId, job.taskId, job.roundId);
    const target = job.kind === 'analysis' ? state.analysis : state.docs;
    // A redelivered or superseded event must not run the model again.
    if (!target || target.attemptId !== job.attemptId || target.status !== 'queued') return;
    await (job.kind === 'analysis' ? this.analyse(job, state) : this.reviewDocs(job));
  }

  private async analyse(job: Job, state: RoundState) {
    await this.patchAnalysis(job, (a) => ({ ...a, status: 'running' }));
    try {
      const { accountId, taskId, roundId } = job;
      const round = await this.tasks.round(accountId, taskId, roundId);
      const task = await this.tasks.get(accountId, taskId);
      const earlier = await Promise.all(task.rounds.filter((r) => r.number < round.number).map((r) => this.tasks.round(accountId, taskId, r.id)));
      const refs = round.referencedMarkers.flatMap((n) => earlier.flatMap((r) => r.assets.filter((a) => a.marker === n)));
      const crops = await Promise.all([...round.assets, ...refs].map(async (a) => ({ marker: a.marker, asset: await this.evidence.load(accountId, a.assetId) })));
      const contextShots = await Promise.all(
        round.contextShots.map(async (s) => ({ name: round.images.find((i) => i.id === s.imageId)?.name ?? 'screenshot', asset: await this.evidence.load(accountId, s.assetId) })),
      );
      const history = await Promise.all(earlier.map(async (r) => ({ round: r, result: (await this.tasks.state(accountId, taskId, r.id)).analysis.result })));
      const previous = state.analysis.result;
      const result = await this.provider().analyse({
        round, crops, contextShots, history,
        answers: state.answers.map((a) => ({ ...a, question: previous?.questions.find((q) => q.id === a.questionId)?.question ?? '' })),
        decisions: state.decisions.map((d) => ({ ...d, conflict: previous?.conflicts.find((c) => c.id === d.conflictId)?.description ?? '' })),
      });
      await this.patchAnalysis(job, (a) => ({ ...a, status: 'done', result, provider: this.provider().name, finishedAt: this.now() }));
      if (round.number === 1) await this.tasks.setTitle(accountId, taskId, result.taskSummary);
    } catch (e) {
      await this.patchAnalysis(job, (a) => ({ ...a, status: 'failed', error: friendly(e), finishedAt: this.now() }));
    }
  }

  private async reviewDocs(job: Job) {
    const { accountId, taskId, roundId } = job;
    const patch = (change: Partial<DocReviewState>) =>
      this.tasks.patchState(accountId, taskId, roundId, (s) => (s.docs?.attemptId === job.attemptId ? { ...s, docs: { ...s.docs, ...change } } : s));
    try {
      const state = await patch({ status: 'running' });
      const docs = state.docs!;
      const round = await this.tasks.round(accountId, taskId, roundId);
      const out = await this.provider().reviewDocs({ round, analysis: state.analysis.result!, pages: docs.pages, passages: docs.passages });
      const suggestions = out.suggestions.map((s, i) => ({
        id: `s${i + 1}`, passageId: s.passageId, pageId: docs.passages.find((p) => p.id === s.passageId)!.pageId,
        original: s.originalQuote, replacement: s.replacement, reason: s.reason, markers: s.markers, review: 'pending' as const, reviewedAt: null,
      }));
      await patch({ status: 'done', suggestions, note: out.note, provider: this.provider().name, finishedAt: this.now() });
    } catch (e) {
      await patch({ status: 'failed', error: friendly(e), finishedAt: this.now() });
    }
  }

  /** A run that never reported back is shown as failed instead of spinning forever. */
  current<T extends AnalysisState | DocReviewState>(run: T): T {
    const stale = (run.status === 'queued' || run.status === 'running') && this.clock.now().getTime() - new Date(run.startedAt).getTime() > STALE_MS;
    return stale ? { ...run, status: 'failed', error: 'The analysis stopped without finishing. Try again.' } : run;
  }

  private now = () => this.clock.now().toISOString();
  private patchAnalysis = (w: Where, change: (a: AnalysisState) => AnalysisState) =>
    this.tasks.patchState(w.accountId, w.taskId, w.roundId, (s) => ({ ...s, analysis: change(s.analysis) }));
}

function friendly(e: unknown): string {
  if (e instanceof UserError) return e.message;
  console.error('Agent run failed', e instanceof Error ? e.name : 'unknown');
  return 'The analysis failed unexpectedly. Try again.';
}
