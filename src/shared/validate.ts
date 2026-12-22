import { AnalysisSchema, DocReviewOutputSchema, type Analysis, type DocReviewOutput, type Passage, type Round } from './schema';

export class AiOutputError extends Error {}

const issues = (e: { issues: { path: PropertyKey[]; message: string }[] }) =>
  e.issues.slice(0, 6).map((i) => `${i.path.join('.') || 'output'}: ${i.message}`).join('; ');

/** Schema check plus the rules a schema cannot express: every reference must point at something the user submitted. */
export function validateAnalysis(raw: unknown, round: Pick<Round, 'markers' | 'referencedMarkers' | 'instructions'>): Analysis {
  const parsed = AnalysisSchema.safeParse(raw);
  if (!parsed.success) throw new AiOutputError(issues(parsed.error));
  const a = parsed.data;
  const markers = new Set([...round.markers.map((m) => m.number), ...round.referencedMarkers]);
  const badMarkers = [...a.observations.map((o) => o.marker), ...a.questions.flatMap((q) => q.markers)].filter((n) => !markers.has(n));
  if (badMarkers.length) throw new AiOutputError(`Unknown marker ${badMarkers.join(', ')}. Valid markers: ${[...markers].join(', ')}.`);
  if (a.questions.some((q) => q.recommended !== null && q.kind !== 'preference'))
    throw new AiOutputError('recommended is only allowed when kind is "preference".');
  if (a.questions.some((q) => q.recommended !== null && !q.options.includes(q.recommended))) throw new AiOutputError('recommended must be one of options.');
  const instructionIds = new Set(round.instructions.map((i) => i.id));
  const badIds = a.conflicts.flatMap((c) => c.instructionIds).filter((id) => !instructionIds.has(id));
  if (badIds.length) throw new AiOutputError(`Unknown instruction id ${badIds.join(', ')}.`);
  const missing = [...markers].filter((n) => !a.observations.some((o) => o.marker === n));
  if (missing.length) throw new AiOutputError(`No observation for marker ${missing.join(', ')}. Describe what is visible in each.`);
  return a;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

export function validateDocReview(raw: unknown, passages: Passage[], markers: number[]): DocReviewOutput {
  const parsed = DocReviewOutputSchema.safeParse(raw);
  if (!parsed.success) throw new AiOutputError(issues(parsed.error));
  for (const s of parsed.data.suggestions) {
    const passage = passages.find((p) => p.id === s.passageId);
    if (!passage) throw new AiOutputError(`Unknown passage ${s.passageId}.`);
    if (!squash(passage.text).includes(squash(s.originalQuote)))
      throw new AiOutputError(`originalQuote for ${s.passageId} is not an exact quote from that passage.`);
    if (squash(s.originalQuote) === squash(s.replacement)) throw new AiOutputError(`Suggestion for ${s.passageId} changes nothing.`);
    const bad = s.markers.filter((n) => !markers.includes(n));
    if (bad.length) throw new AiOutputError(`Unknown marker ${bad.join(', ')}.`);
  }
  return parsed.data;
}
