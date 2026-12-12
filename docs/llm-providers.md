# OpenAI 호환 평가 모델 설정

`master`에서 실제 모델을 쓰려면 새 검증의 **평가 모델**에서 **OpenAI 호환**을 선택하고 **고급 설정 → 모델 연결**에서 API 주소와 모델 이름을 확인하세요. LAYA와 Decisions는 [작업 브랜치](https://github.com/munggae-dev/ANMOK/blob/feat/laya-default-evaluator/docs/llm-providers.md)에서 지원합니다.

ANMOK은 **OpenAI 호환 엔드포인트** 라면 어떤 백엔드든 동일 코드 경로로
사용할 수 있습니다. 핵심 모듈은 `nemotron_ab/llm_provider.py` 입니다.

```
LLMConfig ──► make_chat_llm() ──► langchain_openai.ChatOpenAI
                                  │
                                  └── invoke(messages) ──► AIMessage
                                                            ├── content
                                                            └── usage_metadata
                                                                ├── input_tokens
                                                                ├── output_tokens
                                                                └── total_tokens
```

`extract_usage(response)` 가 `usage_metadata` / `response_metadata.token_usage` /
OpenAI 표준 `usage` 4가지 경로에서 토큰 수를 안전하게 추출합니다.

## 1. 설정 우선순위

| 출처 | 키 |
|---|---|
| 작업 payload | `llm_base_url` / `llm_model` |
| 환경변수 | `LLM_BASE_URL` / `LLM_MODEL` (인증은 `LLM_API_KEY`) |
| 기본값 | `http://localhost:11434/v1`, `gemma4:e2b-it-q4_K_M` |

`LLMConfig.repr` 은 API 키를 마스킹합니다(`api_key='sk-…'` 출력 차단).

```python
from nemotron_ab.llm_provider import resolve_llm_config

cfg = resolve_llm_config(base_url="http://localhost:11434/v1", model="gemma3:4b-it-q4_K_M")
print(cfg)  # LLMConfig(base_url='http://...', model='gemma3:...', api_key=***)
```

## 2. 엔드포인트별 사용 예시

### 2.1 Ollama (로컬)

`ollama serve` 후 — Ollama 의 OpenAI 호환 경로는 `/v1`.

```bash
export LLM_BASE_URL=http://localhost:11434/v1
export LLM_MODEL=gemma3:4b-it-q4_K_M
# 텍스트뿐 아니라 vision 모델도 그대로 동작 (gemma3-vision 등)
```

### 2.2 OpenAI 본사 API

```bash
export LLM_BASE_URL=https://api.openai.com/v1
export LLM_MODEL=gpt-4o-mini
# 서버의 비밀 설정으로 LLM_API_KEY를 전달합니다.
```

### 2.3 기타 호환 엔드포인트

OpenAI 호환을 자처하는 서비스(vLLM, LM Studio, llama.cpp `server`, Azure OpenAI
proxy 등) 도 base_url 만 맞추면 동일하게 작동합니다.

## 3. JSON 강제 응답

`response_format_json=True` 일 때 LangChain `ChatOpenAI` 의 `response_format=
{"type":"json_object"}` 가 전달됩니다. 해당 옵션을 지원하지 않는 서버는 요청을 거절할 수 있습니다.

API 페이로드 / UI 의 **고급 설정**에서 토글합니다. `prompt_profile=compact`
는 항상 JSON 모드를 강제합니다(아래 4번).

## 4. 프롬프트 프로파일

`nemotron_ab/prompt_profile.py` 가 `full` / `compact` 두 모드를 정의합니다.

| 프로파일 | 의도 | 페르소나 필드 | reason cap | JSON 강제 |
|---|---|---|---|---|
| `full` | 기본 — 페르소나 raw view | (전체) | 사용자 지정 (기본 80) | 사용자 토글 |
| `compact` | 토큰 절감 | `COMPACT_PERSONA_FIELDS` (핵심) | `COMPACT_REASON_CAP` (40) | 강제 ON |

`compact` 의 페르소나 핵심 필드는 코드(`COMPACT_PERSONA_FIELDS`) 에서 정의되며
연령·성별·직업·지역 등 평가에 즉시 영향을 주는 항목 위주입니다.

또한 두 가지 길이 가드가 함께 적용됩니다.

- `max_persona_chars`는 페르소나 데이터의 직렬화 길이를 제한합니다. 기본값은 1,500입니다.
- `max_context_chars`는 두 문구와 상황 설명의 합계에 적용합니다. 기본값은 4,000입니다.

웹 요청의 기본값은 [JobCreate](../backend/schemas/jobs.py)에 정의되어 있습니다. UI 필드에 값이 있으면 서버 환경변수보다 먼저 적용됩니다.

## 5. 토큰 사용량 흐름

```
ChatOpenAI.invoke() ──► AIMessage(usage_metadata=…)
                            │
        extract_usage(msg)──┘
                            │
                            ▼
       evaluate_persona_langchain → (result, usage)
                                        │
            job_tasks_worker → db.complete_task(... prompt/completion/total)
                                        │
                                        ▼
       /jobs/{id} 응답 ◄── db.job_token_totals(job_id)
              │
              └── 리포트의 "표본과 실행 정보"에 표시
```

엔드포인트에 따라 `usage_metadata` 가 비어있을 수 있습니다 — 그럴 땐 토큰 값
0 으로 저장되며, 작업은 정상 진행됩니다.

## 6. 디버깅 팁

- 응답이 JSON 이 아닐 때: `response_format_json=true` 또는 `prompt_profile=
  compact` 로 시도.
- 토큰이 0 으로 찍힐 때: 엔드포인트가 `usage` 를 반환하지 않음 — Ollama 일부
  버전은 `/v1` 응답에 `usage` 가 비어있음. Ollama 최신 버전 또는 다른 호환
  서버로 전환.
- 평가가 비싸게 도는 느낌: 먼저 `prompt_profile=compact` 적용, 그 다음
  `max_persona_chars` 축소, 마지막으로 `max_personas` 감소.

## 7. 관련 코드

| 파일 | 역할 |
|---|---|
| `nemotron_ab/llm_provider.py` | `LLMConfig`, `resolve_llm_config`, `make_chat_llm`, `extract_usage` |
| `nemotron_ab/langchain_eval.py` | `evaluate_persona_langchain` (멀티모달 + usage 반환) |
| `nemotron_ab/prompt_profile.py` | `resolve_prompt_profile`, `truncate_persona_view`, `VALID_PROFILES` |
| `nemotron_ab/job_tasks_worker.py` | LLM 호출 + 토큰 저장 + job 단위 집계 |
| `backend/schemas/jobs.py` | `JobCreate` Pydantic (입력 가드 + `prompt_profile` 검증) |
| `tests/unit/test_llm_provider.py` | `extract_usage` 4 케이스 + `LLMConfig` 마스킹 |
| `tests/unit/test_langchain_eval_tokens.py` | Fake ChatOpenAI 로 토큰 흐름 검증 |
| `tests/unit/test_prompt_profile.py` | 프로파일 해석 + 페르소나 view 절단 |
