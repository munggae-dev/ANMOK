import type { JobRow, TokenUsage } from "./api";
import {
  METRICS, goalOf, type Goal, type Metric, type ArmMeans, type MetricWeights,
  type Cohort, type PairedInterval, type Comparison,
} from "./experiment";
import { isPartial } from "./job-display";

export type Arm = "A" | "B";
export type Preference = Arm | "tie";
export type Result = Preference | "inconclusive";
export type Summary = {
  count: number;
  age_min?: number | null;
  age_max?: number | null;
  win_rate: ArmMeans & { tie?: number };
  win_count?: Record<Preference, number>;
  avg_score: ArmMeans;
  avg_weighted_score?: ArmMeans;
  avg_confidence?: number;
};
export type Objective = {
  overall: Summary;
  summary_by_bucket?: Record<string, Summary>;
  paired_interval?: PairedInterval | null;
  final_winner: Result;
  decision_reason?: string;
};
export type ScoredPair = {
  index: number; age: number; bucket: string; reason: string;
  scores: Record<Arm, Record<Metric, number>>;
};
export type Statistics = {
  available: true;
  original_goal: Goal;
  partial: boolean;
  selected: number;
  requested: number | null;
  scored: number;
  failed: number;
  metric_means: Record<Metric, ArmMeans>;
  metric_weights: MetricWeights;
  source: "database" | "jsonl" | "demo";
  objectives: Record<Goal, Objective>;
  rows: ScoredPair[];
};
export type StatisticsResponse = Statistics | {available: false; reason: string};
export type SavedReport = Record<string, unknown> & {
  campaign?: Record<string, unknown>;
  report?: Objective & {
    primary_metric?: Goal;
    metric_means?: Record<Metric, ArmMeans>;
    metric_weights?: MetricWeights;
    key_reasons?: string[];
    conditional_recommendation?: {bucket?: string; winner?: string; reason?: string}[];
  };
  runtime?: Record<string, number>;
  tokens?: TokenUsage;
  cohort?: Cohort;
  comparison?: Comparison;
  partial?: boolean;
  evaluation_engine?: {name?: string; model?: string; device?: string; dtype?: string; revision?: string};
  funnel?: {
    persona_filter?: Record<string, string | number>;
    flow?: {requested_personas?: number; selected_personas?: number; scored_personas?: number; failed_personas?: number};
  };
  warnings?: string[];
};

export const bands = ["20s", "30s", "40s", "50s"];
export const bandLabel = (key: string) => /^\d{2}s$/.test(key) ? key.slice(0, 2) + "대" : key;
export const goals: Goal[] = ["weighted", ...METRICS];
export const fmt = (n: number) => Number.isFinite(n) ? n.toFixed(2) : "—";
export const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n));
export const pct = (n: number) => Number.isFinite(n) ? Number((n * 100).toFixed(1)) + "%" : "—";
export const difference = (score: ArmMeans) => Math.round((score.A - score.B) * 10000) / 10000;
export const sideFor = (n: number): Preference => Math.abs(n) < 1e-10 ? "tie" : n > 0 ? "A" : "B";
export const gapText = (n: number) => Math.abs(n) > 0 && Math.abs(n) < 0.005 ? "0.01점 미만" : fmt(Math.abs(n)) + "점";
export const validMeans = (m?: ArmMeans): m is ArmMeans => !!m && Number.isFinite(m.A) && Number.isFinite(m.B);
export const validSummary = (s?: Summary): s is Summary =>
  !!s && Number.isInteger(s.count) && s.count >= 0 && validMeans(s.avg_score) && validMeans(s.win_rate);

export function variantScore(row: ScoredPair, goal: Goal, weights: MetricWeights) {
  const score = (arm: Arm) => goal === "weighted"
    ? METRICS.reduce((sum, key) => sum + row.scores[arm][key] * weights[key], 0)
    : row.scores[arm][goal];
  return { A: score("A"), B: score("B") };
}

