import { z } from 'zod';

/** Region of a screenshot in normalised coordinates (0..1), so it survives any display size. */
export const RegionSchema = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().gt(0).max(1), h: z.number().gt(0).max(1) })
  .refine((r) => r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001, 'Region extends past the screenshot');
export type Region = z.infer<typeof RegionSchema>;

const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const MarkerNumber = z.number().int().positive();

export const SourceImageSchema = z.object({
  id: Id,
  name: z.string().max(255),
  origin: z.enum(['upload', 'jira', 'confluence']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type SourceImage = z.infer<typeof SourceImageSchema>;

export const MarkerSchema = z.object({ number: MarkerNumber, imageId: Id, region: RegionSchema });
export type Marker = z.infer<typeof MarkerSchema>;

export const InstructionSchema = z.object({
  id: Id,
  text: z.string().trim().min(1).max(4000),
  markers: z.array(MarkerNumber).min(1),
});
export type Instruction = z.infer<typeof InstructionSchema>;

export const GroupSchema = z.object({ id: Id, markers: z.array(MarkerNumber).min(2) });
export type Group = z.infer<typeof GroupSchema>;

export const RelationSchema = z.enum(['initial', 'follow_up', 'correction', 'restoration']);
export type Relation = z.infer<typeof RelationSchema>;

export const OutputSchema = z.enum(['jira', 'confluence']);
export type Output = z.infer<typeof OutputSchema>;

export const SourceContextSchema = z.object({
  product: z.enum(['jira', 'confluence']),
  id: z.string().max(64),
  key: z.string().max(64),
  title: z.string().max(500),
  url: z.string().max(1000).regex(/^(https:\/\/|$)/),
  /** Plain-text body the user chose to include. Empty when they left it out. */
  text: z.string().max(20000),
});
export type SourceContext = z.infer<typeof SourceContextSchema>;

export const AssetRefSchema = z.object({ marker: MarkerNumber, assetId: Id });
export const ContextShotSchema = z.object({ imageId: Id, assetId: Id });

/** What the browser sends when the user confirms the preview. */
export const SubmitRoundSchema = z.object({
  taskId: Id,
  roundId: Id,
  relation: RelationSchema,
  linkedRoundId: Id.nullable(),
  images: z.array(SourceImageSchema).max(20),
  markers: z.array(MarkerSchema).max(40),
  deletedNumbers: z.array(MarkerNumber).max(400),
  groups: z.array(GroupSchema).max(40),
  instructions: z.array(InstructionSchema).min(1).max(80),
  referencedMarkers: z.array(MarkerNumber).max(40),
  assets: z.array(AssetRefSchema).max(40),
  contextShots: z.array(ContextShotSchema).max(5),
  context: SourceContextSchema.nullable(),
  outputs: z.array(OutputSchema),
});
export type SubmitRound = z.infer<typeof SubmitRoundSchema>;

/** Immutable once stored. Corrections and restorations are new rounds that link back. */
export interface Round extends Omit<SubmitRound, 'taskId' | 'roundId'> {
  id: string;
  taskId: string;
  number: number;
  submittedAt: string;
  submittedBy: string;
}

// ---------------------------------------------------------------- AI output

export const AnalysisSchema = z.object({
  taskSummary: z.string().min(1).max(200).describe('One plain sentence naming the problem, usable as a Jira summary.'),
  observations: z
    .array(z.object({ marker: MarkerNumber, observation: z.string().min(1).max(600) }))
    .describe('Only what is literally visible inside each marked region.'),
  reportedBehaviour: z.string().max(1500).nullable().describe('What the user says happens. Attribute it to them. Null if not stated.'),
  expectedBehaviour: z.string().max(1000).nullable().describe('Only if the user or the source context states it. Otherwise null.'),
  reproductionSteps: z.array(z.string().min(1).max(400)).max(12).describe('Only steps supported by the instructions or evidence. Empty if unknown.'),
  environment: z
    .array(z.object({ label: z.string().max(60), value: z.string().max(200) }))
    .max(10)
    .describe('Known facts such as browser or version. Never guess.'),
  unknowns: z.array(z.string().min(1).max(300)).max(10),
  questions: z
    .array(
      z.object({
        id: z.string().regex(/^q[0-9]{1,2}$/),
        kind: z.enum(['fact', 'preference']).optional().describe('Use "fact" for objective details and "preference" only for subjective choices.'),
        question: z.string().min(1).max(300),
        why: z.string().min(1).max(300),
        markers: z.array(MarkerNumber),
        options: z.array(z.string().min(1).max(120)).max(4).describe('Short likely answers, or empty. Keep factual options neutral.'),
        recommended: z.string().max(120).nullable().describe('One of the options, only when the question is about a preference. Null for facts.'),
      }),
    )
    .max(4)
    .describe('Only questions whose answer would change the issue or the documentation. Empty if none.'),
  conflicts: z
    .array(
      z.object({
        id: z.string().regex(/^c[0-9]{1,2}$/),
        description: z.string().min(1).max(400),
        instructionIds: z.array(z.string()).min(2),
        options: z.array(z.string().min(1).max(200)).min(2).max(4),
      }),
    )
    .max(4)
    .describe('Instructions that cannot both be followed. Do not resolve them.'),
  documentationQueries: z.array(z.string().min(2).max(60)).max(5).describe('Short feature or UI terms to search documentation for.'),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

export const DocReviewOutputSchema = z.object({
  suggestions: z
    .array(
      z.object({
        passageId: z.string(),
        originalQuote: z.string().min(1).max(1500).describe('Copied exactly from the passage.'),
        replacement: z.string().min(1).max(2000),
        reason: z.string().min(1).max(600),
        markers: z.array(MarkerNumber),
      }),
    )
    .max(8),
  note: z.string().max(600).nullable().describe('Why nothing needs changing, or what is uncertain. Null if not needed.'),
});
export type DocReviewOutput = z.infer<typeof DocReviewOutputSchema>;

export const AnswerSchema = z.object({
  questionId: z.string().max(8),
  status: z.enum(['answered', 'unknown', 'skipped']),
  text: z.string().max(2000),
  question: z.string().max(300).optional(),
});
export type Answer = z.infer<typeof AnswerSchema>;

export const ConflictDecisionSchema = z.object({
  conflictId: z.string().max(8),
  decision: z.string().min(1).max(500),
  description: z.string().max(400).optional(),
  instructionIds: z.array(z.string()).optional(),
});
export type ConflictDecision = z.infer<typeof ConflictDecisionSchema>;

// ---------------------------------------------------------------- Jira

export const JiraDraftSchema = z.object({
  projectKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'Choose a project'),
  issueTypeId: z.string().regex(/^[0-9]+$/, 'Choose an issue type'),
  summary: z.string().trim().min(1, 'Add a summary').max(255).refine((s) => !/[\r\n]/.test(s), 'Summary must be one line'),
  reported: z.string().max(5000),
  expected: z.string().max(5000),
  actual: z.string().max(5000),
  steps: z.string().max(5000),
  environment: z.string().max(2000),
  missing: z.string().max(3000),
  attachMarkers: z.array(MarkerNumber),
  linkToSource: z.boolean(),
});
export type JiraDraft = z.infer<typeof JiraDraftSchema>;

// ---------------------------------------------------------------- State

export type OperationStatus = 'pending' | 'succeeded' | 'failed' | 'uncertain';
export interface Operation {
  id: string;
  type: 'jira.create' | 'jira.attach' | 'jira.link';
  status: OperationStatus;
  label: string;
  attempts: number;
  startedAt: string;
  finishedAt: string | null;
  externalKey: string | null;
  externalUrl: string | null;
  error: string | null;
  /** Jira was read back afterwards and showed the result. */
  verified: boolean;
  /** Set only after a check confirmed that nothing was created. */
  retryAllowed: boolean;
}

export interface AnalysisState {
  status: 'queued' | 'running' | 'done' | 'failed';
  attemptId: string;
  startedAt: string;
  finishedAt: string | null;
  provider: string;
  simulated: boolean;
  result: Analysis | null;
  error: string | null;
}

export interface Passage {
  id: string;
  pageId: string;
  text: string;
}
export interface DocPage {
  id: string;
  title: string;
  version: number;
  url: string;
}
export interface DocSuggestion {
  id: string;
  passageId: string;
  pageId: string;
  original: string;
  replacement: string;
  reason: string;
  markers: number[];
  review: 'pending' | 'accepted' | 'rejected';
  reviewedAt: string | null;
}
export interface DocReviewState {
  status: 'queued' | 'running' | 'done' | 'failed' | 'no_match' | 'no_access';
  attemptId: string;
  terms: string[];
  startedAt: string;
  finishedAt: string | null;
  provider: string;
  simulated: boolean;
  pages: DocPage[];
  passages: Passage[];
  suggestions: DocSuggestion[];
  note: string | null;
  error: string | null;
  /** Pages dropped from this response because the reader can no longer open them. */
  withheld: number;
}

export interface RoundState {
  analysis: AnalysisState;
  answers: Answer[];
  decisions: ConflictDecision[];
  jiraDraft: JiraDraft | null;
  docs: DocReviewState | null;
}

export interface TaskMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  nextMarker: number;
  origin: { product: 'jira' | 'confluence'; key: string; title: string; url: string } | null;
  rounds: { id: string; number: number; relation: Relation; linkedRoundId: string | null; submittedAt: string }[];
  exports: { mode: ExportMode; at: string }[];
}

export type ExportMode = 'quick' | 'full';
export interface RoundView {
  round: Round;
  state: RoundState;
  operations: Operation[];
}
export interface TaskView {
  task: TaskMeta;
  rounds: RoundView[];
}
export interface ExportBundle {
  name: string;
  files: Record<string, string>;
  /** Images to add client-side, so the response stays under Forge's payload limit. */
  assets: { path: string; assetId: string }[];
}
