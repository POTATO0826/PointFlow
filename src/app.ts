import type { ExportMode, RoundView, TaskView } from './shared/schema';
import type { AgentProvider } from './agent/provider';
import { AgentService } from './services/agentService';
import { ConfluenceService } from './services/confluenceService';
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

  async function view(accountId: string, taskId: string, recheckAccess: boolean): Promise<TaskView> {
    const task = await tasks.get(accountId, taskId);
    const rounds = await Promise.all(
      task.rounds.map(async (r): Promise<RoundView> => {
        const [round, state, operations] = await Promise.all([tasks.round(accountId, taskId, r.id), tasks.state(accountId, taskId, r.id), ops.list(accountId, taskId, r.id)]);
        const docs = recheckAccess ? await confluence.withoutRevoked(state.docs) : state.docs;
        return { round, operations, state: { ...state, analysis: agent.current(state.analysis), docs: docs && agent.current(docs) } };
      }),
    );
    return { task, rounds };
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
      for (const ref of [...(p.round?.assets ?? []), ...(p.round?.contextShots ?? [])])
        if (!(await evidence.exists(a, String(ref.assetId)))) throw new UserError('An image did not finish uploading. Submit again.');
      await agent.reserve();
      const { round, state, isNew } = await tasks.submit(a, p.round, provider);
      if (isNew) await agent.startAnalysis({ accountId: a, taskId: round.taskId, roundId: round.id }, state.analysis.attemptId);
      return view(a, round.taskId, false);
    },
    retryAnalysis: async (a: string, p: Payload) => {
      await agent.startAnalysis(where(a, p));
      return view(a, p.taskId, false);
    },
    respond: async (a: string, p: Payload) => {
      const w = where(a, p);
      const { rerun } = await tasks.respond(a, w.taskId, w.roundId, p.answers, p.decisions);
      if (rerun) await agent.startAnalysis(w);
      return view(a, w.taskId, false);
    },

    listTasks: (a: string) => tasks.list(a),
    getTask: (a: string, p: Payload) => view(a, str(p.taskId, 'task'), p.recheck === true),

    jiraProjects: (_: string, p: Payload) => jira.projects(String(p.query ?? '').slice(0, 100)),
    jiraIssueTypes: (_: string, p: Payload) => jira.issueTypes(str(p.projectKey, 'project')),
    jiraDraft: async (a: string, p: Payload) => {
      const w = where(a, p);
      const [round, state] = await Promise.all([tasks.round(a, w.taskId, w.roundId), tasks.state(a, w.taskId, w.roundId)]);
      return JiraService.draft(round, state);
    },
    createIssue: async (a: string, p: Payload) => {
      await jira.create(where(a, p), p.draft);
      return view(a, p.taskId, false);
    },
    retryExtras: async (a: string, p: Payload) => {
      await jira.finishExtras(where(a, p));
      return view(a, p.taskId, false);
    },
    checkOperation: async (a: string, p: Payload) => {
      await jira.reconcile(where(a, p), str(p.operationId, 'operation'));
      return view(a, p.taskId, false);
    },

    searchDocs: async (a: string, p: Payload) => {
      if (!Array.isArray(p.terms) || p.terms.some((t: unknown) => typeof t !== 'string' || t.length > 100)) throw new UserError('Search terms are not valid.');
      await agent.startDocs(where(a, p), p.terms);
      return view(a, p.taskId, false);
    },
    reviewSuggestion: async (a: string, p: Payload) => {
      if (!['accepted', 'rejected', 'pending'].includes(p.review)) throw new UserError('Unknown review status.');
      await agent.reviewSuggestion(where(a, p), str(p.suggestionId, 'suggestion'), p.review);
      return view(a, p.taskId, false);
    },

    exportTask: async (a: string, p: Payload) => {
      const mode: ExportMode = p.mode === 'full' ? 'full' : 'quick';
      const taskId = str(p.taskId, 'task');
      await tasks.recordExport(a, taskId, mode);
      const full = await view(a, taskId, true);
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
