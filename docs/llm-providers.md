# 평가 모델과 종합 분석

ANMOK은 작업을 등록할 때 `evaluator`로 평가 방식을 결정합니다. 표본을 새로 추출하는 서버 작업에는 평가 방식과 별개로 Chroma DB와 검색용 임베딩 모델이 필요합니다. [공개 데모](demo-deploy.md)는 브라우저에서 예시 점수를 만듭니다.

| `evaluator` | 용도 | 연결 방식 |
| --- | --- | --- |
| `laya` | 기본 텍스트 평가 | [로컬 LAYA 체크포인트](laya-evaluator.md) |
| `openai_decisions` | 텍스트별 네 가지 의향·신뢰 지표 평가 | 워커에서 Decisions API로 직접 요청 |
| `openai` | 텍스트 또는 이미지 평가 | LangChain을 통해 OpenAI 호환 채팅 모델 사용. 이미지에는 비전 모델 필요 |
| `mock` | 서버 큐와 집계 동작 확인 | 평가 모델 호출 없이 모의 점수 생성 |

`laya`와 `openai_decisions`는 페르소나별 태스크 큐가 필요합니다. 이미지나 `use_llm_task_queue=false`를 보내면 등록 단계에서 거부합니다. 일반 평가기에서 웹의 `eval_concurrency` 설정과 실제 워커의 `--task-parallelism`은 서로 다른 값입니다.

## OpenAI Decisions

**새 검증 → 평가 모델 → OpenAI Decisions**에서 해당 작업의 키를 입력합니다. API에서는 `POST /jobs` 요청의 JSON에 `"evaluator": "openai_decisions"`를 지정하고 `X-OpenAI-API-Key` 헤더에 키를 보냅니다. `POST /jobs/{id}/clone`으로 복제할 때도 키를 다시 전달합니다.

- [어댑터](../nemotron_ab/openai_decisions.py)는 `https://api.openai.com/v1/decisions`와 `gpt-6-luna`를 사용합니다. 작업의 `llm_base_url`이나 `llm_model`로 변경할 수 없습니다.
- A와 B를 독립적으로 전송합니다. 한 요청에 한 안의 문구, 맥락, 합성 페르소나 정보와 네 개의 `predicate` 질문이 포함됩니다. 각 확률을 0~100 정수로 환산합니다. **외부로 입력이 전송되며 비용이 발생할 수 있습니다.**
- 페르소나 24명이면 최대 48회 요청합니다. 첫 평가 요청 한 건이 성공한 뒤 병렬도를 높입니다. `eval_concurrency`는 1~48이며 생략 시 48입니다. 워커 프로세스당 동시 HTTP 요청 상한도 48입니다.
- 첫 요청 실패, HTTP 400·401·403·404·429 또는 연속 오류 3회가 발생하면 새 전송을 중단합니다. 이미 제출한 요청은 마저 처리합니다. 자동 재시도는 없습니다.
- 키는 작업 JSON과 분리해 큐 처리 중 암호문으로 보관하고 종료 시 정리합니다. API와 워커 간 키 파일 공유는 [작업 DB 설정](database.md)을 따릅니다.

### 사용량 읽기

`GET /jobs/{id}`의 `tokens`에서 진행 중 사용량을, 완료 후에는 `GET /jobs/{id}/report`의 `tokens`에서 결과를 확인합니다.

| 필드 | 의미 |
| --- | --- |
| `task_count` | 양쪽 평가를 완료한 페르소나 수 |
| `http_attempted` | 전송을 기록한 요청 수 |
| `http_succeeded`, `http_failed` | 유효 응답 수와 실패 수 |
| `http_pending`, `http_unknown` | 응답 대기 및 결과를 확인하지 못한 요청 수 |
| `http_unsent` | 선정된 인원 × 2에서 전송 기록 수를 뺀 값 |
| `eval_total_tokens` | 유효 응답에서 확인한 평가 토큰 합계 |
| `synthesis_call_count`, `synthesis_total_tokens` | 성공한 종합 분석 횟수와 누적 토큰 합계 |
| `total_tokens` | 평가와 종합 분석을 합친 기록상 사용량 |

8명에게 16회 요청하고 B 응답 한 건만 실패했다면 7명의 점수를 집계하고 유효 응답 15건의 사용량을 합산합니다. 통신 오류 등으로 결과가 누락되면 제공자 측 청구 내역과 다를 수 있습니다.

