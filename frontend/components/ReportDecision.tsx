"use client";

import Link from "next/link";
import { useState } from "react";
import { GOAL_LABELS, METRICS, type Goal } from "@/lib/experiment";
import {
  bands, bandLabel, difference, fmt, gapText, goals, pct, sideFor, signed, validMeans,
  validSummary, type Arm, type ReportView, type Summary,
} from "@/lib/report-view";
import { jobVariantImageUrl } from "@/lib/job-images";
import type { TokenUsage } from "@/lib/api";
import s from "./ReportDecision.module.css";

export function DecisionUsage({ tokens }: { tokens?: TokenUsage | null }) {
  if (tokens?.http_attempted == null) return null;
  return (
    <p className={s.note}>
      API 요청 {tokens.http_attempted}건 · 성공 {tokens.http_succeeded ?? 0}건 · 실패 {tokens.http_failed ?? 0}건
      {tokens.http_pending ? ` · 응답 대기 ${tokens.http_pending}건` : ""}
      {tokens.http_unknown ? ` · 결과 미확인 ${tokens.http_unknown}건` : ""}
      {tokens.http_unsent ? ` · 미전송 ${tokens.http_unsent}건` : ""}
    </p>
  );
}

function Copy({ view, arm }: {view: ReportView; arm: Arm}) {
  const key = arm === "A" ? "a" : "b";
  const { campaign, payload, overall, job } = view;
  const input = String(campaign["text_" + key] || campaign["copy_" + key] || payload["text_" + key] || "");
  const image = (campaign["image_" + key] || payload["image_" + key]) as {value?: string} | undefined;
  const [full, setFull] = useState(false);
  const long = input.length > 105 || input.split("\n").length > 3;
  const [broken, setBroken] = useState(false);
  const src = image?.value ? jobVariantImageUrl(job.id, key) : null;
  return (
    <section className={s.copy} data-arm={arm} aria-label={arm + "안"}>
      <div className={s.copyHead}>
        <h3><b>{arm}</b>{arm === "A" ? "기준안" : "비교안"}</h3>
        <strong>{fmt(overall.avg_score[arm])}<span>점</span></strong>
      </div>
      {src && (broken ? <p className={s.note}>이미지를 불러오지 못했습니다.</p> :
        <a href={src} target="_blank" rel="noopener noreferrer" title="원본 이미지 열기">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={arm + "안 평가 이미지"} onError={() => setBroken(true)} referrerPolicy="no-referrer" />
        </a>)}
      {input && <p className={long && !full ? s.clamp : undefined}>{input}</p>}
      {!input && !src && <p className={s.note}>원문이 저장되지 않았습니다.</p>}
      {long && <button type="button" className={s.inline} aria-expanded={full} onClick={() => setFull(!full)}>
        {full ? "접기" : "전체 문구 보기"}
      </button>}
    </section>
  );
}

function PreferenceBar({ data }: {data: Summary}) {
  return <div className={s.split} aria-hidden="true">
    {(["A", "tie", "B"] as const).map(k =>
      <span key={k} data-arm={k} style={{ flex: Math.max(0, data.win_rate[k] || 0) }} />)}
  </div>;
}

function Preferences({ data }: {data: Summary}) {
  return <section className={s.preference}>
    <h3>어느 쪽에 더 높은 점수를 줬나요?</h3>
    <PreferenceBar data={data} />
    <div className={s.legend}>
      {(["A", "tie", "B"] as const).map(k => {
        const n = data.win_count?.[k];
        const rate = data.win_rate[k];
        if (k === "tie" && rate == null) return null;
        return <span data-arm={k} key={k}>
          <b>{k === "tie" ? "무승부" : k + "안"}</b>
          {n != null ? ` ${n}명` : ""} <small>{pct(rate ?? 0)}</small>
        </span>;
      })}
    </div>
  </section>;
}

