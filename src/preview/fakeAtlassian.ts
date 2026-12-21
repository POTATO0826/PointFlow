import type { AtlassianClient, Clock, HttpRequest, HttpResponse, KV } from '../services/ports';

/** In-memory stand-ins for tests and the local preview. All people, issues and pages here are fictional. */
export function memoryKv(): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const copy = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
  return {
    data,
    get: async <T>(k: string) => copy(data.get(k)) as T | undefined,
    set: async (k, v) => void data.set(k, copy(v)),
    create: async (k, v) => (data.has(k) ? false : (data.set(k, copy(v)), true)),
    delete: async (k) => void data.delete(k),
    list: async <T>(prefix: string) => [...data].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: copy(value) as T })),
  };
}

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: object[]) => ({ type: 'doc', version: 1, content });

interface FakePage {
  id: string;
  title: string;
  version: number;
  body: string;
  restricted?: boolean;
}
type Issue = { id: string; key: string; fields: any; properties: { key: string; value: any }[] };

export class FakeAtlassian implements AtlassianClient {
  calls: { product: 'jira' | 'confluence'; method: string; path: string; json?: any }[] = [];
  issues: Issue[] = [
    {
      id: '10007', key: 'SUP-7', properties: [],
      fields: {
        summary: 'Customer cannot export the monthly report',
        description: doc(p('Customer followed the export guide but could not find the Export button on the toolbar.')),
        attachment: [], issuelinks: [],
        comment: {
          comments: [
            { id: '1', author: { displayName: 'Dana (customer)' }, jsdPublic: true, body: doc(p('I found Export under More. Safari fails after I click it. Chrome works.')) },
            { id: '2', author: { displayName: 'Support lead' }, jsdPublic: false, body: doc(p('PRIVATE NOTE: customer is up for renewal, handle with care.')) },
          ],
        },
      },
    },
  ];
  pages: FakePage[] = [
    { id: '81', title: 'Export a report', version: 12, body: '<h2>Download a file</h2><ol><li><p>Open the report.</p></li><li><p>Click <strong>Export</strong> on the toolbar.</p></li><li><p>Choose CSV or PDF.</p></li></ol>' },
    { id: '82', title: 'Release notes 3.1', version: 2, body: '<p>In version 3.1 the Export button was added to the toolbar.</p>' },
    { id: '83', title: 'Acquisition plan (restricted)', version: 1, body: '<p>Export the customer list before the announcement.</p>', restricted: true },
  ];
  canCreate = true;
  requiredField: string | null = null;
  searchStatus = 200;
  /** Next issue creation: 'timeout-after' creates it but loses the answer, 'timeout-before' never reaches Jira. */
  createMode: 'ok' | 'timeout-after' | 'timeout-before' | 'reject' = 'ok';
  linkStatus = 201;
  readBack = true;

  constructor(private latencyMs = 0) {}

