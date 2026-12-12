"""LLM 호출에 사용할 프롬프트 프로파일 / 길이 가드 헬퍼.

두 가지 책임:

1. **프로파일 해석 (`resolve_prompt_profile`)**
   - `"full"`: 페르소나 raw 를 그대로 사용. 사용자 설정 우선.
   - `"compact"`: 핵심 필드만(`age/sex/occupation/province/district`) 화이트리스트로 남기고,
     `max_reason_chars` 와 `response_format_json` 을 강제해 토큰을 줄인다.

2. **페르소나 뷰 잘라내기 (`truncate_persona_view`)**
   - JSON 직렬화 길이가 `max_chars` 를 넘으면, 긴 문자열 필드 → 짧은 필드 순으로
     선택적으로 줄여서 한도 안으로 맞춘다.

서버 가드 기본값은 환경 변수로 오버라이드할 수 있어, 운영자가 모델/하드웨어에 맞춰 조정 가능하다.

  - `LLM_DEFAULT_PROMPT_PROFILE` (full|compact)
  - `LLM_DEFAULT_MAX_PERSONA_CHARS` (int)
  - `LLM_DEFAULT_MAX_CONTEXT_CHARS` (int)
"""
from __future__ import annotations

import json
import os
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

# ---------------------------------------------------------------------------
# 상수 / 기본값
# ---------------------------------------------------------------------------

VALID_PROFILES = ("full", "compact")

# compact 모드에서 노출하는 핵심 필드 (Nemotron-Personas-Korea 스키마 기준)
COMPACT_PERSONA_FIELDS: tuple = (
    "age",
    "sex",
    "occupation",
    "province",
    "district",
)

# compact 모드 reason 글자 수 상한 (사용자 입력이 더 작으면 그것을 따른다)
COMPACT_REASON_CAP = 40

# 사용자가 별도 지정하지 않을 때의 기본값
DEFAULT_PROFILE = "full"
DEFAULT_MAX_PERSONA_CHARS = 1500
DEFAULT_MAX_CONTEXT_CHARS = 4000

ENV_PROFILE = "LLM_DEFAULT_PROMPT_PROFILE"
ENV_MAX_PERSONA = "LLM_DEFAULT_MAX_PERSONA_CHARS"
ENV_MAX_CONTEXT = "LLM_DEFAULT_MAX_CONTEXT_CHARS"


# ---------------------------------------------------------------------------
# 프로파일 해석
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ResolvedPromptProfile:
    """프로파일 해석 결과.

    Attributes:
        profile: 정규화된 이름 ("full" | "compact").
        persona_fields: 화이트리스트로 노출할 페르소나 키 (None 이면 전체).
        persona_drop_fields: 블랙리스트 (화이트리스트가 있을 때는 적용 안 됨).
        max_reason_chars: 사용자 지정 또는 compact 상한.
        response_format_json: JSON 응답 강제 여부.
    """

    profile: str
    persona_fields: list[str] | None
    persona_drop_fields: list[str] | None
    max_reason_chars: int
    response_format_json: bool


def normalize_profile(value: str | None) -> str:
    name = str(value or "").strip().lower()
    if name in VALID_PROFILES:
        return name
    return default_profile()


def default_profile() -> str:
    env = os.environ.get(ENV_PROFILE, "").strip().lower()
    return env if env in VALID_PROFILES else DEFAULT_PROFILE


def default_max_persona_chars() -> int:
    raw = os.environ.get(ENV_MAX_PERSONA, "").strip()
    try:
        return int(raw) if raw else DEFAULT_MAX_PERSONA_CHARS
    except ValueError:
        return DEFAULT_MAX_PERSONA_CHARS


def default_max_context_chars() -> int:
    raw = os.environ.get(ENV_MAX_CONTEXT, "").strip()
    try:
        return int(raw) if raw else DEFAULT_MAX_CONTEXT_CHARS
    except ValueError:
        return DEFAULT_MAX_CONTEXT_CHARS


def resolve_prompt_profile(
    profile: str | None,
    *,
    user_max_reason_chars: int = 80,
    user_response_format_json: bool = False,
    user_persona_fields: Sequence[str] | None = None,
    user_persona_drop_fields: Sequence[str] | None = None,
) -> ResolvedPromptProfile:
    """프로파일을 적용해 최종 평가 파라미터를 결정한다.

    사용자가 명시적으로 지정한 `user_persona_fields` 는 항상 우선한다 — 운영자가
    실험적으로 특정 필드 셋을 강제할 수 있게 하기 위함.
    """
    name = normalize_profile(profile)

    if name == "compact":
        fields = list(user_persona_fields) if user_persona_fields else list(COMPACT_PERSONA_FIELDS)
        max_reason = min(int(user_max_reason_chars or COMPACT_REASON_CAP), COMPACT_REASON_CAP)
        return ResolvedPromptProfile(
            profile="compact",
            persona_fields=fields,
            persona_drop_fields=None,
            max_reason_chars=max(1, max_reason),
            response_format_json=True,
        )

    # full
    fields = list(user_persona_fields) if user_persona_fields else None
    drop = list(user_persona_drop_fields) if user_persona_drop_fields else None
    return ResolvedPromptProfile(
        profile="full",
        persona_fields=fields,
        persona_drop_fields=drop,
        max_reason_chars=max(1, int(user_max_reason_chars or 80)),
        response_format_json=bool(user_response_format_json),
    )


# ---------------------------------------------------------------------------
# 페르소나 뷰 절단
# ---------------------------------------------------------------------------


def _json_len(view: Mapping[str, Any]) -> int:
    return len(json.dumps(view, ensure_ascii=False))


def truncate_persona_view(
    view: Mapping[str, Any],
    max_chars: int,
    *,
    suffix: str = "…",
) -> dict[str, Any]:
    """Shorten the longest strings while preserving the schema and at least one character."""
    if not isinstance(view, dict) or max_chars <= 0:
        return dict(view) if isinstance(view, dict) else {}

    out: dict[str, Any] = dict(view)
    if _json_len(out) <= max_chars:
        return out

    # Replacing a two-character value with its first character and an ellipsis
    # would leave its length unchanged. Only choose strictly reducible strings.
    while _json_len(out) > max_chars:
        candidates = [key for key, value in out.items() if isinstance(value, str) and len(value) > 1 + len(suffix)]
        if not candidates:
            raise ValueError("페르소나 필수 항목이 길이 상한을 초과합니다. max_persona_chars를 늘려 주세요.")
        key = max(candidates, key=lambda k: len(out[k]))
        value = out[key]
        n = min(len(value) - len(suffix) - 1, max(1, len(value) // 2))
        out[key] = value[:n] + suffix
    return out
