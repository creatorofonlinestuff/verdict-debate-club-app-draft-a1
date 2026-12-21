export type GradeCriterion = { id: string; label?: string; score: number; max?: number; rationale?: string };
export type Grade = {
  criteria: GradeCriterion[];
  total?: number;
  maxTotal?: number;
  strengths?: string[];
  improvements?: string[];
  fallacyFlags?: string[];
};
export type SparseRubric = { f: string; s: number[]; n?: Record<string, string>; o?: number };
export type RubricDelta = { t: 'delta'; f?: string; i?: number[]; s?: number[]; n?: Record<string, string>; o?: number };

export const MAX_CRITERIA: number;
export function normalizeArgument(text: string): string;
export function hashText(value: unknown): string;
export function gradingCacheKey(argument: string, rubricHash: string): string;
export function rubricHashFor(parts: string[] | string): string;
export function encodeSparseGrade(grade: Grade): SparseRubric;
export function decodeSparseGrade(sparse: SparseRubric, ids: string[]): { criteria: { id: string; score: number; rationale?: string }[]; total?: number };
export function deltaBetween(previous: SparseRubric | null, next: SparseRubric): RubricDelta;
export function applyDelta(base: SparseRubric | null, delta: RubricDelta): SparseRubric;
export function progressiveGrades(grade: Grade, steps?: number): Grade[];
export function gradingFrames(grade: Grade, options?: { rubricHash?: string; at?: number; steps?: number }): string[];
export function framesBytes(frames: string[]): number;
