import type { JobRow, KoreaRegions, MetaPersonaFilters, QueueStats } from "@/lib/api";
import { GOAL_LABELS, METRICS, goalOf, resultLabel } from "@/lib/experiment";
import {
  bands, difference, fmt, gapText, sideFor, variantScore,
  type SavedReport, type Statistics,
} from "@/lib/report-view";
import { buildDemoStatistics } from "./statistics";

export const DEMO_REGIONS: KoreaRegions = { 전체: ["전체"] };
export const DEMO_PERSONA_FILTERS: MetaPersonaFilters = {
  dataset: "ANMOK 데모 표본",
  age_range_note: "데모에서는 연령을 기준으로 가상 표본을 구성합니다.",
  enum_fields: [],
  occupation_contains: {max_chars: 80},
};

export const examples = [
  {
    title: "구독 안내 · 무료 체험과 즉시 할인",
    context: "직장인을 위한 생산성 도구의 구독 안내 문구 A/B 평가",
    text_a: "첫 달 무료로 체험하고 결정하세요",
    text_b: "지금 결제하면 구독료 10% 할인",
    max_personas: 24, primary_metric: "weighted", seed: 42,
  },
  {
    title: "회원 가입 버튼 · 행동 유도 문구",
    context: "처음 방문한 사용자를 위한 회원 가입 버튼",
    text_a: "무료로 시작하기",
    text_b: "이메일로 10초 만에 가입하기",
    max_personas: 16, primary_metric: "click_intent", seed: 73,
  },
  {
    title: "장바구니 알림 · 배송 안내",
    context: "상품을 담고 구매하지 않은 고객에게 보내는 앱 알림",
    text_a: "장바구니에 담아둔 상품을 잊으셨나요?",
    text_b: "담아둔 상품을 오늘 주문하면 내일 도착해요",
    max_personas: 32, primary_metric: "purchase_intent", seed: 17, sampling_mode: "proportional",
  },
];

export type DemoEntry = {
  job: JobRow;
  statistics: Statistics;
  report: SavedReport;
};

function integer(value: unknown, fallback: number, low: number, high: number) {
  const n = Number(value ?? fallback);
  return Number.isSafeInteger(n) ? Math.max(low, Math.min(n, high)) : fallback;
}

