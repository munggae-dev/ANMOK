"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ConfirmDeleteJobDialog } from "@/components/ConfirmDeleteJobDialog";
import {
  apiDelete,
  apiGet,
  apiPost,
  type JobProgress,
  type JobRow,
  type PersonaEvalRow,
  type SynthesisBlock,
  type SynthesisContent,
  type SynthesisInputsUsed,
  type TokenUsage,
} from "@/lib/api";
import { getApiBaseUrl } from "@/lib/api-base";
import { isDemoMode } from "@/lib/demo-mode";
import { isJobDeletable, isPartial, formatWhen } from "@/lib/job-display";
import { DecisionUsage, ReportDecision } from "@/components/ReportDecision";
import {
  GOAL_LABELS, goalOf, resultLabel, weightsFromPayload,
  type ArmMeans, type Cohort, type Comparison, type Metric, type PairedInterval,
} from "@/lib/experiment";
import { jobVariantImageUrl } from "@/lib/job-images";

type ReportJson = Record<string, unknown>;

const BUCKET_LABEL: Record<string, string> = {
  "20s": "20대",
  "30s": "30대",
  "40s": "40대",
  "50s": "50대",
};

const BUCKET_ORDER = ["20s", "30s", "40s", "50s"] as const;

const SYNTH_LLM_STORAGE_KEY = "nemotron.synthesis.llm";

function jobLlmDefaults(payload: Record<string, unknown> | null): { baseUrl: string; model: string } {
  if (!payload) {
    return { baseUrl: "http://localhost:11434/v1", model: "gemma4:e2b-it-q4_K_M" };
  }
  const baseUrl = String(payload.llm_base_url ?? "").trim() || "http://localhost:11434/v1";
  const model =
    String(payload.llm_model ?? payload.ollama_model ?? "").trim() || "gemma4:e2b-it-q4_K_M";
  return { baseUrl, model };
}

function parseSynthesis(root: ReportJson | null): SynthesisBlock | null {
  if (!root) return null;
  const s = root.synthesis;
  if (!isRecord(s)) return null;
  return s as SynthesisBlock;
}

function parseSynthesisInputsUsed(block: SynthesisBlock | null): SynthesisInputsUsed | null {
  if (!block?.inputs_used || !isRecord(block.inputs_used)) return null;
  return block.inputs_used;
}

function formatPersonaEvalLine(row: PersonaEvalRow): string {
  const bucket = row.bucket ? String(row.bucket) : "";
  const winner = row.winner ? String(row.winner) : "";
  const reason = String(row.reason ?? "").trim();
  const tag = [bucket, winner ? resultLabel(winner) : ""].filter(Boolean).join(" · ");
  return tag ? `【${tag}】 ${reason}` : reason || "—";
}

function parseSynthesisContent(block: SynthesisBlock | null): SynthesisContent | null {
  if (!block?.content || !isRecord(block.content)) return null;
  return block.content as SynthesisContent;
}

type OverallStats = {
  count: number;
  win_rate: { A: number; B: number; tie: number };
  avg_score: { A: number; B: number };
  avg_confidence: number;
};

type BucketSummary = {
  count: number;
  win_rate: { A: number; B: number; tie: number };
  avg_score: { A: number; B: number };
  avg_confidence: number;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseOverall(report: Record<string, unknown>): OverallStats | null {
  const overall = report.overall;
  if (!isRecord(overall)) return null;
  const win = overall.win_rate;
  const avg = overall.avg_score;
  if (!isRecord(win) || !isRecord(avg)) return null;
  const count = Number(overall.count);
  const wa = Number(win.A);
  const wb = Number(win.B);
  const sa = Number(avg.A);
  const sb = Number(avg.B);
  const conf = Number(overall.avg_confidence);
  if (![count, wa, wb, sa, sb].every(Number.isFinite)) return null;
  return {
    count,
    win_rate: { A: wa, B: wb, tie: Number(win.tie ?? 0) },
    avg_score: { A: sa, B: sb },
    avg_confidence: Number.isFinite(conf) ? conf : 0,
  };
}

function parseTokenUsage(raw: unknown): TokenUsage | null {
  if (!isRecord(raw)) return null;
  const prompt = Number(raw.prompt_tokens);
  const completion = Number(raw.completion_tokens);
  const total = Number(raw.total_tokens);
  if (![prompt, completion, total].every((n) => Number.isFinite(n))) return null;
  const evalCalls = Number(raw.eval_call_count ?? raw.task_count ?? raw.llm_call_count);
  const synCalls = Number(raw.synthesis_call_count ?? 0);
  const llmCalls = Number(raw.llm_call_count ?? (Number.isFinite(evalCalls) ? evalCalls + synCalls : 0));
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: total,
    http_attempted: typeof raw.http_attempted === "number" ? raw.http_attempted : undefined,
    http_succeeded: typeof raw.http_succeeded === "number" ? raw.http_succeeded : undefined,
    http_failed: typeof raw.http_failed === "number" ? raw.http_failed : undefined,
    http_unsent: typeof raw.http_unsent === "number" ? raw.http_unsent : undefined,
    http_unknown: typeof raw.http_unknown === "number" ? raw.http_unknown : undefined,
    http_pending: typeof raw.http_pending === "number" ? raw.http_pending : undefined,
    task_count: typeof raw.task_count === "number" ? raw.task_count : undefined,
    llm_call_count: Number.isFinite(llmCalls) ? llmCalls : undefined,
    eval_call_count: Number.isFinite(evalCalls) ? evalCalls : undefined,
    synthesis_call_count: Number.isFinite(synCalls) ? synCalls : undefined,
    eval_total_tokens: Number.isFinite(Number(raw.eval_total_tokens)) ? Number(raw.eval_total_tokens) : undefined,
    synthesis_total_tokens: Number.isFinite(Number(raw.synthesis_total_tokens))
      ? Number(raw.synthesis_total_tokens)
      : undefined,
  };
}

function resolveReportLlmUsage(report: ReportJson | null, job: JobRow | null): TokenUsage | null {
  const fromReport = parseTokenUsage(report?.tokens);
  if (fromReport) return fromReport;
  const fromSummary = parseTokenUsage(job?.report_summary?.tokens);
  if (fromSummary) return fromSummary;
  return parseTokenUsage(job?.tokens);
}

function extractReportBlob(root: ReportJson | null): Record<string, unknown> | null {
  if (!root) return null;
  const r = root.report ?? root["report"];
  return isRecord(r) ? r : null;
}

function truncateCopy(s: string, n: number): string {
  const t = s.trim();
  if (t.length <= n) return t;
  return `${t.slice(0, n)}…`;
}

