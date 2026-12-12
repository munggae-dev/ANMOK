"use client";

import { useState } from "react";
import { GOAL_LABELS } from "@/lib/experiment";
import {
  bandLabel, bands, difference, fmt, gapText, sideFor, variantScore,
  type Preference, type ReportView, type Statistics,
} from "@/lib/report-view";
import styles from "./ReportEvidence.module.css";

type Props = {
  view: ReportView;
  bucket: string;
  onBucket: (bucket: string) => void;
};
const filters = [
  ["", "전체"], ["A", "A 우세"], ["B", "B 우세"], ["tie", "무승부"],
] as const;
const PAGE_SIZE = 8;

export function ReportEvidence({ view, bucket, onBucket }: Props) {
  if (!view.stats?.rows?.length) return null;
  return (
    <EvidenceList key={`${view.job.id}-${view.goal}-${bucket}`} view={view} stats={view.stats}
      bucket={bucket} onBucket={onBucket} />
  );
}

function EvidenceList({ view, stats, bucket, onBucket }: Props & { stats: Statistics }) {
  const [preference, setPreference] = useState<Preference | "">("");
  const [page, setPage] = useState(1);
  const pairs = stats.rows
    .filter(row => !bucket || row.bucket === bucket)
    .map(row => {
      const scores = variantScore(row, view.goal, stats.metric_weights);
      const gap = difference(scores);
      return { row, scores, gap, side: sideFor(gap) };
    })
    .sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap) || a.row.index - b.row.index);
  const filtered = pairs.filter(pair => !preference || pair.side === preference);
  const pages = Math.ceil(filtered.length / PAGE_SIZE);
  const active = Math.max(1, Math.min(page, pages));
  const start = (active - 1) * PAGE_SIZE;

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <label>
          연령대
          <select id="evidence-age" value={bucket} onChange={event => onBucket(event.target.value)}>
            <option value="">모든 연령대</option>
            {bands.map(band => {
              const count = stats.rows.filter(row => row.bucket === band).length;
              if (!count && band !== bucket) return null;
              return <option key={band} value={band}>{bandLabel(band)} · {count}명</option>;
            })}
          </select>
        </label>
        <div className={styles.filters} role="group" aria-label="점수가 높은 안으로 필터링">
          {filters.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={preference === value}
              onClick={() => { setPreference(value); setPage(1); }}>
              {label} <span>{value ? pairs.filter(pair => pair.side === value).length : pairs.length}명</span>
            </button>
          ))}
        </div>
      </div>
      <p className={styles.caption} aria-live="polite">
        {GOAL_LABELS[view.goal]} 기준 · {filtered.length}명 · 점수 차이가 큰 순서
      </p>
      <ul className={styles.list}>
        {filtered.slice(start, start + PAGE_SIZE).map(({ row, scores, gap, side }) => {
          const line = (
            <span className={styles.line}>
              <span className={styles.person}>표본 #{row.index} <span>만 {row.age}세</span></span>
              <span className={styles.scores}>
                <span>A <strong>{fmt(scores.A)}</strong></span>
                <span>B <strong>{fmt(scores.B)}</strong></span>
              </span>
              <strong data-side={side}>{side === "tie" ? "무승부" : `${side} 우세 · ${gapText(gap)}`}</strong>
              {row.reason && <span className={styles.toggle}>기록 보기</span>}
            </span>
          );
          return (
            <li key={row.index}>
              {row.reason ? (
                <details>
                  <summary>{line}</summary>
                  <div className={styles.reason}>
                    <strong>저장 당시 평가 · {GOAL_LABELS[stats.original_goal]}</strong>
                    <p>{row.reason}</p>
                  </div>
                </details>
              ) : line}
            </li>
          );
        })}
      </ul>
      {!filtered.length && (
        <p className={styles.empty}>조건에 맞는 평가가 없습니다.{" "}
          <button type="button" onClick={() => { setPreference(""); onBucket(""); }}>전체 보기</button>
        </p>
      )}
      {pages > 1 && (
        <nav className={styles.paging} aria-label="개별 평가 페이지">
          <button type="button" disabled={active === 1} onClick={() => setPage(active - 1)}>이전</button>
          <span aria-live="polite">{active} / {pages}</span>
          <button type="button" disabled={active === pages} onClick={() => setPage(active + 1)}>다음</button>
        </nav>
      )}
    </div>
  );
}
