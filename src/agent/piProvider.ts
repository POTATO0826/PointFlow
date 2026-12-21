import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { createModels, type ImageContent } from '@earendil-works/pi-ai';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { z } from 'zod';
import { AnalysisSchema, DocReviewOutputSchema } from '../shared/schema';
import { validateAnalysis, validateDocReview } from '../shared/validate';
import type { Asset } from '../services/evidenceService';
import { UserError } from '../services/ports';
import { ANALYSIS_SYSTEM, DOCS_SYSTEM, analysisText, docsText } from './prompts';
import type { AgentProvider } from './provider';

const MAX_TURNS = 5;
const MAX_TOKENS = 16_000;
const TIMEOUT_MS = 170_000; // Forge ends a single outbound request after 180 s

const image = (a: Asset): ImageContent => ({ type: 'image', data: a.base64, mimeType: a.mediaType });
const jsonSchema = (s: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(s) as Record<string, unknown>;
  return rest;
};

/**
 * Runs the Pi agent runtime inside the Forge function. Pi drives the loop; Claude reads the images.
 * The agent has exactly one tool, which hands back structured output. It has no way to read or
 * write Jira or Confluence, so nothing it sees in a screenshot can cause an external change.
 */
export function createPiProvider(options: { apiKey: string; model: string }): AgentProvider {
  const models = createModels();
  models.setProvider(anthropicProvider());
  const model = models.getModel('anthropic', options.model);
  if (!model) throw new UserError(`AI_MODEL "${options.model}" is not a model Pi knows.`, 'unavailable');
  if (!model.input.includes('image')) throw new UserError(`AI_MODEL "${options.model}" cannot read images.`, 'unavailable');

  async function run<T>(systemPrompt: string, text: string, images: ImageContent[], toolName: string, description: string, schema: z.ZodType, validate: (raw: unknown) => T): Promise<T> {
    let output: { value: T } | null = null;
    let turns = 0;
    const tool: AgentTool<any> = {
      name: toolName,
      label: toolName,
      description,
      parameters: jsonSchema(schema),
      execute: async (_id, params) => {
        // A thrown error goes back to the model as a tool error, so it can correct itself.
        output = { value: validate(params) };
        return { content: [{ type: 'text', text: 'Accepted.' }], details: undefined, terminate: true };
      },
    };
    const agent = new Agent({
      initialState: { systemPrompt, model: model!, thinkingLevel: 'medium', tools: [tool] },
      streamFn: (m, context, opts) => models.streamSimple(m, context, { ...opts, maxTokens: MAX_TOKENS }),
      getApiKey: () => options.apiKey,
      identity: { attribution: null },
      finishTurn: async () => (++turns >= MAX_TURNS ? { action: 'end' } : undefined),
    });
    const timer = setTimeout(() => agent.abort(), TIMEOUT_MS);
    try {
      await agent.prompt(text, images);
      if (!output && !failure(agent) && turns < MAX_TURNS) await agent.prompt(`Call ${toolName} now with your result.`);
    } finally {
      clearTimeout(timer);
    }
    if (output) return (output as { value: T }).value;
    throw explain(failure(agent));
  }

  return {
    name: `pi/${options.model}`,
    simulated: false,
    analyse: (input) =>
      run(
        ANALYSIS_SYSTEM,
        [
          `Images, in order: ${[...input.crops.map((c) => `crop of marker ${c.marker}`), ...input.contextShots.map((s) => `full screenshot "${s.name}" for orientation`)].join('; ')}.`,
          analysisText(input),
        ].join('\n\n'),
        [...input.crops, ...input.contextShots].map((c) => image(c.asset)),
        'submit_analysis',
        'Submit the finished analysis of the marked evidence.',
        AnalysisSchema,
        (raw) => validateAnalysis(raw, input.round),
      ),
    reviewDocs: (input) =>
      run(DOCS_SYSTEM, docsText(input), [], 'submit_doc_review', 'Submit proposed documentation corrections, or none.', DocReviewOutputSchema, (raw) =>
        validateDocReview(raw, input.passages, [...input.round.markers.map((m) => m.number), ...input.round.referencedMarkers]),
      ),
  };
}

function failure(agent: Agent): { reason: string; message: string } | null {
  const last = [...agent.state.messages].reverse().find((m) => m.role === 'assistant') as { stopReason?: string; errorMessage?: string } | undefined;
  return last && (last.stopReason === 'error' || last.stopReason === 'aborted') ? { reason: last.stopReason, message: last.errorMessage ?? '' } : null;
}

/** Maps provider errors to something a user or admin can act on, without echoing raw payloads. */
function explain(f: { reason: string; message: string } | null): UserError {
  if (!f) return new UserError('The model did not return a usable result. Nothing was changed. Try again.', 'unavailable');
  if (f.reason === 'aborted') return new UserError('The model took too long to answer. Try again, or send fewer regions.', 'unavailable');
  if (/\b401\b|authentication_error/.test(f.message)) return new UserError('The AI key was rejected. An admin needs to update ANTHROPIC_API_KEY.', 'unavailable');
  if (/credit balance/.test(f.message)) return new UserError('The AI account has no credit left.', 'unavailable');
  if (/\b(429|529)\b|rate_limit|overloaded/.test(f.message)) return new UserError('The model is busy. Try again in a minute.', 'unavailable');
  if (/refusal/i.test(f.message)) return new UserError('The model declined to analyse this evidence.', 'unavailable');
  return new UserError('The model request failed. Nothing was changed. Try again.', 'unavailable');
}
