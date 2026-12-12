"use client";

import { useState } from "react";
import { isDemoMode, isInlineMockApi } from "@/lib/demo-mode";
import { resetDemoStore } from "@/lib/mock/store";
import styles from "./DemoDashboard.module.css";

export function DemoBanner() {
  const [error, setError] = useState(false);
  if (!isDemoMode()) return null;

  function reset() {
    if (!window.confirm("이 탭에서 만든 검증과 초안을 지우고 처음 상태로 돌아갈까요?")) return;
    try {
      resetDemoStore();
      const base = process.env.NEXT_PUBLIC_BASE_PATH?.replace(/\/$/, "") ?? "";
      window.location.assign(base + "/");
    } catch {
      setError(true);
    }
  }

  return (
    <div className={styles.banner} role="status">
      <b>데모</b>
      <span>실제 AI 호출 없이 예시 점수로 동작합니다.{isInlineMockApi() && " 입력은 이 탭에만 남습니다."}</span>
      {isInlineMockApi() && <button type="button" onClick={reset}>데모 초기화</button>}
      {error && <span>초기화할 수 없습니다. 브라우저의 저장소 설정을 확인하세요.</span>}
    </div>
  );
}