/** 종합 분석「분석에 사용된 입력」용: 텍스트 없고 이미지만 있으면 (이미지). */
function formatSynthesisVariantInput(text: string, hasImage: boolean, maxLen: number): string {
  const t = text.trim();
  if (t) return truncateCopy(t, maxLen);
  if (hasImage) return "(이미지)";
  return "—";
}

function parseJobPayload(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as unknown;
    return typeof o === "object" && o !== null ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function payloadHasImage(payload: Record<string, unknown> | null, key: "image_a" | "image_b"): boolean {
  const ref = payload?.[key];
  if (!ref || typeof ref !== "object") return false;
  const v = (ref as Record<string, unknown>).value;
  return typeof v === "string" && v.trim().length > 0;
}

function formatPct(x: number, digits = 1): string {
  return `${(x * 100).toFixed(digits)}%`;
}

function formatDeltaPctPoints(a: number, b: number): string {
  const d = (b - a) * 100;
  const sign = d > 0 ? "+" : "";
  return `${sign}${d.toFixed(1)}%p`;
}

function scoreImprovement(a: number, b: number): string | null {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) < 1e-6) return null;
  const pct = ((b - a) / a) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatDurationSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "—";
  if (sec < 60) return `${Math.round(sec)}초`;
  if (sec < 3600) return `약 ${Math.round(sec / 60)}분`;
  return `약 ${(sec / 3600).toFixed(1)}시간`;
}

