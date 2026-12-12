"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { JobsListPanel } from "./JobsListPanel";
import { apiGet, type QueueStats } from "@/lib/api";
import { GOAL_LABELS, type Goal } from "@/lib/experiment";
import { difference, fmt, gapText, sideFor, type Statistics } from "@/lib/report-view";
import { examples } from "@/lib/mock/fixtures";
import styles from "./DemoDashboard.module.css";

function Example() {
  const [goal, setGoal] = useState<Goal>("weighted");
  const [stats, setStats] = useState<Statistics | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    apiGet<Statistics>("/jobs/901/report/statistics")
      .then(data => { if (alive) setStats(data); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);
  const scores = stats?.objectives[goal].overall.avg_score;
  const gap = scores ? difference(scores) : 0;

  return <section className={styles.hero}>
    <div className={styles.intro}>
      <h1>두 문구, 어떤 차이가 날까요?</h1>
      <p>구독 안내 문구 두 개를 예시로 준비했습니다. 종합 점수와 유료 구매 의향을 번갈아 보며 결과를 비교해 보세요.</p>
      <div className={styles.actions}>
        <Link href="/jobs/new" className={styles.start}>내 문구로 체험하기 →</Link>
        <Link href={`/jobs/901?goal=${goal}`}>예시 리포트 열기</Link>
      </div>
    </div>
    <div className={styles.example}>
      <div className={styles.exampleTitle}><b>구독 안내</b><span>모의 표본 24명</span></div>
      <div className={styles.switcher} role="group" aria-label="예시 비교 기준">
        {(["weighted", "purchase_intent"] as const).map(item =>
          <button type="button" key={item} aria-pressed={goal === item} onClick={() => setGoal(item)}>
            {GOAL_LABELS[item]}
          </button>
        )}
      </div>
      {(["A","B"] as const).map(side => (
        <div key={side} data-side={side} className={styles.variant}>
          <b>{side}</b><span>{side === "A" ? examples[0].text_a : examples[0].text_b}</span>
          <strong>{scores ? fmt(scores[side]) : "—"}</strong>
        </div>
      ))}
      <div aria-live="polite" className={styles.verdict}>
        {failed ? "예시를 불러오지 못했습니다." : !scores ? "예시를 준비하고 있습니다…" :
          gap === 0 ? "두 안이 동점입니다." : `${GOAL_LABELS[goal]}에서 ${sideFor(gap)}안이 ${gapText(gap)} 높습니다.`}
      </div>
    </div>
  </section>;
}

export function DemoDashboard({queue = false}: {queue?: boolean}) {
  const [counts, setCounts] = useState<QueueStats | null>(null);
  useEffect(() => {
    let active = true;
    const update = () => {
      void apiGet<QueueStats>("/meta/queue-stats")
        .then(data => { if (active) setCounts(data); })
        .catch(() => { if (active) setCounts(null); });
    };
    update();
    window.addEventListener("anmok-demo-change", update);
    return () => { active = false; window.removeEventListener("anmok-demo-change", update); };
  }, []);

  return <div className={styles.dashboard}>
    {queue ? <div className={styles.queueHead}>
      <h1>작업 큐</h1>
      <Link href="/jobs/new" className={styles.start}>새 검증</Link>
    </div> : <Example />}
    <div className={styles.summary}>
      <h2>{queue ? "진행 상황" : "내 체험 기록"}</h2>
      {counts && <span>전체 {counts.total}건 · 완료 {counts.by_status.completed ?? 0}건</span>}
      <Link href="/reports">리포트 목록 →</Link>
    </div>
    <JobsListPanel title="검증 목록" pageSize={10} showCloneLink />
  </div>;
}
