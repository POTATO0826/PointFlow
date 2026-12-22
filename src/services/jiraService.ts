import { JiraDraftSchema, type JiraDraft, type Operation, type Round, type RoundState, type SourceContext } from '../shared/schema';
import type { EvidenceService } from './evidenceService';
import { OperationService, UncertainOutcome, assertCanStart } from './operationService';
import { type AtlassianClient, type Clock, type HttpRequest, type HttpResponse, type SafePath, UserError, path } from './ports';
import { adfDoc, adfSection, adfToText, clip } from './text';
import type { TaskService } from './taskService';

export const OPERATION_PROPERTY = 'pointflow-operation';
const CREATE_ID = 'jira-create';
const INDEX_LAG_MS = 90_000;
type Where = { accountId: string; taskId: string; roundId: string };

interface CreateIntent {
  requestId: string;
  draft: JiraDraft;
}

type LookupResult =
  | { kind: 'found'; key: string }
  | { kind: 'none' }
  | { kind: 'ambiguous'; message: string };

export interface SourceAttachment {
  id: string;
  name: string;
  size: number;
}
export interface SourceComment {
  id: string;
  author: string;
  text: string;
}
export interface LoadedContext {
  context: SourceContext;
  /** Comments the user may choose to include. Internal and restricted ones are never offered. */
  comments: SourceComment[];
  hiddenComments: number;
  attachments: SourceAttachment[];
}

const readError = async (res: HttpResponse): Promise<string> => {
  try {
    const body = await res.json();
    return [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {}), body.message].filter(Boolean).join(' ') || `Jira answered ${res.status}.`;
  } catch {
    return `Jira answered ${res.status}.`;
  }
};

