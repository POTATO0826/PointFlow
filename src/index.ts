import Resolver from '@forge/resolver';
import type { AsyncEvent } from '@forge/events';
import { type ActionName, createApp } from './app';
import { clock, dailyLimit, forgeClient, forgeKv, provider, push } from './forge/adapters';
import { type Job, UserError } from './services/ports';

const app = createApp({ kv: forgeKv, client: forgeClient, clock, provider, push, dailyLimit: dailyLimit() });
const resolver = new Resolver();

for (const name of Object.keys(app.actions) as ActionName[]) {
  resolver.define(name, async ({ payload, context }) => {
    const accountId = context.accountId as string | undefined;
    if (!accountId) return { error: 'Sign in to use PointFlow.', code: 'forbidden' };
    try {
      return { data: await (app.actions[name] as (a: string, p: Record<string, unknown>) => unknown)(accountId, payload ?? {}) };
    } catch (e) {
      if (e instanceof UserError) return { error: e.message, code: e.code };
      if ((e as Error).name === 'NEEDS_AUTHENTICATION_ERR') throw e; // lets Forge show its consent screen
      console.error(`Action ${name} failed: ${(e as Error).name}`); // no payloads or customer data in logs
      return { error: 'Something went wrong in PointFlow. Try again.', code: 'unavailable' };
    }
  });
}

export const handler = resolver.getDefinitions();
export const agentWorker = (event: AsyncEvent) => app.work(event.body as unknown as Job);