## OpenAI 호환 채팅 모델

Ollama 또는 호환 서버를 사용하려면 `evaluator="openai"`를 선택합니다. 워커는 [llm_provider.py](../nemotron_ab/llm_provider.py)에서 각 설정을 다음 순서로 해석합니다.

| 설정 | 작업에 지정한 값 | 프로세스 환경변수 | 기본값 |
| --- | --- | --- | --- |
| 주소 | `llm_base_url` | `LLM_BASE_URL` | `http://localhost:11434/v1` |
| 모델 | `llm_model` | `LLM_MODEL` | `gemma4:e2b-it-q4_K_M` |
| 키 | 서버에서 관리 | `LLM_API_KEY` | `EMPTY` |

예를 들어 로컬 Ollama에 해당 모델을 준비한 후 워커를 시작할 셸에서 다음과 같이 설정합니다.

```bash
export LLM_BASE_URL=http://localhost:11434/v1
export LLM_MODEL=gemma4:e2b-it-q4_K_M
```

주소와 모델은 고급 설정에서 변경할 수 있습니다. 이 경로는 `OPENAI_API_KEY`를 직접 읽지 않습니다. API와 워커에 `LLM_API_KEY`를 설정한 경우 모델 호출에 해당 키가 사용되므로 신뢰할 수 있는 주소만 지정하세요. 키를 URL, 예제 파일이나 작업 본문에 포함하지 마세요.

- `prompt_profile="full"`은 기본 페르소나 정보를 사용합니다. `compact`는 나이·성별·직업·시도·시군구만 포함하고 사유를 최대 40자로 제한하며 JSON 응답 모드를 요청합니다.
- `response_format_json=true`는 `json_object` 응답을 요청합니다. 선택한 서버와 모델의 지원 여부를 확인하세요.
- `POST /jobs`의 기본 제한은 페르소나 1,500자, 두 안과 상황 설명 합계 4,000자입니다. 각 안은 최대 2,000자입니다. [요청 스키마](../backend/schemas/jobs.py)의 `max_persona_chars`와 `max_context_chars`로 합계 한도를 조절할 수 있습니다.
- [채팅 평가](../nemotron_ab/langchain_eval.py)는 한 페르소나의 A와 B를 한 메시지에 담습니다. 워커는 오류 시 기본 최대 3번 시도합니다. 응답의 사용량 정보가 없으면 0으로 기록될 수 있습니다. 호출 횟수 필드는 성공한 태스크 기준이므로 재시도를 포함한 과금 내역은 제공자 측에서 확인하세요.

## 수동 종합 분석

통계 리포트에서 **AI 종합 분석**을 실행하면 API 프로세스가 `POST /jobs/{id}/report/synthesize`를 통해 생성형 채팅 모델을 호출합니다. 지표 전환과 리포트 조회에는 추가 모델 호출이 없습니다.

1. 주소와 모델 각각에 대해 요청 본문, 기존 작업 설정, `LLM_SYNTHESIS_BASE_URL`·`LLM_SYNTHESIS_MODEL`, 일반 채팅 환경변수, 기본값 순으로 선택합니다. 인증에는 API 프로세스의 `LLM_API_KEY`를 사용합니다. Decisions 작업에 입력한 키는 재사용하지 않습니다.
2. 저장한 기준과 집계, 문구, 맥락, 페르소나별 점수·근거를 전달합니다. 이미지가 있으면 함께 전송됩니다. `LLM_SYNTHESIS_MAX_EVAL_JSON_CHARS`는 개별 평가 목록의 기본 한도 120,000자를 변경합니다. 초과 시 뒤쪽 행부터 제외하고 포함된 수를 기록합니다.
3. 요청 제한 시간은 `LLM_SYNTHESIS_TIMEOUT_SEC`로 지정하며 기본 120초입니다. 자동 재시도 없이 JSON 응답 한 번을 요청합니다. 동일 API 프로세스는 같은 작업의 중복 생성을 막습니다.
4. 성공 시 최신 결과는 `synthesis`, 생성 이력은 `synthesis_history`에 남습니다. 재생성에 실패하면 이전 성공본을 유지합니다. 기존 분석에는 생성 당시의 기준과 모델이 적용됩니다.

구현과 회귀 검사는 [report_synthesis.py](../nemotron_ab/report_synthesis.py)와 [test_synthesis_reliability.py](../tests/unit/test_synthesis_reliability.py)에서 확인할 수 있습니다.