  private res(status: number, body: any = {}): HttpResponse {
    return { status, contentType: 'application/json', json: async () => structuredClone(body), base64: async () => '' };
  }
  private async log(product: 'jira' | 'confluence', path: string, req?: HttpRequest) {
    this.calls.push({ product, method: req?.method ?? 'GET', path, json: req?.json });
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  jira = async ({ value }: { value: string }, req?: HttpRequest): Promise<HttpResponse> => {
    await this.log('jira', value, req);
    const [route, query = ''] = value.split('?');
    const params = new URLSearchParams(query);
    const part = route.split('/').map(decodeURIComponent);
    if (route === '/rest/api/3/project/search') return this.res(200, { values: [{ key: 'APP', name: 'App engineering' }, { key: 'SUP', name: 'Customer support' }].filter((x) => x.name.toLowerCase().includes((params.get('query') ?? '').toLowerCase())) });
    if (route === '/rest/api/3/mypermissions') return this.res(200, { permissions: { CREATE_ISSUES: { havePermission: this.canCreate } } });
    if (/createmeta\/[^/]+\/issuetypes$/.test(route)) return this.res(200, { issueTypes: [{ id: '10001', name: 'Bug' }, { id: '10002', name: 'Task' }, { id: '10003', name: 'Sub-task', subtask: true }] });
    if (/createmeta\/[^/]+\/issuetypes\/\d+$/.test(route))
      return this.res(200, { fields: [{ fieldId: 'summary', name: 'Summary', required: true }, ...(this.requiredField ? [{ fieldId: 'customfield_1', name: this.requiredField, required: true, hasDefaultValue: false }] : [])] });
    if (route === '/rest/api/3/search/jql') {
      const id = /operationId = "([^"]+)"/.exec((req!.json as any).jql)?.[1];
      return this.res(200, { issues: this.issues.filter((i) => i.properties.some((x) => x.value.operationId === id)).map((i) => ({ key: i.key })) });
    }
    if (route === '/rest/api/3/issueLink') {
      if (this.linkStatus < 400) {
        const { inwardIssue, outwardIssue } = req!.json as any;
        this.issues.find((i) => i.key === inwardIssue.key)?.fields.issuelinks.push({ outwardIssue: { key: outwardIssue.key } });
      }
      return this.res(this.linkStatus, { errorMessages: ['Linking is disabled.'] });
    }
    if (route === '/rest/api/3/issue' && req?.method === 'POST') {
      if (this.createMode === 'timeout-before') throw new Error('Request timed out');
      if (this.createMode === 'reject') return this.res(400, { errors: { summary: 'Summary is not allowed.' } });
      const body = req.json as any;
      const n = 42 + this.issues.length - 1;
      const issue: Issue = { id: String(10000 + n), key: `${body.fields.project.key}-${n}`, fields: { ...body.fields, attachment: [], issuelinks: [] }, properties: body.properties };
      this.issues.push(issue);
      if (this.createMode === 'timeout-after') throw new Error('Request timed out');
      return this.res(201, { id: issue.id, key: issue.key });
    }
    const issue = this.issues.find((i) => i.key === part[5] || i.id === part[5]);
    if (part[4] === 'issue' && !issue) return this.res(404);
    if (part[6] === 'attachments') {
      issue!.fields.attachment.push({ id: String(this.calls.length), filename: req!.file!.name, mimeType: req!.file!.type, size: req!.file!.base64.length });
      return this.res(200, []);
    }
    if (part[4] === 'issue') return this.readBack ? this.res(200, issue) : this.res(503);
    return this.res(404);
  };

  confluence = async ({ value }: { value: string }, req?: HttpRequest): Promise<HttpResponse> => {
    await this.log('confluence', value, req);
    const [route, query = ''] = value.split('?');
    if (route === '/wiki/rest/api/search') {
      if (this.searchStatus !== 200) return this.res(this.searchStatus);
      const terms = [...(new URLSearchParams(query).get('cql') ?? '').matchAll(/text ~ "([^"]+)"/g)].map((m) => m[1].toLowerCase());
      const hits = this.pages.filter((x) => !x.restricted && terms.some((t) => `${x.title} ${x.body}`.toLowerCase().includes(t)));
      return this.res(200, { results: hits.map((h) => ({ content: { id: h.id } })) });
    }
    const id = /pages\/([^/]+)/.exec(route)?.[1];
    const page = this.pages.find((x) => x.id === id);
    if (!page || page.restricted) return this.res(404);
    if (route.endsWith('/attachments')) return this.res(200, { results: [] });
    return this.res(200, { id: page.id, title: page.title, version: { number: page.version }, body: { storage: { value: page.body } }, _links: { webui: `/spaces/HELP/pages/${page.id}` } });
  };
}

export function testClock(start = '2026-12-21T08:00:00Z'): Clock & { advance(ms: number): void } {
  let t = new Date(start).getTime();
  let n = 0;
  return { now: () => new Date(t), id: () => `id-${++n}`, advance: (ms) => void (t += ms) };
}