export function jobPayload(job: JobRow): Record<string, unknown> {
  try {
    const payload = JSON.parse(job.payload_json || "{}");
    if (payload && typeof payload === "object") return payload;
  } catch { /* Old jobs can be missing their input snapshot. */ }
  return {};
}

export function reportView(job: JobRow, file: SavedReport, computed: StatisticsResponse | null, selected: Goal | null) {
  const saved = file.report;
  if (!saved || !validSummary(saved.overall)) return null;
  const payload = jobPayload(job);
  const stats = computed?.available ? computed : null;
  const original = goalOf(stats?.original_goal ?? saved.primary_metric ?? payload.primary_metric);
  const goal = stats && selected ? selected : original;
  const summary = stats?.objectives?.[goal] ?? saved;
  const overall = summary.overall;
  const flow = file.funnel?.flow ?? job.report_summary?.funnel?.flow;
  const requested = stats?.requested ?? file.funnel?.flow?.requested_personas ??
    (typeof payload.max_personas === "number" ? payload.max_personas : undefined);
  const failed = stats?.failed ?? flow?.failed_personas ?? 0;
  const count = overall.count;
  const partial = Boolean(stats?.partial || file.partial || isPartial(job) || failed > 0 ||
    (requested && requested > count) || (flow?.selected_personas && flow.selected_personas > count) || count < 8);
  const gap = difference(overall.avg_score);
  const interval = summary.paired_interval;
  const range = interval && interval.n === count && Number.isFinite(interval.low) &&
    Number.isFinite(interval.high) && interval.low <= interval.high ? interval : null;
  const ambiguous = !!range && range.low <= 0 && range.high >= 0;
  const held = !count || partial || summary.final_winner === "inconclusive" ||
    !["A", "B", "tie"].includes(summary.final_winner);
  const winner: Result = held ? "inconclusive" : summary.final_winner === "tie" ? "tie" : sideFor(gap);
  const engine = String(payload.evaluator ?? file.evaluation_engine?.name ?? "");
  const model = String(payload.llm_model || file.evaluation_engine?.model || "");
  const evaluator = ({ laya: "LAYA", openai_decisions: "OpenAI Decisions", openai: model || "OpenAI 호환",
    ollama: model || "Ollama", mock: "모의 평가" } as Record<string, string>)[engine] || model || "평가 모델 미기록";
  return {
    job, file, payload, stats, goal, original, saved, overall, summary, gap, winner, range, ambiguous, partial,
    alternate: goal !== original, evaluator, engine, model, requested, failed, count,
    total: stats?.selected ?? flow?.selected_personas ?? count + failed,
    tokens: file.tokens ?? job.tokens ?? job.report_summary?.tokens,
    weights: stats?.metric_weights ?? saved.metric_weights,
    means: stats?.metric_means ?? saved.metric_means,
    campaign: file.campaign ?? payload,
    unavailable: computed && !computed.available ? computed.reason : null,
  };
}
export type ReportView = NonNullable<ReturnType<typeof reportView>>;

export function downloadFile(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportScores(view: ReportView) {
  const { stats, goal, job } = view;
  if (!stats) return;
  const header = ["표본 번호", "나이", "비교 기준", "A 점수", "B 점수", "A-B 차이", "판정",
    ...METRICS.flatMap(k => [k+"_A", k+"_B"])];
  const rows = stats.rows.map(row => {
    const scores = variantScore(row, goal, stats.metric_weights);
    const gap = difference(scores);
    return [row.index, row.age, goal, fmt(scores.A), fmt(scores.B), gap, sideFor(gap),
      ...METRICS.flatMap(k => [row.scores.A[k], row.scores.B[k]])];
  });
  downloadFile(`job-${job.id}-${goal}.csv`, "\uFEFF" + [header, ...rows].map(row => row.join(",")).join("\r\n"), "text/csv;charset=utf-8");
}
