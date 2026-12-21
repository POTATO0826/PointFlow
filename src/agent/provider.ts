import type { Analysis, Answer, ConflictDecision, DocReviewOutput, Passage, Round, DocPage } from '../shared/schema';
import type { Asset } from '../services/evidenceService';

export interface AnalysisInput {
  round: Round;
  /** Approved crops, including those of earlier markers this round points at. */
  crops: { marker: number; asset: Asset }[];
  contextShots: { name: string; asset: Asset }[];
  history: { round: Round; result: Analysis | null }[];
  answers: (Answer & { question: string })[];
  decisions: (ConflictDecision & { conflict: string })[];
}
export interface DocReviewInput {
  round: Round;
  analysis: Analysis;
  pages: DocPage[];
  passages: Passage[];
}

/** Swappable model access. Implementations return validated output or throw. */
export interface AgentProvider {
  readonly name: string;
  /** True when no model is involved. Shown wherever its output appears, and written into exports. */
  readonly simulated: boolean;
  analyse(input: AnalysisInput): Promise<Analysis>;
  reviewDocs(input: DocReviewInput): Promise<DocReviewOutput>;
}
