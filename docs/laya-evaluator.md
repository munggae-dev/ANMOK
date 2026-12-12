# LAYA 텍스트 A/B 평가기

ANMOK의 서버 모드에서 `POST /jobs`에 평가기를 생략하면 `laya`가 실행됩니다. 워커가 로컬 `convaiinnovations/laya-multilingual` 체크포인트로 두 문구를 비교합니다. 이미지나 외부 API를 사용하려면 [평가 모델 선택](llm-providers.md)을 참고하세요. 공개 웹 데모는 모의 점수를 생성합니다.

## 모델과 실행 환경

기본 의존성에 `laya==0.4.35`가 포함됩니다. GPU를 사용하려면 장치에 맞는 PyTorch 빌드를 설치하세요. [기존 실측](benchmarks/laya-vs-gemma-2026-11-17.md)에는 TITAN RTX, Python 3.11, PyTorch 2.14.0+cu130, CUDA FP16 autocast, eager/SDPA를 사용했습니다.

```bash
python3.11 -m venv venv
source venv/bin/activate
python -m pip install -e '.[dev]'
```

저장소 루트에서 다음 리비전으로 고정해 모델을 다운로드합니다.

```python
from huggingface_hub import snapshot_download

snapshot_download(
    "convaiinnovations/laya-multilingual",
    revision="92d22143468d8af669dc1a5a0480a2b21b4fe56e",
    local_dir="models/laya-multilingual",
    allow_patterns=["rl_agent_config.json", "model.safetensors", "tokenizer/*", "encoder/*"],
)
```

새 표본을 추출하려면 [페르소나 DB](vectordb-metadata.md)와 DB 구축에 사용한 임베딩 모델(기본 `BAAI/bge-m3`)도 준비하세요. 기본 Docker 이미지에는 LAYA 체크포인트가 없습니다. 컨테이너에서는 워커에 모델 디렉터리를 마운트하고 `LAYA_MODEL_PATH`를 해당 경로로 지정하세요.

## API와 워커 실행

Python 프로세스는 프로젝트의 `.env`를 자동으로 불러오지 않습니다. API와 워커를 실행할 두 터미널에서 같은 환경변수와 [작업 DB](database.md)를 사용합니다.

```bash
# 두 터미널에서 각각 실행
source venv/bin/activate
test -f .env || cp .env.example .env
set -a
source .env
set +a

# 첫 번째 터미널에서 API 시작
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8010

# 두 번째 터미널에서 워커 시작
python -m nemotron_ab.worker_main --poll-interval-sec 2 --task-parallelism 2
```

| 환경변수 | 기본 동작 |
| --- | --- |
| `LAYA_MODEL_PATH` | 저장소의 `models/laya-multilingual`에서 모델을 읽습니다. |
| `LAYA_MODEL_REVISION` | 리포트에 남길 버전입니다. 미설정 시 `local`로 기록합니다. 파일 해시를 자동 검증하지 않으므로 다운로드한 리비전에 맞춰 설정하세요. |
| `LAYA_DEVICE` | 기본 `auto`. CPU는 `cpu`, CUDA가 필수라면 `cuda`를 지정합니다. CUDA 요청이 CPU로 전환되면 평가를 거부합니다. |
| `LAYA_MAX_LEN` | 기본 입력 토큰 한도는 8,192입니다. |
| `RETRIEVAL_DEVICE` | 기본 Chroma 검색의 임베딩 장치를 별도로 설정합니다. 기본값은 `auto`입니다. |

기본 검색은 `persona_db/`의 `marketing_personas` 컬렉션을 사용합니다. 상황 설명이 있으면 그 설명을 검색에 사용하고, 비어 있으면 두 문구를 정렬해 검색문을 만듭니다. 문구 수정이나 모델 변경 후 같은 표본으로 다시 평가하려면 완료한 작업의 ID를 `cohort_job_id`에 지정하세요.

`EMBED_MODEL_NAME`이 로컬 모델 디렉터리를 가리키고 Chroma 인덱스가 있으면 API 시작 시 기본 검색을 백그라운드에서 준비합니다. `PERSONA_PREWARM=0`으로 끌 수 있습니다. 워커는 첫 평가 때 LAYA를 한 번 불러와 재사용하며 모델 호출을 직렬화합니다. 실제 장치와 자료형은 완료 후 `GET /jobs/{id}/report`의 `evaluation_engine.device`와 `evaluation_engine.dtype`에서 확인하세요.

## 판정과 근거

- 각 안의 관심도, 클릭 의향, 유료 구매 의향, 신뢰도를 `choice`로 묻습니다. 안별로 네 질문의 긍정·부정 선택지 순서를 바꾼 여덟 문항을 한 번에 처리합니다. 두 순서의 긍정 확률을 평균해 0~100 정수 점수로 환산합니다.
- `purchase_intent`는 돈을 지불하는 구매 또는 유료 구독 의향을 묻습니다. 무료 체험만 시작하는 경우와 구분합니다. 방법 버전은 `binary-choice-probability-order-average-v2`입니다.
- 기본 가중치는 순서대로 25%, 25%, 35%, 15%입니다. 선택한 주 지표에 따라 우세한 안을 집계하며 동점은 `tie`로 기록합니다. 요청한 표본이 부족하거나 일부 평가에 실패하면 추천을 보류합니다.
- `reason`은 가중 점수의 숫자 요약입니다. 단일 지표를 선택했다면 해당 지표의 점수도 함께 확인하세요. `confidence`는 주 지표의 절대 점수 차이를 100으로 나눈 값입니다.
- 두 순서의 평균 확률, 순서별 확률 차이의 절댓값, 리비전과 장치는 개별 평가 JSONL의 `engine`에 저장합니다. 입력이나 선택지가 토큰 한도에서 잘리면 평가에 실패합니다.

점수는 합성 페르소나에 대한 모델 추정입니다. 실제 클릭률·구매율과 일치하는지는 별도 검증이 필요합니다. [모델 간 비교](benchmarks/decision-models-summary-2026-11-17.md)에서 선택지 순서에 따른 변동도 확인할 수 있습니다.

## 호환성과 제한

LAYA는 텍스트 전용이며 페르소나별 태스크 큐가 필요합니다. 이미지나 `use_llm_task_queue=false`를 보내면 API가 HTTP 400으로 거부합니다. 이미지는 `evaluator="openai"`와 비전 모델을 사용하세요. 완료 리포트의 수동 종합 분석에는 별도 생성형 모델을 사용합니다.

[LAYA 원본 코드](https://github.com/NandhaKishorM/laya) · [체크포인트](https://huggingface.co/convaiinnovations/laya-multilingual) · [ANMOK 어댑터](../nemotron_ab/laya_eval.py)
