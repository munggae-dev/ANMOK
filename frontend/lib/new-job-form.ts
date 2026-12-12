import type { JobRow } from "./api";
import { DEFAULT_WEIGHTS, type Goal, type SamplingMode } from "./experiment";

export type VariantFields = {
  text: string;
  image_url: string;
  /** POST /jobs/assets 응답 staging 참조 */
  image_asset_ref: string | null;
};

export function composeVariantText(v: VariantFields): string {
  return v.text.trim();
}

export function imagePayloadFromVariant(v: VariantFields): { type: string; value: string } | undefined {
  const ref = v.image_asset_ref?.trim();
  if (ref) return { type: "asset_ref", value: ref };
  const url = v.image_url.trim();
  if (url) return { type: "url", value: url };
  return undefined;
}

export type VariantSide = "a" | "b";

export function isBlobUrl(url: string): boolean {
  return url.startsWith("blob:");
}

export function isPreviewableHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export function resolveVariantPreviewSrc(
  variant: VariantFields,
  blobPreview: string | null,
  jobPreviewUrl: string | null,
): string | null {
  if (blobPreview) return blobPreview;
  if (jobPreviewUrl) return jobPreviewUrl;
  const url = variant.image_url.trim();
  if (url && isPreviewableHttpUrl(url)) return url;
  return null;
}

export function payloadImageRef(ref: Record<string, unknown> | null): { type: string; value: string } | null {
  if (!ref) return null;
  const type = String(ref.type ?? "").trim();
  const value = String(ref.value ?? "").trim();
  if (!type || !value) return null;
  return { type, value };
}

export function variantFieldsFromPayloadImage(ref: Record<string, unknown> | null): Partial<VariantFields> {
  const parsed = payloadImageRef(ref);
  if (!parsed) return {};
  if (parsed.type === "url") return { image_url: parsed.value, image_asset_ref: null };
  if (parsed.type === "asset_ref") return { image_asset_ref: parsed.value, image_url: "" };
  if (parsed.type === "path") return { image_asset_ref: null, image_url: "" };
  return {};
}

/** 나이 필터와 겹치는 연령 버킷 수 (20·30·40·50대). */
export function activeAgeBucketCount(ageMin: number, ageMax: number): number {
  const buckets: [number, number][] = [
    [19, 29],
    [30, 39],
    [40, 49],
    [50, 59],
  ];
  let n = 0;
  for (const [lo, hi] of buckets) {
    if (Math.max(lo, ageMin) <= Math.min(hi, ageMax)) n += 1;
  }
  return n;
}

/** 버킷별 rk × 활성 버킷 수, 최종 인원은 최대 페르소나로 캡 (서버 라운드로빈과 동일 개념). */
export function effectiveRetrievalCandidateCount(
  maxPersonas: number,
  retrievalKPerBucket: number,
  ageMin: number,
  ageMax: number,
): number {
  const rk = Math.max(20, Math.min(500, Number(retrievalKPerBucket) || 80));
  const mp = Math.max(8, Number(maxPersonas) || 24);
  const buckets = activeAgeBucketCount(ageMin, ageMax);
  return Math.min(mp, Math.max(1, buckets) * rk);
}

export function isRetrievalBelowMaxPersonas(
  maxPersonas: number,
  retrievalKPerBucket: number,
  ageMin: number,
  ageMax: number,
): boolean {
  const mp = Math.max(8, Number(maxPersonas) || 24);
  if (!Number.isFinite(Number(retrievalKPerBucket)) || !Number.isFinite(mp)) return false;
  return (
    effectiveRetrievalCandidateCount(maxPersonas, retrievalKPerBucket, ageMin, ageMax) < mp
  );
}

export const defaultVariant = (): VariantFields => ({
  text: "",
  image_url: "",
  image_asset_ref: null,
});

export const defaultForm = {
  title: "",
  variant_a: defaultVariant(),
  variant_b: defaultVariant(),
  context: "",
  profile: "small",
  primary_metric: "weighted" as Goal,
  metric_weights: DEFAULT_WEIGHTS,
  sampling_mode: "balanced" as SamplingMode,
  cohort_job_id: null as number | null,
  evaluator: "laya",
  llm_base_url: "http://localhost:11434/v1",
  llm_model: "gemma4:e2b-it-q4_K_M",
  response_format_json: false,
  prompt_profile: "full" as "full" | "compact",
  max_persona_chars: 1500,
  max_context_chars: 4000,
  max_personas: 24,
  retrieval_k_per_bucket: 80,
  eval_concurrency: 2,
  seed: 42,
  max_reason_chars: 80,
  use_llm_task_queue: true,
  persona_filter: {
    sex: "all" as "all" | "남자" | "여자",
    age_min: 20,
    age_max: 50,
    province: "",
    district: "",
    marital_status: "",
    education_level: "",
    family_type: "",
    housing_type: "",
    military_status: "",
    occupation_contains: "",
  },
};

