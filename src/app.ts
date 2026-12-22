import type { ExportMode, RoundView, TaskView } from './shared/schema';
import type { AgentProvider } from './agent/provider';
import { AgentService } from './services/agentService';
import { ConfluenceService, WITHHELD, contextPage, docPages, originPage } from './services/confluenceService';
import { EvidenceService } from './services/evidenceService';
import { buildExport } from './services/exportService';
import { JiraService } from './services/jiraService';
import { OperationService } from './services/operationService';
import { type AtlassianClient, type Clock, type Job, type KV, UserError } from './services/ports';
import { TaskService } from './services/taskService';

export interface AppDeps {
  kv: KV;
  client: AtlassianClient;
  clock: Clock;
  provider: () => AgentProvider;
  push: (job: Job) => Promise<void>;
  dailyLimit: number;
}
type Payload = Record<string, any>;

/** Site links are only ever used for display; anything that is not a plain https origin is dropped. */
const site = (v: unknown) => (typeof v === 'string' && /^https:\/\/[a-z0-9.-]+$/i.test(v) ? v : '');
const str = (v: unknown, name: string) => {
  if (typeof v !== 'string' || !v || v.length > 200) throw new UserError(`Missing ${name}.`);
  return v;
};
/** The history list checks the newest tasks' source pages. Older Confluence origins stay withheld there until opened. */
const LIST_CHECKS = 25;

