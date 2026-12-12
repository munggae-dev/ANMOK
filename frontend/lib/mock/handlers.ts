import type { JobRow } from "@/lib/api";
import { variantScore, difference, sideFor } from "@/lib/report-view";
import { buildEntry, DEMO_PERSONA_FILTERS, DEMO_REGIONS, examples, synthesize } from "./fixtures";
import { DEMO_STATIC_JOB_IDS } from "./static-params";
import { getDemoStore, notify, queueStatsFromJobs, resetDemoStore, saveDemoStore, scheduleCompletion, tickRunningJobs } from "./store";

export type MockRequestInit = {
  method: string;
  path: string;
  searchParams: URLSearchParams;
  body?: unknown;
  formData?: FormData;
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function errResponse(detail: string, status = 400) {
  return jsonResponse({detail}, status);
}

function pageOfJobs(jobs: JobRow[], params: URLSearchParams) {
  const q = params.get("q")?.trim().toLowerCase().replace(/^#(?=\d+$)/, "");
  const status = params.get("status");
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const limit = Math.max(1, Number(params.get("limit")) || 200);
  const found = jobs.filter(job =>
    (!status || job.status === status) && (!q || job.title.toLowerCase().includes(q) || String(job.id) === q));
  const items = found.slice(offset, offset + limit).map(job =>
    params.get("omit_payload") === "true" ? { ...job, payload_json: undefined } : job);
  return params.get("include_total") === "true" ? {items, total: found.length, offset, limit} : items;
}

export async function handleMockRequest(init: MockRequestInit): Promise<Response> {
  const store = getDemoStore();
  tickRunningJobs(store);
  const path = init.path.split("?")[0].replace(/^\/?(?:(?:_nemotron_api|nemotron-mock-api)\/)?/, "/").replace(/\/$/, "");
  const method = init.method.toUpperCase();
  const params = init.searchParams;
  const body = (init.body ?? {}) as Record<string, unknown>;
  const jobs = store.entries.map(entry => entry.job);

  if (method === "POST" && path === "/demo/reset") {
    resetDemoStore();
    return jsonResponse({status: "ok"});
  }
  if (method === "GET") {
    if (path === "/health") return jsonResponse({status: "ok", mode: "demo"});
    if (path === "/meta/regions") return jsonResponse(DEMO_REGIONS);
    if (path === "/meta/persona-filters") return jsonResponse(DEMO_PERSONA_FILTERS);
    if (path === "/meta/queue-stats") return jsonResponse(queueStatsFromJobs(jobs));
    if (path === "/jobs") return jsonResponse(pageOfJobs(jobs, params));
    if (path === "/notifications/unread-count") {
      return jsonResponse({count: store.notifications.filter(n => !n.is_read).length});
    }
    if (path === "/notifications") {
      return jsonResponse(store.notifications.slice(0, Number(params.get("limit")) || 50));
    }
  }

  if (method === "POST" && path === "/meta/persona-population-estimate") {
    const ages = Number(body.age_max ?? 59) - Number(body.age_min ?? 19) + 1;
    return jsonResponse({
      count: Math.max(0, ages) * 200, note: "모의 표본으로 만든 데모 수치입니다.", capped: false, scanned: 0,
    });
  }
  const read = path.match(/^\/notifications\/(\d+)\/read$/);
  if (method === "PATCH" && (read || path === "/notifications/read-all")) {
    const targets = store.notifications.filter(n => !read || n.id === Number(read[1]));
    if (read && !targets.length) return errResponse("알림이 없습니다.", 404);
    if (targets.some(n => !n.is_read)) {
      targets.forEach(n => { n.is_read = 1; });
      saveDemoStore(store);
    }
    return jsonResponse(read ? targets[0] : {status: "ok", updated: targets.length});
  }

  const route = path.match(/^\/jobs\/(\d+)(?:\/(.*))?$/);
  const entry = route && store.entries.find(item => item.job.id === Number(route[1]));
  if (route && !entry) return errResponse("이 탭에서 만든 데모 작업만 열 수 있습니다.", 404);
  const action = route?.[2];

  if (method === "POST" && (path === "/jobs" || (entry && action === "clone"))) {
    const id = DEMO_STATIC_JOB_IDS.slice(examples.length).find(id => !jobs.some(job => job.id === id));
    if (id == null) return errResponse("데모 공간이 가득 찼습니다. 직접 만든 작업을 삭제하거나 데모를 초기화하세요.", 409);
    const input: Record<string, unknown> = entry ? {
      ...JSON.parse(entry.job.payload_json!),
      title: typeof body.title === "string" && body.title.trim() ? body.title : `${entry.job.title} (복제)`,
      cohort_job_id: body.resample ? null : entry.job.id,
    } : body;
    if (input.image_a || input.image_b) return errResponse("데모는 텍스트만 지원합니다.");
    if (![input.text_a, input.text_b].every(t => typeof t === "string" && t.trim() && t.trim().length <= 2000)) {
      return errResponse("두 문구를 각각 2,000자 이내로 입력해 주세요.");
    }
    if (String(input.text_a).trim() === String(input.text_b).trim()) return errResponse("서로 다른 두 문구를 입력해 주세요.");
    const previous = store.entries.find(item => item.job.id === input.cohort_job_id);
    if (input.cohort_job_id != null && previous?.job.status !== "completed") return errResponse("완료된 표본을 선택해 주세요.");
    const item = buildEntry(id, input, Date.now(), previous);
    store.entries.unshift(item);
    tickRunningJobs(store);
    saveDemoStore(store);
    scheduleCompletion(store, item.job);
    return jsonResponse({id}, 201);
  }

  if (!entry) return errResponse("데모에서 지원하지 않는 기능입니다.", 404);
  const { job, statistics, report } = entry;
  if (method === "GET" && !action) return jsonResponse(job);
  if (job.status !== "completed") return errResponse("데모 결과를 준비하고 있습니다.", 409);
  if (method === "GET") {
    if (action === "report/statistics") return jsonResponse(statistics);
    if (action === "report") return jsonResponse(report);
    if (action === "partial-evaluations") {
      const rows = statistics.rows.map(row => {
        const weighted_score = variantScore(row, "weighted", statistics.metric_weights);
        const winner = sideFor(difference(variantScore(row, statistics.original_goal, statistics.metric_weights)));
        return { ...row, weighted_score, winner };
      });
      return jsonResponse({rows, meta: { total_rows: rows.length, included_rows: rows.length, truncated: false }});
    }
  }
  if (method === "POST" && action === "report/synthesize") {
    synthesize(entry);
    notify(store, job.id, `작업 #${job.id} 종합 분석`, "예시 점수를 바탕으로 요약을 만들었습니다.");
    saveDemoStore(store);
    return jsonResponse({status: "ok", synthesis: report.synthesis});
  }
  if (method === "DELETE" && !action) {
    if (DEMO_STATIC_JOB_IDS.slice(0, examples.length).includes(job.id)) return errResponse("기본 예시는 삭제할 수 없습니다.");
    store.entries = store.entries.filter(item => item !== entry);
    store.notifications = store.notifications.filter(n => n.job_id !== job.id);
    saveDemoStore(store);
    return jsonResponse({status: "deleted", id: job.id});
  }
  return errResponse("데모에서 지원하지 않는 기능입니다.", 404);
}

/** The static demo resolves requests entirely in this tab. */
export async function mockFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input, "https://demo.invalid");
  return handleMockRequest({
    method: init?.method ?? "GET", path: url.pathname, searchParams: url.searchParams,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  });
}