// Persist only fields that participate in the demo. Never forward credentials, URLs or arbitrary API fields.
function makePayload(body: Record<string, unknown>, previous?: DemoEntry) {
  const source = previous && JSON.parse(previous.job.payload_json!) as Record<string, unknown>;
  const sampling = source ?? body;
  const filter = sampling.persona_filter as Record<string, unknown> | null;
  const age_min = integer(filter?.age_min, 20, 19, 59);
  const age_max = integer(filter?.age_max, 50, age_min, 59);
  const weights = body.metric_weights as Record<string, unknown> | null;
  const text = (key: string) => typeof body[key] === "string" ? body[key].trim() : "";
  return {
    title: text("title") || "새 A/B 검증",
    text_a: text("text_a"), text_b: text("text_b"), context: text("context"),
    primary_metric: goalOf(body.primary_metric),
    metric_weights: weights && Object.fromEntries(METRICS.map(key => [key, Number(weights[key])])),
    evaluator: "mock", use_llm_task_queue: true,
    sampling_mode: sampling.sampling_mode === "proportional" ? "proportional" as const : "balanced" as const,
    seed: integer(sampling.seed, 42, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    persona_filter: { age_min, age_max, sex: "all" },
    max_personas: integer(sampling.max_personas, 24, 8, 200),
    cohort_job_id: previous?.job.id ?? null,
  };
}

function compare(stats: Statistics, payload: ReturnType<typeof makePayload>, source: DemoEntry) {
  const other = JSON.parse(source.job.payload_json!);
  const swapped = other.text_a === payload.text_b && other.text_b === payload.text_a;
  const same = other.context === payload.context &&
    (swapped || (other.text_a === payload.text_a && other.text_b === payload.text_b));
  const goal = stats.original_goal;
  let a = 0, b = 0, agree = 0;
  stats.rows.forEach((row, index) => {
    const before = variantScore(source.statistics.rows[index], goal, stats.metric_weights);
    const aligned = swapped ? { A: before.B, B: before.A } : before;
    a += aligned.A;
    b += aligned.B;
    if (sideFor(difference(aligned)) === sideFor(difference(variantScore(row, goal, stats.metric_weights)))) agree++;
  });
  return {
    source_job_id: source.job.id, matched_count: stats.scored, same_texts: same, swapped,
    source_evaluator: "mock", current_evaluator: "mock", primary_metric: goal,
    preference_agreement: same ? agree / stats.scored : null,
    source_mean: { A: a / stats.scored, B: b / stats.scored },
    current_mean: stats.objectives[goal].overall.avg_score,
  };
}

export const RUN_MS = 1000;

export function buildEntry(id: number, body: Record<string, unknown>, start: number, previous?: DemoEntry): DemoEntry {
  const payload = makePayload(body, previous);
  const stats = buildDemoStatistics(payload, previous?.statistics);
  const goal = stats.original_goal;
  const objective = stats.objectives[goal];
  const counts = objective.summary_by_bucket!;
  const cohort = {
    source_job_id: previous?.job.id ?? null,
    size: stats.scored, sampling_mode: payload.sampling_mode,
    population_basis: payload.sampling_mode === "proportional" ? "age_span" : undefined,
    fingerprint: previous?.report.cohort?.fingerprint ?? `demo-${id}`,
    age_counts: Object.fromEntries(bands.map(b => [b, counts[b].count])),
    age_ranges: Object.fromEntries(bands.filter(b => counts[b].count > 0).map(b => [b, [counts[b].age_min!, counts[b].age_max!] as [number,number]])),
    dataset_version: "demo",
  };
  const report = {
    ...objective, primary_metric: goal, metric_means: stats.metric_means, metric_weights: stats.metric_weights,
    key_reasons: [objective.decision_reason ?? "데모 결과입니다."],
  };
  const flow = { requested_personas: stats.requested ?? stats.selected, selected_personas: stats.selected, scored_personas: stats.scored, failed_personas: stats.failed };
  const funnel = { persona_filter: payload.persona_filter, flow };
  const runtime = { total_sec: RUN_MS / 1000 };
  const created_at = new Date(start).toISOString();
  const job: JobRow = {
    id, title: payload.title, status: "running", created_at, started_at: created_at,
    payload_json: JSON.stringify({ ...payload, cohort }),
  };
  return {
    job, statistics: stats,
    report: {
      campaign: { id: `demo_${id}`, context: payload.context, text_a: payload.text_a, text_b: payload.text_b },
      report, partial: stats.partial, runtime, cohort, funnel,
      evaluation_engine: { name: "mock", model: "ANMOK 데모" },
      comparison: previous ? compare(stats, payload, previous) : undefined,
      warnings: ["체험용으로 생성된 예시 점수입니다. 실제 모델이나 사용자 반응을 측정하지 않습니다."],
      tokens: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, task_count: stats.scored, llm_call_count: 0 },
    },
  };
}

export function synthesize(entry: DemoEntry) {
  const { job, statistics: stats, report } = entry;
  const goal = stats.original_goal;
  const { overall, paired_interval, final_winner } = stats.objectives[goal];
  const scores = overall.avg_score;
  const lead = final_winner === "A" || final_winner === "B";
  const headline = lead
    ? `${GOAL_LABELS[goal]}에서 ${final_winner}안이 ${gapText(difference(scores))} 앞섰습니다.`
    : resultLabel(final_winner);
  const uncertain = paired_interval && paired_interval.low <= 0 && paired_interval.high >= 0;
  const executive_summary = `가상 표본 ${stats.scored}명의 평균 점수는 A안 ${fmt(scores.A)}점, B안 ${fmt(scores.B)}점입니다. ` +
    (uncertain ? "재표집 구간에 0이 포함돼 우세를 확정하기 어렵습니다." : "지표별 차이와 연령대별 결과도 함께 살펴보세요.");
  const generated_at = new Date().toISOString();
  report.synthesis = {
    generated_at, model: "ANMOK 데모", multimodal: false,
    content: {
      headline, executive_summary,
      action_items: ["같은 표본에서 문구 한 가지를 바꿔 다시 비교해 보세요."],
      limitations: "예시 점수로 만든 설명입니다. 실제 AI 분석이나 사용자 조사 결과로 해석할 수 없습니다.",
    },
    inputs_used: { ...report.campaign, aggregation: report.report },
  };
  job.report_summary = {
    ...job.report_summary, synthesis_headline: headline, synthesis_generated_at: generated_at, synthesis_model: "ANMOK 데모",
  };
}