export type FormState = typeof defaultForm;

export function cohortSettings(job: JobRow) {
  if (job.status !== "completed" || !job.payload_json || !job.report_summary?.funnel?.flow?.selected_personas) return null;
  try {
    const data = JSON.parse(job.payload_json);
    if (data.use_llm_task_queue === false || !data.persona_filter || job.progress?.tasks.total === 0) return null;
    return {
      cohort_job_id: job.id,
      sampling_mode: data.sampling_mode === "proportional" ? "proportional" as const : "balanced" as const,
      max_personas: Number(job.report_summary.funnel.flow.selected_personas),
      retrieval_k_per_bucket: Number(data.retrieval_k_per_bucket ?? defaultForm.retrieval_k_per_bucket),
      seed: Number(data.seed ?? defaultForm.seed),
      persona_filter: { ...defaultForm.persona_filter, ...data.persona_filter } as FormState["persona_filter"],
      use_llm_task_queue: true,
    };
  } catch {
    return null;
  }
}

export const charCount = (value: string) => Array.from(value.trim()).length;

export function automaticTitle(form: FormState) {
  const clip = (value: string, limit: number) => {
    const text = value.trim().replace(/\s+/g, " ");
    return charCount(text) > limit ? Array.from(text).slice(0, limit).join("") + "…" : text;
  };
  if (form.context.trim()) return clip(form.context, 40);
  const names = [form.variant_a, form.variant_b].map(v => clip(v.text, 18) || (imagePayloadFromVariant(v) ? "이미지" : ""));
  return names.filter(Boolean).join(" vs ") || "새 A/B 검증";
}

export function audienceLabel(form: FormState) {
  const { age_min, age_max, sex, province, district, occupation_contains, ...other } = form.persona_filter;
  const location = [province, district].filter(v => v && v !== "전체").join(" ");
  const more = Object.values(other).filter(Boolean).length;
  return [
    form.cohort_job_id ? `#${form.cohort_job_id} 고정 표본` : "",
    `${form.max_personas || 0}명`,
    age_min && age_max ? `${age_min}~${age_max}세` : "나이 확인 필요",
    sex !== "all" ? sex : "",
    location || "전국", occupation_contains, more ? `추가 조건 ${more}개` : "",
  ].filter(Boolean).join(" · ");
}

// Only known, non-secret form fields are written to or restored from a draft.
export function readDraft(raw: string | null): FormState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const pick = <T extends object,>(defaults: T, source: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
        const saved = source?.[key];
        return [key, typeof saved === typeof fallback && saved !== null ? saved : fallback];
      })) as T;
    const form = pick(defaultForm, value);
    form.variant_a = pick(defaultVariant(), value.variant_a);
    form.variant_b = pick(defaultVariant(), value.variant_b);
    for (const side of ["variant_a", "variant_b"] as const) {
      const ref = value[side]?.image_asset_ref;
      form[side].image_asset_ref = typeof ref === "string" ? ref : null;
    }
    form.persona_filter = pick(defaultForm.persona_filter, value.persona_filter);
    form.metric_weights = pick(DEFAULT_WEIGHTS, value.metric_weights);
    form.cohort_job_id = Number.isSafeInteger(value.cohort_job_id) && value.cohort_job_id > 0 ? value.cohort_job_id : null;
    return form;
  } catch {
    return null;
  }
}

export function errorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  try {
    const detail = JSON.parse(message)?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) return detail.map(item => item.msg).join(" ");
  } catch { /* A network or client error has no JSON body. */ }
  if (message === "Failed to fetch") return "서버에 연결할 수 없습니다. 잠시 후 다시 시도하세요.";
  return message;
}

export function revealInput(id: string) {
  const input = document.getElementById(id);
  if (!input) return;
  for (let parent = input.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  requestAnimationFrame(() => {
    input.scrollIntoView({ block: "center", behavior: "instant" });
    input.focus({ preventScroll: true });
  });
}
