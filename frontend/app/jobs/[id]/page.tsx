"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ConfirmDeleteJobDialog } from "@/components/ConfirmDeleteJobDialog";
import { AgeChart, DecisionUsage, MatchedComparison, MetricChart, ReportDecision } from "@/components/ReportDecision";
import { ReportDetails } from "@/components/ReportDetails";
import { ReportEvidence } from "@/components/ReportEvidence";
import { ReportSynthesis } from "@/components/ReportSynthesis";
import { apiDelete, apiGet, type JobProgress, type JobRow } from "@/lib/api";
import { getApiBaseUrl } from "@/lib/api-base";
import { isDemoMode, isDemoExample } from "@/lib/demo-mode";
import { formatWhen, isJobDeletable, statusPill } from "@/lib/job-display";
import { type Goal, GOAL_LABELS, goalOf, resultLabel } from "@/lib/experiment";
import { downloadFile, exportScores, jobPayload, reportView, type StatisticsResponse, type SavedReport, type ReportView } from "@/lib/report-view";
import styles from "./report.module.css";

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

function Actions({ view, job, refresh, busy, onDelete }: {
  view: ReportView | null; job: JobRow; refresh: () => void; busy: boolean; onDelete: () => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function outside(event: MouseEvent) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener("click", outside);
    return () => document.removeEventListener("click", outside);
  }, []);
  return <div className={styles.actions}>
    {view && <Link className={styles.primary} href={`/jobs/new?fromJob=${job.id}`}>
      {isDemoMode() || job.progress?.tasks.total ? "같은 표본으로 재검증" : "복제·수정"}
    </Link>}
    {view && <button className={styles.secondary} type="button" onClick={() => window.print()}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
        <path d="M6 8V3h12v5M6 18H3V8h18v10h-3M6 14h12v7H6zM17 11h1"/>
      </svg>인쇄 · PDF
    </button>}
    {!view && <button className={styles.secondary} type="button" onClick={refresh}>새로고침</button>}
    {isJobDeletable(job.status) && (
      <details ref={menu} className={styles.menu} onKeyDown={e => {
        if (e.key === "Escape" && menu.current) {
          menu.current.open = false;
          menu.current.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label="작업 메뉴" title="작업 메뉴">•••</summary>
        <div onClick={() => { if (menu.current) menu.current.open = false; }}>
          {view?.stats && <button type="button" onClick={() => exportScores(view)}>개별 점수 CSV 저장</button>}
          {view && <>
            <button type="button" onClick={() => downloadFile(`job-${job.id}-report.json`, JSON.stringify(view.file, null, 2), "application/json;charset=utf-8")}>원본 JSON 저장</button>
            <button type="button" disabled={busy} onClick={refresh}>다시 불러오기</button>
          </>}
          {!isDemoExample(job.id) && <button type="button" disabled={busy} className={styles.delete} onClick={onDelete}>작업 삭제</button>}
        </div>
      </details>
    )}
  </div>;
}

function Results({ view, onRefresh, onBusyChange, onChangeGoal }: {
  view: ReportView; onRefresh: () => void; onBusyChange: (b:boolean) => void; onChangeGoal: (goal:Goal) => void;
}) {
  const [bucket, setBucket] = useState("");
  const evidence = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  function inspect(key: string) {
    setBucket(key);
    if (evidence.current) {
      evidence.current.open = true;
      evidence.current.querySelector("summary")?.focus({ preventScroll:true });
      evidence.current.scrollIntoView({ block:"start" });
    }
  }
  function choose(goal: Goal) {
    onChangeGoal(goal);
    if (summary.current && summary.current.getBoundingClientRect().top < 64) {
      summary.current.scrollIntoView({ block: "start" });
      document.getElementById("report-goal")?.focus({ preventScroll:true });
    }
  }
  const { stats, job, file, original, saved } = view;
  const revised = stats && stats.objectives[original].final_winner !== saved.final_winner;
  return <>
    <div ref={summary} className={styles.summary}>
      <ReportDecision view={view} onChangeGoal={choose} />
    </div>
    {view.unavailable && <p className={styles.notice} role="status">{view.unavailable}</p>}
    {revised && <p className={styles.notice}>저장된 원래 판정은 {resultLabel(saved.final_winner)}입니다. 이 화면은 동일 점수를 현재 무승부·표본 충족 기준으로 집계합니다.</p>}
    <div className={styles.charts}>
      <MetricChart view={view} onChangeGoal={choose} />
      <AgeChart view={view} onInspect={inspect} />
    </div>
    {stats && (
      <details className={styles.evidence} ref={evidence}>
        <summary>개별 평가 보기 <span>{GOAL_LABELS[view.goal]} · {stats.rows.length}명</span></summary>
        <div><ReportEvidence view={view} bucket={bucket} onBucket={setBucket} /></div>
      </details>
    )}
    <MatchedComparison view={view} onChangeGoal={choose} />
    <ReportSynthesis key={job.id} job={job} report={file} onRefresh={onRefresh} onBusyChange={onBusyChange}
      activeGoal={view.goal} activeWinner={view.winner} />
    <ReportDetails view={view} />
  </>;
}

function JobDetail({ id }: {id: string}) {
  const router = useRouter();
  const [job, setJob] = useState<JobRow | null>(null);
  const [file, setFile] = useState<SavedReport | null>(null);
  const [stats, setStats] = useState<StatisticsResponse | null>(null);
  const [selected, setSelected] = useState<Goal | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [fetching, setFetching] = useState(true);
  const [synthLoading, setSynthLoading] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const loadJob = useCallback(async (manual = false) => {
    const seq = ++requestSeq.current;
    if (manual) setFetching(true);
    try {
      const j = await apiGet<JobRow>(`/jobs/${id}`);
      if (seq !== requestSeq.current) return;
      setErr(null);
      setJob(j);
      if (j.status !== "completed") return;
      const [report, statistics] = await Promise.all([
        apiGet<SavedReport>(`/jobs/${id}/report`),
        apiGet<StatisticsResponse>(`/jobs/${id}/report/statistics`).catch(
          () => ({available:false, reason:"개별 평가 자료를 불러오지 못해 저장된 통계만 표시합니다."} as const)
        ),
      ]);
      if (seq === requestSeq.current) {
        setFile(report);
        setStats(statistics);
      }
    } catch {
      if (seq === requestSeq.current) setErr(isDemoMode() ? "이 탭에서 찾을 수 없는 작업입니다. 리포트 목록에서 예시를 선택하세요." : "작업 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      if (seq === requestSeq.current) setFetching(false);
    }
  }, [id]);
  useEffect(() => {
    const sequence = requestSeq;
    const query = new URLSearchParams(window.location.search);
    if (isDemoMode() && query.has("goal")) setSelected(goalOf(query.get("goal")));
    void loadJob(true);
    return () => { ++sequence.current; };
  }, [loadJob]);

  const tracking = !!job && ["preparing", "pending", "running"].includes(job.status);
  useEffect(() => {
    if (!tracking) return;
    let stream: EventSource | undefined;
    let fallback: number | undefined;
    function startFallback() {
      stream?.close();
      fallback ??= window.setInterval(() => void loadJob(), isDemoMode() ? 450 : 3500);
    }
    if (isDemoMode() || typeof EventSource === "undefined") {
      startFallback();
    } else {
      stream = new EventSource(`${getApiBaseUrl()}/jobs/${id}/events`);
      stream.onmessage = ({ data }) => {
        if (data === "missing") {
          stream?.close();
          setJob(null);
          setErr("작업을 찾을 수 없습니다.");
          return;
        }
        if (["completed", "failed"].includes(data)) startFallback();
        void loadJob();
      };
      stream.onerror = startFallback;
    }
    return () => { stream?.close(); window.clearInterval(fallback); };
  }, [tracking, id, loadJob]);

  async function remove() {
    if (!job || isDemoExample(job.id) || !isJobDeletable(job.status)) return;
    setDeleteLoading(true);
    setDeleteErr(null);
    try {
      await apiDelete(`/jobs/${id}`);
      setDeleteOpen(false);
      router.push(job.status === "completed" ? "/reports" : "/jobs");
    } catch {
      setDeleteErr("삭제할 수 없습니다. 작업 상태를 확인하세요.");
    } finally {
      setDeleteLoading(false);
    }
  }

  const view = job && file ? reportView(job, file, stats, selected) : null;
  const done = job?.status === "completed";
  const refresh = () => void loadJob(true);
  const pill = job && statusPill(job.status);
  return (
    <div className={styles.report}>
      <header className={styles.header}>
        <div className={styles.identity}>
          <nav aria-label="현재 위치">
            <Link href={done ? "/reports" : "/jobs"}>‹ {done ? "리포트 목록" : "작업 큐"}</Link>
            <span>#{id}</span>
            {job?.finished_at && <span>{formatWhen(job.finished_at)}</span>}
          </nav>
          <h1>{done ? "통계 리포트" : job ? "검증 작업" : "검증 결과"}{isDemoMode() && " · 데모"}</h1>
          {job?.title && <p>{job.title}</p>}
        </div>
        {job && <Actions view={view} job={job} refresh={refresh} busy={synthLoading || fetching}
          onDelete={() => {setDeleteErr(null); setDeleteOpen(true);}} />}
      </header>
      {err && <div role="alert" className="msg err">{err} <button type="button" onClick={refresh}>다시 시도</button></div>}
      {view ? <Results view={view} onRefresh={refresh} onBusyChange={setSynthLoading} onChangeGoal={setSelected} />
        : file && done ? <section className="card">
          <p>저장된 통계 형식을 읽을 수 없습니다.</p>
          <button type="button" onClick={() => downloadFile(`job-${id}-report.json`, JSON.stringify(file,null,2), "application/json")}>원본 JSON 저장</button>
        </section> : job && !done ? <section className="card">
          {pill && <span className={pill.cls}>{pill.label}</span>}
          <p>접수 {formatWhen(job.created_at)}{job.finished_at && ` · 종료 ${formatWhen(job.finished_at)}`}</p>
          {job.error_message && <p role="alert" style={{color:"var(--error)"}}>{job.error_message}</p>}
          <DecisionUsage tokens={job.tokens} />
          {tracking && job.progress && <JobProgressPanel progress={job.progress} />}
          {tracking && <p>{job.status === "preparing" ? (jobPayload(job).cohort_job_id ?
            "기존 표본을 불러오고 있습니다." : "평가 대상을 찾고 있습니다.") : "평가가 끝나면 결과가 자동으로 표시됩니다."}</p>}
          {job.status === "failed" && !isDemoMode() && <Link href={`/jobs/new?fromJob=${id}`}>설정을 확인하고 새 검증 준비</Link>}
        </section> : !err && <p role="status" className={styles.notice}>검증 결과를 불러오고 있습니다…</p>}
      <ConfirmDeleteJobDialog job={deleteOpen && job ? {id:job.id,title:job.title} : null}
        loading={deleteLoading} error={deleteErr} onCancel={() => setDeleteOpen(false)} onConfirm={() => void remove()} />
    </div>
  );
}

export default function JobDetailPage() {
  const { id } = useParams<{ id: string }>();
  return id ? <JobDetail key={id} id={id} /> : null;
}
