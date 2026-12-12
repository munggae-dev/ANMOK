import type { JobRow } from "./api";

const JOB_DELETABLE_STATUSES = new Set(["failed", "completed"]);

export function isJobDeletable(status: string): boolean {
  return JOB_DELETABLE_STATUSES.has(status);
}

export function statusPill(status: string): { cls: string; label: string } {
  if (status === "completed") return { cls: "status-pill status-pill--completed", label: "완료" };
  if (status === "failed") return { cls: "status-pill status-pill--failed", label: "실패" };
  if (status === "running") return { cls: "status-pill status-pill--running", label: "실행 중" };
  if (status === "preparing")
    return { cls: "status-pill status-pill--preparing", label: "매칭 중" };
  return { cls: "status-pill status-pill--pending", label: "대기" };
}

export function formatReportDuration(sec?: number): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) return "—";
  if (sec < 60) return `${sec.toFixed(1)}초`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}분 ${s}초`;
}

function serverTime(iso: string) {
  const value = iso.replace(" ", "T");
  return new Date(/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value : value + "Z");
}

export function isPartial(job: JobRow) {
  return job.status === "completed" && (
    Boolean(job.report_summary?.partial) || Number(job.report_summary?.funnel?.flow?.failed_personas) > 0
  );
}

export function reportDuration(job: JobRow) {
  const total = job.report_summary?.runtime?.total_sec;
  if (typeof total === "number") return formatReportDuration(total);
  if (!job.finished_at) return "—";
  const elapsed = serverTime(job.finished_at).getTime() - serverTime(job.created_at).getTime();
  return elapsed === 0 ? "1초 미만" : formatReportDuration(elapsed / 1000);
}

export function formatWhen(iso: string): string {
  try {
    const d = serverTime(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return iso;
  }
}
