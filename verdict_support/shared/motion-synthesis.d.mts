export type MotionSynthesisInput = {
  seed?: string;
  variation?: number;
  categories?: string[];
  skills?: string[];
  format?: string;
  challenge?: 'gentle' | 'balanced' | 'stretch' | string;
  prepMinutes?: number;
  recentPractice?: string[];
};

export type SynthesisedMotion = {
  id: string;
  wording: string;
  category: string;
  format: string;
  researchDemand: 'low' | 'moderate' | 'high';
  difficultyFactors: {
    conceptual: number;
    research: number;
    argument: number;
    stakeholders: number;
    rebuttal: number;
    context: number;
  };
  backgroundContext: string;
  stakeholders: string[];
  skillNames: string[];
  rationale: string;
  tags: string[];
};

export function synthesizeMotionSet(input?: MotionSynthesisInput, count?: number): SynthesisedMotion[];
