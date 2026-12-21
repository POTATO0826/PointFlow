import { UserError } from '../services/ports';
import { ModelUnavailable, createPiProvider } from './piProvider';
import type { AgentProvider } from './provider';

/**
 * Models that read images and call tools. The first is the app's choice, the rest stand in, best first. OpenAI opens models to accounts at different
 * times, so the first one may be missing. None costs more per token than the first.
 */
export const OPENAI_MODELS = ['gpt-5.6-sol', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-5.1', 'gpt-5', 'gpt-4.1', 'gpt-5.4-mini', 'gpt-5-mini', 'gpt-4.1-mini', 'gpt-4o-mini'];

/** The models this key can use, as OpenAI reports them. Null when it will not say. */
async function available(apiKey: string): Promise<string[] | null> {
  try {
    const res = await fetch('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const ids = new Set(((await res.json()) as { data: { id: string }[] }).data.map((m) => m.id));
    return OPENAI_MODELS.filter((m) => ids.has(m));
  } catch {
    return null;
  }
}

/**
 * Uses `pinned` when an admin chose a model, and otherwise the first one in the list that the account can use.
 * It only ever moves between OpenAI models, and `name` always says which one answered.
 */
export function createOpenAiProvider(options: { keyName: string; apiKey: string; pinned?: string }): AgentProvider {
  const { pinned, ...key } = options;
  const build = (model: string) => createPiProvider({ vendor: 'openai', ...key, model });
  let current = build(pinned ?? OPENAI_MODELS[0]);

  async function run<T>(ask: (p: AgentProvider) => Promise<T>): Promise<T> {
    const refused = new Set<string>();
    let choices: string[] | null | undefined;
    for (;;) {
      const used = current;
      try {
        return await ask(used);
      } catch (e) {
        if (!(e instanceof ModelUnavailable)) throw e;
        refused.add(e.model);
        if (choices === undefined) choices = await available(key.apiKey);
        if (!choices) throw e;
        const left = choices.filter((m) => !refused.has(m));
        if (!left.length) throw new UserError('The OpenAI account cannot use any model PointFlow supports. Check its billing and the model limits of its project.', 'unavailable');
        if (pinned) throw new UserError(`The AI account cannot use ${e.model}. It can use ${left.slice(0, 4).join(', ')}. An admin can choose one with AI_MODEL.`, 'unavailable');
        current = build(left[0]);
      }
    }
  }
  return {
    get name() { return current.name; },
    simulated: false,
    analyse: (input) => run((p) => p.analyse(input)),
    reviewDocs: (input) => run((p) => p.reviewDocs(input)),
  };
}
