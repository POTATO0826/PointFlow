import { JiraDraftSchema, type JiraDraft, type Operation, type Round, type RoundState, type SourceContext } from '../shared/schema';
import type { EvidenceService } from './evidenceService';
import { OperationService, UncertainOutcome } from './operationService';
import { type AtlassianClient, type Clock, type HttpRequest, type HttpResponse, type SafePath, UserError, path } from './ports';
import { adfDoc, adfSection, adfToText, clip } from './text';
import type { TaskService } from './taskService';

export const OPERATION_PROPERTY = 'pointflow-operation';
const CREATE_ID = 'jira-create';
const INDEX_LAG_MS = 90_000;
type Where = { accountId: string; taskId: string; roundId: string };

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
    const answered = state.answers
      .filter((x) => x.status === 'answered')
      .map((x) => `${a.questions.find((q) => q.id === x.questionId)?.question ?? 'Question'} ${x.text}`);
    const open = [...a.unknowns, ...a.questions.filter((q) => !state.answers.some((x) => x.questionId === q.id && x.status === 'answered')).map((q) => q.question)];
    return {
      summary: clip(a.taskSummary.replace(/\s+/g, ' '), 255),
      reported: a.reportedBehaviour ?? '',
      expected: a.expectedBehaviour ?? '',
      actual: a.observations.map((o) => `Marker ${o.marker}: ${o.observation}`).join('\n'),
      steps: a.reproductionSteps.join('\n'),
      environment: [...a.environment.map((e) => `${e.label}: ${e.value}`), ...answered].join('\n'),
      missing: [...new Set(open)].join('\n'),
      attachMarkers: round.markers.map((m) => m.number),
      linkToSource: round.context !== null,
    };
  }

  static description(d: JiraDraft, round: Round) {
    const page = d.linkToSource && round.context?.product === 'confluence' ? `\nFrom the Confluence page "${round.context.title}"${round.context.url ? `: ${round.context.url}` : ''}` : '';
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

  /** Creates the issue the user approved, at most once per round, then attaches evidence and links the source. */
  async create(where: Where, rawDraft: unknown): Promise<Operation[]> {
    const parsed = JiraDraftSchema.safeParse(rawDraft);
    if (!parsed.success) throw new UserError(parsed.error.issues[0].message);
    const draft = parsed.data;
    const round = await this.tasks.round(where.accountId, where.taskId, where.roundId);
    if (draft.attachMarkers.some((n) => !round.markers.some((m) => m.number === n))) throw new UserError('That marker is not part of this round.');

    const done = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (done?.status !== 'succeeded') {
      await this.checkCanCreate(draft);
      await this.tasks.patchState(where.accountId, where.taskId, where.roundId, (s) => ({ ...s, jiraDraft: draft }));
      const op = await this.ops.run(where, { id: CREATE_ID, type: 'jira.create', label: `Create issue in ${draft.projectKey}` }, async () => {
        const res = await this.write(path`/rest/api/3/issue`, {
          json: {
            fields: {
              project: { key: draft.projectKey },
              issuetype: { id: draft.issueTypeId },
              summary: draft.summary,
              description: JiraService.description(draft, round),
            },
            // Indexed by the jira:entityProperty module, so an unanswered request can be looked up afterwards.
            properties: [{ key: OPERATION_PROPERTY, value: { operationId: where.roundId } }],
          },
        });
        const { key } = await res.json<{ key: string }>();
        return { key, url: `/browse/${key}`, verified: await this.sees(key, (f) => f.summary === draft.summary) };
      });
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
    const issue = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (issue?.status !== 'succeeded' || !issue.externalKey) throw new UserError('Create the issue first.');
    const key = issue.externalKey;
    const round = await this.tasks.round(where.accountId, where.taskId, where.roundId);
    const { jiraDraft } = await this.tasks.state(where.accountId, where.taskId, where.roundId);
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
    const found = await this.lookUp(where, op);
    const at = this.clock.now();
    const waited = at.getTime() - new Date(op.startedAt).getTime();
    const settled = waited > INDEX_LAG_MS;
    await this.ops.save(
      where.accountId,
      where.taskId,
      where.roundId,
      found
        ? { ...op, status: 'succeeded', externalKey: found, externalUrl: `/browse/${found}`, error: null, verified: true, finishedAt: at.toISOString() }
        : {
            ...op,
            retryAllowed: settled,
            error: settled ? 'Checked Jira: nothing was created. You can try again.' : 'Not in Jira yet, but its search can lag. Check again in a minute.',
          },
    );
    if (found && op.type === 'jira.create') await this.finishExtras(where);
    return this.list(where);
  }

  private async lookUp(where: Where, op: Operation): Promise<string | null> {
    if (op.type === 'jira.create') {
      const body = await this.read(path`/rest/api/3/search/jql`, {
        method: 'POST',
        json: { jql: `issue.property[${OPERATION_PROPERTY}].operationId = "${where.roundId}"`, maxResults: 2, fields: ['summary'] },
      });
      return body.issues?.[0]?.key ?? null;
    }
    const issue = await this.ops.get(where.accountId, where.taskId, where.roundId, CREATE_ID);
    if (!issue?.externalKey) return null;
    const body = await this.read(path`/rest/api/3/issue/${issue.externalKey}?fields=attachment,issuelinks`);
    if (op.type === 'jira.attach') {
      const stem = attachmentName(Number(op.id.split('-').pop()), '').replace(/\.\w+$/, '');
      return (body.fields.attachment ?? []).some((a: any) => a.filename.startsWith(`${stem}.`)) ? issue.externalKey : null;
    }
    const target = (await this.tasks.round(where.accountId, where.taskId, where.roundId)).context?.key;
    return linksTo(body.fields, target) ? target! : null;
  }
}

const linksTo = (fields: any, target?: string) => (fields.issuelinks ?? []).some((l: any) => (l.inwardIssue ?? l.outwardIssue)?.key === target);
const attachmentName = (n: number, mediaType: string) => `pointflow-marker-${n}.${mediaType === 'image/jpeg' ? 'jpg' : 'png'}`;
