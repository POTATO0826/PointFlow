import type { AgentProvider } from './provider';

/**
 * Development stand-in. It never looks at an image, and says so in its own output,
 * so that a simulated result cannot pass for a real one even when copied elsewhere.
 */
export const simulatedProvider: AgentProvider = {
  name: 'simulated',
  simulated: true,
  async analyse({ round, answers }) {
    const first = round.instructions[0].text.replace(/\s+/g, ' ');
    const markers = [...round.markers.map((m) => m.number), ...round.referencedMarkers];
    const asked = answers.length > 0;
    return {
      taskSummary: first.length > 110 ? `${first.slice(0, 109)}…` : first,
      observations: markers.map((marker) => ({ marker, observation: 'Simulated result. No model has looked at this region.' })),
      reportedBehaviour: round.instructions.map((i) => i.text).join(' '),
      expectedBehaviour: null,
      reproductionSteps: [],
      environment: [],
      unknowns: ['Which browser and version this happened in'],
      questions: asked ? [] : [{ id: 'q1', question: 'Which browser and version were you using?', why: 'Decides whether the issue is browser-specific.', markers: markers.slice(0, 1), options: ['Safari', 'Chrome', 'Firefox', 'Edge'], recommended: null }],
      conflicts: [],
      documentationQueries: first.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 4).slice(0, 3),
    };
  },
  async reviewDocs({ passages, round }) {
    const p = passages[0];
    return {
      suggestions: p ? [{ passageId: p.id, originalQuote: p.text, replacement: `[Simulated edit] ${p.text}`, reason: 'Simulated suggestion. No model compared this passage with the evidence.', markers: round.markers.map((m) => m.number).slice(0, 1) }] : [],
      note: null,
    };
  },
};