/** Every action the UI can take. The account id comes from Forge's verified context, never from the payload. */
export function createApp(deps: AppDeps) {
  const { kv, client, clock } = deps;
  const tasks = new TaskService(kv, clock);
  const evidence = new EvidenceService(kv);
  const ops = new OperationService(kv, clock);
  const confluence = new ConfluenceService(client);
  const jira = new JiraService(client, ops, tasks, evidence, clock);
  const agent = new AgentService(kv, clock, tasks, evidence, confluence, deps.provider, deps.push, deps.dailyLimit);

  const where = (accountId: string, p: Payload) => ({ accountId, taskId: str(p.taskId, 'task'), roundId: str(p.roundId, 'round') });

  /**
   * Every response that carries a task goes through here. Stored Confluence titles, links, page text and passages
   * are only included while Confluence confirms, for this user and on this request, that the page still opens.
   * Storage is never rewritten, so restoring access brings the original history back.
   */
  async function view(accountId: string, taskId: string): Promise<TaskView> {
    const task = await tasks.get(accountId, taskId);
    const stored = await Promise.all(
      task.rounds.map(async (r): Promise<RoundView> => {
        const [round, state, operations] = await Promise.all([tasks.round(accountId, taskId, r.id), tasks.state(accountId, taskId, r.id), ops.list(accountId, taskId, r.id)]);
        return { round, state, operations };
      }),
    );
    const open = await confluence.openPages([...originPage(task.origin), ...stored.flatMap(({ round, state }) => [...contextPage(round.context), ...docPages(state.docs)])]);
    const originRevoked = task.origin?.product === 'confluence' && !open.has(task.origin.key);
    // Propagate revoked Confluence source access to rounds that link to or reference markers owned by a revoked round (P1).
    const taintedIds = new Set<string>();
    const revokedMarkers = new Set<number>();
    for (const { round } of stored) {
      const ownRevoked = round.context?.product === 'confluence' && !open.has(round.context.id);
      const linkedRevoked = (round.relation === 'correction' || round.relation === 'restoration') && !!round.linkedRoundId && taintedIds.has(round.linkedRoundId);
      const refRevoked = round.referencedMarkers.some((m) => revokedMarkers.has(m));
      if (ownRevoked || linkedRevoked || refRevoked) {
        taintedIds.add(round.id);
        for (const m of round.markers) revokedMarkers.add(m.number);
      }
    }
    return {
      task: {
        ...task,
        title: originRevoked || taintedIds.size > 0 ? WITHHELD : task.title,
        origin: ConfluenceService.origin(task.origin, open),
      },
      rounds: stored.map(({ round, state, operations }) => {
        const tainted = taintedIds.has(round.id);
        const analysis = agent.current(state.analysis);
        return {
          round: { ...round, context: ConfluenceService.context(round.context, open) },
          operations,
          state: {
            ...state,
            analysis: tainted ? { ...analysis, status: 'failed' as const, result: null, error: WITHHELD } : analysis,
            answers: tainted ? [] : state.answers,
            decisions: tainted ? [] : state.decisions,
            jiraDraft: tainted ? null : state.jiraDraft,
            docs: state.docs && agent.current(ConfluenceService.withoutRevoked(state.docs, open)),
          },
        };
      }),
    };
  }
  async function canStillOpen(pageId: string) {
    return (await confluence.openPages([pageId])).has(pageId);
  }
  async function assertPagesAccessible(pageIds: Iterable<string>) {
    const ids = [...new Set(pageIds)];
    if (!ids.length) return;
    const open = await confluence.openPages(ids);
    if (ids.some((id) => !open.has(id))) {
      throw new UserError('You can no longer open the Confluence page this round depends on.', 'forbidden');
    }
  }
  async function dependentConfluencePages(a: string, taskId: string, relation: string, linkedRoundId: string | null, referencedMarkers: number[]): Promise<string[]> {
    let task;
    try {
      task = await tasks.get(a, taskId);
    } catch {
      return [];
    }
    const earlier = await Promise.all(task.rounds.map((r) => tasks.round(a, taskId, r.id)));
    const pages = new Set<string>();
    const refSet = new Set(referencedMarkers);
    for (const r of earlier) {
      if (r.context?.product !== 'confluence') continue;
      if ((relation === 'correction' || relation === 'restoration') && linkedRoundId === r.id) pages.add(r.context.id);
      if (r.markers.some((m) => refSet.has(m.number))) pages.add(r.context.id);
    }
    return [...pages];
  }
  async function assertSourceAccessible(a: string, taskId: string, roundId: string) {
    const r = await tasks.round(a, taskId, roundId);
    const deps = await dependentConfluencePages(a, taskId, r.relation, r.linkedRoundId, r.referencedMarkers);
    await assertPagesAccessible([...contextPage(r.context), ...deps]);
  }

  const actions = {
    async status() {
      try {
        return { ready: true as const, ...agent.describe() };
      } catch (e) {
        return { ready: false as const, reason: e instanceof UserError ? e.message : 'AI is not configured.' };
      }
    },
    loadContext: (_: string, p: Payload) =>
      p.product === 'confluence' ? confluence.context(str(p.id, 'page'), site(p.siteUrl)) : jira.context(str(p.id, 'issue'), site(p.siteUrl)),
    loadAttachment: (_: string, p: Payload) => (p.product === 'confluence' ? confluence.attachment(str(p.id, 'attachment')) : jira.attachment(str(p.id, 'attachment'))),

    uploadCrop: async (a: string, p: Payload) => {
      await evidence.save(a, str(p.assetId, 'image id'), p.base64);
      return { ok: true };
    },
    loadCrop: (a: string, p: Payload) => evidence.load(a, str(p.assetId, 'image id')),

    submitRound: async (a: string, p: Payload) => {
      const provider = agent.describe();
      if (p.round?.relation && p.round.relation !== 'initial' && typeof p.round.taskId === 'string') {
        const deps = await dependentConfluencePages(
          a,
          p.round.taskId,
          String(p.round.relation),
          typeof p.round.linkedRoundId === 'string' ? p.round.linkedRoundId : null,
          Array.isArray(p.round.referencedMarkers) ? p.round.referencedMarkers.filter((x: unknown): x is number => typeof x === 'number') : [],
        );
        await assertPagesAccessible(deps);
      }
      for (const ref of [...(p.round?.assets ?? []), ...(p.round?.contextShots ?? [])])
        if (!(await evidence.exists(a, String(ref.assetId)))) throw new UserError('An image did not finish uploading. Submit again.');
      await agent.reserve();
      const { round, state, isNew } = await tasks.submit(a, p.round, provider);
      if (isNew) await agent.startAnalysis({ accountId: a, taskId: round.taskId, roundId: round.id }, state.analysis.attemptId);
      return view(a, round.taskId);
    },
    retryAnalysis: async (a: string, p: Payload) => {
      const w = where(a, p);
      await assertSourceAccessible(a, w.taskId, w.roundId);
      await agent.startAnalysis(w);
      return view(a, w.taskId);
    },
    respond: async (a: string, p: Payload) => {
      const w = where(a, p);
      // Verify source access BEFORE mutating stored answers/decisions (P2 #2).
      await assertSourceAccessible(a, w.taskId, w.roundId);
      const { rerun } = await tasks.respond(a, w.taskId, w.roundId, p.answers, p.decisions);
      if (rerun) await agent.startAnalysis(w);
      return view(a, w.taskId);
    },

    listTasks: async (a: string) => {
      const list = await tasks.list(a);
      const open = await confluence.openPages([...new Set(list.flatMap((t) => originPage(t.origin)))].slice(0, LIST_CHECKS));
      return list.map((t) => {
        const originRevoked = t.origin?.product === 'confluence' && !open.has(t.origin.key);
        return { ...t, title: originRevoked ? WITHHELD : t.title, origin: ConfluenceService.origin(t.origin, open) };
      });
    },
    /** `recheck` is still accepted from older clients, but access is now checked on every read. */
    getTask: (a: string, p: Payload) => view(a, str(p.taskId, 'task')),

    jiraProjects: (_: string, p: Payload) => jira.projects(String(p.query ?? '').slice(0, 100)),
    jiraIssueTypes: (_: string, p: Payload) => jira.issueTypes(str(p.projectKey, 'project')),
    jiraDraft: async (a: string, p: Payload) => {
      const w = where(a, p);
      await assertSourceAccessible(a, w.taskId, w.roundId);
      const [round, state] = await Promise.all([tasks.round(a, w.taskId, w.roundId), tasks.state(a, w.taskId, w.roundId)]);
      return JiraService.draft(round, state);
    },
    createIssue: async (a: string, p: Payload) => {
      const w = where(a, p);
      // Mentioning the source page puts its stored title and link in front of everyone who can see the project.
      if (p.draft?.linkToSource === true) {
        const { context } = await tasks.round(a, w.taskId, w.roundId);
        if (context?.product === 'confluence' && !(await canStillOpen(context.id)))
          throw new UserError('You can no longer open the Confluence page this round came from, so it cannot be mentioned in Jira. Untick it and try again.', 'forbidden');
      }
      await jira.create(w, p.draft);
      return view(a, w.taskId);
    },
    retryExtras: async (a: string, p: Payload) => {
      await jira.finishExtras(where(a, p));
      return view(a, p.taskId);
    },
    checkOperation: async (a: string, p: Payload) => {
      await jira.reconcile(where(a, p), str(p.operationId, 'operation'));
      return view(a, p.taskId);
    },

    searchDocs: async (a: string, p: Payload) => {
      if (!Array.isArray(p.terms) || p.terms.some((t: unknown) => typeof t !== 'string' || t.length > 100)) throw new UserError('Search terms are not valid.');
      const w = where(a, p);
      // Checked before anything is fetched from Confluence.
      if (!(await tasks.round(a, w.taskId, w.roundId)).outputs.includes('confluence'))
        throw new UserError('Documentation was not chosen for this round, so Confluence is not searched. Start a new round that includes it.');
      await agent.startDocs(w, p.terms);
      return view(a, w.taskId);
    },
    reviewSuggestion: async (a: string, p: Payload) => {
      if (!['accepted', 'rejected', 'pending'].includes(p.review)) throw new UserError('Unknown review status.');
      const w = where(a, p);
      if (!(await tasks.round(a, w.taskId, w.roundId)).outputs.includes('confluence'))
        throw new UserError('Documentation was not chosen for this round.');
      const suggestionId = str(p.suggestionId, 'suggestion');
      // A suggestion for a page the user can no longer open is hidden from them, so it cannot be decided either.
      const page = (await tasks.state(a, w.taskId, w.roundId)).docs?.suggestions.find((s) => s.id === suggestionId)?.pageId;
      if (page !== undefined && !(await canStillOpen(page))) throw new UserError('You can no longer open the page this suggestion is for.', 'forbidden');
      await agent.reviewSuggestion(w, suggestionId, p.review);
      return view(a, w.taskId);
    },

    exportTask: async (a: string, p: Payload) => {
      const mode: ExportMode = p.mode === 'full' ? 'full' : 'quick';
      const taskId = str(p.taskId, 'task');
      await tasks.recordExport(a, taskId, mode);
      const full = await view(a, taskId);
      const ids = full.rounds.flatMap(({ round }) => [...round.assets, ...round.contextShots].map((x) => x.assetId));
      const extensions = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await evidence.extension(a, id)] as const)));
      return buildExport(full, mode, { extensions, siteUrl: site(p.siteUrl), now: clock.now(), screenshots: p.screenshots === true });
    },
  };

  return { actions, work: (job: Job) => agent.work(job) };
}
export type Actions = ReturnType<typeof createApp>['actions'];
export type ActionName = keyof Actions;
export type ActionResult<K extends ActionName> = Awaited<ReturnType<Actions[K]>>;
