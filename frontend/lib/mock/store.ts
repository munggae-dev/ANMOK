import type { JobRow, NotificationRow, QueueStats } from "@/lib/api";
import { buildEntry, examples, RUN_MS, type DemoEntry } from "./fixtures";
import { DEMO_STATIC_JOB_IDS } from "./static-params";

type DemoStore = {
  entries: DemoEntry[];
  notifications: NotificationRow[];
  nextNotificationId: number;
};

const STORAGE_KEY = "anmok-demo-workspace-v1";
const shared = globalThis as typeof globalThis & { __anmokDemoStore?: DemoStore };
const change = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("anmok-demo-change"));
};

export function saveDemoStore(store: DemoStore) {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch { /* When storage is disabled, the open page still has its own in-memory demo. */ }
  change();
}

export function resetDemoStore() {
  delete shared.__anmokDemoStore;
  if (typeof window === "undefined") return;
  try {
    for (const key of [STORAGE_KEY, "anmok-demo-draft-v1", "anmok-demo-session-v1"]) sessionStorage.removeItem(key);
  } catch { /* Blocked storage has no usable draft. */ }
  change();
}

export function notify(store: DemoStore, jobId: number, title: string, message: string) {
  store.notifications.unshift({
    id: store.nextNotificationId++, job_id: jobId, type: "success", title, message,
    is_read: 0, created_at: new Date().toISOString(),
  });
}

function finish(entry: DemoEntry, elapsed: number) {
  const { job, report, statistics } = entry;
  const { total_sec } = report.runtime!;
  if (elapsed >= RUN_MS) {
    job.status = "completed";
    job.finished_at = new Date(Date.parse(job.created_at) + RUN_MS).toISOString();
    job.progress = null;
    job.report_summary = {
      ...report.report, partial: statistics.partial, funnel: report.funnel, runtime: { total_sec }, tokens: report.tokens,
    };
    return true;
  }
  const total = statistics.scored;
  const completed = Math.min(total - 1, Math.floor(total * elapsed / RUN_MS));
  job.progress = {
    phase: "evaluating", label: "데모 결과 준비 중", detail: `${total}명 중 ${completed}명 완료`,
    tasks: {total, completed, pending: total - completed - 1, running: 1, failed: 0},
    percent: Math.floor(100 * completed / total), elapsed_sec: elapsed / 1000,
    avg_sec_per_task: null, eta_sec: null, eta_at: null, note: null,
  };
  return false;
}

function createStore(): DemoStore {
  const entries = examples.map((payload, i) => {
    const entry = buildEntry(DEMO_STATIC_JOB_IDS[i], payload, Date.now() - (i + 1) * 3600000);
    finish(entry, RUN_MS);
    return entry;
  });
  const store: DemoStore = { entries, notifications: [], nextNotificationId: 1 };
  notify(store, 901, "구독 안내 비교가 완료됐습니다.", "비교 기준을 유료 구매 의향으로 바꿔 보세요.");
  return store;
}

export function tickRunningJobs(store: DemoStore) {
  let changed = false;
  for (const entry of store.entries) {
    const { job } = entry;
    if (job.status !== "running") continue;
    if (finish(entry, Math.max(0, Date.now() - Date.parse(job.created_at)))) {
      notify(store, job.id, `작업 #${job.id} 완료`, "데모 리포트가 준비됐습니다.");
      changed = true;
    }
  }
  if (changed) saveDemoStore(store);
}

// Refreshes do not restart work. The timestamp is authoritative even when timers are throttled.
export function scheduleCompletion(store: DemoStore, job: JobRow) {
  if (typeof window === "undefined") return;
  const delay = Date.parse(job.created_at) + RUN_MS - Date.now();
  window.setTimeout(() => {
    if (shared.__anmokDemoStore === store) tickRunningJobs(store);
  }, Math.max(0, delay) + 10);
}

export function getDemoStore(): DemoStore {
  if (shared.__anmokDemoStore) return shared.__anmokDemoStore;
  if (typeof window !== "undefined") {
    try {
      const data = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "null") as DemoStore | null;
      if (data && Array.isArray(data.entries) && Array.isArray(data.notifications) &&
          data.entries.every(e => DEMO_STATIC_JOB_IDS.includes(e.job.id) && e.statistics?.available)) {
        shared.__anmokDemoStore = data;
        for (const { job } of data.entries) if (job.status === "running") scheduleCompletion(data, job);
        return data;
      }
    } catch { /* Corrupt or disabled session storage. */ }
  }
  shared.__anmokDemoStore = createStore();
  return shared.__anmokDemoStore;
}

export function queueStatsFromJobs(jobs: JobRow[]): QueueStats {
  const by_status: Record<string, number> = {};
  for (const job of jobs) by_status[job.status] = (by_status[job.status] ?? 0) + 1;
  return { total: jobs.length, by_status };
}
