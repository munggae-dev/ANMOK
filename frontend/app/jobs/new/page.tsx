"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { KoreaRegions, MetaPersonaFilters, PersonaPopulationEstimate } from "@/lib/api";
import {
  apiGet,
  apiImportJobAssetFromJob,
  apiPost,
  apiUploadJobAsset,
  type JobRow,
} from "@/lib/api";
import { ExperimentGoal } from "@/components/ExperimentGoal";
import { DEFAULT_WEIGHTS, METRICS, goalOf, weightTotal, weightsFromPayload } from "@/lib/experiment";
import { isDemoMode } from "@/lib/demo-mode";
import { jobVariantImageUrl } from "@/lib/job-images";

import {
  audienceLabel, automaticTitle, charCount, cohortSettings, composeVariantText, defaultForm, defaultVariant,
  effectiveRetrievalCandidateCount, errorMessage, imagePayloadFromVariant, isBlobUrl, isRetrievalBelowMaxPersonas,
  payloadImageRef, readDraft, resolveVariantPreviewSrc, revealInput, variantFieldsFromPayloadImage,
  type FormState, type VariantFields, type VariantSide,
} from "@/lib/new-job-form";
import { ExperimentAudience } from "@/components/ExperimentAudience";
import { AdvancedJobOptions } from "@/components/AdvancedJobOptions";
import { Icon, InputTools, VariantEditor } from "./InputTools";
import styles from "./new-job.module.css";

const DEMO = isDemoMode();
const DRAFT_STORAGE_KEY = DEMO ? "anmok-demo-draft-v1" : "nemotron-new-job-draft-v9";
const SESSION_KEY = DEMO ? "anmok-demo-session-v1" : "nemotron-new-job-session-v1";
const initialForm: FormState = DEMO
  ? { ...defaultForm, evaluator: "mock", llm_base_url: "", llm_model: "" }
  : defaultForm;

function draftStorage() {
  return DEMO ? window.sessionStorage : window.localStorage;
}

// Demo jobs and drafts cannot carry over provider settings or attachments.
function demoForm(input: FormState): FormState {
  return {
    ...initialForm,
    title: input.title,
    context: input.context,
    variant_a: { ...defaultVariant(), text: input.variant_a.text },
    variant_b: { ...defaultVariant(), text: input.variant_b.text },
    primary_metric: goalOf(input.primary_metric),
    metric_weights: input.metric_weights,
    sampling_mode: input.sampling_mode === "proportional" ? "proportional" : "balanced",
    max_personas: input.max_personas,
    cohort_job_id: input.cohort_job_id,
    seed: input.seed,
    persona_filter: {
      ...defaultForm.persona_filter,
      age_min: input.persona_filter.age_min,
      age_max: input.persona_filter.age_max,
    },
  };
}

const models: Record<string, string> = {
  laya: "LAYA", openai_decisions: "OpenAI Decisions", openai: "OpenAI 호환", ollama: "Ollama", mock: "모의 평가",
};

