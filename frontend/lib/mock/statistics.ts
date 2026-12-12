/** Reproducible, illustrative demo scores. No model, network or production personas. */
import { GOAL_LABELS, METRICS, goalOf, weightsFromPayload, type Goal, type Metric, type MetricWeights } from "../experiment";
import { bands, goals, sideFor, variantScore, type Arm, type Objective, type ScoredPair, type Statistics, type Summary } from "../report-view";

function seedOf(input: string) {
  let n = 2166136261;
  for (let i = 0; i < input.length; ++i) n = Math.imul(n ^ input.charCodeAt(i), 16777619);
  return n >>> 0;
}

// A local seeded generator keeps samples stable across refreshes and A/B swaps.
function generator(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function integer(value: unknown, fallback: number, lo: number, hi: number) {
  const number = value == null ? NaN : Number(value);
  return Number.isInteger(number) ? Math.min(hi, Math.max(lo, number)) : fallback;
}

function sampleAges(count: number, filter: Record<string, unknown>, proportional: boolean, seed: number) {
  const min = integer(filter.age_min, 20, 19, 59);
  const max = integer(filter.age_max, Math.max(50, min), min, 59);
  const groups = bands.map((bucket, i) => ({
    bucket, lo: Math.max(min, i === 0 ? 19 : 20 + i * 10), hi: Math.min(max, 29 + i * 10),
  })).filter(g => g.lo <= g.hi);
  // Demo mode has no population data, so proportional allocation uses age-span width.
  const weights = groups.map(g => proportional ? g.hi - g.lo + 1 : 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const quotas = weights.map(w => Math.floor(w * count / total));
  const order = weights.map((w, i) => ({ i, remainder: w * count % total }))
    .sort((a, b) => b.remainder - a.remainder);
  order.slice(0, count - quotas.reduce((a, b) => a + b, 0)).forEach(({i}) => quotas[i]++);
  const random = generator(seed);
  const people: { age: number; bucket: string }[] = [];
  for (let round = 0; people.length < count; ++round) {
    groups.forEach(({bucket, lo, hi}, i) => {
      if (round < quotas[i]) people.push({ bucket, age: lo + Math.floor(random() * (hi - lo + 1)) });
    });
  }
  return people;
}

function variant(payload: Record<string, unknown>, side: "a" | "b") {
  const text = String(payload["text_" + side] ?? "").trim();
  const image = payload["image_" + side] as { value?: string } | undefined;
  const content = JSON.stringify([text, image?.value || "", payload.context || ""]);
  // These small example offsets illustrate that different objectives can disagree.
  const trial = /무료|체험/.test(text);
  const offer = /할인|쿠폰/.test(text);
  const bonus = { interest: trial ? 4 : 0, click_intent: trial ? 3 : 0, purchase_intent: offer ? 5 : 0, trust: trial ? 8 : 0 };
  return { id: seedOf(content), bonus, content };
}

function scores(stimulus: ReturnType<typeof variant>, persona: string): MetricWeights {
  const random = generator(seedOf(persona + ":" + stimulus.id));
  const value = (metric: Metric) => Math.round(51 + random() * 38 + stimulus.bonus[metric]);
  return { interest: value("interest"), click_intent: value("click_intent"), purchase_intent: value("purchase_intent"), trust: value("trust") };
}

function round(n: number) {
  return Math.round(n * 10000) / 10000;
}

function pairedInterval(gaps: number[]) {
  const n = gaps.length;
  if (n < 2) return null;
  const random = generator(42);
  const means = new Float64Array(2000);
  for (let sample = 0; sample < means.length; sample++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += gaps[Math.floor(random() * n)];
    means[sample] = sum / n;
  }
  means.sort();
  const percentile = (p: number) => {
    const index = p * (means.length - 1);
    const left = Math.floor(index);
    return round(means[left] + (index - left) * (means[left + 1] - means[left]));
  };
  return {
    n, level: 0.95, method: "paired_bootstrap", low: percentile(0.025), high: percentile(0.975),
    difference: round(gaps.reduce((sum, gap) => sum + gap, 0) / n),
  };
}

type Pair = { age: number; bucket: string; score: Record<Arm, number>; weighted: Record<Arm, number>; gap: number };

function summarize(pairs: Pair[]): Summary {
  const count = pairs.length;
  const denominator = count || 1;
  const win_count = { A: 0, B: 0, tie: 0 };
  const mean = (key: "score" | "weighted", arm: Arm) => round(pairs.reduce((sum, p) => sum + p[key][arm], 0) / denominator);
  for (const pair of pairs) win_count[sideFor(pair.gap)]++;
  const ages = pairs.map(p => p.age);
  return {
    count, win_count,
    age_min: count ? Math.min(...ages) : null, age_max: count ? Math.max(...ages) : null,
    win_rate: { A: round(win_count.A / denominator), B: round(win_count.B / denominator), tie: round(win_count.tie / denominator) },
    avg_score: { A: mean("score", "A"), B: mean("score", "B") },
    avg_weighted_score: { A: mean("weighted", "A"), B: mean("weighted", "B") },
    avg_confidence: round(pairs.reduce((sum, pair) => sum + Math.abs(pair.gap), 0) / denominator / 100),
  };
}

function objective(rows: ScoredPair[], weights: MetricWeights, goal: Goal, held: boolean): Objective {
  const pairs = rows.map(row => {
    const score = variantScore(row, goal, weights);
    return { age: row.age, bucket: row.bucket, score, weighted: variantScore(row, "weighted", weights), gap: score.A - score.B };
  });
  const overall = summarize(pairs);
  const winner = held ? "inconclusive" : sideFor(overall.avg_score.A - overall.avg_score.B);
  const summary_by_bucket = Object.fromEntries(bands.map(band => [band, summarize(pairs.filter(p => p.bucket === band))]));
  const reason = winner === "inconclusive" ? "동일한 입력이나 부족한 표본으로 추천을 보류합니다."
    : winner === "tie" ? "두 안의 평균이 같습니다." : `${GOAL_LABELS[goal]} 기준으로 ${winner}안이 앞섭니다.`;
  return { overall, summary_by_bucket, final_winner: winner, decision_reason: "데모 예시입니다. " + reason,
    paired_interval: pairedInterval(pairs.map(p => p.gap)) };
}

export function buildDemoStatistics(payload: Record<string, unknown>, previous?: Statistics): Statistics {
  const requested = previous?.requested ?? integer(payload.max_personas, 24, 1, 200);
  const seed = integer(payload.seed, 42, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const filter: Record<string, unknown> = { age_min: 20, age_max: 50, ...(payload.persona_filter as Record<string, unknown>) };
  const panel = previous?.rows ?? sampleAges(requested, filter, payload.sampling_mode === "proportional", seed);
  const filterKey = Object.keys(filter).sort().filter(key => filter[key] && !["all","전체"].includes(String(filter[key])))
    .map(key => [key, filter[key]]);
  const sampleSeed = seedOf(JSON.stringify([seed, filterKey]));
  const a = variant(payload, "a");
  const b = variant(payload, "b");
  const goal = goalOf(payload.primary_metric);
  const weights = { ...weightsFromPayload(payload.metric_weights) };
  for (const key of METRICS) weights[key] /= 100;
  const rows = panel.map(({age, bucket}, i) => {
    const persona = `${sampleSeed}:${i}:${age}`;
    const pair = { index: i + 1, age, bucket, scores: { A: scores(a, persona), B: scores(b, persona) }, reason: "" };
    const score = variantScore(pair, goal, weights);
    pair.reason = `데모 예시 · ${GOAL_LABELS[goal]} A ${score.A.toFixed(2)}점, B ${score.B.toFixed(2)}점`;
    return pair;
  });
  const partial = rows.length < Math.max(8, requested) || !!previous?.partial;
  const objectives = {} as Record<Goal, Objective>;
  for (const key of goals) objectives[key] = objective(rows, weights, key, partial || a.content === b.content);
  const metric_means = Object.fromEntries(METRICS.map(k => [k, objectives[k].overall.avg_score])) as Statistics["metric_means"];
  return {
    available: true, source: "demo", original_goal: goal, partial, requested, scored: rows.length,
    selected: previous?.selected ?? rows.length, failed: previous?.failed ?? 0, metric_means,
    metric_weights: weights, objectives, rows,
  };
}
