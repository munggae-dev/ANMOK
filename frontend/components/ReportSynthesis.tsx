"use client";

import { useRef, useState, type FormEvent } from "react";
import { apiPost, type JobRow, type SynthesisBlock } from "@/lib/api";
import { isDemoMode } from "@/lib/demo-mode";
import { GOAL_LABELS, goalOf, resultLabel } from "@/lib/experiment";
import { formatWhen, isPartial } from "@/lib/job-display";
import styles from "./ReportSynthesis.module.css";

const STORAGE_KEY = "nemotron.synthesis.llm";

type Props = {
  job: JobRow;
  report: Record<string, unknown>;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
  activeGoal?: string;
  activeWinner?: string | null;
};

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readJson(text?: string | null) {
  try {
    return fields(JSON.parse(text || "{}"));
  } catch {
    return {};
  }
}

function InputSnapshot({ block }: { block: SynthesisBlock }) {
  const inputs = block.inputs_used;
  const meta = inputs?.persona_evaluations_meta ?? block.persona_evaluations_meta;
  const rows = inputs?.persona_evaluations ?? [];
  const agg = inputs?.aggregation;
  const included = meta?.included_rows ?? rows.length;
  const total = meta?.total_rows ?? agg?.overall?.count;
  if (!inputs && !meta) return null;

  return (
    <details className={styles.fold}>
      <summary>분석에 사용된 입력</summary>
      {inputs && (
        <dl className={styles.inputs}>
          <dt>상황</dt><dd>{inputs.context || "입력 없음"}</dd>
          <dt>A안</dt><dd>{inputs.text_a || "문구 없음"}</dd>
          <dt>B안</dt><dd>{inputs.text_b || "문구 없음"}</dd>
          {agg?.final_winner && <><dt>당시 판정</dt><dd>{resultLabel(agg.final_winner)}</dd></>}
        </dl>
      )}
      {inputs?.multimodal && <p>이미지도 함께 전달했습니다.</p>}
      {agg?.key_reasons?.length ? (
        <ul>{agg.key_reasons.map((item, i) => <li key={i}>{item}</li>)}</ul>
      ) : null}
      {(meta || rows.length > 0) && (
        <p className={styles.note}>
          {total != null && `전체 ${total}명 중 `}{included}명의 평가를 전달했습니다.
          {meta?.truncated && " 입력 길이 제한으로 일부 평가가 제외됐습니다."}
        </p>
      )}
      {rows.length > 0 && (
        <ol className={styles.rows} aria-label="분석 당시 전달된 평가" tabIndex={0}>
          {rows.map((row, i) => (
            <li key={i}>
              {row.age ? `${row.age}세 · ` : ""}{resultLabel(row.winner)}{row.reason && ` · ${row.reason}`}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

export function ReportSynthesis({ job, report, onRefresh, onBusyChange, activeGoal, activeWinner }: Props) {
  const payload = readJson(job.payload_json);
  const campaign = fields(report.campaign);
  const savedReport = fields(report.report);
  const block = fields(report.synthesis) as SynthesisBlock;
  const content = block.content;
  const history = Array.isArray(report.synthesis_history) ? report.synthesis_history : [];
  const failedLastTime = fields(history.at(-1)).status === "failed" || Boolean(block.error);
  const hasImages = Boolean(payload.image_a || payload.image_b || campaign.image_a || campaign.image_b);
  const originalGoal = goalOf(savedReport.primary_metric ?? payload.primary_metric);
  const snapshot = fields(block.inputs_used?.aggregation);
  const snapshotGoal = goalOf(snapshot.primary_metric ?? originalGoal);
  const interval = fields(snapshot.paired_interval);
  const snapshotWinner = block.inputs_used?.aggregation?.final_winner ?? savedReport.final_winner;
  const incomplete = isPartial(job) || report.partial || Number(fields(fields(report.funnel).flow).failed_personas) > 0;
  const differentView = Boolean(activeGoal && activeGoal !== snapshotGoal) ||
    Boolean(activeWinner && snapshotWinner && activeWinner !== snapshotWinner);
  const defaults = {
    baseUrl: String(payload.llm_base_url || payload.ollama_url || "http://localhost:11434/v1"),
    model: String(payload.llm_model || payload.ollama_model || "gemma4:e2b-it-q4_K_M"),
  };
  const [settings, setSettings] = useState(() => {
    let stored: Record<string, unknown> = {};
    try {
      if (!isDemoMode()) stored = readJson(localStorage.getItem(STORAGE_KEY));
    } catch { /* The browser may block storage. */ }
    return {
      baseUrl: String(stored.baseUrl || block.base_url || defaults.baseUrl),
      model: String(stored.model || block.model || defaults.model),
    };
  });
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    if (content && !window.confirm("생성에 성공하면 기존 종합 분석을 새 내용으로 바꿉니다. 계속할까요?")) return;

    const baseUrl = settings.baseUrl.trim();
    const model = settings.model.trim();
    let address: URL | null = null;
    try {
      address = baseUrl ? new URL(baseUrl) : null;
      if (address && (!["http:", "https:"].includes(address.protocol) || address.username || address.password)) {
        throw new Error();
      }
    } catch {
      setError("인증 정보를 제외한 HTTP 또는 HTTPS 주소를 입력하세요.");
      return;
    }

    locked.current = true;
    setBusy(true);
    setError("");
    onBusyChange(true);
    try {
      await apiPost(`/jobs/${job.id}/report/synthesize`, isDemoMode() ? {} : { llm_base_url: baseUrl, llm_model: model });
      try {
        if (!isDemoMode() && !address?.search && !address?.hash) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify({ baseUrl, model }));
        }
      } catch { /* The report is already saved on the server. */ }
      onRefresh();
    } catch {
      setError("종합 분석을 생성하지 못했습니다. 모델과 연결 주소를 확인한 뒤 다시 시도하세요.");
    } finally {
      locked.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  const notice = error || (failedLastTime && !busy ? "직전 분석을 생성하지 못했습니다." : "");
  return (
    <section className={styles.panel} aria-label="AI 종합 분석">
      {content && (
        <article className={styles.article}>
          <h2>{isDemoMode() ? "예시 종합 분석" : "저장된 AI 종합 분석"}</h2>
          <p className={styles.note}>
            {GOAL_LABELS[snapshotGoal]} 기준
            {block.generated_at && ` · ${formatWhen(block.generated_at)}`}
            {block.model && ` · ${block.model}`}
            {block.multimodal && " · 이미지 포함"}
            {!!block.tokens?.total_tokens && ` · ${block.tokens.total_tokens.toLocaleString("ko-KR")}토큰`}
          </p>
          {incomplete ? (
            <p className={styles.warning}>일부 평가가 빠진 표본입니다. 아래 내용은 생성 당시의 해석이며 최종 추천은 보류합니다.</p>
          ) : differentView ? (
            <p className={styles.warning}>현재 표시된 지표나 판정과 다릅니다. 아래 내용은 저장 당시의 결과를 바탕으로 작성됐습니다.</p>
          ) : interval.low == null || interval.high == null ? (
            <p className={styles.warning}>생성 당시 입력에 재표집 구간이 없습니다. 아래 해석은 가설로만 참고하고, 차이의 불확실성은 위 통계에서 확인하세요.</p>
          ) : Number(interval.low) <= 0 && Number(interval.high) >= 0 ? (
            <p className={styles.warning}>두 안의 점수 차이 구간에 0이 포함됩니다. 아래 모델 해석만으로 우세를 확정하기 어렵습니다.</p>
          ) : null}
          {content.headline && <h3>{content.headline}</h3>}
          {content.executive_summary && <p>{content.executive_summary}</p>}
          {content.action_items?.length ? (
            <details className={styles.fold}>
              <summary>실행 제안 {content.action_items.length}건</summary>
              <ul>{content.action_items.map((item, i) => <li key={i}>{item}</li>)}</ul>
            </details>
          ) : null}
          {content.segment_notes && <details className={styles.fold}>
            <summary>그룹별 해석</summary><p>{content.segment_notes}</p>
          </details>}
          {content.limitations && <details className={styles.fold}>
            <summary>해석 시 주의사항</summary><p>{content.limitations}</p>
          </details>}
          {content.full_markdown && <details className={styles.fold}>
            <summary>전체 마크다운</summary><pre>{content.full_markdown}</pre>
          </details>}
          <InputSnapshot block={block} />
        </article>
      )}
      <details className={content ? styles.fold : styles.initial}>
        <summary>{isDemoMode() ? (content ? "예시 다시 만들기" : "종합 분석 체험") : content ? "모델 설정 및 다시 생성" : "AI 종합 분석"}{!content && <span>선택 사항</span>}</summary>
        <form className={styles.settings} onSubmit={generate} aria-busy={busy}>
          <p className={styles.note}>
            {isDemoMode() ? "데모에서는 실제 모델 호출 없이 예시 분석을 표시합니다." : (
              <>
                저장된 {GOAL_LABELS[originalGoal]} 기준으로 문구, 상황, 집계와 개별 평가를 선택한 모델에 전송합니다.
                {hasImages && " 이미지도 전송되므로 이미지 지원 모델이 필요합니다."}
                {" "}입력 한도를 넘으면 일부 표본이 제외됩니다. 서버에 설정된 키를 사용하며 외부 모델은 비용이 발생할 수 있습니다.
              </>
            )}
          </p>
          {!isDemoMode() && <div className={styles.fields}>
            <label>API 주소
              <input id="synth-llm-base-url" type="url" inputMode="url" autoComplete="off" spellCheck={false}
                placeholder="서버 기본 주소" value={settings.baseUrl} disabled={busy}
                onChange={e => setSettings({ ...settings, baseUrl: e.target.value })} />
            </label>
            <label>모델 이름
              <input id="synth-llm-model" type="text" autoComplete="off" spellCheck={false}
                placeholder="서버 기본 모델" value={settings.model} disabled={busy}
                onChange={e => setSettings({ ...settings, model: e.target.value })} />
            </label>
          </div>}
          <div className={styles.actions}>
            {!isDemoMode() && <button type="button" className="secondary" disabled={busy}
              onClick={() => { setSettings(defaults); setError(""); }}>
              {payload.llm_model || payload.ollama_model ? "평가 모델로 복원" : "기본값 복원"}
            </button>}
            <button type="submit" disabled={busy}>
              {busy ? "생성 중…" : content ? "종합 분석 다시 생성" : notice ? "다시 시도" : "종합 분석 생성"}
            </button>
          </div>
        </form>
      </details>
      {busy && <p className={styles.note} role="status">모델이 평가 결과를 분석하고 있습니다…</p>}
      {notice && <p className={styles.error} role="alert">{notice}{content && " 마지막으로 저장한 분석은 유지됩니다."}</p>}
    </section>
  );
}
