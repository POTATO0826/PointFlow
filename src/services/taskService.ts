import {
  AnswerSchema,
  ConflictDecisionSchema,
  SubmitRoundSchema,
  type ExportMode,
  type Round,
  type RoundState,
  type TaskMeta,
} from '../shared/schema';
import { type Clock, type KV, UserError } from './ports';

/** Keys start with the account id, so one user can never address another user's task. */
const taskKey = (a: string, t: string) => `task:${a}:${t}`;
const roundKey = (a: string, t: string, r: string) => `round:${a}:${t}:${r}`;
const stateKey = (a: string, t: string, r: string) => `state:${a}:${t}:${r}`;

export class TaskService {
  constructor(private kv: KV, private clock: Clock) {}

  async list(accountId: string): Promise<TaskMeta[]> {
    const rows = await this.kv.list<TaskMeta>(`task:${accountId}:`);
    return rows.map((r) => r.value).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(accountId: string, taskId: string): Promise<TaskMeta> {
    const task = await this.kv.get<TaskMeta>(taskKey(accountId, taskId));
    if (!task) throw new UserError('Task not found.', 'not_found');
    return task;
  }

  async round(accountId: string, taskId: string, roundId: string): Promise<Round> {
    const round = await this.kv.get<Round>(roundKey(accountId, taskId, roundId));
    if (!round) throw new UserError('Round not found.', 'not_found');
    return round;
  }

  async state(accountId: string, taskId: string, roundId: string): Promise<RoundState> {
    const state = await this.kv.get<RoundState>(stateKey(accountId, taskId, roundId));
    if (!state) throw new UserError('Round not found.', 'not_found');
    return state;
  }

  async patchState(accountId: string, taskId: string, roundId: string, change: (s: RoundState) => RoundState): Promise<RoundState> {
    const next = change(await this.state(accountId, taskId, roundId));
    await this.kv.set(stateKey(accountId, taskId, roundId), next);
    return next;
  }

  /** Stores an immutable round. Submitting the same round id twice returns the first one instead of adding another. */
  async submit(accountId: string, raw: unknown, provider: { name: string; simulated: boolean }): Promise<{ round: Round; state: RoundState; isNew: boolean }> {
    const parsed = SubmitRoundSchema.safeParse(raw);
    if (!parsed.success) throw new UserError(`Submission is not valid: ${parsed.error.issues[0].message}`);
    const { taskId, roundId, ...input } = parsed.data;
    const existing = await this.kv.get<TaskMeta>(taskKey(accountId, taskId));

    if (existing?.rounds.some((r) => r.id === roundId))
      return { round: await this.round(accountId, taskId, roundId), state: await this.state(accountId, taskId, roundId), isNew: false };

    const earlier = existing ? await Promise.all(existing.rounds.map((r) => this.round(accountId, taskId, r.id))) : [];
    this.checkMarkers(input, existing?.nextMarker ?? 1, earlier);
    if (existing && input.relation === 'initial') throw new UserError('This task already has a first round.');
    if (!existing && input.relation !== 'initial') throw new UserError('Task not found.', 'not_found');
    if (input.relation !== 'initial' && !existing!.rounds.some((r) => r.id === input.linkedRoundId))
      throw new UserError('A later round must link to an earlier one.');

    const at = this.clock.now().toISOString();
    const number = (existing?.rounds.length ?? 0) + 1;
    const round: Round = { ...input, id: roundId, taskId, number, submittedAt: at, submittedBy: accountId };
    const state: RoundState = {
      analysis: { status: 'queued', attemptId: this.clock.id(), startedAt: at, finishedAt: null, provider: provider.name, simulated: provider.simulated, result: null, error: null },
      answers: [],
      decisions: [],
      jiraDraft: null,
      docs: null,
    };
    if (!(await this.kv.create(roundKey(accountId, taskId, roundId), round)))
      return { round: await this.round(accountId, taskId, roundId), state: await this.state(accountId, taskId, roundId), isNew: false };
    await this.kv.set(stateKey(accountId, taskId, roundId), state);

    const used = [...input.markers.map((m) => m.number), ...input.deletedNumbers];
    const entry = { id: roundId, number, relation: input.relation, linkedRoundId: input.linkedRoundId, submittedAt: at };
    await this.kv.set<TaskMeta>(taskKey(accountId, taskId), {
      id: taskId,
      title: existing?.title ?? input.instructions[0].text.slice(0, 120),
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
      createdBy: accountId,
      nextMarker: Math.max(existing?.nextMarker ?? 1, ...used.map((n) => n + 1)),
      origin: existing?.origin ?? (input.context && { product: input.context.product, key: input.context.key, title: input.context.title, url: input.context.url }),
      rounds: [...(existing?.rounds ?? []), entry],
      exports: existing?.exports ?? [],
    });
    return { round, state, isNew: true };
  }

  /** The browser assigns numbers while drawing; the server is what guarantees they are never reused. */
  private checkMarkers(input: Omit<Round, 'id' | 'taskId' | 'number' | 'submittedAt' | 'submittedBy'>, nextMarker: number, earlier: Round[]) {
    const own = input.markers.map((m) => m.number);
    const issued = [...own, ...input.deletedNumbers];
    if (new Set(issued).size !== issued.length) throw new UserError('Two markers share a number.');
    const reused = issued.filter((n) => n < nextMarker);
    if (reused.length) throw new UserError(`Marker ${reused.join(', ')} was already used in this task. Marker numbers are permanent.`, 'conflict');
    const past = new Set(earlier.flatMap((r) => r.markers.map((m) => m.number)));
    const unknownRef = input.referencedMarkers.filter((n) => !past.has(n));
    if (unknownRef.length) throw new UserError(`Marker ${unknownRef.join(', ')} is not in an earlier round.`);
    const valid = new Set([...own, ...input.referencedMarkers]);
    if (input.instructions.some((i) => i.markers.some((n) => !valid.has(n)))) throw new UserError('An instruction points at a marker that was not submitted.');
    if (input.markers.some((m) => !input.images.some((i) => i.id === m.imageId))) throw new UserError('A marker points at a screenshot that was not submitted.');
    if (own.some((n) => !input.assets.some((a) => a.marker === n))) throw new UserError('A marker is missing its cropped image.');
    if (!valid.size) throw new UserError('Mark at least one region.');
  }

  async setTitle(accountId: string, taskId: string, title: string) {
    const task = await this.get(accountId, taskId);
    await this.kv.set(taskKey(accountId, taskId), { ...task, title, updatedAt: this.clock.now().toISOString() });
  }

  async recordExport(accountId: string, taskId: string, mode: ExportMode) {
    const task = await this.get(accountId, taskId);
    const next = { ...task, exports: [...task.exports, { mode, at: this.clock.now().toISOString() }].slice(-50) };
    await this.kv.set(taskKey(accountId, taskId), next);
    return next;
  }

  /** Records answers and conflict decisions. Skipped stays skipped: it is never read as agreement. */
  async respond(accountId: string, taskId: string, roundId: string, rawAnswers: unknown, rawDecisions: unknown): Promise<{ state: RoundState; rerun: boolean }> {
    const answers = AnswerSchema.array().max(8).safeParse(rawAnswers);
    const decisions = ConflictDecisionSchema.array().max(8).safeParse(rawDecisions);
    if (!answers.success || !decisions.success) throw new UserError('Answers are not valid.');
    const before = await this.state(accountId, taskId, roundId);
    if (before.analysis.status !== 'done' || !before.analysis.result) throw new UserError('Wait for the analysis to finish.');
    const questions = new Set(before.analysis.result.questions.map((q) => q.id));
    const conflicts = new Set(before.analysis.result.conflicts.map((c) => c.id));
    if (answers.data.some((a) => !questions.has(a.questionId)) || decisions.data.some((d) => !conflicts.has(d.conflictId)))
      throw new UserError('That question is no longer open.');
    if (answers.data.some((a) => a.status === 'answered' && !a.text.trim())) throw new UserError('Write an answer, or choose Skip.');
    // Only new information justifies another model call.
    const rerun = decisions.data.length > 0 || answers.data.some((a) => a.status === 'answered');
    const state = await this.patchState(accountId, taskId, roundId, (s) => ({ ...s, answers: answers.data, decisions: decisions.data }));
    return { state, rerun };
  }
}
