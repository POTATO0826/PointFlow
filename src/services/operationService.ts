import type { Operation } from '../shared/schema';
import { type Clock, type KV, UserError } from './ports';

/** The request may have reached Atlassian, but we never saw the answer. Must not be treated as a failure. */
export class UncertainOutcome extends Error {}

type Where = { accountId: string; taskId: string; roundId: string };

/** Refuses a new attempt while the last one is still running or its outcome is still unknown. */
export function assertCanStart(previous: Operation | null) {
  if (previous?.status === 'pending') throw new UserError('This is already in progress.', 'conflict');
  if (previous?.status === 'uncertain' && !previous.retryAllowed)
    throw new UserError('The last attempt has an unknown outcome. Check Jira before trying again.', 'conflict');
}

interface TaskCreateClaim {
  roundId: string;
  token: string;
  attempt: number;
  at: string;
}

/**
 * Durable record of every external write. The record is created before the call is made,
 * so a crash or timeout leaves a visible "uncertain" entry instead of a silent gap.
 */
export class OperationService {
  constructor(private kv: KV, private clock: Clock) {}
  private prefix = (a: string, t: string, r: string) => `op:${a}:${t}:${r}:`;
  /** One per attempt. Creating it is what wins the attempt, so what it records can never come from a losing click. */
  private claim = (w: Where, id: string, attempt: number) => `lock:${this.prefix(w.accountId, w.taskId, w.roundId)}${id}:${attempt}`;
  /** Task-scoped atomic claim for jira.create owned by a unique attempt token (W1). */
  private taskCreateKey = (a: string, t: string) => `task-create:${a}:${t}`;
  private taskCreateAttemptKey = (a: string, t: string, r: string, attempt: number) => `task-create-attempt:${a}:${t}:${r}:${attempt}`;

  async claimTaskCreate(
    accountId: string,
    taskId: string,
    roundId: string,
    token: string,
    nextAttempt: number,
    allowSameRoundRetry: boolean,
  ): Promise<{ ok: true } | { ok: false; ownerRoundId: string | null; sameRound: boolean }> {
    const key = this.taskCreateKey(accountId, taskId);
    const record: TaskCreateClaim = { roundId, token, attempt: nextAttempt, at: this.clock.now().toISOString() };
    if (await this.kv.create(key, record)) return { ok: true };
    const existing = await this.kv.get<TaskCreateClaim>(key);
    if (existing?.roundId === roundId && allowSameRoundRetry && nextAttempt > (existing.attempt ?? 0)) {
      // Only one retry caller for this exact next attempt number can atomically take over the claim.
      if (await this.kv.create(this.taskCreateAttemptKey(accountId, taskId, roundId, nextAttempt), token)) {
        await this.kv.set(key, record);
        return { ok: true };
      }
    }
    return { ok: false, ownerRoundId: existing?.roundId ?? null, sameRound: existing?.roundId === roundId };
  }

  /** Releases the task-level create claim only if owned by the exact caller token (W1). */
  async releaseTaskCreate(accountId: string, taskId: string, token: string): Promise<void> {
    const key = this.taskCreateKey(accountId, taskId);
    const existing = await this.kv.get<TaskCreateClaim>(key);
    if (existing?.token === token) await this.kv.delete(key);
  }

  async list(accountId: string, taskId: string, roundId: string): Promise<Operation[]> {
    const rows = await this.kv.list<Operation>(this.prefix(accountId, taskId, roundId));
    return rows.map((r) => this.settle(r.value)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  /** "Pending" for longer than any Forge function can live means the process died mid-call. */
  private settle(op: Operation): Operation {
    const age = this.clock.now().getTime() - new Date(op.startedAt).getTime();
    return op.status === 'pending' && age > 40_000 ? { ...op, status: 'uncertain', error: op.error ?? 'PointFlow lost contact before Jira answered.' } : op;
  }

  async get(accountId: string, taskId: string, roundId: string, id: string): Promise<Operation | null> {
    const op = await this.kv.get<Operation>(this.prefix(accountId, taskId, roundId) + id);
    return op ? this.settle(op) : null;
  }

  async save(accountId: string, taskId: string, roundId: string, op: Operation): Promise<Operation> {
    await this.kv.set(this.prefix(accountId, taskId, roundId) + op.id, op);
    return op;
  }

  /**
   * Claims the operation atomically, runs it once, and records what happened. An intent, if given, is stored with
   * the claim, before the record and the call, so a later check knows exactly what this attempt sent.
   */
  async run<I>(
    where: Where,
    spec: { id: string; type: Operation['type']; label: string },
    call: () => Promise<{ key: string | null; url: string | null; verified: boolean }>,
    intent?: I,
  ): Promise<Operation> {
    const { accountId, taskId, roundId } = where;
    const previous = await this.get(accountId, taskId, roundId, spec.id);
    if (previous?.status === 'succeeded') return previous;
    assertCanStart(previous);

    const pending: Operation = {
      ...spec,
      status: 'pending',
      attempts: (previous?.attempts ?? 0) + 1,
      startedAt: this.clock.now().toISOString(),
      finishedAt: null,
      externalKey: null,
      externalUrl: null,
      error: null,
      retryAllowed: false,
      verified: false,
    };
    // One lock per attempt: two clicks on the same attempt cannot both get through.
    const claim = intent === undefined ? pending.startedAt : { at: pending.startedAt, intent };
    if (!(await this.kv.create(this.claim(where, spec.id, pending.attempts), claim))) throw new UserError('This is already in progress.', 'conflict');
    await this.save(accountId, taskId, roundId, pending);

    const finish = (patch: Partial<Operation>) =>
      this.save(accountId, taskId, roundId, { ...pending, ...patch, finishedAt: this.clock.now().toISOString() });
    let outcome: { key: string | null; url: string | null; verified: boolean };
    try {
      outcome = await call();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof UncertainOutcome) return await finish({ status: 'uncertain', error: message });
      const failed = await finish({ status: 'failed', error: message, retryAllowed: true });
      if ((e as Error).name === 'NEEDS_AUTHENTICATION_ERR') throw e; // Forge turns this into its consent prompt
      return failed;
    }
    // The remote write succeeded. Preserve the known key/url/verified state if storing success fails (W2).
    try {
      return await finish({ status: 'succeeded', externalKey: outcome.key, externalUrl: outcome.url, verified: outcome.verified });
    } catch {
      try {
        return await finish({
          status: 'uncertain',
          externalKey: outcome.key,
          externalUrl: outcome.url,
          verified: outcome.verified,
          retryAllowed: false,
          error: 'Jira accepted the request, but PointFlow could not save the result. Check Jira before trying again.',
        });
      } catch {
        throw new UserError('Jira accepted the request, but PointFlow could not save the result. Check Jira before trying again.', 'unavailable');
      }
    }
  }

  /** What an attempt set out to send, as stored with its claim. Null for attempts made before intents were kept. */
  async intent<I>(where: Where, id: string, attempt: number): Promise<I | null> {
    const claim = await this.kv.get<unknown>(this.claim(where, id, attempt));
    return claim !== null && typeof claim === 'object' && 'intent' in claim ? (claim as { intent: I }).intent : null;
  }
}
