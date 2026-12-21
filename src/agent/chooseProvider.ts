import { UserError } from '../services/ports';
import { OPENAI_MODELS, createOpenAiProvider } from './openaiProvider';
import { createPiProvider } from './piProvider';
import type { AgentProvider } from './provider';
import { simulatedProvider } from './simulatedProvider';

const DEFAULTS = {
  openai: { keyName: 'OPENAI_API_KEY', model: OPENAI_MODELS[0] },
  anthropic: { keyName: 'ANTHROPIC_API_KEY', model: 'claude-opus-5-5' },
} as const;
export type Vendor = keyof typeof DEFAULTS;

/**
 * Picks the model from the app's environment variables. AI_PROVIDER decides when it is set;
 * otherwise the vendor whose key is present does, OpenAI first.
 * Simulation has to be switched on by name. A missing key is an error, never a silent fallback.
 */
export function chooseProvider(env: Record<string, string | undefined>): AgentProvider {
  const asked = env.AI_PROVIDER?.trim().toLowerCase();
  if (asked === 'simulated') return simulatedProvider;
  if (asked && !(asked in DEFAULTS)) throw new UserError('AI_PROVIDER must be openai, anthropic or simulated.', 'unavailable');
  const vendor = (asked as Vendor | undefined) || (env.OPENAI_API_KEY || !env.ANTHROPIC_API_KEY ? 'openai' : 'anthropic');
  const { keyName, model } = DEFAULTS[vendor];
  const apiKey = env[keyName]?.trim();
  if (!apiKey) throw new UserError(`AI is not connected yet. An admin needs to set ${keyName} for this app.`, 'unavailable');
  // Pi treats any other value as a ChatGPT sign-in, and then leaves out the limit on output tokens.
  if (vendor === 'openai' && !apiKey.startsWith('sk-')) throw new UserError('OPENAI_API_KEY does not look right. An OpenAI API key starts with sk-.', 'unavailable');
  const pinned = env.AI_MODEL?.trim() || undefined;
  if (vendor === 'openai') return createOpenAiProvider({ keyName, apiKey, pinned });
  return createPiProvider({ vendor, keyName, apiKey, model: pinned ?? model });
}
