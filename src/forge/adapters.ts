import api, { assumeTrustedRoute } from '@forge/api';
import { Queue } from '@forge/events';
import { WhereConditions, kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import type { AgentProvider } from '../agent/provider';
import { createPiProvider } from '../agent/piProvider';
import { simulatedProvider } from '../agent/simulatedProvider';
import { type AtlassianClient, type Clock, type HttpRequest, type HttpResponse, type Job, type KV, type SafePath, UserError } from '../services/ports';

export const forgeKv: KV = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  async create(key, value) {
    try {
      await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
      return true;
    } catch (e) {
      // Only "already there" means false. Anything else is a real storage failure.
      if ((await kvs.get(key)) !== undefined) return false;
      throw e;
    }
  },
  delete: (key) => kvs.delete(key),
  async list<T>(prefix: string) {
    const rows: { key: string; value: T }[] = [];
    let cursor: string | undefined;
    do {
      let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(50);
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany<T>();
      rows.push(...page.results.map((r) => ({ key: r.key, value: r.value })));
      cursor = page.nextCursor;
    } while (cursor && rows.length < 500);
    return rows;
  },
};

export const clock: Clock = { now: () => new Date(), id: () => randomUUID() };

function multipart(file: NonNullable<HttpRequest['file']>) {
  const boundary = `pointflow-${randomUUID()}`;
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`;
  return { boundary, body: Buffer.concat([Buffer.from(head), Buffer.from(file.base64, 'base64'), Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}

async function send(request: (route: any, init: any) => Promise<any>, p: SafePath, req: HttpRequest = {}): Promise<HttpResponse> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: string | Buffer | undefined;
  if (req.file) {
    const m = multipart(req.file);
    headers['Content-Type'] = `multipart/form-data; boundary=${m.boundary}`;
    headers['X-Atlassian-Token'] = 'no-check';
    body = m.body;
  } else if (req.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(req.json);
  }
  if (/\/(content|download)\b/.test(p.value.split('?')[0])) delete headers.Accept;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Request timed out')), req.timeoutMs ?? 20_000);
  });
  try {
    // Safe: every dynamic part was encoded by the `path` tag.
    const res = await Promise.race([request(assumeTrustedRoute(p.value), { method: req.method ?? 'GET', headers, body }), timeout]);
    return {
      status: res.status,
      contentType: (res.headers.get('content-type') ?? '').split(';')[0],
      json: () => res.json(),
      base64: async () => Buffer.from(await res.arrayBuffer()).toString('base64'),
    };
  } finally {
    clearTimeout(timer);
  }
}

export const forgeClient: AtlassianClient = {
  jira: (p, req) => send((r, i) => api.asUser().requestJira(r, i), p, req),
  confluence: (p, req) => send((r, i) => api.asUser().requestConfluence(r, i), p, req),
};

const queue = new Queue({ key: 'pointflow-agent' });
export const push = async (job: Job) => {
  await queue.push({ body: { ...job } });
};

let cached: AgentProvider | undefined;
/** Simulation has to be switched on by name. A missing key is an error, never a silent fallback. */
export function provider(): AgentProvider {
  if (cached) return cached;
  if (process.env.AI_PROVIDER === 'simulated') return (cached = simulatedProvider);
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new UserError('AI is not connected yet. An admin needs to set ANTHROPIC_API_KEY for this app.', 'unavailable');
  return (cached = createPiProvider({ apiKey, model: process.env.AI_MODEL || 'claude-opus-5-5' }));
}
export const dailyLimit = () => Number(process.env.AI_DAILY_LIMIT) || 100;
