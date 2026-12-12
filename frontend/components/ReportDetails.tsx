import { formatWhen, reportDuration } from "@/lib/job-display";
import { GOAL_LABELS, METRICS, resultLabel } from "@/lib/experiment";
import { bandLabel, fmt, pct, type ReportView } from "@/lib/report-view";
import { DecisionUsage } from "./ReportDecision";
import s from "./ReportDetails.module.css";

const filterNames: Record<string,string> = {
  sex: "성별", province: "시·도", district: "시·군·구", marital_status: "혼인 상태",
  education_level: "학력", family_type: "가구 유형", housing_type: "주거 형태",
  military_status: "병역", occupation_contains: "직업",
};

const number = (n?: number) => n == null ? "—" : n.toLocaleString("ko-KR");
function duration(n: number) {
  if (!Number.isFinite(n)) return "—";
  return n < 0.001 ? "0.001초 미만" : Number(n.toFixed(3)) + "초";
}

export function ReportDetails({ view }: { view: ReportView }) {
  const { job, file, payload, original, tokens, count, failed, total, requested, saved, weights } = view;
  const filter = file.funnel?.persona_filter ?? (payload.persona_filter ?? {}) as Record<string, string | number>;
  const criteria = Object.entries(filter).filter(([key, value]) =>
    filterNames[key] && value && value !== "all" && value !== "전체");
  const cohort = file.cohort;
  const runtime = file.runtime ?? {};
  const timing = [
    ["검색", runtime.retrieval_sec], ["대기", runtime.queue_sec],
    ["평가", runtime.evaluation_sec], ["집계", runtime.elapsed_sec],
  ] as const;
  const engine = file.evaluation_engine;
  const timed = reportDuration(job);
  const weighted = view.overall.avg_weighted_score;
  return <>
    <details className={s.fold}>
      <summary>표본과 실행 정보 <span>{count}명 · {timed}</span></summary>
      <div className={s.content}>
        <div className={s.grid}>
          <section>
            <h3>참여 대상</h3>
            <dl>
              {requested != null && <><dt>요청</dt><dd>{requested}명</dd></>}
              <dt>선정</dt><dd>{total}명</dd>
              <dt>집계</dt><dd>{count}명{failed > 0 && ` · 실패 ${failed}명`}</dd>
              {filter.age_min != null && filter.age_max != null &&
                <><dt>나이 조건</dt><dd>만 {filter.age_min}~{filter.age_max}세</dd></>}
              {criteria.map(([key,value]) => <div className={s.entry} key={key}><dt>{filterNames[key]}</dt><dd>{value}</dd></div>)}
              {cohort && <>
                <dt>배분</dt><dd>{cohort.sampling_mode === "proportional"
                  ? cohort.population_basis === "age_span" ? "연령 구간 폭에 비례" : "합성 DB의 연령 분포에 비례"
                  : "연령대별 균등"}</dd>
                <dt>표본</dt><dd>{cohort.source_job_id ? `작업 #${cohort.source_job_id} 재사용` : "새 표본"}
                  {cohort.fingerprint && ` · ${cohort.fingerprint.slice(0, 10)}`}</dd>
              </>}
              {typeof payload.seed === "number" && <><dt>추출 시드</dt><dd>{payload.seed}</dd></>}
            </dl>
          </section>
          <section>
            <h3>검증 기록</h3>
            <dl>
              <dt>평가 모델</dt><dd>{view.evaluator}{engine?.device ? ` · ${engine.device}` : ""}</dd>
              {view.model && view.model !== view.evaluator && <><dt>모델명</dt><dd>{view.model}</dd></>}
              <dt>원래 기준</dt><dd>{GOAL_LABELS[original]}</dd>
              <dt>접수</dt><dd>{formatWhen(job.created_at)}</dd>
              {job.finished_at && <><dt>완료</dt><dd>{formatWhen(job.finished_at)}</dd></>}
              <dt>전체 소요</dt><dd>{timed}</dd>
              {timing.map(([key,n]) => typeof n === "number" && (
                <div className={s.entry} key={key}><dt>{key}</dt><dd>{duration(n)}</dd></div>
              ))}
            </dl>
          </section>
          <section>
            <h3>사용량</h3>
            {tokens ? <>
              <dl>
                <dt>입력 토큰</dt><dd>{number(tokens.prompt_tokens)}</dd>
                <dt>출력 토큰</dt><dd>{number(tokens.completion_tokens)}</dd>
                <dt>전체 토큰</dt><dd>{number(tokens.total_tokens)}</dd>
                {tokens.eval_total_tokens != null && <><dt>평가 토큰</dt><dd>{number(tokens.eval_total_tokens)}</dd></>}
                {tokens.synthesis_call_count != null && <><dt>종합 분석</dt><dd>{tokens.synthesis_call_count}회
                  {tokens.synthesis_total_tokens != null && ` · ${number(tokens.synthesis_total_tokens)}토큰`}</dd></>}
              </dl>
              <DecisionUsage tokens={tokens} />
            </> : <p>저장된 사용량이 없습니다.</p>}
          </section>
        </div>
        {weights && <p>종합 점수 가중치　{METRICS.map(key => `${GOAL_LABELS[key]} ${pct(weights[key])}`).join(" · ")}</p>}
        {weighted && view.goal !== "weighted" && <p>같은 표본의 종합 가중 점수는 A안 {fmt(weighted.A)}점, B안 {fmt(weighted.B)}점입니다.</p>}
        {Number.isFinite(view.overall.avg_confidence) && <p>개인별 두 점수의 절대 차이는 평균 {fmt((view.overall.avg_confidence ?? 0)*100)}점입니다.</p>}
        {file.warnings?.length ? <ul>{file.warnings.map((line,i) => <li key={i}>{line}</li>)}</ul> : null}
        {file.funnel?.persona_filter && <details><summary>적용 필터 원본</summary><pre>{JSON.stringify(filter,null,2)}</pre></details>}
      </div>
    </details>
    {(saved.key_reasons?.length || saved.conditional_recommendation?.length) ? <details className={s.fold}>
      <summary>기존 판정 근거 <span>{GOAL_LABELS[original]} 기준</span></summary>
      <div className={s.content}>
        <p>검증 당시 저장된 요약입니다. 현재 선택한 지표나 최신 무승부·추천 보류 기준과 다를 수 있습니다.</p>
        <ul>{saved.key_reasons?.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
        {saved.conditional_recommendation?.map((item, i) =>
          <p key={i}>{bandLabel(item.bucket ?? "")} · {resultLabel(item.winner)}　{item.reason}</p>)}
      </div>
    </details> : null}
    <details className={s.fold}>
      <summary>원본 JSON 보기</summary>
      <div className={s.content}><pre tabIndex={0}>{JSON.stringify(file, null, 2)}</pre></div>
    </details>
  </>;
}
