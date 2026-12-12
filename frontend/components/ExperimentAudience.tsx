import type { Dispatch, SetStateAction } from "react";
import type { JobRow, KoreaRegions, MetaPersonaFilters } from "@/lib/api";
import { isDemoMode } from "@/lib/demo-mode";
import type { FormState } from "@/lib/new-job-form";
import styles from "./ExperimentAudience.module.css";

type Props = {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  regions: KoreaRegions | null;
  personaMeta: MetaPersonaFilters | null;
  sources: JobRow[];
  sourceError: boolean;
  selectCohort: (id: number) => void;
  populationEstimate: number | null;
  populationCapped: boolean;
  populationLoading: boolean;
  populationErr: string | null;
};

type Filters = FormState["persona_filter"];
const AGE_RANGES = [
  ["전체", 19, 59],
  ["20대", 20, 29],
  ["30대", 30, 39],
  ["40대", 40, 49],
  ["50대", 50, 59],
] as const;
const EXTRA_FILTERS = {
  province: "", district: "", occupation_contains: "", marital_status: "",
  education_level: "", family_type: "", housing_type: "", military_status: "",
};

export function ExperimentAudience({
  form, setForm, regions, personaMeta, sources, sourceError, selectCohort,
  populationEstimate, populationCapped, populationLoading, populationErr,
}: Props) {
  const demo = isDemoMode();
  const fixed = form.cohort_job_id != null;
  const filters = form.persona_filter;
  const { age_min: min, age_max: max, sex } = filters;
  const province = filters.province || "전체";
  const districts = regions?.[province] ?? ["전체"];
  const count = form.max_personas;
  const extraCount = Object.keys(EXTRA_FILTERS).filter(key => {
    const value = filters[key as keyof typeof EXTRA_FILTERS];
    return value?.trim() && value !== "전체";
  }).length;
  const ageError = [min, max].some(age => !Number.isInteger(age) || age < 19 || age > 59)
    ? "나이는 만 19~59세 범위로 입력하세요."
    : min > max ? "최소 나이가 최대 나이보다 높습니다." : "";
  const countError = !fixed && (!Number.isInteger(count) || count < 8 || count > 200);
  const insufficient = !populationCapped && populationEstimate != null && populationEstimate < count;

  function patchFilters(patch: Partial<Filters>) {
    setForm(prev => ({ ...prev, persona_filter: { ...prev.persona_filter, ...patch } }));
  }

  function setCount(value: number) {
    setForm(prev => ({ ...prev, max_personas: value }));
  }

  return (
    <div className={styles.audience}>
      <div>
        <label htmlFor="cohort-job-id">참여 표본</label>
        <select id="cohort-job-id" value={form.cohort_job_id ?? ""}
          onChange={e => selectCohort(Number(e.target.value))}>
          <option value="">새 표본 추출</option>
          {fixed && !sources.some(job => job.id === form.cohort_job_id) && (
            <option value={form.cohort_job_id!}>작업 #{form.cohort_job_id} · {count}명</option>
          )}
          {sources.map(job => (
            <option key={job.id} value={job.id}>
              #{job.id} · {job.report_summary?.funnel?.flow?.selected_personas}명 · {job.title}
            </option>
          ))}
        </select>
        {sourceError && <p className={styles.hint}>이전 작업 목록을 불러오지 못했습니다.</p>}
        {fixed && (
          <p className={styles.hint}>
            <strong>고정 표본 {count}명</strong> · 조건을 바꾸려면 새 표본을 추출하세요.
          </p>
        )}
      </div>

      <fieldset className={styles.fields} disabled={fixed} aria-label="표본 조건">
        <div className={styles.grid}>
          <div>
            <label htmlFor="max-personas">평가 인원{!fixed && <span className={styles.range}>8~200명</span>}</label>
            <div className={styles.controls}>
              {[8, 24, 48].map(value => (
                <button type="button" key={value} aria-pressed={count === value}
                  onClick={() => setCount(value)}>{value}명</button>
              ))}
              <div className={styles.number}>
                <input id="max-personas" type="number" inputMode="numeric" min={8} max={200} required
                  value={count || ""} onChange={e => setCount(Number(e.target.value))}
                  aria-invalid={countError} aria-describedby={countError ? "audience-count-error" : undefined} />
                <span aria-hidden>명</span>
              </div>
            </div>
            {countError && <p id="audience-count-error" className={styles.error}>8~200명 중에서 선택하세요.</p>}
          </div>
          <div>
            <label htmlFor="sampling-mode">연령대 배분</label>
            <select id="sampling-mode" value={form.sampling_mode}
              onChange={e => {
                const mode = e.target.value as FormState["sampling_mode"];
                setForm(prev => ({ ...prev, sampling_mode: mode, use_llm_task_queue: true }));
              }}>
              <option value="balanced">연령대별 균등</option>
              <option value="proportional">{demo ? "연령 구간 폭에 비례" : "연령대 분포에 비례"}</option>
            </select>
          </div>
          {demo ? <div>
            <label htmlFor="sampling-seed">추출 시드</label>
            <input id="sampling-seed" type="number" step={1} value={form.seed}
              onChange={e => setForm(prev => ({ ...prev, seed: Number(e.target.value) }))} />
          </div> : <div>
            <label htmlFor="pf-sex">성별</label>
            <select id="pf-sex" value={sex} onChange={e => patchFilters({ sex: e.target.value as Filters["sex"] })}>
              <option value="all">전체</option>
              <option value="남자">남자</option>
              <option value="여자">여자</option>
            </select>
          </div>}
        </div>

        <div>
          <label htmlFor="pf-age-min">나이 (만)</label>
          <div className={styles.age}>
            <div className={styles.controls}>
              {(["min", "max"] as const).map(bound => (
                <div key={bound} className={styles.number}>
                  <input type="number" id={`pf-age-${bound}`} inputMode="numeric" min={19} max={59}
                    aria-label={bound === "min" ? "최소 나이" : "최대 나이"} required
                    value={filters[`age_${bound}`] || ""} aria-invalid={!!ageError}
                    aria-describedby={ageError ? "audience-age-error" : undefined}
                    onChange={e => patchFilters({ [`age_${bound}`]: Number(e.target.value) })} />
                  <span aria-hidden>세</span>
                </div>
              ))}
            </div>
            <div className={styles.controls} role="group" aria-label="나이 빠른 선택">
              {AGE_RANGES.map(([name, lo, hi]) => (
                <button type="button" key={name} aria-pressed={min === lo && max === hi}
                  onClick={() => patchFilters({ age_min: lo, age_max: hi })}>{name}</button>
              ))}
            </div>
          </div>
          {ageError && <p id="audience-age-error" className={styles.error}>{ageError}</p>}
        </div>

        {!demo && <details className={styles.extra}>
          <summary>지역·직업 등 추가 조건{extraCount > 0 && <span>{extraCount}개 적용</span>}</summary>
          <div className={styles.extraGrid}>
            <div>
              <label htmlFor="pf-province">시·도</label>
              <select id="pf-province" disabled={!regions} value={province}
                onChange={e => patchFilters({ province: e.target.value === "전체" ? "" : e.target.value, district: "" })}>
                {Object.keys(regions ?? { 전체: [] }).map(name => <option key={name}>{name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="pf-district">시·군·구</label>
              <select id="pf-district" value={filters.district || "전체"} disabled={districts.length < 2}
                onChange={e => patchFilters({ district: e.target.value === "전체" ? "" : e.target.value })}>
                {districts.map(name => <option key={name}>{name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="pf-occupation">직업 키워드</label>
              <input id="pf-occupation" type="text" placeholder="예) 개발" autoComplete="off"
                maxLength={personaMeta?.occupation_contains?.max_chars ?? 80} value={filters.occupation_contains}
                onChange={e => patchFilters({ occupation_contains: e.target.value })} />
            </div>
            {personaMeta?.enum_fields.map(field => (
              <div key={field.key}>
                <label htmlFor={`pf-${field.key}`}>{field.label}</label>
                <select id={`pf-${field.key}`} value={filters[field.key as keyof Filters] ?? ""}
                  onChange={e => patchFilters({ [field.key]: e.target.value })}>
                  <option value="">전체</option>
                  {field.options.map(option => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          {!personaMeta && <p className={styles.hint}>세부 인구통계 조건을 불러오지 못했습니다.</p>}
          {!fixed && extraCount > 0 && (
            <button type="button" className={styles.reset} onClick={() => patchFilters(EXTRA_FILTERS)}>추가 조건 초기화</button>
          )}
        </details>}
      </fieldset>

      {demo && !fixed && <p className={styles.hint}>
        선택한 나이 범위에서 가상 표본을 만듭니다. 시드를 바꾸면 다른 표본을 체험할 수 있어요.
      </p>}
      {!demo && !fixed && !ageError && (
        <div className={styles.population} aria-live="polite">
          {populationLoading ? "조건에 맞는 인원을 확인하고 있습니다…" :
            populationErr || populationEstimate == null ? "예상 인원을 확인할 수 없습니다." :
              <>
                조건에 맞는 페르소나 <strong>{populationEstimate.toLocaleString("ko-KR")}명{populationCapped && " 이상"}</strong>
                {insufficient && <span className={styles.error}> · 평가 인원보다 적습니다. 조건을 넓혀 보세요.</span>}
              </>}
        </div>
      )}
    </div>
  );
}