function JobProgressPanel({ progress }: { progress: JobProgress }) {
  const indeterminate = progress.percent === null;
  const pct =
    progress.percent === null ? 0 : Math.min(100, Math.max(0, progress.percent));
  const etaLines: string[] = [];
  if (progress.eta_sec !== null && Number.isFinite(progress.eta_sec))
    etaLines.push(`남은 시간(추정) ${formatDurationSec(progress.eta_sec)}`);
  if (progress.eta_at)
    etaLines.push(
      `대략 이 시각 전후 완료: ${new Date(progress.eta_at).toLocaleString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        month: "short",
        day: "numeric",
      })}`,
    );
  if (progress.avg_sec_per_task !== null && Number.isFinite(progress.avg_sec_per_task))
    etaLines.push(`평균 처리 시간 약 ${formatDurationSec(progress.avg_sec_per_task)}/건`);

  const pctLabel =
    progress.percent !== null ? `${Number.isInteger(progress.percent) ? progress.percent : progress.percent.toFixed(1)}%` : null;

  return (
    <div className="job-progress-panel">
      <div className="job-progress-head">
        <span className="job-progress-phase">{progress.label}</span>
        <span className="muted" style={{ fontSize: 12 }}>
          {progress.detail}
        </span>
      </div>
      <div className={`job-progress-track${indeterminate ? " job-progress-track--indeterminate" : ""}`}>
        {!indeterminate ? <div className="job-progress-fill" style={{ width: `${pct}%` }} /> : null}
      </div>
      {pctLabel ? (
        <p className="job-progress-pct muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
          진행도 {pctLabel}
        </p>
      ) : (
        <p className="muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
          진행 중(세부 비율은 매칭이 끝나면 표시됩니다).
        </p>
      )}
      <ul className="job-progress-meta muted">
        {progress.elapsed_since_created_sec !== null &&
        progress.elapsed_since_created_sec !== undefined &&
        Number.isFinite(progress.elapsed_since_created_sec) &&
        progress.elapsed_since_created_sec >= 1 ? (
          <li>경과 (접수 후) {formatDurationSec(progress.elapsed_since_created_sec)}</li>
        ) : null}
        {progress.elapsed_sec !== null &&
        Number.isFinite(progress.elapsed_sec) &&
        progress.elapsed_sec >= 1 ? (
          <li>평가 구간 경과 (첫 호출 이후) {formatDurationSec(progress.elapsed_sec)}</li>
        ) : null}
        {etaLines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {progress.note ? (
        <p className="job-progress-note muted" style={{ margin: "12px 0 0", fontSize: 12 }}>
          {progress.note}
        </p>
      ) : null}
      <p className="muted" style={{ margin: "10px 0 0", fontSize: 11 }}>
        진행 상황은 자동으로 갱신됩니다. 남은 시간은 처리 속도와 동시 요청 수에 따라 달라집니다.
      </p>
    </div>
  );
}

export default function JobDetailPage() {
  const params = useParams();
  const router = useRouter();
  const idStr = typeof params?.id === "string" ? params.id : null;
  const [refreshKey, setRefreshKey] = useState(0);
  const [job, setJob] = useState<JobRow | null>(null);
  const [report, setReport] = useState<ReportJson | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [synthLoading, setSynthLoading] = useState(false);
  const [synthErr, setSynthErr] = useState<string | null>(null);
  const [synthLlmBaseUrl, setSynthLlmBaseUrl] = useState("");
  const [synthLlmModel, setSynthLlmModel] = useState("");
  const [synthLlmInitialized, setSynthLlmInitialized] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const reload = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const requestSeq = useRef(0);

  const loadJob = useCallback(
    async (reset: boolean) => {
      if (!idStr) return;
      const seq = ++requestSeq.current;
      if (reset) {
        setErr(null);
        setReport(null);
      }
      try {
        const j = await apiGet<JobRow>(`/jobs/${idStr}`);
        if (seq !== requestSeq.current) return;
        setErr(null);
        setJob(j);
        if (j.status === "completed") {
          try {
            const r = await apiGet<ReportJson>(`/jobs/${idStr}/report`);
            if (seq === requestSeq.current) setReport(r);
          } catch (e) {
            if (seq === requestSeq.current) setErr(e instanceof Error ? e.message : String(e));
          }
        }
      } catch (e: unknown) {
        if (!reset || seq !== requestSeq.current) return;
        setErr(e instanceof Error ? e.message : String(e));
      }
    },
    [idStr],
  );

  useEffect(() => {
    if (!idStr) return undefined;
    void loadJob(true);
    return undefined;
  }, [idStr, refreshKey, loadJob]);

  const tracking = !!job && ["preparing", "pending", "running"].includes(job.status);
  useEffect(() => {
    if (!idStr || !tracking) return;
    let stream: EventSource | undefined;
    let fallback: number | undefined;
    function startFallback() {
      stream?.close();
      fallback ??= window.setInterval(() => void loadJob(false), 3500);
    }
    if (isDemoMode() || typeof EventSource === "undefined") {
      startFallback();
    } else {
      stream = new EventSource(`${getApiBaseUrl()}/jobs/${idStr}/events`);
      stream.onmessage = ({ data }) => {
        if (data === "missing") {
          stream?.close();
          setJob(null);
          setErr("작업을 찾을 수 없습니다.");
          return;
        }
        if (["completed", "failed"].includes(data)) startFallback();
        void loadJob(false);
      };
      stream.onerror = startFallback;
    }
    return () => {
      stream?.close();
      window.clearInterval(fallback);
    };
  }, [tracking, idStr, loadJob]);

  useEffect(() => {
    setSynthLlmInitialized(false);
  }, [idStr]);

  useEffect(() => {
    if (!job || job.status !== "completed" || synthLlmInitialized) return;
    const syn = parseSynthesis(report);
    const fromJob = jobLlmDefaults(parseJobPayload(typeof job.payload_json === "string" ? job.payload_json : undefined));
    let baseUrl = fromJob.baseUrl;
    let model = fromJob.model;
    if (syn?.base_url) baseUrl = String(syn.base_url);
    if (syn?.model) model = String(syn.model);
    try {
      const stored = localStorage.getItem(SYNTH_LLM_STORAGE_KEY);
      if (stored) {
        const o = JSON.parse(stored) as { baseUrl?: string; model?: string };
        if (o.baseUrl) baseUrl = o.baseUrl;
        if (o.model) model = o.model;
      }
    } catch {
      /* ignore */
    }
    setSynthLlmBaseUrl(baseUrl);
    setSynthLlmModel(model);
    setSynthLlmInitialized(true);
  }, [job, report, synthLlmInitialized]);

  async function onSynthesize() {
    if (!idStr) return;
    const syn = parseSynthesis(report);
    if (syn?.content && !window.confirm("기존 종합 분석을 덮어씁니다. 계속할까요?")) {
      return;
    }
    setSynthErr(null);
    setSynthLoading(true);
    try {
      await apiPost<unknown>(`/jobs/${idStr}/report/synthesize`, {
        llm_base_url: synthLlmBaseUrl.trim(),
        llm_model: synthLlmModel.trim(),
      });
      try {
        localStorage.setItem(
          SYNTH_LLM_STORAGE_KEY,
          JSON.stringify({ baseUrl: synthLlmBaseUrl.trim(), model: synthLlmModel.trim() }),
        );
      } catch {
        /* ignore */
      }
      reload();
    } catch (e: unknown) {
      setSynthErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSynthLoading(false);
    }
  }

  async function onConfirmDelete() {
    if (!idStr || !job) return;
    setDeleteErr(null);
    setDeleteLoading(true);
    try {
      await apiDelete<{ status: string; id: number }>(`/jobs/${idStr}`);
      setDeleteOpen(false);
      router.push("/jobs");
    } catch (e: unknown) {
      setDeleteErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleteLoading(false);
    }
  }

  const reportSection = extractReportBlob(report);
  const overall = reportSection ? parseOverall(reportSection) : null;
  const reportedWinner =
    reportSection && typeof reportSection.final_winner === "string" ? reportSection.final_winner : null;
  const savedReasons = Array.isArray(reportSection?.key_reasons)
    ? (reportSection.key_reasons as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const conditional = Array.isArray(reportSection?.conditional_recommendation)
    ? (reportSection.conditional_recommendation as Record<string, unknown>[])
    : [];
  const funnel = isRecord(report?.funnel) ? (report.funnel as Record<string, unknown>) : null;
  const funnelFlow = funnel && isRecord(funnel.flow) ? (funnel.flow as Record<string, unknown>) : null;
  const funnelFilter = funnel && isRecord(funnel.persona_filter) ? (funnel.persona_filter as Record<string, unknown>) : null;
  const summaryByBucket = isRecord(reportSection?.summary_by_bucket)
    ? (reportSection.summary_by_bucket as Record<string, BucketSummary>)
    : {};
  const campaign = isRecord(report?.campaign) ? (report.campaign as Record<string, unknown>) : null;
  const copyA =
    typeof campaign?.text_a === "string"
      ? (campaign.text_a as string)
      : typeof campaign?.copy_a === "string"
        ? (campaign.copy_a as string)
        : "";
  const copyB =
    typeof campaign?.text_b === "string"
      ? (campaign.text_b as string)
      : typeof campaign?.copy_b === "string"
        ? (campaign.copy_b as string)
        : "";
  const payloadParsed = parseJobPayload(typeof job?.payload_json === "string" ? job.payload_json : undefined);
  const partial = report?.partial === true || Boolean(job && isPartial(job)) || Number(funnelFlow?.failed_personas) > 0;
  const finalWinner = partial ? "inconclusive" : reportedWinner;
  const outdatedRecommendation = partial && (reportedWinner === "A" || reportedWinner === "B");
  const keyReasons = outdatedRecommendation ? [] : savedReasons;
  const goal = goalOf(reportSection?.primary_metric ?? payloadParsed?.primary_metric);
  const cohort = (report?.cohort ?? payloadParsed?.cohort) as Cohort | undefined;
  const evalLlmDefaults = jobLlmDefaults(payloadParsed);
  const synthesisBlock = parseSynthesis(report);
  const synthesisContent = outdatedRecommendation ? null : parseSynthesisContent(synthesisBlock);
  const synthesisInputsUsed = parseSynthesisInputsUsed(synthesisBlock);
  const [partialEvalPreview, setPartialEvalPreview] = useState<{
    rows: PersonaEvalRow[];
    meta: { total_rows?: number; included_rows?: number; truncated?: boolean };
  } | null>(null);

  useEffect(() => {
    if (!idStr || job?.status !== "completed" || synthesisInputsUsed?.persona_evaluations?.length) {
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiGet<{
          rows: PersonaEvalRow[];
          meta: { total_rows?: number; included_rows?: number; truncated?: boolean };
        }>(`/jobs/${idStr}/partial-evaluations`);
        if (!cancelled) setPartialEvalPreview(res);
      } catch {
        if (!cancelled) setPartialEvalPreview(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [idStr, job?.status, synthesisInputsUsed?.persona_evaluations?.length]);
  const reportLlmUsage: TokenUsage | null =
    resolveReportLlmUsage(report, job) ??
    (overall
      ? {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          llm_call_count: overall.count,
          eval_call_count: overall.count,
          synthesis_call_count: 0,
        }
      : null);

  function resetSynthLlmToEval() {
    setSynthLlmBaseUrl(evalLlmDefaults.baseUrl);
    setSynthLlmModel(evalLlmDefaults.model);
  }

  const showImgA = payloadHasImage(payloadParsed, "image_a");
  const showImgB = payloadHasImage(payloadParsed, "image_b");
  const runtime = isRecord(report?.runtime) ? report.runtime : {};
  const durations = [
    ["전체", runtime.total_sec],
    ["검색", runtime.retrieval_sec],
    ["대기", runtime.queue_sec],
    ["평가", runtime.evaluation_sec],
    ["집계", runtime.elapsed_sec],
  ].flatMap(([label, seconds]) => typeof seconds === "number"
    ? [`${label} ${seconds < 0.001 ? "0.001초 미만" : seconds.toFixed(3) + "초"}`] : []);

  const winnerIsB = finalWinner === "B";
  const winnerIsA = finalWinner === "A";

  let scoreBarA = 45;
  let scoreBarB = 55;
  if (overall) {
    const maxS = Math.max(overall.avg_score.A, overall.avg_score.B, 1e-6);
    scoreBarA = Math.round((overall.avg_score.A / maxS) * 100);
    scoreBarB = Math.round((overall.avg_score.B / maxS) * 100);
  }

  const improvement = overall ? scoreImprovement(overall.avg_score.A, overall.avg_score.B) : null;
  const confPct = overall ? Math.min(100, Math.max(0, overall.avg_confidence * 100)) : 0;

  return (
    <>
      {job?.status === "completed" && overall && report ? (
        <>
          <div className="report-page-head">
            <div>
              <nav className="report-breadcrumb" aria-label="breadcrumb">
                <Link href="/jobs">작업 큐</Link>
                <span className="material-symbols-outlined report-breadcrumb-sep" style={{ fontSize: 14 }}>
                  chevron_right
                </span>
                <span className="report-breadcrumb-current">{truncateCopy(job.title || `작업 #${idStr}`, 40)}</span>
              </nav>
              <h1>통계 리포트</h1>
            </div>
            <div className="report-actions">
              {!isDemoMode() && !!job.progress?.tasks.total && (
                <Link href={`/jobs/new?fromJob=${idStr}`} className="btn secondary">같은 표본으로 재검증</Link>
              )}
              <button type="button" className="btn secondary" onClick={() => downloadJson(`job-${idStr}-report.json`, report)}>
                <span className="material-symbols-outlined" style={{ fontSize: 18, verticalAlign: "middle", marginRight: 6 }}>
                  download
                </span>
                JSON 내보내기
              </button>
              <button type="button" className="btn" onClick={() => reload()} disabled={synthLoading}>
                <span className="material-symbols-outlined" style={{ fontSize: 18, verticalAlign: "middle", marginRight: 6 }}>
                  refresh
                </span>
                다시 불러오기
              </button>
              <button
                type="button"
                className="btn btn--danger"
                disabled={synthLoading || deleteLoading}
                onClick={() => {
                  setDeleteErr(null);
                  setDeleteOpen(true);
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 18, verticalAlign: "middle", marginRight: 6 }}>
                  delete
                </span>
                삭제
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="page-header">
          <div>
            <p style={{ margin: "0 0 8px" }}>
              <Link href="/jobs">← 작업 큐</Link>
            </p>
            <h1 className="h1">작업 #{idStr ?? "…"}</h1>
          </div>
          {idStr ? (
            <div className="page-header-actions">
              <button type="button" className="btn secondary" onClick={() => reload()}>
                새로고침
              </button>
              {job && isJobDeletable(job.status) ? (
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => {
                    setDeleteErr(null);
                    setDeleteOpen(true);
                  }}
                >
                  삭제
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {err && <div className="msg err">{err}</div>}
      {payloadParsed?.evaluator === "laya" && (
        <div className="msg" role="note">
          LAYA multilingual 평가 · 점수는 모델 확률을 0~100으로 환산한 합성 평가입니다.
          실제 클릭률·구매율과 다를 수 있습니다. 근거는 점수 요약이며, 생성형 설명이 아닙니다.
        </div>
      )}
      {payloadParsed?.evaluator === "openai_decisions" && (
        <div className="msg" role="note">
          OpenAI Decisions · gpt-6-luna가 각 문구의 관심·클릭 의도·구매 의도·신뢰를 판단한 확률을 0~100점으로 표시합니다.
        </div>
      )}
      {synthErr && <div className="msg err">{synthErr}</div>}

      {job?.status === "completed" && report && !overall && (
        <>
          <div className="msg err">리포트는 받았지만 요약 필드를 해석하지 못했습니다. 원본 JSON을 확인하세요.</div>
          <details className="raw-json-details">
            <summary>원본 JSON 보기</summary>
            <pre tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>
          </details>
        </>
      )}

      {job && !(job.status === "completed" && overall && report) && (
        <div className="card">
          <p style={{ marginTop: 0 }}>
            <strong>{job.title}</strong>
          </p>
          <p>
            상태:{" "}
            <span className="badge">
              {job.status === "preparing"
                ? "매칭 중"
                : job.status === "pending"
                  ? "대기"
                  : job.status === "running"
                    ? "실행 중"
                    : job.status === "completed"
                      ? "완료"
                      : job.status === "failed"
                        ? "실패"
                        : job.status}
            </span>
          </p>
          {job.error_message && <p style={{ color: "var(--error)" }}>{job.error_message}</p>}
          {job.status === "failed" && payloadParsed?.evaluator === "openai_decisions" && (
            <Link href={`/jobs/new?fromJob=${idStr}`}>설정을 확인하고 새 검증 준비</Link>
          )}
          <DecisionUsage tokens={reportLlmUsage} />
          <p style={{ color: "var(--on-surface-variant)", fontSize: 14 }}>
            생성 {formatWhen(job.created_at)}
            {job.finished_at && ` · 완료 ${formatWhen(job.finished_at)}`}
          </p>
          {job.progress && ["preparing", "pending", "running"].includes(job.status) ? (
            <JobProgressPanel progress={job.progress} />
          ) : null}
          {job.status === "preparing" && (
            <p style={{ color: "var(--on-surface-variant)", marginBottom: 0 }}>
              {payloadParsed?.cohort_job_id ? "기존 표본을 불러오고 있습니다." : "필터에 맞는 페르소나를 찾고 있습니다."}
            </p>
          )}
          {(job.status === "pending" || job.status === "running") && (
            <p style={{ color: "var(--on-surface-variant)", marginBottom: 0 }}>
              평가가 끝나면 이 화면에 결과가 자동으로 표시됩니다.
            </p>
          )}
          {job.status === "completed" && !report && !err && (
            <p style={{ color: "var(--on-surface-variant)", marginBottom: 0 }}>보고서 파일을 불러올 수 없습니다.</p>
          )}
          {job.status === "completed" && report && !overall && !err && (
            <p style={{ color: "var(--on-surface-variant)", marginBottom: 0 }}>
              보고서 본문은 내려받았지만 필수 필드를 읽지 못했습니다. 아래 안내를 참고하세요.
            </p>
          )}
        </div>
      )}

      {job?.status === "completed" && overall && report && (
        <>
          <ReportDecision
            winner={finalWinner}
            goal={goal}
            count={overall.count}
            tieRate={overall.win_rate.tie}
            partial={partial}
            failed={Number(funnelFlow?.failed_personas ?? 0)}
            requested={Number(funnelFlow?.requested_personas ?? 0)}
            reason={outdatedRecommendation ? "일부 평가가 실패해 이전 추천을 보류합니다." :
              typeof reportSection?.decision_reason === "string" ? reportSection.decision_reason : undefined}
            interval={reportSection?.paired_interval as PairedInterval | undefined}
            cohort={cohort}
            comparison={report.comparison as Comparison | undefined}
            means={reportSection?.metric_means as Record<Metric, ArmMeans> | undefined}
            weights={weightsFromPayload(reportSection?.metric_weights)}
          />
          <div className="report-metrics-row">
            <div className={`report-metric-card${winnerIsA ? " report-metric-card--winner" : ""}`}>
              {winnerIsA && <div className="report-winner-ribbon">WINNER</div>}
              <div className="report-metric-card-head">
                <div>
                  <span className="report-variant-eyebrow">VARIANT A</span>
                  <h3>안 A (기준)</h3>
                </div>
                <span className="material-symbols-outlined" style={{ color: "var(--outline)" }}>
                  info
                </span>
              </div>
              <div>
                <p className="report-metric-stat-label">{GOAL_LABELS[goal]} 평균</p>
                <div className="report-metric-big">
                  <span className="report-metric-big-num">{overall.avg_score.A.toFixed(2)}</span>
                  <span className="report-metric-sub">승률 {formatPct(overall.win_rate.A, 1)}</span>
                </div>
              </div>
              <div className="report-score-bar">
                <div
                  className="report-score-bar-fill report-score-bar-fill--muted"
                  style={{ width: `${scoreBarA}%` }}
                />
              </div>
            </div>

            <div className={`report-metric-card${winnerIsB ? " report-metric-card--winner" : ""}`}>
              {winnerIsB && <div className="report-winner-ribbon">WINNER</div>}
              <div className="report-metric-card-head">
                <div>
                  <span className="report-variant-eyebrow report-variant-eyebrow--primary">VARIANT B</span>
                  <h3>안 B (비교)</h3>
                </div>
                <span className="material-symbols-outlined" style={{ color: "var(--primary)", fontVariationSettings: '"FILL" 1' }}>
                  info
                </span>
              </div>
              <div>
                <p className="report-metric-stat-label">{GOAL_LABELS[goal]} 평균</p>
                <div className="report-metric-big">
                  <span className={`report-metric-big-num${winnerIsB ? " report-metric-big-num--winner" : ""}`}>
                    {overall.avg_score.B.toFixed(2)}
                  </span>
                  <span className="report-metric-sub">승률 {formatPct(overall.win_rate.B, 1)}</span>
                </div>
                {improvement && (
                  <p className="report-improve-row">
                    <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                      {overall.avg_score.B > overall.avg_score.A ? "trending_up" : overall.avg_score.B < overall.avg_score.A ? "trending_down" : "trending_flat"}
                    </span>
                    기준 대비 점수 {improvement}
                  </p>
                )}
              </div>
              <div className="report-score-bar">
                <div className="report-score-bar-fill report-score-bar-fill--primary" style={{ width: `${scoreBarB}%` }} />
              </div>
            </div>

            <div className="report-usage-card">
              <div className="report-usage-card-icon" aria-hidden>
                <span className="material-symbols-outlined">token</span>
              </div>
              <div>
                <h4>{payloadParsed?.evaluator === "openai_decisions" ? "Decisions 사용량" : "평가 사용량"}</h4>
                <p className="report-usage-stat">
                  평가 완료 <strong>{overall.count}명</strong>
                  {reportLlmUsage?.synthesis_call_count
                    ? ` · 종합 분석 ${reportLlmUsage.synthesis_call_count}회`
                    : ""}
                </p>
                <DecisionUsage tokens={reportLlmUsage} />
                <p className="report-usage-stat muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
                  입력 {Number(reportLlmUsage?.prompt_tokens ?? 0).toLocaleString()} · 출력{" "}
                  {Number(reportLlmUsage?.completion_tokens ?? 0).toLocaleString()} · 누적{" "}
                  <strong>{Number(reportLlmUsage?.total_tokens ?? 0).toLocaleString()}토큰</strong>
                </p>
                {Number(reportLlmUsage?.total_tokens ?? 0) === 0 &&
                Number(reportLlmUsage?.llm_call_count ?? reportLlmUsage?.task_count ?? 0) > 0 ? (
                  <p className="muted" style={{ margin: "8px 0 0", fontSize: 12 }}>
                    호출은 기록됐으나 엔드포인트가 usage 를 반환하지 않아 토큰이 0 으로 보일 수 있습니다.
                  </p>
                ) : null}
              </div>
            </div>

            <div className="report-confidence-card">
              <div className="report-confidence-ring">
                <span>{confPct.toFixed(1)}점</span>
              </div>
              <div className="report-confidence-heading">
                <h4>평균 절대 점수 차이</h4>
                <span className="field-help-wrap">
                  <button
                    type="button"
                    className="field-help-btn"
                    aria-label="평균 절대 점수 차이 설명 보기"
                  >
                    <span className="material-symbols-outlined" aria-hidden>
                      help
                    </span>
                  </button>
                  <div className="field-help-tooltip field-help-tooltip--report" role="tooltip">
                    <p>
                      각 페르소나에서 두 안의 주 지표 점수 차이를 절댓값으로 구해 평균했습니다.
                      어느 쪽을 선택했는지와 관계없이 점수 차이가 크면 이 값도 커집니다.
                    </p>
                    <p className="field-help-tooltip-note">이 값으로 통계적 유의성이나 예측 정확도를 판단할 수 없습니다.</p>
                  </div>
                </span>
              </div>
            </div>
          </div>

          <div className="report-synthesis-card">
            {payloadParsed?.evaluator === "openai_decisions" && keyReasons.length > 0 && (
              <>
                <h3>평가 요약</h3>
                <p>{keyReasons[0]}</p>
                {keyReasons[1] && <p className="muted">{keyReasons[1]}</p>}
              </>
            )}
            <h3>{payloadParsed?.evaluator === "openai_decisions" ? "추가 종합 분석 (선택)" : "종합 분석"}</h3>
            <p className="section-sub muted" style={{ marginTop: 0 }}>
              집계 결과와 페르소나별 평가를 선택한 모델에 전달합니다. 입력 한도를 넘으면 일부 표본이 제외됩니다.
              {showImgA || showImgB
                ? " 이 작업은 안 A·B 이미지를 종합 분석 LLM에도 첨부합니다(비전 지원 모델 필요)."
                : ""}{" "}
              API 키는 서버 환경변수 <code>LLM_API_KEY</code> 입니다.
            </p>
            <div className="report-synthesis-llm">
              <div className="row cols-2" style={{ gap: 12, marginBottom: 12 }}>
                <div>
                  <label htmlFor="synth-llm-base-url">Base URL</label>
                  <input
                    id="synth-llm-base-url"
                    type="url"
                    value={synthLlmBaseUrl}
                    onChange={(e) => setSynthLlmBaseUrl(e.target.value)}
                    disabled={synthLoading}
                    placeholder="http://localhost:11434/v1"
                    autoComplete="off"
                  />
                </div>
                <div>
                  <label htmlFor="synth-llm-model">모델</label>
                  <input
                    id="synth-llm-model"
                    type="text"
                    value={synthLlmModel}
                    onChange={(e) => setSynthLlmModel(e.target.value)}
                    disabled={synthLoading}
                    placeholder="gemma4:e2b-it-q4_K_M"
                    autoComplete="off"
                  />
                </div>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 16 }}>
                <button type="button" className="btn secondary" disabled={synthLoading} onClick={resetSynthLlmToEval}>
                  {payloadParsed?.evaluator === "openai_decisions" ? "기본 분석 모델" : "평가와 동일"}
                </button>
                <button type="button" className="btn" disabled={synthLoading} onClick={() => void onSynthesize()}>
                  <span
                    className="material-symbols-outlined"
                    style={{ fontSize: 18, verticalAlign: "middle", marginRight: 6 }}
                  >
                    {synthLoading ? "progress_activity" : "auto_awesome"}
                  </span>
                  {synthLoading ? "생성 중…" : synthesisContent ? "종합 분석 다시 생성" : "종합 분석 생성"}
                </button>
                <span className="muted" style={{ fontSize: 13 }}>
                  약 30초~2분 · LLM 1회 호출
                </span>
              </div>
            </div>
            {synthLoading ? (
              <div className="report-synthesis-loading" aria-busy="true">
                <div className="report-synthesis-skeleton" />
                <div className="report-synthesis-skeleton" />
                <div className="report-synthesis-skeleton report-synthesis-skeleton--short" />
                <p className="muted" style={{ margin: "12px 0 0", fontSize: 14 }}>
                  페르소나 평가와 별도로 LLM을 1회 호출합니다…
                </p>
              </div>
            ) : null}
            {!synthLoading && synthesisBlock?.error && !synthesisContent ? (
              <div className="msg err" style={{ marginBottom: 12 }}>
                {synthesisBlock.error}
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn secondary" onClick={() => void onSynthesize()}>
                    다시 시도
                  </button>
                </div>
              </div>
            ) : null}
            {!synthLoading && synthesisContent ? (
              <div className="report-synthesis-body">
                <p className="report-synthesis-headline">{synthesisContent.headline}</p>
                {synthesisContent.executive_summary ? (
                  <p className="report-synthesis-summary">{synthesisContent.executive_summary}</p>
                ) : null}
                {Array.isArray(synthesisContent.action_items) && synthesisContent.action_items.length > 0 ? (
                  <ul className="report-synthesis-actions">
                    {synthesisContent.action_items.map((item) => (
                      <li key={item}>
                        <span className="material-symbols-outlined" aria-hidden>
                          check_circle
                        </span>
                        {item}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {synthesisContent.segment_notes ? (
                  <details className="report-synthesis-details">
                    <summary>세그먼트 해석</summary>
                    <p>{synthesisContent.segment_notes}</p>
                  </details>
                ) : null}
                {synthesisContent.limitations ? (
                  <details className="report-synthesis-details">
                    <summary>시뮬레이션 한계</summary>
                    <p>{synthesisContent.limitations}</p>
                  </details>
                ) : null}
                {synthesisContent.full_markdown ? (
                  <details className="report-synthesis-details">
                    <summary>전체 마크다운</summary>
                    <pre className="report-synthesis-markdown">{synthesisContent.full_markdown}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}
            {!synthLoading && !synthesisContent && !synthesisBlock?.error ? (
              <p className="muted report-synthesis-empty">위에서 모델을 확인한 뒤 「종합 분석 생성」을 누르세요.</p>
            ) : null}
            {synthesisBlock?.generated_at || synthesisBlock?.model ? (
              <p className="report-synthesis-meta">
                {synthesisBlock?.generated_at ? (
                  <span>생성: {new Date(synthesisBlock.generated_at).toLocaleString()}</span>
                ) : null}
                {synthesisBlock?.model ? <span> · 모델: {synthesisBlock.model}</span> : null}
                {synthesisBlock?.multimodal ? <span> · 이미지 첨부됨</span> : null}
                {synthesisBlock?.tokens && Number(synthesisBlock.tokens.total_tokens) > 0 ? (
                  <span> · 토큰: {Number(synthesisBlock.tokens.total_tokens).toLocaleString()} (종합 분석만)</span>
                ) : null}
              </p>
            ) : null}
            <details className="report-synthesis-sources raw-json-details" style={{ marginTop: 12 }}>
              <summary>분석에 사용된 입력</summary>
              <p className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
                종합 분석 LLM에는 <strong>집계 리포트</strong>와{" "}
                <strong>partial.jsonl 페르소나별 평가 전체 표본</strong>(reason 포함)이 함께 전달됩니다.
              </p>
              <p className="muted" style={{ fontSize: 13 }}>
                <strong>맥락</strong>
                <br />
                {truncateCopy(
                  synthesisInputsUsed?.context ??
                    (typeof campaign?.context === "string" ? campaign.context : ""),
                  500,
                ) || "—"}
              </p>
              <p className="muted" style={{ fontSize: 13 }}>
                <strong>안 A</strong>:{" "}
                {formatSynthesisVariantInput(
                  synthesisInputsUsed?.text_a ?? copyA,
                  showImgA,
                  200,
                )}
                <br />
                <strong>안 B</strong>:{" "}
                {formatSynthesisVariantInput(
                  synthesisInputsUsed?.text_b ?? copyB,
                  showImgB,
                  200,
                )}
                {synthesisInputsUsed?.multimodal || synthesisBlock?.multimodal ? (
                  <>
                    <br />
                    <span style={{ fontSize: 12 }}>이미지: LLM에 data URL로 첨부됨</span>
                  </>
                ) : null}
              </p>
              <p className="muted" style={{ fontSize: 13 }}>
                <strong>집계</strong>
                {synthesisInputsUsed?.aggregation?.final_winner || finalWinner ? (
                  <>
                    {" "}
                    · 판정 {resultLabel(finalWinner ?? synthesisInputsUsed?.aggregation?.final_winner)}
                  </>
                ) : null}
                {overall?.count != null ? <> · 표본 {overall.count}건</> : null}
              </p>
              {(synthesisInputsUsed?.aggregation?.key_reasons ?? keyReasons).length > 0 ? (
                <>
                  <p className="muted" style={{ fontSize: 12, margin: "8px 0 4px" }}>
                    핵심 인사이트(집계 요약)
                  </p>
                  <ul className="muted" style={{ fontSize: 13, paddingLeft: "1.1rem", marginTop: 0 }}>
                    {(synthesisInputsUsed?.aggregation?.key_reasons ?? keyReasons).map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </>
              ) : null}
              {(() => {
                const evalRows =
                  synthesisInputsUsed?.persona_evaluations ??
                  partialEvalPreview?.rows ??
                  [];
                const evalMeta =
                  synthesisInputsUsed?.persona_evaluations_meta ??
                  synthesisBlock?.persona_evaluations_meta ??
                  partialEvalPreview?.meta;
                const total = evalMeta?.total_rows ?? evalRows.length;
                const included = evalMeta?.included_rows ?? evalRows.length;
                if (!total && evalRows.length === 0) {
                  return (
                    <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
                      <strong>페르소나별 평가 표본</strong>: 아직 없거나 불러오지 못했습니다. 종합 분석을 다시
                      생성하면 스냅샷이 저장됩니다.
                    </p>
                  );
                }
                return (
                  <div style={{ marginTop: 10 }}>
                    <p className="muted" style={{ fontSize: 13, margin: "0 0 6px" }}>
                      <strong>페르소나별 평가 표본</strong> (partial.jsonl)
                      {total ? (
                        <>
                          {" "}
                          · {included.toLocaleString()}/{total.toLocaleString()}건
                          {evalMeta?.truncated ? " (프롬프트 길이 상한으로 일부만 포함)" : " 전체 포함"}
                        </>
                      ) : null}
                    </p>
                    <ul
                      className="muted report-synthesis-persona-list"
                      style={{ fontSize: 12, paddingLeft: "1.1rem", margin: 0, maxHeight: 280, overflow: "auto" }}
                    >
                      {evalRows.map((row, i) => (
                        <li key={`${row.persona_id ?? "row"}-${i}`} style={{ marginBottom: 6 }}>
                          {formatPersonaEvalLine(row)}
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })()}
            </details>
          </div>

          <div className="report-section-card">
            <h3>연령대별 요약</h3>
            <p className="section-sub">
              {GOAL_LABELS[goal]} 기준으로 A와 B가 각각 앞선 비율과 무승부 비율을 표시합니다.
            </p>
            <div className="report-legend">
              <div className="report-legend-item">
                <span className="report-legend-dot report-legend-dot--a" />
                Variant A
              </div>
              <div className="report-legend-item">
                <span className="report-legend-dot report-legend-dot--b" />
                Variant B
              </div>
              {overall.win_rate.tie > 0 && (
                <div className="report-legend-item">
                  <span className="report-legend-dot report-legend-dot--tie" />무승부
                </div>
              )}
            </div>
            <div className="bucket-bars">
              {BUCKET_ORDER.map((bucket) => {
                const s = summaryByBucket[bucket];
                if (!s || typeof s.count !== "number" || s.count <= 0) return null;
                let wrA = Number(s.win_rate?.A);
                let wrB = Number(s.win_rate?.B);
                let tie = Number(s.win_rate?.tie ?? 0);
                if (Number.isFinite(wrA) && Number.isFinite(wrB) && (wrA > 1 || wrB > 1 || tie > 1)) {
                  tie /= 100;
                  wrA /= 100;
                  wrB /= 100;
                }
                const winOk =
                  Number.isFinite(wrA) &&
                  Number.isFinite(wrB) &&
                  wrA >= 0 &&
                  wrB >= 0 &&
                  wrA <= 1 &&
                  wrB <= 1 &&
                  tie >= 0 && tie <= 1 && Math.abs(wrA + wrB + tie - 1) < 0.02;
                let normA: number;
                let normB: number;
                let barMode: "win" | "score_share" = "win";
                if (winOk) {
                  const sumW = wrA + wrB + tie;
                  normA = sumW > 0 ? (wrA / sumW) * 100 : 50;
                  normB = sumW > 0 ? (wrB / sumW) * 100 : 50;
                } else {
                  barMode = "score_share";
                  const a = Number(s.avg_score?.A);
                  const b = Number(s.avg_score?.B);
                  const t = Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b >= 0 ? a + b : 0;
                  normA = t > 0 ? (a / t) * 100 : 50;
                  normB = t > 0 ? (b / t) * 100 : 50;
                }
                const range = cohort?.age_ranges?.[bucket];
                const label = range ? (range[0] === range[1] ? `${range[0]}세` : `${range[0]}~${range[1]}세`) : BUCKET_LABEL[bucket] ?? bucket;
                const avgA = s.avg_score?.A;
                const avgB = s.avg_score?.B;
                const scoreHint =
                  typeof avgA === "number" &&
                  typeof avgB === "number" &&
                  Number.isFinite(avgA) &&
                  Number.isFinite(avgB)
                    ? ` · ${GOAL_LABELS[goal]} 평균 A ${avgA.toFixed(1)} / B ${avgB.toFixed(1)}`
                    : "";
                const tipA =
                  barMode === "win"
                    ? `승률 A ${formatPct(wrA, 1)}${scoreHint}`
                    : `평균 가중 점수 비중 ~${normA.toFixed(0)}%(구버전 리포트 등 승률 없음)${scoreHint}`;
                const tipB =
                  barMode === "win"
                    ? `승률 B ${formatPct(wrB, 1)}${scoreHint}`
                    : `평균 가중 점수 비중 ~${normB.toFixed(0)}%(구버전 리포트 등 승률 없음)${scoreHint}`;
                return (
                  <div key={bucket} className="bucket-bar-row">
                    <strong>{label}</strong>
                    <div
                      className="bucket-bar-track"
                      style={{ gridTemplateColumns: `${normA}fr ${winOk ? tie * 100 : 0}fr ${normB}fr` }}
                    >
                      <div className="bucket-bar-seg bucket-bar-seg--a" title={tipA}>
                        {normA >= 12 ? "A" : null}
                      </div>
                      <div className="bucket-bar-seg bucket-bar-seg--tie" title={`무승부 ${formatPct(tie)}`}>
                        {winOk && tie >= 0.2 ? "무승부" : null}
                      </div>
                      <div className="bucket-bar-seg bucket-bar-seg--b" title={tipB}>
                        {normB >= 12 ? "B" : null}
                      </div>
                    </div>
                    <span className="bucket-bar-meta">
                      {s.count}명 · {winOk ? `A ${formatPct(wrA)} · B ${formatPct(wrB)}${tie > 0 ? " · 무승부 " + formatPct(tie) : ""}` : "가중 점수 비중"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="report-detail-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>지표</th>
                  <th>Variant A</th>
                  <th>Variant B</th>
                  <th>차이 (B − A)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>표본 수 (페르소나)</td>
                  <td className="mono-cell">{overall.count}</td>
                  <td className="mono-cell">{overall.count}</td>
                  <td className="mono-cell">—</td>
                </tr>
                <tr>
                  <td>{GOAL_LABELS[goal]} 평균</td>
                  <td className="mono-cell">{overall.avg_score.A.toFixed(3)}</td>
                  <td className="mono-cell">{overall.avg_score.B.toFixed(3)}</td>
                  <td className="mono-cell" style={{ fontWeight: 700, color: "var(--primary)" }}>
                    {(overall.avg_score.B - overall.avg_score.A).toFixed(3)}
                  </td>
                </tr>
                <tr>
                  <td>승률 (우세 비율)</td>
                  <td className="mono-cell">{formatPct(overall.win_rate.A)}</td>
                  <td className="mono-cell">{formatPct(overall.win_rate.B)}</td>
                  <td className="mono-cell" style={{ fontWeight: 700, color: "var(--primary)" }}>
                    {formatDeltaPctPoints(overall.win_rate.A, overall.win_rate.B)}
                  </td>
                </tr>
                {overall.win_rate.tie > 0 && (
                  <tr><td>무승부</td><td colSpan={3}>{formatPct(overall.win_rate.tie)}</td></tr>
                )}
                <tr>
                  <td>최종 판정</td>
                  <td colSpan={3} style={{ fontWeight: 700 }}>
                    {resultLabel(finalWinner)}
                  </td>
                </tr>
              </tbody>
            </table>
            <div className="report-detail-foot">
              합성 페르소나의 평가 점수입니다. 실제 전환율과 다를 수 있습니다.
              {durations.length > 0 && <div>{durations.join(" · ")}</div>}
              {reportLlmUsage ? (
                <>
                  {" "}
                  집계 {overall.count}명
                  {payloadParsed?.evaluator === "openai_decisions" && ` · 점수에 반영된 응답 ${overall.count * 2}건`}
                  {" · "}총 {Number(reportLlmUsage.total_tokens).toLocaleString()}토큰
                </>
              ) : null}
            </div>
          </div>

          {funnel && (
            <div className="report-section-card">
              <h3>퍼널 정보</h3>
              <p className="section-sub">이번 리포트 집계에 사용된 필터와 표본 흐름입니다.</p>
              <div className="report-detail-table-wrap" style={{ marginTop: 8 }}>
                <table>
                  <tbody>
                    {typeof funnelFlow?.requested_personas === "number" && (
                      <tr><td>목표 표본</td><td className="mono-cell">{funnelFlow.requested_personas}</td></tr>
                    )}
                    <tr>
                      <td>선정 표본</td>
                      <td className="mono-cell">{Number(funnelFlow?.selected_personas ?? 0)}</td>
                    </tr>
                    <tr>
                      <td>평가 완료</td>
                      <td className="mono-cell">{Number(funnelFlow?.scored_personas ?? 0)}</td>
                    </tr>
                    <tr>
                      <td>실패/제외</td>
                      <td className="mono-cell">{Number(funnelFlow?.failed_personas ?? 0)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {funnelFilter ? (
                <details className="raw-json-details" style={{ marginTop: 10 }}>
                  <summary>적용 필터(JSON)</summary>
                  <pre tabIndex={0}>{JSON.stringify(funnelFilter, null, 2)}</pre>
                </details>
              ) : null}
            </div>
          )}

          <div className="copy-compare-grid">
            <div>
              <h3 className="section-title" style={{ marginTop: 0, display: "flex", alignItems: "center", gap: 8 }}>
                <span className="material-symbols-outlined">visibility</span>
                텍스트 · 이미지 비교
              </h3>
              <div className="copy-compare-preview">
                <div>
                  <div className="copy-preview-label">Control (A)</div>
                  {showImgA && idStr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      className="job-variant-thumb"
                      src={jobVariantImageUrl(idStr, "a")}
                      alt=""
                    />
                  ) : null}
                  <div className="copy-preview-box">{truncateCopy(copyA, 1200) || "—"}</div>
                </div>
                <div>
                  <div className="copy-preview-label copy-preview-label--b">Variant (B)</div>
                  {showImgB && idStr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      className="job-variant-thumb"
                      src={jobVariantImageUrl(idStr, "b")}
                      alt=""
                    />
                  ) : null}
                  <div className="copy-preview-box copy-preview-box--b">{truncateCopy(copyB, 1200) || "—"}</div>
                </div>
              </div>
            </div>
            <div className="report-insight-card">
              <h3>핵심 인사이트</h3>
              <p className="muted" style={{ margin: "0 0 10px", fontSize: 13 }}>
                앞 줄은 표본 전체 집계 수치, 이어서 연령대별 요약, 마지막은{" "}
                <strong>전체 평가 표본</strong>에서 점수 차가 큰 순으로 고른 평가 근거입니다(각 줄에 그
                페르소나가 선호한 안이 표시됩니다).
              </p>
              <div className="report-insight-body">
                <div className="report-insight-icon">
                  <span className="material-symbols-outlined">lightbulb</span>
                </div>
                <div>
                  {keyReasons.length > 0 ? (
                    <>
                      <p>{keyReasons[0]}</p>
                      <ul className="muted" style={{ margin: "8px 0 0", paddingLeft: "1.1rem" }}>
                        {keyReasons.slice(1).map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>추출된 요약 근거 문장이 없습니다. 원본 JSON에서 세부 페르소나 결과를 확인하세요.</p>
                  )}
                  {(winnerIsA || winnerIsB) && conditional.length > 0 && (
                    <p className="muted" style={{ marginTop: 12 }}>
                      <strong>조건부 추천:</strong>{" "}
                      {conditional
                        .map((c) => `${BUCKET_LABEL[String(c.bucket)] ?? c.bucket} → ${resultLabel(String(c.winner))}`)
                        .join(" · ")}
                    </p>
                  )}
                </div>
              </div>
            </div>
          </div>

          <details className="raw-json-details">
            <summary>원본 JSON 보기</summary>
            <pre tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>
          </details>
        </>
      )}
      <ConfirmDeleteJobDialog
        job={deleteOpen && job ? { id: job.id, title: job.title } : null}
        loading={deleteLoading}
        error={deleteErr}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => void onConfirmDelete()}
      />
    </>
  );
}