export default function NewJobPage() {
  const router = useRouter();
  const [regions, setRegions] = useState<KoreaRegions | null>(null);
  const [personaMeta, setPersonaMeta] = useState<MetaPersonaFilters | null>(null);
  const [form, setForm] = useState<FormState>(initialForm);
  const [decisionsKey, setDecisionsKey] = useState("");
  const decisions = !DEMO && form.evaluator === "openai_decisions";
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<Pick<FormState, "context" | "variant_a" | "variant_b"> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigating, startNavigation] = useTransition();
  const [editorVersion, setEditorVersion] = useState(0);
  const [uploadBusy, setUploadBusy] = useState<"a" | "b" | null>(null);
  const [imagePreviews, setImagePreviews] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const [jobImagePreviews, setJobImagePreviews] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const imagePreviewsRef = useRef(imagePreviews);
  imagePreviewsRef.current = imagePreviews;

  const clearImagePreview = useCallback((side: VariantSide) => {
    setImagePreviews((prev) => {
      const cur = prev[side];
      if (cur && isBlobUrl(cur)) URL.revokeObjectURL(cur);
      return { ...prev, [side]: null };
    });
  }, []);

  const setImagePreviewBlob = useCallback((side: VariantSide, file: File) => {
    const url = URL.createObjectURL(file);
    setImagePreviews((prev) => {
      const cur = prev[side];
      if (cur && isBlobUrl(cur)) URL.revokeObjectURL(cur);
      return { ...prev, [side]: url };
    });
    return url;
  }, []);

  useEffect(() => {
    return () => {
      const { a, b } = imagePreviewsRef.current;
      if (a && isBlobUrl(a)) URL.revokeObjectURL(a);
      if (b && isBlobUrl(b)) URL.revokeObjectURL(b);
    };
  }, []);
  const [populationEstimate, setPopulationEstimate] = useState<number | null>(null);
  const [populationLoading, setPopulationLoading] = useState(false);
  const [populationErr, setPopulationErr] = useState<string | null>(null);
  const [populationCapped, setPopulationCapped] = useState(false);
  const [prefillDone, setPrefillDone] = useState(false);
  const [fromJobId, setFromJobId] = useState<number | null>(null);
  const [sources, setSources] = useState<JobRow[]>([]);
  const [sourceError, setSourceError] = useState(false);
  const fixed = form.cohort_job_id != null;
  const weighted = form.primary_metric === "weighted";
  const customWeights = weighted && METRICS.some(key => form.metric_weights[key] !== DEFAULT_WEIGHTS[key]);
  const hasImages = !!(imagePayloadFromVariant(form.variant_a) || imagePayloadFromVariant(form.variant_b));
  const needsQueue = fixed || form.sampling_mode === "proportional" || !weighted || customWeights
    || hasImages || form.evaluator === "openai" || form.evaluator === "laya" || decisions;
  const imageMismatch = hasImages && (form.evaluator === "laya" || decisions);
  const combined = charCount(form.variant_a.text) + charCount(form.variant_b.text) + charCount(form.context);
  const sameText = !hasImages && !!form.variant_a.text.trim() && form.variant_a.text.trim() === form.variant_b.text.trim();
  const [showAudience, setShowAudience] = useState(false);
  const cloneLoading = !!fromJobId && !prefillDone;
  const submissionLock = useRef(false);
  const busy = !!uploadBusy || cloneLoading || loading || navigating;
  const autoTitle = automaticTitle(form);
  const estimateFilter = useMemo(() => ({
    ...form.persona_filter,
    province: form.persona_filter.province === "전체" ? "" : form.persona_filter.province,
    district: form.persona_filter.district === "전체" ? "" : form.persona_filter.district,
  }), [form.persona_filter]);

  useEffect(() => {
    let cancelled = false;
    apiGet<JobRow[]>("/jobs?status=completed&limit=100")
      .then(jobs => { if (!cancelled) setSources(jobs.filter(job => cohortSettings(job))); })
      .catch(() => { if (!cancelled) setSourceError(true); });
    return () => { cancelled = true; };
  }, []);

  function selectCohort(id: number) {
    if (!id) {
      setForm(prev => ({ ...prev, cohort_job_id: null, max_personas: Math.max(8, prev.max_personas) }));
      return;
    }
    const job = sources.find(item => item.id === id);
    const settings = job && cohortSettings(job);
    if (settings) setForm(prev => DEMO ? demoForm({ ...prev, ...settings }) : { ...prev, ...settings });
  }

  useEffect(() => {
    if (DEMO) return;
    apiGet<KoreaRegions>("/meta/regions")
      .then(setRegions)
      .catch(() => setRegions(null));
  }, []);

  useEffect(() => {
    if (DEMO) return;
    apiGet<MetaPersonaFilters>("/meta/persona-filters")
      .then(setPersonaMeta)
      .catch(() => setPersonaMeta(null));
  }, []);

  useEffect(() => {
    const { age_min: lo, age_max: hi } = estimateFilter;
    if (DEMO || !showAudience || fixed || !Number.isInteger(lo) || !Number.isInteger(hi) || lo < 19 || hi > 59 || lo > hi) return;
    let cancelled = false;
    setPopulationLoading(true);
    setPopulationErr(null);
    const timer = setTimeout(async () => {
      try {
        const res = await apiPost<PersonaPopulationEstimate>("/meta/persona-population-estimate", estimateFilter);
        if (cancelled) return;
        setPopulationEstimate(res.count);
        setPopulationCapped(Boolean(res.capped));
      } catch (e: unknown) {
        if (cancelled) return;
        setPopulationEstimate(null);
        setPopulationCapped(false);
        setPopulationErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setPopulationLoading(false);
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [estimateFilter, fixed, showAudience]);

  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("fromJob"));
    if (Number.isSafeInteger(id) && id > 0) {
      setFromJobId(id);
    } else {
      try {
        const draft = readDraft(sessionStorage.getItem(SESSION_KEY)) ?? readDraft(draftStorage().getItem(DRAFT_STORAGE_KEY));
        if (draft) {
          setForm(DEMO ? demoForm(draft) : draft);
          setOk("작성하던 내용을 불러왔습니다.");
        }
      } catch { /* Storage may be blocked by the browser. */ }
    }
    setDraftLoaded(true);
  }, []);

  useEffect(() => {
    if (!draftLoaded || fromJobId || form === initialForm || loading || navigating) return;
    const timer = setTimeout(() => {
      try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(form)); } catch { /* optional per-tab draft */ }
    }, 300);
    return () => clearTimeout(timer);
  }, [draftLoaded, fromJobId, form, loading, navigating]);

  useEffect(() => {
    if (!fromJobId || prefillDone) return;
    const id = fromJobId;
    if (!Number.isFinite(id)) {
      setPrefillDone(true);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const j = await apiGet<JobRow>(`/jobs/${id}`);
        if (cancelled) return;
        const payloadRaw = typeof j.payload_json === "string" ? JSON.parse(j.payload_json) : null;
        const payload = payloadRaw && typeof payloadRaw === "object" ? (payloadRaw as Record<string, unknown>) : null;
        if (!payload) {
          setErr("기존 작업을 불러올 수 없습니다. 새로 입력해 주세요.");
          setPrefillDone(true);
          return;
        }
        const pfRaw = payload.persona_filter;
        const personaFilter = pfRaw && typeof pfRaw === "object" ? (pfRaw as Record<string, unknown>) : {};
        const imageA = !DEMO && payload.image_a && typeof payload.image_a === "object" ? (payload.image_a as Record<string, unknown>) : null;
        const imageB = !DEMO && payload.image_b && typeof payload.image_b === "object" ? (payload.image_b as Record<string, unknown>) : null;
        const parsedA = payloadImageRef(imageA);
        const parsedB = payloadImageRef(imageB);
        if (!cancelled) {
          setJobImagePreviews({
            a: parsedA && parsedA.type !== "url" ? jobVariantImageUrl(id, "a") : null,
            b: parsedB && parsedB.type !== "url" ? jobVariantImageUrl(id, "b") : null,
          });
        }
        const legacyContextParts = [
          String(payload.product ?? ""),
          String(payload.category ?? ""),
          String(payload.tone ?? ""),
          String(payload.goal ?? ""),
          String(payload.description ?? ""),
        ].filter((s) => s.trim());
        const inheritedContext = String(
          payload.context ?? (legacyContextParts.length ? legacyContextParts.join(" / ") : ""),
        );
        const restored: FormState = {
          ...defaultForm,
          title: `${String(payload.title ?? j.title ?? "복제 작업")} (복제)`,
          variant_a: {
            ...defaultVariant(),
            text: String(payload.text_a ?? payload.copy_a ?? ""),
            ...variantFieldsFromPayloadImage(imageA),
          },
          variant_b: {
            ...defaultVariant(),
            text: String(payload.text_b ?? payload.copy_b ?? ""),
            ...variantFieldsFromPayloadImage(imageB),
          },
          context: inheritedContext,
          profile: String(payload.profile ?? defaultForm.profile),
          primary_metric: goalOf(payload.primary_metric),
          metric_weights: weightsFromPayload(payload.metric_weights),
          sampling_mode: payload.sampling_mode === "proportional" ? "proportional" : "balanced",
          evaluator: String(payload.evaluator ?? defaultForm.evaluator),
          llm_base_url: String(
            payload.llm_base_url ??
            (typeof payload.ollama_base_url === "string"
              ? `${String(payload.ollama_base_url).replace(/\/$/, "")}/v1`
              : defaultForm.llm_base_url),
          ),
          llm_model: String(payload.llm_model ?? payload.ollama_model ?? defaultForm.llm_model),
          response_format_json:
            typeof payload.response_format_json === "boolean"
              ? payload.response_format_json
              : defaultForm.response_format_json,
          prompt_profile: ((): "full" | "compact" => {
            const v = String(payload.prompt_profile ?? "").toLowerCase();
            return v === "compact" ? "compact" : "full";
          })(),
          max_persona_chars: Number(payload.max_persona_chars ?? defaultForm.max_persona_chars),
          max_context_chars: Number(payload.max_context_chars ?? defaultForm.max_context_chars),
          max_personas: Number(payload.max_personas ?? defaultForm.max_personas),
          retrieval_k_per_bucket: Number(payload.retrieval_k_per_bucket ?? defaultForm.retrieval_k_per_bucket),
          eval_concurrency: Number(payload.eval_concurrency ?? defaultForm.eval_concurrency),
          seed: Number(payload.seed ?? defaultForm.seed),
          max_reason_chars: Number(payload.max_reason_chars ?? defaultForm.max_reason_chars),
          use_llm_task_queue:
            typeof payload.use_llm_task_queue === "boolean"
              ? payload.use_llm_task_queue
              : defaultForm.use_llm_task_queue,
          persona_filter: {
            ...defaultForm.persona_filter,
            sex: String(personaFilter.sex ?? defaultForm.persona_filter.sex) as FormState["persona_filter"]["sex"],
            age_min: Number(personaFilter.age_min ?? defaultForm.persona_filter.age_min),
            age_max: Number(personaFilter.age_max ?? defaultForm.persona_filter.age_max),
            province: String(personaFilter.province ?? ""),
            district: String(personaFilter.district ?? ""),
            marital_status: String(personaFilter.marital_status ?? ""),
            education_level: String(personaFilter.education_level ?? ""),
            family_type: String(personaFilter.family_type ?? ""),
            housing_type: String(personaFilter.housing_type ?? ""),
            military_status: String(personaFilter.military_status ?? ""),
            occupation_contains: String(personaFilter.occupation_contains ?? ""),
          },
          ...cohortSettings(j),
        };
        setForm(DEMO ? demoForm(restored) : restored);
        setOk(`작업 #${id} 설정을 불러왔습니다. 수정 후 다시 실행하세요.`);

        const importSide = async (side: VariantSide, parsed: { type: string; value: string } | null) => {
          if (!parsed || parsed.type === "url") return;
          setUploadBusy(side);
          try {
            const { asset_ref } = await apiImportJobAssetFromJob(id, side);
            if (cancelled) return;
            const which = side === "a" ? "variant_a" : "variant_b";
            setForm((prev) => ({
              ...prev,
              [which]: { ...prev[which], image_asset_ref: asset_ref, image_url: "" },
            }));
          } catch (ex: unknown) {
            if (!cancelled) {
              setErr(
                ex instanceof Error
                  ? `${side.toUpperCase()}안 이미지를 다시 첨부해 주세요. ${errorMessage(ex)}`
                  : String(ex),
              );
            }
          } finally {
            if (!cancelled) setUploadBusy(null);
          }
        };

        if (parsedA && parsedA.type !== "url") await importSide("a", parsedA);
        if (!cancelled && parsedB && parsedB.type !== "url") await importSide("b", parsedB);
      } catch (e: unknown) {
        if (!cancelled) setErr(errorMessage(e));
      } finally {
        if (!cancelled) setPrefillDone(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fromJobId, prefillDone]);

  function saveDraft() {
    if (typeof window === "undefined") return;
    try {
      draftStorage().setItem(DRAFT_STORAGE_KEY, JSON.stringify(form));
      sessionStorage.removeItem(SESSION_KEY);
      setOk(DEMO ? "초안을 이 탭에 저장했습니다." : "임시 저장했습니다. 브라우저에 초안이 보관됩니다.");
      setErr(null);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "임시 저장에 실패했습니다.");
    }
  }

  function validationError(id: string, message: string) {
    setInvalid(id);
    setErr(message);
    revealInput(id);
  }

  function clearMessages() {
    setInvalid(null);
    setErr(null);
    setOk(null);
  }

  function reset() {
    if (!window.confirm(DEMO ? "작성 중인 내용과 이 탭의 데모 초안을 지울까요?" : "작성 중인 내용과 이 브라우저에 임시 저장한 초안을 지울까요?")) return;
    try {
      draftStorage().removeItem(DRAFT_STORAGE_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    } catch { /* Form reset still works without storage. */ }
    clearMessages();
    setDecisionsKey("");
    setReplacement(null);
    clearImagePreview("a");
    clearImagePreview("b");
    setJobImagePreviews({ a: null, b: null });
    setEditorVersion(version => version + 1);
    setForm(initialForm);
    setFromJobId(null);
    setPrefillDone(false);
    if (fromJobId) window.history.replaceState(null, "", window.location.pathname);
    document.querySelectorAll<HTMLDetailsElement>("#new-job details").forEach(el => { el.open = false; });
    revealInput("va-text");
  }

  function chooseModel(evaluator: string) {
    clearMessages();
    setDecisionsKey("");
    setForm(prev => ({
      ...prev, evaluator,
      eval_concurrency: evaluator === "openai_decisions" ? 48 : decisions ? 2 : prev.eval_concurrency,
      use_llm_task_queue: ["laya", "openai_decisions", "openai"].includes(evaluator) || prev.use_llm_task_queue,
    }));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || submissionLock.current || !draftLoaded) return;
    clearMessages();
    const text_a = composeVariantText(form.variant_a);
    const text_b = composeVariantText(form.variant_b);
    const img_a = imagePayloadFromVariant(form.variant_a);
    const img_b = imagePayloadFromVariant(form.variant_b);
    for (const side of ["a", "b"] as const) {
      const variant = form[side === "a" ? "variant_a" : "variant_b"];
      const image = imagePayloadFromVariant(variant);
      const label = side.toUpperCase() + "안";
      if (!variant.text.trim() && !image) return validationError(`v${side}-text`, label + (DEMO ? "에 문구를 입력하세요." : "에 문구를 입력하거나 이미지를 추가하세요."));
      if (charCount(variant.text) > 2000) return validationError(`v${side}-text`, label + "을 2,000자 이내로 줄여 주세요.");
      if (image?.type === "url" && !/^https?:\/\//i.test(image.value)) {
        return validationError(`v${side}-img-url`, label + "의 이미지 주소는 http 또는 https로 시작해야 합니다.");
      }
    }
    if (sameText) return validationError("vb-text", "두 문구가 같아요. B안을 다르게 입력하세요.");
    if (charCount(form.context) > 4000) return validationError("ab-context", "상황 설명은 4,000자 이내로 입력하세요.");
    if (combined > form.max_context_chars) {
      return validationError("ab-context", `두 문구와 상황 설명을 합쳐 ${form.max_context_chars.toLocaleString()}자까지 입력할 수 있습니다.`);
    }
    if (weighted && weightTotal(form.metric_weights) <= 0) return validationError("weight-interest", "가중치를 하나 이상 0보다 크게 지정하세요.");
    if (imageMismatch) return validationError("evaluator", "이미지를 평가하려면 이미지 지원 모델을 선택하세요.");
    if (decisions && !decisionsKey.trim()) return validationError("decisions-api-key", "OpenAI API 키를 입력하세요.");
    if (!fixed && form.persona_filter.age_min > form.persona_filter.age_max) return validationError("pf-age-min", "나이 범위를 확인하세요.");
    const bad = e.currentTarget.querySelector<HTMLInputElement>(":invalid:not(fieldset)");
    if (bad) {
      const label = bad.labels?.[0]?.textContent ?? "입력값";
      return validationError(bad.id, label + "을 확인하세요. " + bad.validationMessage);
    }
    const ageMin = form.persona_filter.age_min;
    const ageMax = form.persona_filter.age_max;
    if (!DEMO && !fixed && isRetrievalBelowMaxPersonas(form.max_personas, form.retrieval_k_per_bucket, ageMin, ageMax)) {
      const fetchN = effectiveRetrievalCandidateCount(
        form.max_personas,
        form.retrieval_k_per_bucket,
        ageMin,
        ageMax,
      );
      const proceed = window.confirm(
        `현재 검색 조건으로는 최대 ${fetchN}명을 모을 수 있어 추천이 보류됩니다. 그래도 실행할까요?`,
      );
      if (!proceed) return;
    }
    submissionLock.current = true;
    setLoading(true);
    try {
      const { variant_a: _va, variant_b: _vb, ...jobPayload } = form;
      const body: Record<string, unknown> = {
        ...(DEMO ? {
          evaluator: "mock",
          primary_metric: form.primary_metric,
          sampling_mode: form.sampling_mode,
          seed: form.seed,
        } : jobPayload),
        title: form.title.trim() || autoTitle,
        text_a,
        text_b,
        persona_filter: estimateFilter,
        metric_weights: customWeights ? form.metric_weights : undefined,
        cohort_job_id: form.cohort_job_id ?? undefined,
        max_personas: Math.max(8, form.max_personas),
        use_llm_task_queue: needsQueue || form.use_llm_task_queue,
      };
      if (!DEMO && img_a) body.image_a = img_a;
      if (!DEMO && img_b) body.image_b = img_b;
      const res = await apiPost<{ id: number }>(
        "/jobs", body, decisions ? { "X-OpenAI-API-Key": decisionsKey.trim() } : undefined
      );
      setDecisionsKey("");
      if (!fromJobId) {
        try { sessionStorage.removeItem(SESSION_KEY); } catch { /* optional draft */ }
      }
      startNavigation(() => router.push(`/jobs/${res.id}`));
    } catch (e: unknown) {
      setErr(errorMessage(e));
    } finally {
      submissionLock.current = false;
      setLoading(false);
    }
  }

  const updateVariant = (which: "variant_a" | "variant_b", patch: Partial<VariantFields>) => {
    setForm((prev) => ({
      ...prev,
      [which]: { ...prev[which], ...patch },
    }));
  };

  const onVariantImageUrlChange = (which: "variant_a" | "variant_b", side: VariantSide, value: string) => {
    clearImagePreview(side);
    setJobImagePreviews((prev) => ({ ...prev, [side]: null }));
    updateVariant(which, { image_url: value, image_asset_ref: null });
  };

  const onVariantImageFile = async (which: "variant_a" | "variant_b", side: VariantSide, f: File) => {
    if (f.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(f.type)) {
      validationError("v" + side + "-text", "2MB 이하의 PNG, JPG, WebP, GIF 파일을 선택하세요.");
      return;
    }
    setUploadBusy(side);
    setErr(null);
    try {
      const { asset_ref } = await apiUploadJobAsset(f);
      setJobImagePreviews(prev => ({ ...prev, [side]: null }));
      setImagePreviewBlob(side, f);
      updateVariant(which, { image_asset_ref: asset_ref, image_url: "" });
    } catch (ex: unknown) {
      validationError("v" + side + "-text", errorMessage(ex));
    } finally {
      setUploadBusy(null);
    }
  };

  const previewA = resolveVariantPreviewSrc(form.variant_a, imagePreviews.a, jobImagePreviews.a);
  const previewB = resolveVariantPreviewSrc(form.variant_b, imagePreviews.b, jobImagePreviews.b);

  const retrievalBelowMax = isRetrievalBelowMaxPersonas(
    form.max_personas,
    form.retrieval_k_per_bucket,
    form.persona_filter.age_min,
    form.persona_filter.age_max,
  );
  const retrievalFetchEstimate = effectiveRetrievalCandidateCount(
    form.max_personas,
    form.retrieval_k_per_bucket,
    form.persona_filter.age_min,
    form.persona_filter.age_max,
  );

  function swapVariants() {
    clearMessages();
    setReplacement(null);
    setEditorVersion(version => version + 1);
    setForm(prev => ({ ...prev, variant_a: prev.variant_b, variant_b: prev.variant_a }));
    setImagePreviews(({ a, b }) => ({ a: b, b: a }));
    setJobImagePreviews(({ a, b }) => ({ a: b, b: a }));
  }

  function editor(side: VariantSide) {
    const which = side === "a" ? "variant_a" : "variant_b";
    const field = "v" + side;
    return <VariantEditor
      key={side + editorVersion} side={side} variant={form[which]} preview={side === "a" ? previewA : previewB}
      disabled={busy} busy={uploadBusy === side}
      error={invalid?.startsWith(field + "-") && err ? err :
        charCount(form[which].text) > 2000 ? "2,000자 이내로 줄여 주세요." :
        side === "b" && sameText ? "두 문구가 같아요. 한쪽을 다르게 입력하세요." : undefined}
      onText={text => { setReplacement(null); updateVariant(which, { text }); }}
      onImage={value => {
        clearMessages();
        setReplacement(null);
        if (DEMO) return;
        if (typeof value === "string") onVariantImageUrlChange(which, side, value);
        else void onVariantImageFile(which, side, value);
      }} />;
  }

  const tooLong = combined > form.max_context_chars;
  const hasText = !!(form.variant_a.text || form.variant_b.text || form.context);
  const total = form.max_personas * 2;
  const sampleLabel = DEMO
    ? `${fixed ? "#" + form.cohort_job_id + " 고정 표본 · " : ""}${form.max_personas}명 · ${form.persona_filter.age_min}~${form.persona_filter.age_max}세`
    : audienceLabel(form);
  const advancedModel = form.evaluator === "openai" || form.evaluator === "ollama";
  const goal = <ExperimentGoal goal={form.primary_metric} weights={form.metric_weights}
    onGoal={primary_metric => setForm(prev => ({ ...prev, primary_metric, use_llm_task_queue: true }))}
    onWeights={metric_weights => setForm(prev => ({ ...prev, metric_weights, use_llm_task_queue: true }))} />;

  return (
    <form id="new-job" className={styles.form} onSubmit={onSubmit} noValidate
      onChangeCapture={event => {
        if (!(event.target as HTMLElement).closest("dialog")) clearMessages();
      }}
      onFocusCapture={event => {
        const element = event.target;
        if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) ||
            element.closest("dialog") || window.innerWidth > 1150) return;
        const rect = element.getBoundingClientRect();
        const footer = document.getElementById("job-actions")?.getBoundingClientRect();
        if (rect.top < 68 || (footer && rect.bottom > footer.top - 8)) {
          element.scrollIntoView({ block: "center" });
        }
      }}
      onKeyDown={event => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || (event.target as HTMLElement).closest("dialog")) return;
        if ((event.ctrlKey || event.metaKey) && !event.repeat) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        } else if (event.target instanceof HTMLInputElement && event.target.type !== "radio") {
          event.preventDefault();
        }
      }}>
      <header className={styles.pageHeading}>
        <div>
          <h1>새 A/B 검증</h1>
          <p>{DEMO ? "두 문구를 입력하거나 예시를 골라 통계 리포트를 체험하세요." : "두 문구만 입력하면 기본 설정으로 바로 비교할 수 있어요."}</p>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.ghost} disabled={!draftLoaded || busy} onClick={reset}>
            <Icon name="reset" />초기화
          </button>
          <button type="button" className={styles.outline} disabled={!draftLoaded || busy} onClick={saveDraft}>
            <Icon name="save" />임시 저장
          </button>
        </div>
      </header>

      {cloneLoading && <div role="status" className={styles.notice}>작업 #{fromJobId}의 내용과 설정을 불러오고 있습니다…</div>}
      {ok && <div role="status" className={styles.notice}>
        <Icon name="check" />{ok}
        {replacement && <button type="button" className={styles.ghost} onClick={() => {
          setForm(prev => ({ ...prev, ...replacement }));
          setReplacement(null);
          clearMessages();
        }}>되돌리기</button>}
      </div>}
      <fieldset disabled={cloneLoading || loading || navigating} className={styles.layout}>
        <div className={styles.left}>
          <section className={styles.sheet} aria-labelledby="compare-title">
            <div className={styles.heading}>
              <h2 id="compare-title">비교할 내용</h2>
              <InputTools hasText={hasText} disabled={busy} onApply={pair => {
                clearMessages();
                setReplacement(hasText ? { context: form.context, variant_a: form.variant_a, variant_b: form.variant_b } : null);
                setForm(prev => ({
                  ...prev, context: pair.context ?? prev.context,
                  variant_a: { ...prev.variant_a, text: pair.a },
                  variant_b: { ...prev.variant_b, text: pair.b },
                }));
                setOk(pair.context ? "예시를 적용했습니다. 자유롭게 수정하세요." : "A안과 B안에 문구를 나눠 넣었습니다.");
                revealInput("va-text");
              }} />
            </div>
            <div className={styles.pair}>
              {editor("a")}
              <button className={styles.swap} type="button" onClick={swapVariants}
                aria-label="A안과 B안 맞바꾸기" title="A안과 B안 맞바꾸기" disabled={busy}>
                <Icon name="swap" size={20} />
              </button>
              {editor("b")}
            </div>

            {imageMismatch && <div role="alert" className={styles.imageHint}>
              <span>이미지를 평가하려면 비전 모델이 필요합니다.</span>
              <button type="button" onClick={() => { chooseModel("openai"); revealInput("llm-model"); }}>
                OpenAI 호환 모델 설정
              </button>
            </div>}

            <div className={styles.context}>
              <label htmlFor="ab-context">어디에 쓰는 문구인가요? <span>선택</span></label>
              <textarea id="ab-context" rows={2} placeholder="예) 무료 체험을 마친 직장인에게 보여줄 구독 안내 문구"
                value={form.context} aria-invalid={tooLong || charCount(form.context) > 4000}
                onChange={e => { setReplacement(null); setForm({ ...form, context: e.target.value }); }} />
              {tooLong || charCount(form.context) > 4000 ? <small className={styles.danger}>
                상황 설명은 4,000자, 두 문구와 합쳐 {form.max_context_chars.toLocaleString()}자까지 입력하세요.
              </small> : null}
            </div>
            <div className={styles.name}>
              <label htmlFor="job-title">검증 이름 <span>선택</span></label>
              <input id="job-title" type="text" value={form.title}
                placeholder={hasText || hasImages ? autoTitle : "비워 두면 입력한 내용으로 자동 생성됩니다"}
                onChange={e => setForm({ ...form, title: e.target.value })} />
            </div>
          </section>
          <details className={styles.section} id="audience-details"
            onToggle={e => setShowAudience(e.currentTarget.open)}>
            <summary id="audience-summary">
              <Icon name="people" size={21} /><strong>평가 대상</strong>
              <span>{sampleLabel}</span><Icon name="down" size={19} />
            </summary>
            <div className={styles.detailBody}>
              <ExperimentAudience {...{form, setForm, regions, personaMeta, sources, sourceError, selectCohort,
                populationEstimate, populationCapped, populationLoading, populationErr}} />
            </div>
          </details>
          {!DEMO && <details className={styles.section} id="advanced-details">
            <summary id="advanced-summary">
              <Icon name="settings" size={21} /><strong>고급 설정</strong>
              <span>{advancedModel ? "모델 연결 · " : ""}표본 추출 · 평가 처리</span><Icon name="down" size={19} />
            </summary>
            <div className={styles.detailBody}>
              <AdvancedJobOptions {...{form, setForm, needsQueue}} />
            </div>
          </details>}
        </div>

        <aside className={styles.rail} aria-label="검증 설정">
          <div className={styles.settings}>
            <h2>검증 설정</h2>
            <div className={styles.goal}>{goal}</div>
            {DEMO ? (
              <div className={styles.model}>
                <strong>텍스트 모의 평가</strong>
                <small>실제 AI 호출과 과금 없이 예시 점수를 만듭니다. 실제 고객의 반응을 예측하는 용도로 사용할 수 없습니다.</small>
              </div>
            ) : <div className={styles.model}>
              <label htmlFor="evaluator">평가 모델</label>
              <select id="evaluator" value={form.evaluator} onChange={e => chooseModel(e.target.value)}>
                <option value="laya">LAYA · 로컬</option>
                <option value="openai_decisions">OpenAI Decisions</option>
                <option value="openai">OpenAI 호환 · 이미지 지원</option>
                {form.evaluator === "ollama" && <option value="ollama">Ollama</option>}
                <option value="mock">모의 평가</option>
              </select>
              {decisions ? (
                <div className={styles.credentials}>
                  <label htmlFor="decisions-api-key">OpenAI API 키</label>
                  <input id="decisions-api-key" type="password" value={decisionsKey} required
                    autoComplete="off" spellCheck={false} aria-invalid={invalid === "decisions-api-key"}
                    aria-describedby="decisions-help" placeholder="이 검증에만 사용됩니다"
                    onChange={e => setDecisionsKey(e.target.value)} />
                  <small id="decisions-help">
                    두 문구와 상황, 합성 페르소나를 OpenAI로 전송합니다. gpt-6-luna를 최대 <b>{total}회</b> 호출하며 과금됩니다.
                    첫 요청이 성공하면 최대 {Math.min(total, form.eval_concurrency)}개씩 전송합니다.
                    키는 초안에 저장되지 않습니다.
                  </small>
                </div>
              ) : advancedModel ? <small>
                {hasImages && "이미지 입력을 지원하는 모델인지 확인하세요. "}
                <button type="button" onClick={() => revealInput("llm-model")}>모델 연결 설정</button>
              </small> : <small>{form.evaluator === "mock" ? "샘플 결과로 화면을 확인합니다." : "로컬 서버에서 텍스트만 평가합니다."}</small>}
            </div>}
            <div className={styles.recap}>
              <div><span>평가 대상</span><button type="button" onClick={() => {
                const details = document.getElementById("audience-details") as HTMLDetailsElement;
                details.open = true;
                revealInput("audience-summary");
              }}>변경</button></div>
              <strong>{sampleLabel}</strong>
              {!DEMO && !fixed && retrievalBelowMax && <p className={styles.danger}>
                최대 {retrievalFetchEstimate}명을 찾을 수 있어요. 고급 설정에서 검색 인원을 늘려 주세요.
              </p>}
            </div>
          </div>
          <div id="job-actions" className={styles.dock}>
            {err && <div role="alert" className={styles.errorBox}>{err}</div>}
            <div className={styles.mobileSummary}>
              <strong>{fixed ? "고정 " : ""}{form.max_personas}명 · {models[form.evaluator]}</strong>
              <span>{DEMO ? "예시 점수 · 무료" : decisions ? `최대 ${total}회 과금` : "합성 페르소나 평가"}</span>
            </div>
            <button type="submit" className={styles.submit} disabled={busy || !draftLoaded}>
              {navigating ? "이동 중…" : loading ? "등록 중…" : uploadBusy ? "첨부 중…" : cloneLoading ? "불러오는 중…" : "검증 실행"}
              {!busy && <Icon name="right" size={19} />}
            </button>
            <small className={styles.shortcut}>Ctrl 또는 ⌘ + Enter로 실행</small>
          </div>
        </aside>
      </fieldset>
    </form>
  );
}
