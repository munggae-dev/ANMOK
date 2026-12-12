"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import type { FormState } from "@/lib/new-job-form";
import styles from "./AdvancedJobOptions.module.css";

type Props = {
  form: FormState;
  setForm: Dispatch<SetStateAction<FormState>>;
  needsQueue: boolean;
};

type NumberFieldProps = {
  id: string;
  label: string;
  hint: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (value: number) => void;
};

function NumberField({ id, label, hint, value, onChange, disabled, ...bounds }: NumberFieldProps) {
  // Keep the last numeric value while a user clears the field to type a replacement.
  const [empty, setEmpty] = useState(false);
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        inputMode={bounds.min == null ? undefined : "numeric"}
        aria-describedby={`${id}-hint`}
        disabled={disabled}
        value={empty && !disabled ? "" : value}
        onChange={event => {
          const number = event.currentTarget.valueAsNumber;
          setEmpty(!Number.isFinite(number));
          if (Number.isFinite(number)) onChange(number);
        }}
        onBlur={() => setEmpty(false)}
        {...bounds}
      />
      <small id={`${id}-hint`}>{hint}</small>
    </div>
  );
}

export function AdvancedJobOptions({ form, setForm, needsQueue }: Props) {
  const fixed = form.cohort_job_id != null;
  const decisions = form.evaluator === "openai_decisions";
  const compatible = form.evaluator === "openai" || form.evaluator === "ollama";
  const compact = form.prompt_profile === "compact";
  const requireQueue = needsQueue || fixed || !["mock", "ollama"].includes(form.evaluator);
  const queued = requireQueue || form.use_llm_task_queue;
  const usesConcurrency = decisions || (!queued && form.evaluator === "ollama");
  const update = (patch: Partial<FormState>) => setForm(previous => ({ ...previous, ...patch }));

  return (
    <div className={styles.panel}>
      {compatible && (
        <fieldset className={styles.group}>
          <legend>모델 연결</legend>
          <div className={styles.fields}>
            <div>
              <label htmlFor="llm-base-url">API 주소</label>
              <input
                id="llm-base-url" type="url" inputMode="url" autoComplete="off" spellCheck={false}
                value={form.llm_base_url} placeholder="http://localhost:11434/v1"
                aria-describedby="llm-defaults"
                onChange={event => update({ llm_base_url: event.target.value })}
              />
            </div>
            <div>
              <label htmlFor="llm-model">모델 이름</label>
              <input
                id="llm-model" type="text" autoComplete="off" spellCheck={false}
                value={form.llm_model} placeholder="예: gemma4:e2b-it-q4_K_M"
                aria-describedby="llm-defaults"
                onChange={event => update({ llm_model: event.target.value })}
              />
            </div>
          </div>
          <small id="llm-defaults">빈 항목은 서버 기본값을 사용합니다. API 키는 서버에서 관리합니다.</small>
          {queued && (
            <>
              <div className={styles.fields}>
                <div>
                  <label htmlFor="prompt-profile">페르소나 정보</label>
                  <select
                    id="prompt-profile" value={form.prompt_profile} aria-describedby="prompt-profile-hint"
                    onChange={event => update({ prompt_profile: event.target.value as FormState["prompt_profile"] })}
                  >
                    <option value="full">전체 정보</option>
                    <option value="compact">핵심 정보만</option>
                  </select>
                  <small id="prompt-profile-hint">
                    {compact ? "나이, 성별, 직업, 지역만 보내 토큰을 줄입니다." : "선택한 길이 안에서 전체 프로필을 보냅니다."}
                  </small>
                </div>
                <NumberField
                  id="max-persona-chars" label="페르소나당 최대 글자 수" hint="200~10,000자"
                  min={200} max={10000} step={100} value={form.max_persona_chars}
                  onChange={max_persona_chars => update({ max_persona_chars })}
                />
              </div>
              <label className={styles.check}>
                <input
                  type="checkbox" id="response_format_json" disabled={compact}
                  checked={compact || form.response_format_json}
                  onChange={event => update({ response_format_json: event.target.checked })}
                />
                JSON 응답 요청{compact ? " (핵심 정보 모드에서 자동 적용)" : " (지원 모델만)"}
              </label>
            </>
          )}
          <NumberField
            id="max-context-chars" label="전체 입력 글자 수 한도" hint="A안과 B안, 상황 설명의 합계에 적용됩니다."
            min={100} max={20000} step={100} value={form.max_context_chars}
            onChange={max_context_chars => update({ max_context_chars })}
          />
        </fieldset>
      )}

      <fieldset className={styles.group} disabled={fixed}>
        <legend>표본 추출</legend>
        <div className={styles.fields}>
          <NumberField
            id="retrieval-k-per-bucket" label="연령대별 검색 인원" min={20} max={500}
            hint={fixed ? "기존 표본을 그대로 사용합니다." : "각 연령대에서 20~500명을 후보로 찾습니다."}
            value={form.retrieval_k_per_bucket}
            onChange={retrieval_k_per_bucket => update({ retrieval_k_per_bucket })}
          />
          <NumberField
            id="sampling-seed" label="추출 시드" step={1} value={form.seed}
            hint={fixed ? "원본 작업의 시드로 고정됩니다." : "숫자를 바꾸면 후보를 다른 순서로 섞습니다."}
            onChange={seed => update({ seed })}
          />
        </div>
      </fieldset>

      <fieldset className={styles.group}>
        <legend>평가 처리</legend>
        <div className={styles.fields}>
          <NumberField
            id="eval-concurrency" label={decisions ? "동시 API 요청 수" : "동시 평가 수"}
            min={1} max={decisions ? 48 : 8} disabled={!usesConcurrency}
            hint={decisions ? "계정 한도에 맞춰 1~48개로 조절하세요." : usesConcurrency ? "한 번에 1~8개를 평가합니다." : "서버에서 처리량을 관리합니다."}
            value={form.eval_concurrency} onChange={eval_concurrency => update({ eval_concurrency })}
          />
          <div>
            <label htmlFor="job-profile">일괄 처리 규모</label>
            <select id="job-profile" value={form.profile} disabled={queued}
              aria-describedby="profile-hint" onChange={event => update({ profile: event.target.value })}>
              <option value="small">소규모 (small)</option>
              <option value="standard">표준 (standard)</option>
            </select>
            <small id="profile-hint">{queued ? "개별 평가에는 적용되지 않습니다." : "여러 명을 한 번에 처리할 때 사용합니다."}</small>
          </div>
        </div>
        <label className={styles.check}>
          <input type="checkbox" id="use_llm_task_queue" checked={queued} disabled={requireQueue}
            onChange={event => update({ use_llm_task_queue: event.target.checked })} />
          페르소나별로 따로 평가하기{requireQueue && " (현재 설정에서 필수)"}
        </label>
      </fieldset>
    </div>
  );
}
