"use client";

import Link from "next/link";
import { isDemoExample } from "@/lib/demo-mode";
import { useEffect, useState } from "react";
import { ConfirmDeleteJobDialog } from "@/components/ConfirmDeleteJobDialog";
import { JobsSearchField } from "@/components/JobsSearchField";
import { apiDelete, apiGet, type JobRow, type JobsListPage, type ReportSummary } from "@/lib/api";
import { GOAL_LABELS, type Goal, type PairedInterval } from "@/lib/experiment";
import { formatWhen, isJobDeletable, isPartial, reportDuration } from "@/lib/job-display";
import { useLazySearch } from "@/lib/use-lazy-search";
import styles from "./CompletedReportsPanel.module.css";

const PAGE_SIZE = 10;

type SavedSummary = ReportSummary & {
  primary_metric?: Goal;
  paired_interval?: PairedInterval | null;
};

function ReportEntry({ job, onDelete }: { job: JobRow; onDelete: () => void }) {
  const summary: SavedSummary | null | undefined = job.report_summary;
  const overall = summary?.overall;
  const n = overall?.count ?? summary?.funnel?.flow?.scored_personas;
  const selected = summary?.funnel?.flow?.selected_personas;
  const partial = isPartial(job) || (selected != null && n != null && n < selected);
  const goal = summary?.primary_metric;
  const goalLabel = goal && Object.hasOwn(GOAL_LABELS, goal) ? GOAL_LABELS[goal] : "평균 점수";
  const means = overall?.avg_score;
  const valid = means && [means.A, means.B].every(score => Number.isFinite(score) && score >= 0 && score <= 100);
  const diff = valid ? means.A - means.B : null;
  const interval = summary?.paired_interval;
  const uncertain = interval && Number.isFinite(interval.low) && Number.isFinite(interval.high)
    && interval.low <= 0 && interval.high >= 0;
  const held = partial || (n != null && n < 8) || summary?.final_winner === "inconclusive";
  const tie = !held && (summary?.final_winner === "tie" || diff === 0);
  const lead = !held && !tie && diff != null ? (diff > 0 ? "A" : "B") : null;
  const gap = diff == null ? "" : Math.abs(diff) < 0.005 ? "0.01점 미만" : `+${Math.abs(diff).toFixed(2)}점`;
  const title = job.title || `작업 #${job.id}`;
  const url = `/jobs/${job.id}`;
  const duration = reportDuration(job);
  return (
    <li className={styles.entry}>
      <div className={styles.identity}>
        <div className={styles.caption}>
          <span>#{job.id}</span>
          {n != null && <span>{partial && selected != null && selected > n ? `${selected}명 중 ` : ""}{n}명 평가</span>}
          {partial && <span className={styles.warning}>부분 완료</span>}
        </div>
        <Link className={styles.title} href={url}>{title}</Link>
        <div className={styles.caption}>
          {job.finished_at && <span>{formatWhen(job.finished_at)} 완료</span>}
          {duration !== "—" && <span>소요 {duration}</span>}
        </div>
      </div>
      <div className={styles.scores}>
        <span className={styles.metric}>{goalLabel}</span>
        {valid ? (["A", "B"] as const).map(arm => (
          <div className={styles.score} data-arm={arm} key={arm}>
            <b>{arm}</b>
            <div className={styles.track} aria-hidden><div style={{ width: `${means[arm]}%` }} /></div>
            <strong>{means[arm].toFixed(2)}</strong>
          </div>
        )) : <span className={styles.unavailable}>점수 정보 없음</span>}
      </div>
      <div className={styles.result}>
        <strong data-arm={lead ?? undefined}>{held ? "추천 보류" : tie ? "무승부" : lead ? `${lead} ${gap}` : "차이 정보 없음"}</strong>
        {lead && uncertain && <small className={styles.warning}>우세 불확실</small>}
      </div>
      <div className={styles.actions}>
        <Link href={url} aria-label={`#${job.id} 통계 리포트 열기`}>리포트 열기</Link>
        <Link href={`/jobs/new?fromJob=${job.id}`} aria-label={`#${job.id} 복제·수정`}>복제·수정</Link>
        {isJobDeletable(job.status) && !isDemoExample(job.id) && (
          <button type="button" onClick={onDelete} aria-label={`#${job.id} 삭제`}>삭제</button>
        )}
      </div>
    </li>
  );
}

