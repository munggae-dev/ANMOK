import Link from "next/link";
import { isDemoMode } from "@/lib/demo-mode";
import { DemoDashboard } from "@/components/DemoDashboard";
import { JobsListPanel } from "@/components/JobsListPanel";
import type { QueueStats } from "@/lib/api";
import { serverApiGet } from "@/lib/server-api";

const states = [
  { key: "running", label: "실행 중" },
  { key: "pending", label: "대기" },
  { key: "completed", label: "완료" },
  { key: "failed", label: "실패" },
] as const;

export default async function HomePage() {
  if (isDemoMode()) return <DemoDashboard />;
  let stats: QueueStats | null = null;
  let error: string | null = null;
  try {
    stats = await serverApiGet<QueueStats>("/meta/queue-stats");
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }

  return (
    <>
      <section className="experiment-hero">
        <div>
          <h1>검증 대시보드</h1>
          <p>두 가지 안에 대한 페르소나의 반응을 비교하세요.</p>
          <Link href="/jobs/new" className="experiment-cta"><span aria-hidden>＋</span> 새 검증 만들기</Link>
        </div>
        <div className="variant-art" aria-hidden="true"><i>A</i><i>B</i></div>
      </section>
      <section className="queue-overview" aria-labelledby="queue-heading">
        <div className="queue-heading">
          <h2 id="queue-heading">검증 현황</h2>
          <Link href="/jobs">작업 큐 보기 →</Link>
        </div>
        {error && <p className="msg err">{error}</p>}
        {stats && <dl className="queue-metrics">
          {states.map(({ key, label }) => (
            <div key={key} className={'metric metric-' + key}>
              <dt>{label}</dt><dd>{Number(stats.by_status?.[key] ?? 0).toLocaleString("ko-KR")}</dd>
            </div>
          ))}
        </dl>}
      </section>
      <JobsListPanel className="jobs-list-panel--home" pageSize={10}
        headerLink={{ href: "/jobs", label: "전체 보기 →" }}
        emptyHint={<Link href="/jobs/new">첫 검증 만들기 →</Link>} />
    </>
  );
}
