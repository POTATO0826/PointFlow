import { type ActionName, createApp } from '@core/app';
import { simulatedProvider } from '@core/agent/simulatedProvider';
import { FakeAtlassian, memoryKv } from '@core/preview/fakeAtlassian';
import { UserError } from '@core/services/ports';
import { sampleScreenshots } from './sample';

/**
 * Local preview for `npm run dev`. The real services run in the browser against an in-memory,
 * fictional Jira and Confluence. Not part of production builds.
 */
export function previewHost() {
  const atlassian = new FakeAtlassian(120);
  const shots = sampleScreenshots();
  atlassian.issues[0].fields.attachment = shots.map((s, i) => ({ id: `shot${i}`, filename: s.name, mimeType: 'image/png', size: s.base64.length }));
  const jira = atlassian.jira;
  atlassian.jira = async (p, req) => {
    const m = /\/attachment\/(content\/)?shot(\d)/.exec(p.value);
    if (!m) return jira(p, req);
    const shot = shots[Number(m[2])];
    return { status: 200, contentType: 'image/png', json: async () => ({ mimeType: 'image/png', size: 1000 }) as any, base64: async () => shot.base64 };
  };
  const app = createApp({
    kv: memoryKv(), client: atlassian, provider: () => simulatedProvider, dailyLimit: 1000,
    clock: { now: () => new Date(), id: () => crypto.randomUUID() },
    push: async (job) => void setTimeout(() => void app.work(job), Number(new URLSearchParams(location.search).get('wait') ?? 1.8) * 1000),
  });
  Object.assign(window, { pointflowPreview: { atlassian } });
  const page = new URLSearchParams(location.search).get('from') === 'confluence';
  return {
    preview: true,
    open: (url: string) => console.info('Would open', url),
    launcher: async () => new URLSearchParams(location.search).has('launcher'),
    openFull: async () => location.assign('/'),
    context: async () => ({ product: page ? ('confluence' as const) : ('jira' as const), contentId: page ? '81' : 'SUP-7', siteUrl: 'https://example.atlassian.net' }),
    async invoke(name: string, payload: Record<string, unknown>) {
      try {
        // Same JSON boundary as Forge, so nothing un-serialisable slips through unnoticed.
        const body = JSON.parse(JSON.stringify(payload));
        return { data: JSON.parse(JSON.stringify(await (app.actions[name as ActionName] as any)('preview-user', body))) };
      } catch (e) {
        if (e instanceof UserError) return { error: e.message, code: e.code };
        console.error(e);
        return { error: 'Something went wrong in PointFlow. Try again.', code: 'unavailable' };
      }
    },
  };
}