export function CompletedReportsPanel() {
  const search = useLazySearch();
  const term = search.query.replace(/^#(?=\d+$)/, "");
  const [position, setPosition] = useState({ term: "", page: 1 });
  const page = position.term === term ? position.page : 1;
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [total, setTotal] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<JobRow | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  useEffect(() => { setPosition({ term, page: 1 }); }, [term]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    const params = new URLSearchParams({
      omit_payload: "true", include_total: "true", limit: String(PAGE_SIZE),
      offset: String((page - 1) * PAGE_SIZE), status: "completed",
    });
    if (term) params.set("q", term);
    apiGet<JobsListPage>(`/jobs?${params}`).then(data => {
      if (cancelled) return;
      const last = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
      if (page > last) {
        setPosition({ term, page: last });
        return;
      }
      setJobs(data.items);
      setTotal(data.total);
      setLoading(false);
    }).catch((e: unknown) => {
      if (cancelled) return;
      setErr(e instanceof Error ? e.message : String(e));
      setJobs([]);
      setTotal(0);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [page, term, revision]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = (page - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(page * PAGE_SIZE, total);

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleteErr(null);
    setDeleteLoading(true);
    try {
      await apiDelete<{ status: string; id: number }>(`/jobs/${pendingDelete.id}`);
      setPendingDelete(null);
      if (jobs.length === 1 && page > 1) setPosition({ term, page: page - 1 });
      else setRevision(value => value + 1);
    } catch (e: unknown) {
      setDeleteErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleteLoading(false);
    }
  }

  return (
    <section className={`panel-rounded ${styles.panel}`} aria-label="완료된 검증">
      <div className={styles.toolbar}>
        <h2 aria-live="polite">{term ? "검색 결과" : "완료된 검증"} <span>{loading ? "…" : `${total.toLocaleString("ko-KR")}건`}</span></h2>
        <div className={styles.search}>
          <JobsSearchField value={search.input} onChange={search.setInput} onKeyDown={search.onKeyDown}
            onBlur={search.onBlur} placeholder="검증 이름 또는 번호 검색" ariaLabel="완료 리포트 검색"
            showClear={Boolean(search.input)} onClear={search.clear} />
        </div>
      </div>
      {err ? (
        <div className={styles.empty} role="alert">
          <p>리포트 목록을 불러오지 못했습니다.</p>
          <button type="button" onClick={() => setRevision(value => value + 1)}>다시 시도</button>
        </div>
      ) : loading ? <p className={styles.empty} role="status">리포트 목록을 불러오는 중…</p>
        : !jobs.length ? (
          <div className={styles.empty}>
            {term ? <>검색 결과가 없습니다. <button type="button" className="btn-link" onClick={search.clear}>전체 보기</button></>
              : <>아직 완료된 검증이 없습니다. <Link href="/jobs/new">새 검증 시작하기</Link></>}
          </div>
        ) : (
          <>
            <div className={styles.headings} aria-hidden>
              <span>검증 이름</span><span>평균 점수 (100점 만점)</span><span>평균 차이</span><span>작업</span>
            </div>
            <ul className={styles.rows}>
              {jobs.map(job => <ReportEntry key={job.id} job={job} onDelete={() => {
                setDeleteErr(null);
                setPendingDelete(job);
              }} />)}
            </ul>
            <nav className={styles.pagination} aria-label="완료 리포트 페이지">
              <span>{rangeStart}–{rangeEnd} / {total}건</span>
              <div>
                <button type="button" disabled={page <= 1} onClick={() => setPosition({ term, page: page - 1 })}>이전</button>
                <span aria-live="polite">{page} / {totalPages}</span>
                <button type="button" disabled={page >= totalPages} onClick={() => setPosition({ term, page: page + 1 })}>다음</button>
              </div>
            </nav>
          </>
        )}
      <ConfirmDeleteJobDialog job={pendingDelete} loading={deleteLoading} error={deleteErr}
        onCancel={() => setPendingDelete(null)} onConfirm={() => void confirmDelete()} />
    </section>
  );
}
