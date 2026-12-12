import Link from "next/link";
import { CompletedReportsPanel } from "@/components/CompletedReportsPanel";
import styles from "@/components/CompletedReportsPanel.module.css";

export default function ReportsIndexPage() {
  return (
    <>
      <header className={styles.heading}>
        <div>
          <h1>통계 리포트</h1>
          <p>각 검증에서 두 안의 평균 점수가 얼마나 달랐는지 확인하세요.</p>
        </div>
        <nav aria-label="검증 바로가기">
          <Link href="/jobs">작업 큐</Link>
          <Link href="/jobs/new" className="btn">새 검증</Link>
        </nav>
      </header>
      <CompletedReportsPanel />
    </>
  );
}