function Interval({ view }: {view: ReportView}) {
  const ci = view.range;
  if (!ci) return <section className={s.interval}>
    <h3>점수 차이의 불확실성</h3>
    <p className={s.note}>{view.count < 2 ? "유효한 평가가 2건 미만이어서 구간을 계산할 수 없습니다." :
      "재표집 구간이 없어 관측한 평균 차이만 표시합니다."}</p>
  </section>;
  const extent = Math.max(Math.abs(ci.low), Math.abs(ci.high), Math.abs(ci.difference), 0.05) * 1.15;
  const pos = (n: number) => (50 + (n / extent) * 50) + "%";
  return <section className={s.interval}>
    <div className={s.intervalTitle}><h3>95% 재표집 구간</h3><strong>{signed(ci.low)} ~ {signed(ci.high)}점</strong></div>
    <div className={s.axis} role="img" aria-label={`A에서 B를 뺀 평균 차이 ${signed(ci.difference)}점, 구간 ${signed(ci.low)}부터 ${signed(ci.high)}점`}>
      <span className={s.zero} />
      <span className={s.band} style={{ left: pos(ci.low), right: pos(-ci.high) }} />
      <span className={s.point} data-arm={sideFor(view.gap)} style={{ left: pos(ci.difference) }} />
    </div>
    <div className={s.axisLabels}><span>B 우세</span><span>0</span><span>A 우세</span></div>
  </section>;
}

function interpretation(view: ReportView) {
  const { winner, partial, ambiguous, range, count, failed, requested, summary } = view;
  if (partial) return [
    requested && requested > count ? `목표 ${requested}명 중 ${count}명만 평가에 포함됐습니다.` : `평가에 성공한 ${count}명의 결과만 표시합니다.`,
    failed > 0 ? `${failed}명은 평가에 실패했습니다.` : "표본 조건을 확인하세요.",
  ].join(" ");
  if (winner === "inconclusive") return summary.decision_reason || "추천에 필요한 자료가 부족합니다.";
  if (winner === "tie") return "두 안의 평균 점수가 같습니다. 다른 지표에서 차이가 있는지 확인하세요.";
  if (!range) return "이 표본의 평균 차이입니다. 실제 반응은 다를 수 있습니다.";
  return ambiguous ? "재표집 구간에 0이 포함돼 어느 쪽이 우세한지 확정하기 어렵습니다."
    : `이 표본을 다시 뽑아 계산한 95% 구간에서도 ${winner}안의 평균이 높습니다.`;
}

type Props = { view: ReportView; onChangeGoal: (goal: Goal) => void };

