import Link from "next/link";
import {
  GOAL_LABELS, METRICS, resultLabel, type ArmMeans, type Cohort,
  type Comparison, type Goal, type Metric, type MetricWeights, type PairedInterval,
} from "@/lib/experiment";
import type { TokenUsage } from "@/lib/api";

type Props = {
  winner: string | null;
  goal: Goal;
  count: number;
  tieRate: number;
  partial: boolean;
  failed: number;
  requested?: number;
  reason?: string;
  interval?: PairedInterval;
  cohort?: Cohort;
  comparison?: Comparison;
  means?: Record<Metric, ArmMeans>;
  weights?: MetricWeights;
};

function delta(n: number) {
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}`;
}

const evaluatorNames: Record<string, string> = {
  laya: "LAYA", openai_decisions: "Decisions", openai: "OpenAI 호환", mock: "모의 평가",
};

function MatchedComparison({ comparison }: { comparison: Comparison }) {
  const { matched_count: matched, source_job_id: source, source_mean: past, current_mean: now } = comparison;
  if (!matched || !past || !now) return null;
  return (
    <div className="matched-report">
      <h4><Link href={`/jobs/${source}`}>작업 #{source}</Link>과 공통인 {matched}명 비교</h4>
      <p className="sample-note">
        두 작업을 현재 기준으로 다시 계산했습니다.{" "}
        {comparison.swapped && "이전 문구의 A·B 순서를 현재 순서에 맞췄습니다. "}
        {comparison.preference_agreement != null && Number.isFinite(comparison.preference_agreement)
          ? `판정 일치율 ${(comparison.preference_agreement * 100).toFixed(1)}%`
          : !comparison.same_texts && "동일한 문구와 맥락으로 평가한 경우에만 판정 일치율을 계산합니다."}
      </p>
      <div className="matched-grid">
        {([["이전", comparison.source_evaluator, past], ["이번", comparison.current_evaluator, now]] as const)
          .map(([label, evaluator, scores]) => (
            <div key={label}>
              <span>{label} · {evaluatorNames[evaluator] ?? evaluator}</span>
              <strong>A {scores.A.toFixed(2)} · B {scores.B.toFixed(2)}</strong>
            </div>
          ))}
      </div>
    </div>
  );
}

export function DecisionUsage({ tokens }: { tokens: TokenUsage | null }) {
  if (tokens?.http_attempted == null) return null;
  return (
    <p className="decision-usage">
      API 요청 {tokens.http_attempted}건 · 성공 {tokens.http_succeeded ?? 0}건 · 실패 {tokens.http_failed ?? 0}건
      {tokens.http_pending ? ` · 응답 대기 ${tokens.http_pending}건` : ""}
      {tokens.http_unknown ? ` · 결과 미확인 ${tokens.http_unknown}건` : ""}
      {tokens.http_unsent ? ` · 미전송 ${tokens.http_unsent}건` : ""}
    </p>
  );
}

export function ReportDecision({
  winner, goal, count, partial, failed, requested, tieRate, reason, interval, cohort, comparison, means, weights,
}: Props) {
  const source = cohort?.source_job_id;
  return (
    <section className="report-section-card report-decision" aria-label="판정 요약">
      <div className="decision-head">
        <div>
          <div className="decision-eyebrow">
            {partial && <span className="status-pill status-pill--pending">부분 완료</span>}
            {GOAL_LABELS[goal]} 기준 · {partial && requested ? `목표 ${requested}명 중 ` : ""}{count}명 평가
            {tieRate > 0 ? ` · 무승부 ${(tieRate * 100).toFixed(1)}%` : ""}
          </div>
          <h3>{resultLabel(winner)}{winner === "A" || winner === "B" ? " 추천" : ""}</h3>
          {reason && <p>{reason}</p>}
          {failed > 0 && !reason && <p className="decision-alert">평가에 실패한 {failed}명은 점수에서 제외했습니다.</p>}
        </div>
        {interval && Number.isFinite(interval.low) && Number.isFinite(interval.high) && (
          <div className="decision-interval">
            <span>평균 점수 차이 (A − B)</span>
            <strong>{delta(interval.difference)}점</strong>
            <span>95% 재표집 구간 {delta(interval.low)} ~ {delta(interval.high)}점</span>
            <small>합성 표본 내 변동 범위입니다. 실제 전환율과 다를 수 있습니다.</small>
          </div>
        )}
      </div>
      {means && (
        <div className="decision-metrics">
          {METRICS.map(key => {
            const scores = means[key];
            if (!scores || !Number.isFinite(scores.A) || !Number.isFinite(scores.B)) return null;
            const gap = scores.A - scores.B;
            const reversed = (winner === "A" && gap < 0) || (winner === "B" && gap > 0);
            return (
              <div key={key} className={goal === key ? "primary-goal" : ""}>
                <span>{GOAL_LABELS[key]}
                  {goal === key ? " · 주 지표" : goal === "weighted" && weights
                    ? ` · ${Number(weights[key].toFixed(1))}%` : ""}
                </span>
                <strong>A {scores.A.toFixed(2)} · B {scores.B.toFixed(2)}</strong>
                <small className={reversed ? "decision-alert" : ""}>
                  {Math.abs(gap) < 0.005 ? "동점" : `${gap > 0 ? "A" : "B"} +${Math.abs(gap).toFixed(2)}점`}
                  {reversed && " · 추천과 반대"}
                </small>
              </div>
            );
          })}
        </div>
      )}
      {cohort && (
        <p className="cohort-note">
          {source ? <><Link href={`/jobs/${source}`}>작업 #{source}</Link> 표본 재사용</> : "새로 추출한 표본"}
          {" · "}{cohort.size}명 · {cohort.sampling_mode === "proportional"
            ? cohort.population_basis === "age_span" ? "연령 구간 폭에 비례" : "연령대 분포에 비례"
            : "연령대별 균등"}
          {cohort.fingerprint && <span className="mono-cell"> · {cohort.fingerprint.slice(0, 10)}</span>}
        </p>
      )}
      {comparison && <MatchedComparison comparison={comparison} />}
    </section>
  );
}
