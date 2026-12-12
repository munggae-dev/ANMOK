export const METRICS = ["interest", "click_intent", "purchase_intent", "trust"] as const;
export type Metric = typeof METRICS[number];
export type Goal = Metric | "weighted";
export type MetricWeights = Record<Metric, number>;
export type SamplingMode = "balanced" | "proportional";
export const GOAL_LABELS: Record<Goal, string> = {
  weighted: "종합 가중 점수",
  interest: "관심도",
  click_intent: "클릭 의향",
  purchase_intent: "유료 구매 의향",
  trust: "신뢰도",
};

export const DEFAULT_WEIGHTS: MetricWeights = {
  interest: 25, click_intent: 25, purchase_intent: 35, trust: 15,
};

export function goalOf(value: unknown): Goal {
  return METRICS.find(key => key === value) ?? "weighted";
}

export function weightTotal(weights: MetricWeights) {
  return METRICS.reduce((total, key) => total + weights[key], 0);
}

export function weightsFromPayload(value: unknown): MetricWeights {
  if (!value || typeof value !== "object") return DEFAULT_WEIGHTS;
  const weights = value as MetricWeights;
  if (!METRICS.every(key => Number.isFinite(weights[key]) && weights[key] >= 0)) return DEFAULT_WEIGHTS;
  const total = weightTotal(weights);
  if (!total) return DEFAULT_WEIGHTS;
  return Object.fromEntries(METRICS.map(key => [key, Number((weights[key] * 100 / total).toFixed(6))])) as MetricWeights;
}

export function resultLabel(winner: string | null | undefined) {
  if (winner === "A" || winner === "B") return `안 ${winner}`;
  if (winner === "tie") return "무승부";
  if (winner === "inconclusive") return "추천 보류";
  return "—";
}

export type Cohort = {
  source_job_id: number | null;
  fingerprint: string;
  size: number;
  sampling_mode: SamplingMode;
  age_counts: Record<string, number>;
  age_ranges: Record<string, [number, number]>;
  population_basis?: string;
  dataset_version?: string;
};

export type ArmMeans = { A: number; B: number };
export type Comparison = {
  source_job_id: number;
  matched_count: number;
  same_texts: boolean;
  source_evaluator: string;
  current_evaluator: string;
  preference_agreement: number | null;
  source_mean: ArmMeans;
  current_mean: ArmMeans;
  primary_metric: Goal;
  swapped: boolean;
};

export type PairedInterval = {
  n: number;
  low: number;
  high: number;
  difference: number;
  level: number;
};
