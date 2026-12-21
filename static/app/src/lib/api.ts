import type { ActionName, ActionResult } from '@core/app';

type Reply = { data?: unknown; error?: string; code?: string };
export interface HostContext {
  product: 'jira' | 'confluence';
  contentId: string;
  siteUrl: string;
}
interface Host {
  invoke(name: string, payload: Record<string, unknown>): Promise<Reply>;
  context(): Promise<HostContext>;
  open(url: string): void;
  preview: boolean;
}

export class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

/** Outside Atlassian there is no bridge. Only development builds may then use the simulated host. */
async function connect(): Promise<Host> {
  if (import.meta.env.DEV && window.parent === window) return (await import('../preview')).previewHost();
  const { invoke, router, view } = await import('@forge/bridge');
  return {
    preview: false,
    invoke: (name, payload) => invoke(name, payload) as Promise<Reply>,
    open: (url) => void router.open(url),
    async context() {
      const c = await view.getContext();
      const ext = c.extension as { issue?: { id: string }; content?: { id: string } };
      const product = ext.issue ? 'jira' : 'confluence';
      const contentId = ext.issue?.id ?? ext.content?.id;
      if (!contentId) throw new ApiError('Open PointFlow from a Jira issue or a Confluence page.', 'invalid');
      return { product, contentId: String(contentId), siteUrl: c.siteUrl };
    },
  };
}
const host = connect();

export async function call<K extends ActionName>(name: K, payload: Record<string, unknown> = {}): Promise<ActionResult<K>> {
  let reply: Reply;
  try {
    reply = await (await host).invoke(name, payload);
  } catch {
    throw new ApiError('PointFlow could not reach Atlassian. Check your connection and try again.', 'unavailable');
  }
  if (reply?.error) throw new ApiError(reply.error, reply.code ?? 'unavailable');
  return reply.data as ActionResult<K>;
}
export const hostContext = async () => (await host).context();
export const isPreview = async () => (await host).preview;
export const openLink = async (url: string) => (await host).open(url);