export function ReportDecision({ view, onChangeGoal }: Props) {
  const { goal, original, stats, alternate, count, gap, winner, partial, ambiguous, campaign } = view;
  const context = String(campaign.context || view.payload.context || "");
  const held = winner === "inconclusive";
  const tie = winner === "tie";
  const alternative = !held && !tie && stats
    ? (goal === "weighted" ? METRICS : ["weighted" as const])
      .map(key => ({key, delta: difference(stats.objectives[key].overall.avg_score)}))
      .filter(item => item.delta * gap < 0)
      .sort((a,b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
    : undefined;
  const headline = held ? "추천 보류" : tie ? "두 안의 평균 점수가 같습니다" : `${winner}안이 평균 ${gapText(gap)} 앞섭니다`;
  const label = partial ? "부분 완료" : held ? "판정 보류" : tie ? "무승부" : ambiguous ? "우세 불확실" : "표본 내 평균";
  return (
    <section className={s.decision + " report-decision"} aria-label="판정 요약">
      <div className={s.goalBar}>
        <span className={s.printOnly}>{GOAL_LABELS[goal]} 기준{alternate && ` · 원래 기준은 ${GOAL_LABELS[original]}`}</span>
        <div className={s.switcher}>
          {stats ? <>
            <label htmlFor="report-goal">비교 기준</label>
            <select id="report-goal" value={goal} onChange={event => onChangeGoal(event.target.value as Goal)}>
              {goals.map(key => <option key={key} value={key}>
                {GOAL_LABELS[key]}{key === original ? " · 원래 기준" : ""}
              </option>)}
            </select>
          </> : <strong>{GOAL_LABELS[goal]} 기준</strong>}
          {alternate && <button type="button" className={s.inline} onClick={() => onChangeGoal(original)}>원래대로</button>}
        </div>
        <span>{view.evaluator} · {count}명 평가</span>
      </div>
      <div className={s.decisionBody}>
        <div className={s.verdict} aria-live="polite">
          <h2 data-arm={winner}>{headline}</h2>
          <span className={s.tag} data-warn={partial || ambiguous || held}>{label}</span>
        </div>
        <p className={s.explain}>{interpretation(view)}</p>
        {alternative && (
          <button type="button" className={s.counter} onClick={() => onChangeGoal(alternative.key)}>
            {GOAL_LABELS[alternative.key]} 기준으로는 {sideFor(alternative.delta)}안이 {gapText(alternative.delta)} 높습니다
            <span aria-hidden> ↗</span>
          </button>
        )}
        {alternate && <p className={s.exploring}>저장된 점수를 다른 기준으로 살펴보고 있습니다. 원래 판정은 유지됩니다.</p>}
        {context && <p className={s.context}><b>상황</b>{context}</p>}
        <div className={s.variants}><Copy arm="A" view={view} /><Copy arm="B" view={view} /></div>
        <div className={s.distribution}>
          <Preferences data={view.overall} />
          <Interval view={view} />
        </div>
        <p className={s.disclaimer}>
          {view.engine === "mock" ? "예시 점수로 계산한 모의 결과입니다. 실제 선호를 예측하지 않습니다." : "합성 페르소나의 0~100점 평가입니다. 실제 클릭률·구매율과 다를 수 있습니다."}
          {" "}차이는 표시용 반올림 전에 계산합니다.
          {view.range && " 구간은 같은 표본에서 A−B 점수 차이를 2,000회 재표집해 계산했습니다."}
        </p>
      </div>
    </section>
  );
}

export function MetricChart({ view, onChangeGoal }: Props) {
  const { means, weights, goal, stats, winner } = view;
  if (!means || !METRICS.every(k => validMeans(means[k]))) return null;
  const max = Math.max(...METRICS.map(k => Math.abs(difference(means[k]))), 1);
  const rows = METRICS.map(key => ({ key, value: means[key], delta: difference(means[key]) }));
  const driver = weights && goal === "weighted" && (winner === "A" || winner === "B")
    ? rows.map(row => ({...row, contribution: row.delta * weights[row.key]}))
      .filter(row => sideFor(row.contribution) === winner)
      .sort((a,b) => Math.abs(b.contribution) - Math.abs(a.contribution))[0]
    : null;
  return <section className={s.panel} aria-label="지표별 점수">
    <div className={s.panelTitle}><h2>지표별 점수</h2><span>100점 만점</span></div>
    <p className={s.note + " " + s.interactiveHint}>{stats ? "지표를 누르면 같은 표본으로 기준을 바꿔 볼 수 있습니다." : "저장된 지표별 평균 점수입니다."}</p>
    <div className={s.metricChart}>
      <div className={s.columns} aria-hidden="true"><span>지표</span><span>A안</span><span>B안</span><span>평균 차이</span></div>
      {rows.map(({key, value, delta}) => {
        const side = sideFor(delta);
        const inner = <>
          <span>{GOAL_LABELS[key]}{goal === "weighted" && weights && <small>{pct(weights[key])}</small>}</span>
          <span>{fmt(value.A)}</span><span>{fmt(value.B)}</span>
          <span className={s.delta} data-arm={side}>
            {side === "tie" ? "동점" : `${side} +${fmt(Math.abs(delta))}`}
            <span className={s.gapTrack} aria-hidden><i style={{ width: Math.abs(delta) / max * 50 + "%" }} /></span>
          </span>
        </>;
        return stats ? <button type="button" key={key} className={s.metricRow}
          aria-pressed={key === goal} onClick={() => onChangeGoal(key)}>{inner}</button>
          : <div className={s.metricRow} key={key}>{inner}</div>;
      })}
    </div>
    {driver && weights && <p className={s.insight}>
      {winner}안의 종합 점수에 가장 크게 기여한 차이는 <b>{GOAL_LABELS[driver.key]}</b>입니다.
      {" "}{gapText(driver.delta)} 차이에 가중치 {pct(weights[driver.key])}를 적용해 약 {Math.abs(driver.contribution).toFixed(3)}점을 더했습니다.
    </p>}
    {stats && goal !== "weighted" && <button type="button" className={s.inline} onClick={() => onChangeGoal("weighted")}>종합 가중 점수로 보기</button>}
  </section>;
}

export function AgeChart({ view, onInspect }: {view: ReportView; onInspect: (bucket: string) => void}) {
  const [mode, setMode] = useState<"votes" | "scores">("votes");
  const groups = view.summary.summary_by_bucket || {};
  const active = bands.filter(k => validSummary(groups[k]) && groups[k].count > 0);
  if (!active.length) return null;
  const votes = mode === "votes";
  return <section className={s.panel} aria-label="연령대별 결과">
    <div className={s.panelTitle}>
      <h2>연령대별 결과</h2>
      <div className={s.toggle} role="group" aria-label="연령대별 표시 방식">
        <button type="button" aria-pressed={votes} onClick={() => setMode("votes")}>우세 비율</button>
        <button type="button" aria-pressed={!votes} onClick={() => setMode("scores")}>평균 점수</button>
      </div>
    </div>
    <p className={s.note}>{GOAL_LABELS[view.goal]} 기준{view.stats && <span className={s.interactiveHint}> · 연령대를 누르면 개별 점수를 볼 수 있습니다.</span>}<span className={s.printOnly}> · {votes ? "우세 비율" : "평균 점수"}</span></p>
    <div className={s.ageLegend}><span data-arm="A">A안</span>{votes && <span data-arm="tie">무승부</span>}<span data-arm="B">B안</span></div>
    {active.map(k => {
      const group = groups[k];
      const label = group.age_min && group.age_min === group.age_max ? group.age_min + "세" : bandLabel(k);
      const rates = group.win_rate;
      const inner = <>
        <span>{label}<small>{group.count}명</small></span>
        <span data-arm="A">{votes ? pct(rates.A) : fmt(group.avg_score.A)}</span>
        {votes ? <PreferenceBar data={group} /> : <span className={s.scoreTracks} aria-hidden>
          {(["A","B"] as const).map(arm => <i key={arm} data-arm={arm} style={{ width: group.avg_score[arm] + "%" }} />)}
        </span>}
        <span data-arm="B">{votes ? pct(rates.B) : fmt(group.avg_score.B)}</span>
        {votes && !!rates.tie && <small className={s.ageTie}>무승부 {pct(rates.tie)}</small>}
      </>;
      return view.stats ? <button className={s.ageRow} key={k} type="button" onClick={() => onInspect(k)}>
        {inner}<span className={s.srOnly}>개별 점수 보기</span>
      </button> : <div key={k} className={s.ageRow}>{inner}</div>;
    })}
    <p className={s.foot}>연령대마다 인원이 적어 한 명의 점수로도 비율이 크게 달라질 수 있습니다.</p>
  </section>;
}

export function MatchedComparison({ view, onChangeGoal }: Props) {
  const comparison = view.file.comparison;
  if (!comparison?.matched_count || !validMeans(comparison.current_mean) || !validMeans(comparison.source_mean)) return null;
  return <section className={s.panel + " matched-report"}>
    <div className={s.panelTitle}>
      <h2>같은 표본 {comparison.matched_count}명 비교</h2>
      <Link href={`/jobs/${comparison.source_job_id}`}>이전 작업 #{comparison.source_job_id} ↗</Link>
    </div>
    <p className={s.note}>
      {GOAL_LABELS[comparison.primary_metric]} 기준으로 집계한 두 작업입니다.{" "}
      {comparison.swapped && "이전 두 문구의 위치를 이번 순서에 맞췄습니다. "}
      {comparison.preference_agreement != null ? `개별 판정 일치율은 ${pct(comparison.preference_agreement)}입니다.` :
        "비교 내용이 달라 판정 일치율은 계산하지 않았습니다."}
    </p>
    {view.alternate && <button type="button" className={s.inline} onClick={() => onChangeGoal(view.original)}>원래 비교 기준으로 돌아가기</button>}
    <div className={s.matchGrid}>
      {([comparison.source_mean, comparison.current_mean]).map((scores, i) =>
        <div key={i}><b>{i ? "이번" : "이전"} · {i ? comparison.current_evaluator : comparison.source_evaluator}</b>
          <strong>A {fmt(scores.A)}점　 B {fmt(scores.B)}점</strong></div>)}
    </div>
  </section>;
}
