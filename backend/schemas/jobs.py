"""Job·페르소나 필터 관련 스키마."""
from __future__ import annotations

import math
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class PersonaFilterIn(BaseModel):
    """Nemotron-Personas-Korea 벡터DB 메타 및 시·군·구 필터(빈 문자열은 미적용)."""

    sex: str = "all"
    age_min: int = Field(20, ge=19, le=59)
    age_max: int = Field(50, ge=19, le=59)
    province: str = ""
    district: str = ""
    marital_status: str = ""
    education_level: str = ""
    family_type: str = ""
    housing_type: str = ""
    military_status: str = ""
    occupation_contains: str = Field("", max_length=80)


class ImageRefIn(BaseModel):
    """업로드 선행 시 POST /jobs/assets 로 받은 staging 참조, 또는 공개 https URL."""

    type: str  # url | asset_ref
    value: str


class JobCreate(BaseModel):
    title: str = "신규 A/B 평가"
    text_a: str = Field("", max_length=2000)
    text_b: str = Field("", max_length=2000)
    image_a: ImageRefIn | None = None
    image_b: ImageRefIn | None = None
    context: str = Field("", max_length=4000)
    profile: str = "small"
    evaluator: str = "laya"
    llm_base_url: str = ""
    llm_model: str = ""
    response_format_json: bool = False
    prompt_profile: str = "full"
    """프롬프트 프로파일: 'full' (raw 페르소나) 또는 'compact' (핵심 필드만, 토큰 절감)."""
    max_persona_chars: int = Field(1500, ge=200, le=10000)
    """프롬프트에 들어가는 페르소나 JSON 문자열 길이 상한."""
    max_context_chars: int = Field(4000, ge=100, le=20000)
    """text_a + text_b + context 누적 길이 상한 (Pydantic max_length 외 통합 가드)."""
    max_personas: int = Field(24, ge=8, le=200)
    retrieval_k_per_bucket: int = Field(80, ge=20, le=500)
    eval_concurrency: int = Field(2, ge=1, le=48)
    seed: int = 42
    max_reason_chars: int = Field(80, ge=1, le=400)
    use_llm_task_queue: bool = True
    persona_filter: PersonaFilterIn
    cohort_job_id: int | None = Field(None, ge=1)
    sampling_mode: Literal["balanced", "proportional"] = "balanced"
    primary_metric: Literal["weighted", "interest", "click_intent", "purchase_intent", "trust"] = "weighted"
    metric_weights: dict[str, float] | None = None


    @model_validator(mode="after")
    def evaluator_concurrency(self):
        if self.metric_weights is not None:
            weights = self.metric_weights
            if (set(weights) != {"interest", "click_intent", "purchase_intent", "trust"}
                    or any(v < 0 for v in weights.values())
                    or not (0 < sum(weights.values()) < math.inf)):
                raise ValueError("네 지표의 가중치는 모두 0 이상이며 합계가 양수여야 합니다.")
        if not self.use_llm_task_queue and self.cohort_job_id is not None:
            raise ValueError("기존 표본 재사용은 태스크 큐에서만 가능합니다.")
        if self.evaluator == "openai_decisions":
            if "eval_concurrency" not in self.model_fields_set:
                self.eval_concurrency = 48
        elif self.eval_concurrency > 8:
            raise ValueError("일반 평가기의 동시성은 최대 8입니다.")
        return self


class JobCloneOptions(BaseModel):
    """원본 job 재실행 옵션. 모두 비워두면 원본 그대로 복제·재실행."""

    title: str | None = None
    resample: bool = False


class SynthesizeReportBody(BaseModel):
    """리포트 종합 분석 LLM 설정(비우면 작업 payload·서버 env 순으로 폴백)."""

    llm_base_url: str = ""
    llm_model: str = ""
