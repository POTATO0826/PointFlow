import type { Operation } from '../shared/schema';
import { type Clock, type KV, UserError } from './ports';

/** The request may have reached Atlassian, but we never saw the answer. Must not be treated as a failure. */
export class UncertainOutcome extends Error {}

/**
 * Durable record of every external write. The record is created before the call is made,
 * so a crash or timeout leaves a visible "uncertain" entry instead of a silent gap.
 */
export class OperationService {
  constructor(private kv: KV, private clock: Clock) {}
  private prefix = (a: string, t: string, r: string) => `op:${a}:${t}:${r}:`;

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

  /** Claims the operation atomically, runs it once, and records what happened. */
  async run(
    where: { accountId: string; taskId: string; roundId: string },
    spec: { id: string; type: Operation['type']; label: string },
    call: () => Promise<{ key: string | null; url: string | null; verified: boolean }>,
  ): Promise<Operation> {
    const { accountId, taskId, roundId } = where;
    const key = this.prefix(accountId, taskId, roundId) + spec.id;
    const previous = await this.get(accountId, taskId, roundId, spec.id);
    if (previous?.status === 'succeeded') return previous;
    if (previous?.status === 'pending') throw new UserError('This is already in progress.', 'conflict');
    if (previous?.status === 'uncertain' && !previous.retryAllowed)
      throw new UserError('The last attempt has an unknown outcome. Check Jira before trying again.', 'conflict');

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
    if (!(await this.kv.create(`lock:${key}:${pending.attempts}`, pending.startedAt))) throw new UserError('This is already in progress.', 'conflict');
    await this.save(accountId, taskId, roundId, pending);

    const finish = (patch: Partial<Operation>) =>
      this.save(accountId, taskId, roundId, { ...pending, ...patch, finishedAt: this.clock.now().toISOString() });
    try {
      const { key: externalKey, url: externalUrl, verified } = await call();
      return await finish({ status: 'succeeded', externalKey, externalUrl, verified });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (e instanceof UncertainOutcome) return await finish({ status: 'uncertain', error: message });
      const failed = await finish({ status: 'failed', error: message, retryAllowed: true });
      if ((e as Error).name === 'NEEDS_AUTHENTICATION_ERR') throw e; // Forge turns this into its consent prompt
      return failed;
    }
  }
}