const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function dedupeItems(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normText(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export class JiraService {
  constructor(
    private client: AtlassianClient,
    private ops: OperationService,
    private tasks: TaskService,
    private evidence: EvidenceService,
    private clock: Clock,
  ) {}

  private async read<T = any>(p: SafePath, req?: HttpRequest): Promise<T> {
    const res = await this.client.jira(p, req);
    if (res.status === 404) throw new UserError('Jira could not find that, or you do not have access to it.', 'not_found');
    if (res.status === 401 || res.status === 403) throw new UserError('You do not have permission to do that in Jira.', 'forbidden');
    if (res.status >= 400) throw new UserError(await readError(res), 'unavailable');
    return res.json<T>();
  }

  /** A write. Anything that leaves the outcome unknown becomes UncertainOutcome, never a plain failure. */
  private async write(p: SafePath, req: HttpRequest): Promise<HttpResponse> {
    let res: HttpResponse;
    try {
      res = await this.client.jira(p, { method: 'POST', timeoutMs: 15_000, ...req });
    } catch (e) {
      if ((e as Error).name === 'NEEDS_AUTHENTICATION_ERR') throw e;
      throw new UncertainOutcome('Jira did not answer in time. The change may or may not have been made.');
    }
    if (res.status >= 500 || res.status === 408) throw new UncertainOutcome(`Jira answered ${res.status}. The change may or may not have been made.`);
    if (res.status >= 400) throw new Error(await readError(res));
    return res;
  }

  async context(issueId: string, siteUrl: string): Promise<LoadedContext> {
    const issue = await this.read(path`/rest/api/3/issue/${issueId}?fields=summary,description,attachment,comment`);
    const all: any[] = issue.fields.comment?.comments ?? [];
    const open = all.filter((c) => c.jsdPublic !== false && !c.visibility);
    return {
      comments: open.slice(-20).map((c) => ({ id: String(c.id), author: c.author?.displayName ?? 'Someone', text: clip(adfToText(c.body).trim(), 2000) })),
      hiddenComments: all.length - open.length,
      context: {
        product: 'jira',
        id: String(issue.id),
        key: issue.key,
        title: clip(issue.fields.summary ?? issue.key, 500),
        url: siteUrl ? `${siteUrl}/browse/${issue.key}` : '',
        text: clip(adfToText(issue.fields.description).trim(), 8000),
      },
      attachments: (issue.fields.attachment ?? [])
        .filter((a: any) => /^image\/(png|jpe?g)$/.test(a.mimeType))
        .map((a: any) => ({ id: String(a.id), name: a.filename, size: a.size })),
    };
  }

  async attachment(id: string): Promise<{ mediaType: string; base64: string }> {
    const meta = await this.read(path`/rest/api/3/attachment/${id}`);
    if (!/^image\/(png|jpe?g)$/.test(meta.mimeType)) throw new UserError('Only PNG and JPEG attachments can be opened.');
    if (meta.size > 3_500_000) throw new UserError('That attachment is over 3.5 MB. Download it and add it as a file instead.');
    const res = await this.client.jira(path`/rest/api/3/attachment/content/${id}?redirect=false`);
    if (res.status >= 400) throw new UserError('Jira would not return that attachment.', 'unavailable');
    return { mediaType: meta.mimeType, base64: await res.base64() };
  }

  async projects(query: string): Promise<{ key: string; name: string }[]> {
    const body = await this.read(path`/rest/api/3/project/search?action=create&maxResults=50&orderBy=name&query=${query}`);
    return body.values.map((p: any) => ({ key: p.key, name: p.name }));
  }

  async issueTypes(projectKey: string): Promise<{ id: string; name: string }[]> {
    const body = await this.read(path`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=100`);
    return (body.issueTypes ?? body.values ?? []).filter((t: any) => !t.subtask).map((t: any) => ({ id: String(t.id), name: t.name }));
  }

  static draft(round: Round, state: RoundState): Omit<JiraDraft, 'projectKey' | 'issueTypeId'> {
    const a = state.analysis.result;
    if (!a) throw new UserError('Wait for the analysis to finish.');
    const questionText = (x: RoundState['answers'][number]) =>
      a.questions.find((q) => q.id === x.questionId)?.question ?? (x as { question?: string }).question ?? 'Question';
    const answered = state.answers
      .filter((x) => x.status === 'answered')
      .map((x) => `${questionText(x)} ${x.text}`);
    const priorUnanswered = state.answers
      .filter((x) => x.status !== 'answered' && !a.questions.some((q) => q.id === x.questionId))
      .map((x) => (x as { question?: string }).question ?? '')
      .filter(Boolean);
    const open = [
      ...a.unknowns,
      ...a.questions.filter((q) => !state.answers.some((x) => x.questionId === q.id && x.status === 'answered')).map((q) => q.question),
      ...priorUnanswered,
    ];
    return {
      summary: clip(a.taskSummary.replace(/\s+/g, ' '), 255),
      reported: a.reportedBehaviour ?? '',
      expected: a.expectedBehaviour ?? '',
      actual: a.observations.map((o) => `Marker ${o.marker}: ${o.observation}`).join('\n'),
      steps: a.reproductionSteps.join('\n'),
      environment: [...a.environment.map((e) => `${e.label}: ${e.value}`), ...answered].join('\n'),
      missing: dedupeItems(open).join('\n'),
      attachMarkers: round.markers.map((m) => m.number),
      linkToSource: round.context !== null,
    };
  }

  static description(d: JiraDraft, round: Round) {
    const page =
      d.linkToSource && round.context?.product === 'confluence'
        ? `\nFrom the Confluence page${round.context.title ? ` "${round.context.title}"` : ''}${round.context.url ? `: ${round.context.url}` : ''}`
        : '';
    return adfDoc(
      adfSection('Reported behaviour', d.reported),
      adfSection('Expected behaviour', d.expected),
      adfSection('Visible in the evidence', d.actual, 'bulletList'),
      adfSection('Steps to reproduce', d.steps, 'orderedList'),
      adfSection('Environment', d.environment, 'bulletList'),
      adfSection('Not known yet', d.missing, 'bulletList'),
      adfSection('Source', `Prepared in PointFlow and approved by the reporter. Task ${round.taskId}, round ${round.number}.${page}`),
    );
  }

  private async assertReadyToWrite(where: Where): Promise<RoundState> {
    const state = await this.tasks.state(where.accountId, where.taskId, where.roundId);
    if (state.analysis.status !== 'done' || !state.analysis.result) {
      throw new UserError('Wait for the analysis to finish before writing to Jira.', 'conflict');
    }
    const undecided = state.analysis.result.conflicts.filter(
      (c) => !state.decisions.some((d) => d.conflictId === c.id && d.decision.trim().length > 0),
    );
    if (undecided.length) {
      throw new UserError('Decide the conflicting instructions before writing to Jira.', 'conflict');
    }
    return state;
  }

  private async assertNoOtherTaskIssue(where: Where): Promise<void> {
    const task = await this.tasks.get(where.accountId, where.taskId);
    for (const r of task.rounds) {
      if (r.id === where.roundId) continue;
      const op = await this.ops.get(where.accountId, where.taskId, r.id, CREATE_ID);
      if (!op || op.status === 'failed') continue;
      if (op.status === 'succeeded' && op.externalKey) {
        throw new UserError(`Round ${r.number} already created ${op.externalKey} for this task.`, 'conflict');
      }
      throw new UserError(`Round ${r.number} has an unconfirmed Jira issue. Check Jira in round ${r.number} first.`, 'conflict');
    }
  }

  /** Creates the issue the user approved, at most once per task, then attaches evidence and links the source. */
  async create(where: Where, rawDraft: unknown): Promise<Operation[]> {
    const parsed = JiraDraftSchema.safeParse(rawDraft);
    if (!parsed.success) throw new UserError(parsed.error.issues[0].message);
    const draft = parsed.data;
    const round = await this.tasks.round(where.accountId, where.taskId, where.roundId);
    if (!round.outputs.includes('jira')) throw new UserError('Jira was not selected for this round.');
    if (draft.attachMarkers.some((n) => !round.markers.some((m) => m.number === n))) throw new UserError('That marker is not part of this round.');
    await this.assertReadyToWrite(where);

    let current = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (current?.status === 'uncertain' && current.retryAllowed) {
      // Re-check Jira right before a retry in case a lagged index just caught up.
      await this.reconcile(where, CREATE_ID);
      current = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    }
    if (current?.status !== 'succeeded') {
      assertCanStart(current);
      await this.assertNoOtherTaskIssue(where);
      const claimToken = this.clock.id();
      const nextAttempt = (current?.attempts ?? 0) + 1;
      const allowSameRoundRetry = current?.status === 'uncertain' && current.retryAllowed;
      const claimed = await this.ops.claimTaskCreate(where.accountId, where.taskId, where.roundId, claimToken, nextAttempt, allowSameRoundRetry);
      if (!claimed.ok) {
        if (claimed.sameRound) throw new UserError('This is already in progress.', 'conflict');
        const task = await this.tasks.get(where.accountId, where.taskId);
        const owner = task.rounds.find((r) => r.id === claimed.ownerRoundId);
        const ownerOp = claimed.ownerRoundId ? await this.ops.get(where.accountId, where.taskId, claimed.ownerRoundId, CREATE_ID) : null;
        if (ownerOp?.status === 'succeeded' && ownerOp.externalKey && owner) {
          throw new UserError(`Round ${owner.number} already created ${ownerOp.externalKey} for this task.`, 'conflict');
        }
        throw new UserError(
          owner ? `Round ${owner.number} already started creating the Jira issue for this task. Check round ${owner.number} first.` : 'Another round already started creating the Jira issue for this task.',
          'conflict',
        );
      }
      const hadUncertain = current?.status === 'uncertain';
      try {
        await this.checkCanCreate(draft);
      } catch (e) {
        if (!hadUncertain) await this.ops.releaseTaskCreate(where.accountId, where.taskId, claimToken);
        throw e;
      }
      const intent: CreateIntent = { requestId: this.clock.id(), draft };
      let op: Operation;
      try {
        op = await this.ops.run(
          where,
          { id: CREATE_ID, type: 'jira.create', label: `Create issue in ${draft.projectKey}` },
          async () => {
            await this.tasks.patchState(where.accountId, where.taskId, where.roundId, (s) => ({ ...s, jiraDraft: draft }));
            const res = await this.write(path`/rest/api/3/issue`, {
              json: {
                fields: {
                  project: { key: draft.projectKey },
                  issuetype: { id: draft.issueTypeId },
                  summary: draft.summary,
                  description: JiraService.description(draft, round),
                },
                // Indexed by the jira:entityProperty module, so an unanswered request can be looked up afterwards.
                properties: [{ key: OPERATION_PROPERTY, value: { operationId: intent.requestId } }],
              },
            });
            let key: string | undefined;
            try {
              key = (await res.json<{ key?: string }>())?.key;
            } catch {
              throw new UncertainOutcome('Jira accepted the request, but PointFlow could not read the issue key.');
            }
            if (!key) throw new UncertainOutcome('Jira accepted the request, but did not return an issue key.');
            return { key, url: `/browse/${key}`, verified: await this.sees(key, (f) => f.summary === draft.summary) };
          },
          intent,
        );
      } catch (e) {
        // Release only if we own the token and the attempt did not leave an uncertain/pending remote write.
        const latest = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
        if (!hadUncertain && (!latest || latest.status === 'failed')) {
          await this.ops.releaseTaskCreate(where.accountId, where.taskId, claimToken);
        }
        throw e;
      }
      if (op.status === 'failed') {
        await this.ops.releaseTaskCreate(where.accountId, where.taskId, claimToken);
        return this.list(where);
      }
      if (op.status !== 'succeeded') return this.list(where);
    }
    await this.finishExtras(where);
    return this.list(where);
  }

  private list = (w: Where) => this.ops.list(w.accountId, w.taskId, w.roundId);

  private async checkCanCreate(draft: JiraDraft) {
    const perms = await this.read(path`/rest/api/3/mypermissions?projectKey=${draft.projectKey}&permissions=CREATE_ISSUES`);
    if (!perms.permissions?.CREATE_ISSUES?.havePermission) throw new UserError(`You cannot create issues in ${draft.projectKey}.`, 'forbidden');
    const meta = await this.read(path`/rest/api/3/issue/createmeta/${draft.projectKey}/issuetypes/${draft.issueTypeId}?maxResults=200`);
    const supplied = new Set(['project', 'issuetype', 'summary', 'description', 'reporter']);
    const fields: any[] = meta.fields ?? meta.values ?? [];
    const missing = fields.filter((f) => f.required && !f.hasDefaultValue && !supplied.has(f.fieldId ?? f.key));
    if (missing.length) throw new UserError(`${draft.projectKey} also requires ${missing.map((f) => f.name).join(', ')} for this issue type. Choose another issue type or project.`);
  }

  /** Attachments and the link are separate operations, so one failing never puts the created issue at risk. */
  async finishExtras(where: Where): Promise<void> {
    const round = await this.tasks.round(where.accountId, where.taskId, where.roundId);
    if (!round.outputs.includes('jira')) throw new UserError('Jira was not selected for this round.');
    const state = await this.assertReadyToWrite(where);
    const issue = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (issue?.status !== 'succeeded' || !issue.externalKey) throw new UserError('Create the issue first.');
    const key = issue.externalKey;
    const intent = await this.ops.intent<CreateIntent>(where, CREATE_ID, issue.attempts);
    const jiraDraft = intent?.draft ?? state.jiraDraft;
    if (!jiraDraft) return;

    const existing = await this.list(where);
    const settled = (id: string) => existing.some((o) => o.id === id && (o.status === 'succeeded' || o.status === 'pending' || (o.status === 'uncertain' && !o.retryAllowed)));

    const attach = jiraDraft.attachMarkers.filter((n) => !settled(`jira-attach-${n}`)).map(async (n) => {
      const ref = round.assets.find((a) => a.marker === n)!;
      await this.ops.run(where, { id: `jira-attach-${n}`, type: 'jira.attach', label: `Attach marker ${n}` }, async () => {
        const asset = await this.evidence.load(where.accountId, ref.assetId);
        await this.write(path`/rest/api/3/issue/${key}/attachments`, { file: { name: attachmentName(n, asset.mediaType), type: asset.mediaType, base64: asset.base64 } });
        const stem = `pointflow-marker-${n}.`;
        return { key, url: null, verified: await this.sees(key, (f) => (f.attachment ?? []).some((a: any) => a.filename.startsWith(stem))) };
      });
    });
    const link =
      jiraDraft.linkToSource && round.context?.product === 'jira' && !settled('jira-link')
        ? [
            this.ops.run(where, { id: 'jira-link', type: 'jira.link', label: `Link to ${round.context.key}` }, async () => {
              await this.write(path`/rest/api/3/issueLink`, { json: { type: { name: 'Relates' }, inwardIssue: { key }, outwardIssue: { key: round.context!.key } } });
              const target = round.context!.key;
              return { key: target, url: `/browse/${target}`, verified: await this.sees(key, (f) => linksTo(f, target)) };
            }),
          ]
        : [];
    await Promise.allSettled([...attach, ...link]);
  }

  /** Reads the issue back. False means "not confirmed", not "wrong". */
  private async sees(key: string, test: (fields: any) => boolean): Promise<boolean> {
    try {
      const res = await this.client.jira(path`/rest/api/3/issue/${key}?fields=summary,attachment,issuelinks`, { timeoutMs: 6_000 });
      return res.status < 400 && test((await res.json()).fields);
    } catch {
      return false;
    }
  }

  /** Looks in Jira for the result of an operation whose answer never arrived. */
  async reconcile(where: Where, operationId: string): Promise<Operation[]> {
    const op = await this.ops.get(where.accountId, where.taskId, where.roundId, operationId);
    if (!op) throw new UserError('Operation not found.', 'not_found');
    if (op.status !== 'uncertain') return this.list(where);
    const result = await this.lookUp(where, op);
    const at = this.clock.now();
    const waited = at.getTime() - new Date(op.startedAt).getTime();
    const settled = waited > INDEX_LAG_MS;
    if (result.kind === 'found') {
      await this.ops.save(where.accountId, where.taskId, where.roundId, {
        ...op, status: 'succeeded', externalKey: result.key, externalUrl: `/browse/${result.key}`, error: null, verified: true, retryAllowed: false, finishedAt: at.toISOString(),
      });
      if (op.type === 'jira.create') await this.finishExtras(where);
    } else if (result.kind === 'ambiguous') {
      await this.ops.save(where.accountId, where.taskId, where.roundId, {
        ...op,
        externalKey: op.externalKey,
        externalUrl: op.externalUrl,
        retryAllowed: false,
        error: result.message,
      });
    } else if (op.externalKey) {
      // Jira already accepted this key; an empty search must never unlock a duplicate retry (W2).
      await this.ops.save(where.accountId, where.taskId, where.roundId, {
        ...op,
        retryAllowed: false,
        error: `Jira already accepted ${op.externalKey}, but PointFlow could not confirm it yet. Check Jira before trying again.`,
      });
    } else {
      await this.ops.save(where.accountId, where.taskId, where.roundId, {
        ...op,
        retryAllowed: settled,
        error: settled ? 'Checked Jira: nothing was created. You can try again.' : 'Not in Jira yet, but its search can lag. Check again in a minute.',
      });
    }
    return this.list(where);
  }

  private async lookUp(where: Where, op: Operation): Promise<LookupResult> {
    if (op.type === 'jira.create') {
      const intent = await this.ops.intent<CreateIntent>(where, CREATE_ID, op.attempts);
      const round = await this.tasks.round(where.accountId, where.taskId, where.roundId);
      const approved = intent?.draft ?? (await this.tasks.state(where.accountId, where.taskId, where.roundId)).jiraDraft;
      if (op.externalKey) {
        // Known key from an accepted create whose final KV save failed (W2): verify by key directly, never via empty JQL.
        try {
          const readback = await this.read(path`/rest/api/3/issue/${op.externalKey}?fields=project,issuetype,summary,description`);
          if (matchesTarget(readback?.fields, approved, round)) return { kind: 'found', key: op.externalKey };
        } catch {
          // Fall through to ambiguous without allowing retry.
        }
        return { kind: 'ambiguous', message: `Jira already accepted ${op.externalKey}, but PointFlow could not confirm it on readback. Check Jira before trying again.` };
      }
      const lookupId = intent?.requestId ?? where.roundId;
      const body = await this.read(path`/rest/api/3/search/jql`, {
        method: 'POST',
        json: { jql: `issue.property[${OPERATION_PROPERTY}].operationId = "${lookupId}"`, maxResults: 5, fields: ['summary'] },
      });
      if (!body || !Array.isArray(body.issues)) {
        return { kind: 'ambiguous', message: 'Jira returned an incomplete search response. Check Jira before trying again.' };
      }
      const hits: { key?: string }[] = body.issues;
      if (!hits.length) return { kind: 'none' };
      if (hits.length > 1) {
        const keys = hits.map((i) => i.key ?? 'unknown').join(', ');
        return { kind: 'ambiguous', message: `Jira returned multiple issues (${keys}) for this request. Check Jira before trying again.` };
      }
      const key = hits[0]?.key;
      if (typeof key !== 'string' || !key) {
        return { kind: 'ambiguous', message: 'Jira returned an incomplete search hit. Check Jira before trying again.' };
      }
      const readback = await this.read(path`/rest/api/3/issue/${key}?fields=project,issuetype,summary,description`);
      if (!matchesTarget(readback?.fields, approved, round)) {
        return { kind: 'ambiguous', message: `Jira returned ${key}, which could not be confirmed as this task's issue. Check Jira before trying again.` };
      }
      return { kind: 'found', key };
    }
    const issue = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (!issue?.externalKey) return { kind: 'none' };
    const body = await this.read(path`/rest/api/3/issue/${issue.externalKey}?fields=attachment,issuelinks`);
    if (op.type === 'jira.attach') {
      const stem = attachmentName(Number(op.id.split('-').pop()), '').replace(/\.\w+$/, '');
      return (body.fields.attachment ?? []).some((a: any) => a.filename.startsWith(`${stem}.`)) ? { kind: 'found', key: issue.externalKey } : { kind: 'none' };
    }
    const target = (await this.tasks.round(where.accountId, where.taskId, where.roundId)).context?.key;
    return linksTo(body.fields, target) ? { kind: 'found', key: target! } : { kind: 'none' };
  }
}

function matchesTarget(fields: any, draft: JiraDraft | null, round: Round): boolean {
  if (!fields || typeof fields !== 'object') return false;
  if (draft) {
    if (fields.summary !== draft.summary) return false;
    if (fields.project?.key !== draft.projectKey) return false;
    if (String(fields.issuetype?.id ?? '') !== draft.issueTypeId) return false;
  }
  const sourceMarker = `Task ${round.taskId}, round ${round.number}.`;
  if (!fields.description || !adfToText(fields.description).includes(sourceMarker)) return false;
  return true;
}

const linksTo = (fields: any, target?: string) => (fields.issuelinks ?? []).some((l: any) => (l.inwardIssue ?? l.outwardIssue)?.key === target);
const attachmentName = (n: number, mediaType: string) => `pointflow-marker-${n}.${mediaType === 'image/jpeg' ? 'jpg' : 'png'}`;
