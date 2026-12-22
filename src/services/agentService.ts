import type { Analysis, AnalysisState, ConflictDecision, DocReviewState, Round, RoundState } from '../shared/schema';
import type { AgentProvider } from '../agent/provider';
import type { ConfluenceService } from './confluenceService';
import type { EvidenceService } from './evidenceService';
import { type Clock, type Job, type KV, UserError } from './ports';
import type { TaskService } from './taskService';

const STALE_MS = 6 * 60_000;
type Where = { accountId: string; taskId: string; roundId: string };

const validDecisions = (ds: ConflictDecision[]) => ds.filter((d) => d.decision.trim().length > 0);
const conflictKey = (c: { description: string; instructionIds?: string[] }) =>
  `${[...(c.instructionIds ?? [])].sort().join(',')}|${c.description}`;

function nextId(prefix: 'q' | 'c', used: Set<string>): string {
  for (let i = 1; i < 100; i++) {
    const id = `${prefix}${i}`;
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  return `${prefix}99`;
}

function mergeAnalysis(result: Analysis, state: RoundState): Analysis {
  const previous = state.analysis.result;
  const decisions = validDecisions(state.decisions);
  const decidedIds = new Set(decisions.map((d) => d.conflictId));
  const decidedKeys = new Set(decisions.filter((d) => d.description).map((d) => conflictKey({ description: d.description!, instructionIds: d.instructionIds })));
  const undecidedPrev = (previous?.conflicts ?? []).filter((old) => !decidedIds.has(old.id));

  // Pre-reserve all historical, carried, and incoming conflict ids before allocating replacements (H3/H1).
  const usedConflictIds = new Set<string>([
    ...decidedIds,
    ...undecidedPrev.map((c) => c.id),
    ...result.conflicts.map((c) => c.id),
  ]);
  const conflicts: Analysis['conflicts'] = [];
  const seenConflictKeys = new Set<string>();
  const finalConflictIds = new Set<string>();

  for (const old of undecidedPrev) {
    seenConflictKeys.add(conflictKey(old));
    finalConflictIds.add(old.id);
    conflicts.push(old);
  }
  for (const c of result.conflicts) {
    const key = conflictKey(c);
    if (decidedKeys.has(key) || seenConflictKeys.has(key)) continue;
    const collides = decidedIds.has(c.id) || finalConflictIds.has(c.id);
    const id = collides ? nextId('c', usedConflictIds) : c.id;
    usedConflictIds.add(id);
    finalConflictIds.add(id);
    seenConflictKeys.add(key);
    conflicts.push({ ...c, id });
  }

  // Pre-reserve all historical and incoming question ids before allocating replacements so two questions never share an id (H3).
  const usedQuestionIds = new Set<string>([
    ...state.answers.map((a) => a.questionId),
    ...result.questions.map((q) => q.id),
  ]);
  const finalQuestionIds = new Set<string>();
  const questions = result.questions.map((q) => {
    const prior = state.answers.find((a) => a.questionId === q.id);
    const collides = (prior !== undefined && (!prior.question || prior.question !== q.question)) || finalQuestionIds.has(q.id);
    const id = collides ? nextId('q', usedQuestionIds) : q.id;
    usedQuestionIds.add(id);
    finalQuestionIds.add(id);
    return { ...q, id };
  });

  // Preserve skipped/unknown facts when a rerun drops earlier questions.
  const openQuestionTexts = new Set(questions.map((q) => q.question));
  const unknowns = [...result.unknowns];
  for (const a of state.answers) {
    if (a.status === 'answered' || !a.question) continue;
    if (!unknowns.includes(a.question) && !openQuestionTexts.has(a.question)) unknowns.push(a.question);
  }

  return { ...result, conflicts, questions, unknowns };
}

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
      const startedAt = this.now();
      await this.tasks.registerAttempt(w.accountId, w.taskId, w.roundId, { attemptId: id, startedAt, provider: name, simulated });
      await this.patchAnalysis(w, (a) => ({ ...a, status: 'queued', attemptId: id, startedAt, finishedAt: null, provider: name, simulated, error: null }));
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

  /** Matches Review.tsx disclosure: include only the explicit correction/restoration target or rounds that own a referenced marker (H4). */
  private async selectHistory(accountId: string, taskId: string, round: Round, earlier: Round[]): Promise<{ round: Round; result: Analysis | null }[]> {
    const refSet = new Set(round.referencedMarkers);
    const out: { round: Round; result: Analysis | null }[] = [];
    for (const r of earlier) {
      if (round.relation === 'correction' && round.linkedRoundId === r.id) {
        out.push({ round: r, result: (await this.tasks.state(accountId, taskId, r.id)).analysis.result });
        continue;
      }
      if (round.relation === 'restoration') {
        if (round.linkedRoundId !== r.id) continue;
        const instructions = refSet.size ? r.instructions.filter((i) => i.markers.some((m) => refSet.has(m))) : r.instructions;
        if (instructions.length) out.push({ round: { ...r, instructions }, result: null });
        continue;
      }
      if (!refSet.size) continue;
      // Only include rounds that actually own one of the referenced markers, never undisclosed intervening rounds.
      const owned = new Set(r.markers.map((m) => m.number).filter((n) => refSet.has(n)));
      if (!owned.size) continue;
      const instructions = r.instructions.filter((i) => i.markers.some((m) => owned.has(m)));
      if (instructions.length) out.push({ round: { ...r, instructions }, result: null });
    }
    return out;
  }

  private async isLatest(job: Job): Promise<boolean> {
    const latest = await this.tasks.latestAttempt(job.accountId, job.taskId, job.roundId);
    return !latest || latest.attemptId === job.attemptId;
  }

  private async analyse(job: Job, state: RoundState) {
    const patch = async (change: (a: AnalysisState) => AnalysisState) => {
      if (!(await this.isLatest(job))) return null;
      return this.tasks.patchState(job.accountId, job.taskId, job.roundId, (s) =>
        s.analysis.attemptId === job.attemptId ? { ...s, analysis: change(s.analysis) } : s,
      );
    };
    await patch((a) => ({ ...a, status: 'running' }));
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
      const history = await this.selectHistory(accountId, taskId, round, earlier);
      const previous = state.analysis.result;
      const activeProvider = this.provider();
      const rawResult = await activeProvider.analyse({
        round, crops, contextShots, history,
        answers: state.answers.map((a) => ({ ...a, question: a.question ?? previous?.questions.find((q) => q.id === a.questionId)?.question ?? '' })),
        decisions: validDecisions(state.decisions).map((d) => ({ ...d, conflict: d.description ?? previous?.conflicts.find((c) => c.id === d.conflictId)?.description ?? '' })),
      });
      const result = mergeAnalysis(rawResult, state);
      const finishedAt = this.now();
      const providerName = activeProvider.name;
      await this.tasks.recordAttemptOutcome(accountId, taskId, roundId, job.attemptId, {
        status: 'done', result, provider: providerName, finishedAt, error: null, ...(round.number === 1 ? { title: result.taskSummary } : {}),
      });
      const saved = await patch((a) => ({ ...a, status: 'done', result, provider: providerName, finishedAt }));
      if (saved && saved.analysis.attemptId === job.attemptId && (await this.isLatest(job)) && round.number === 1) {
        await this.tasks.setTitle(accountId, taskId, result.taskSummary);
      }
    } catch (e) {
      const error = friendly(e);
      const finishedAt = this.now();
      await this.tasks.recordAttemptOutcome(job.accountId, job.taskId, job.roundId, job.attemptId, {
        status: 'failed', result: null, provider: state.analysis.provider, finishedAt, error,
      });
      await patch((a) => ({ ...a, status: 'failed', error, finishedAt }));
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
      const activeProvider = this.provider();
      const out = await activeProvider.reviewDocs({ round, analysis: state.analysis.result!, pages: docs.pages, passages: docs.passages });
      const suggestions = out.suggestions.map((s, i) => ({
        id: `s${i + 1}`, passageId: s.passageId, pageId: docs.passages.find((p) => p.id === s.passageId)!.pageId,
        original: s.originalQuote, replacement: s.replacement, reason: s.reason, markers: s.markers, review: 'pending' as const, reviewedAt: null,
      }));
      await patch({ status: 'done', suggestions, note: out.note, provider: activeProvider.name, finishedAt: this.now() });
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
