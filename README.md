# ANMOK

**AI 페르소나 A/B 테스트** · [공개 데모](https://munggae-dev.github.io/ANMOK/) · [예시 리포트](https://munggae-dev.github.io/ANMOK/jobs/901/) · [문구 직접 입력](https://munggae-dev.github.io/ANMOK/jobs/new/)

ANMOK(안목)은 광고, 가입 버튼, 앱 알림처럼 짧은 문구 두 개를 같은 조건에서 비교합니다. 어떤 안이 앞서는지, 평가 기준을 바꾸면 결론이 달라지는지, 연령대별 차이가 얼마나 큰지 확인할 수 있습니다.

## 1분 체험

1. [구독 안내 예시](https://munggae-dev.github.io/ANMOK/jobs/901/)에서 무료 체험과 즉시 할인 문구의 **종합 가중 점수**를 확인합니다.
2. **비교 기준**을 [유료 구매 의향](https://munggae-dev.github.io/ANMOK/jobs/901/?goal=purchase_intent)으로 바꿉니다. 같은 24명을 두고도 앞서는 문구가 달라집니다.
3. **같은 표본으로 재검증**을 눌러 문구 하나를 고칩니다. 새 검증 화면에서는 두 문구만 채워도 실행할 수 있습니다. **한 번에 붙여넣기**는 두 줄, 빈 줄로 나눈 두 문단, 스프레드시트 두 칸과 A/B 라벨을 지원합니다.

**공개 데모의 수치는 체험용입니다.** 브라우저가 입력값과 시드로 예시 점수를 생성합니다. AI 모델을 호출하지 않으며 실제 고객의 구매율이나 클릭률을 추정할 수 없습니다. 기본 예시 3건 외에 현재 탭에 17건까지 보관합니다. [데모 동작과 저장 범위](docs/demo-deploy.md)를 확인하세요.

## 실행 방식 선택

| 원하는 작업 | 실행 경로 | 준비물 |
| --- | --- | --- |
| UI와 통계 리포트 체험 | [공개 데모](https://munggae-dev.github.io/ANMOK/) | 웹 브라우저 |
| 샘플로 JSON과 Markdown 생성 | [파일 기반 CLI](scripts/ab_validator.py) | Python 3.11 이상과 프로젝트 의존성 |
| 합성 페르소나 검색과 평가 | [FastAPI](backend/main.py) + [워커](nemotron_ab/worker_main.py) + [웹](frontend/) | Python, Node.js, Chroma DB, 선택한 평가 모델 |

**서버 모드** · 이 브랜치의 기본 텍스트 평가기는 [LAYA multilingual](docs/laya-evaluator.md)입니다. [OpenAI Decisions와 OpenAI 호환 모델](docs/llm-providers.md)도 지원합니다. 실제 모델이 생성한 점수도 합성 표본에 대한 추정입니다. 구매나 클릭 행동을 검증하려면 별도 사용자 실험이 필요합니다.

## 문서 안내

| 문서 | 내용 |
| --- | --- |
| [데모 체험과 배포](docs/demo-deploy.md) | 예시 3개, 저장 범위, 초기화, 로컬 미리보기, GitHub Pages |
| [프로젝트 개요](docs/project-overview.md) | 웹·API·워커 실행 흐름과 주요 코드 |
| [페르소나 검색](docs/vectordb-metadata.md) | 데이터 출처, 메타데이터, 필터, 인덱스 구축과 검증 |
| [작업 DB](docs/database.md) | 연결 설정, 테이블, 작업 처리 |
| [평가 모델](docs/llm-providers.md) | 모델 설정과 사용량 |
| [실행 예시와 벤치마크](docs/cli-and-benchmarks.md) | 입력 형식, 임베딩 모델 비교, Ollama와 반복 실행 |
| [테스트](tests/README.md) · [기여](CONTRIBUTING.md) · [변경 이력](CHANGELOG.md) | 검증 방법과 개발 절차 |
| [LAYA 설정](docs/laya-evaluator.md) | 체크포인트 설치와 장치 확인 |
| [모델 비교](docs/benchmarks/decision-models-summary-2026-11-17.md) · [리포트 속도 측정](docs/benchmarks/decisions-pipeline-2026-12-12.md) | 동일 표본 비교, 측정 조건과 응답 재생의 한계 |

## 소스 준비

```bash
git clone https://github.com/munggae-dev/ANMOK.git
cd ANMOK
git switch feat/laya-default-evaluator
```

기존 복사본에서는 `git remote set-url origin https://github.com/munggae-dev/ANMOK.git`으로 주소만 변경할 수 있습니다. 호환성을 위해 Python 모듈 이름 `nemotron_ab`, 기본 DB 경로 `nemotron_ab/app.sqlite3`와 웹 프록시 `/_nemotron_api`를 유지합니다.

## 로컬에서 화면 체험하기

Node.js 22와 npm을 준비한 뒤 저장소 루트에서 실행합니다. [localhost:3000](http://localhost:3000/)에서 확인하세요.

```bash
cd frontend
npm ci
npm run dev:demo
```

이 방식은 Next.js 서버 메모리에 작업을 저장합니다. 방문자끼리 같은 작업을 볼 수 있으므로 공개 가능한 예시만 사용하세요. GitHub Pages처럼 브라우저 안에서만 처리하려면 [정적 데모 빌드](docs/demo-deploy.md)를 사용합니다.

## 샘플 파일로 보고서 만들기

Python 3.11 환경에서 다음 명령을 실행하면 저장소에 포함된 예시만 사용해 보고서 생성 경로를 확인할 수 있습니다. 전체 데이터 다운로드, GPU, 외부 모델 키가 필요하지 않습니다.

```bash
python3.11 -m venv venv
source venv/bin/activate
python -m pip install -e .
python scripts/ab_validator.py \
  --persona-source file \
  --persona-file examples/sample_personas_20_59.jsonl \
  --campaign-file examples/sample_campaign_one.json \
  --evaluator mock --max-personas 8 --seed 42 \
  --output-dir outputs/quickstart
```

결과는 `outputs/quickstart/`에 저장됩니다. `skinboost_01.report.md`는 읽기용 요약, `skinboost_01.report.json`은 집계, `skinboost_01.partial.jsonl`은 개별 평가입니다. 직접 만든 캠페인은 [예시 JSON](examples/sample_campaign_one.json)의 `id`, `context`, `text_a`, `text_b` 구조를 따릅니다. 여러 캠페인을 한 번에 처리하려면 [캠페인 배열](examples/sample_campaigns.json)을 참고하세요.

## API와 워커 실행하기

웹에서 합성 페르소나를 검색하려면 먼저 앞에서 설치한 Python 가상환경에서 아래 두 방법 중 하나로 루트의 `persona_db/`를 준비합니다. 웹의 모의 평가도 이 검색 단계를 거칩니다. 기존 DB를 보존하려면 비어 있는 별도 작업 폴더에서 준비하세요.

**미리 생성된 인덱스**에는 만 19~59세 합성 페르소나 669,558건이 들어 있습니다. [배포본](https://huggingface.co/datasets/renew-dev/nemotron-ab-persona-db-bge-m3)의 용량은 약 11.2GB입니다. 다운로드 후 처음 열기 전에 `manifest.json`의 파일 크기와 SHA-256을 확인하세요.

```bash
python -m pip install huggingface_hub
hf download renew-dev/nemotron-ab-persona-db-bge-m3 \
  --repo-type dataset --local-dir ./persona_db
```

**원본에서 직접 빌드**하려면 가상환경에서 아래 명령을 사용합니다. `--encode-batch-size 128`은 메모리 사용량을 줄이는 예시입니다. 검색 시 빌드에 사용한 임베딩 모델과 차원, 정규화 방식이 같아야 합니다.

```bash
python -m pip install datasets
python scripts/download_data.py
python scripts/build_vectordb.py --device auto --encode-batch-size 128
python scripts/sanity_check_vectordb.py
```

기본 임베딩은 `BAAI/bge-m3`입니다. 검색 모델을 바꾸면 인덱스도 같은 모델로 다시 만들어야 합니다. [데이터와 메타데이터 안내](docs/vectordb-metadata.md)에서 재개와 검증 절차를 확인하세요.

기본 LAYA를 실행하기 전에 [모델 파일과 장치 설정](docs/laya-evaluator.md)을 준비하세요. 컨테이너 사용 시 워커에도 모델 디렉터리를 연결해야 합니다.

프로젝트 루트에서 터미널 세 개를 엽니다. API와 워커는 같은 환경변수, DB, `persona_db/`, `outputs/`를 공유해야 합니다. Python 명령은 루트의 `.env`를 자동으로 읽지 않습니다. 필요한 값은 [환경 설정 예시](.env.example)를 참고해 두 프로세스에 전달하세요.

**터미널 1 · FastAPI**

```bash
source venv/bin/activate
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8010
```

**터미널 2 · 워커**

```bash
source venv/bin/activate
python -m nemotron_ab.worker_main --poll-interval-sec 2 --task-parallelism 2
```

**터미널 3 · Next.js**

```bash
cd frontend
npm ci
npm run dev
```

[웹](http://localhost:3000/)에서 새 검증을 만들고 [API 문서](http://127.0.0.1:8010/docs)에서 지원하는 필드를 확인합니다. 기본 웹 경로 `/_nemotron_api`가 요청을 API로 전달합니다. API 포트를 바꾸면 Next.js를 실행하거나 빌드할 때 `API_INTERNAL_URL`도 맞추세요. [상태 확인](http://127.0.0.1:8010/health)은 API 프로세스만 확인합니다. 워커와 모델은 실제 작업을 한 건 완료해 확인하세요.

### 로컬 API 확인

아래 요청은 구성한 페르소나 DB를 검색하고 모의 평가를 실행합니다. 응답에 포함된 작업 번호로 `GET /jobs/{id}`에서 진행 상황을 확인하고 완료 후 `GET /jobs/{id}/report`를 조회하세요.

```bash
curl -fsS --max-time 15 http://127.0.0.1:8010/jobs \
  -H 'Content-Type: application/json' \
  -d '{"text_a":"무료로 시작하기","text_b":"10초 만에 가입하기","context":"가입 버튼","evaluator":"mock","max_personas":8,"persona_filter":{}}'
```

### 이미지 비교

이미지 입력이 가능한 OpenAI 호환 모델을 선택하고 URL 또는 파일을 첨부하세요. 파일은 PNG, JPEG, WebP, GIF 형식으로 한 장당 최대 2MB입니다. API에서는 `POST /jobs/assets`에 `file`을 업로드한 뒤 반환된 참조를 `image_a` 또는 `image_b`에 지정합니다. 로컬 Ollama를 사용한다면 워커에서 접근 가능한 `/v1` 주소와 비전 모델을 설정하세요.

## 같은 표본에서 비교하기

**평가 대상**에서 기존 완료 작업을 고르면 원본의 필터와 저장된 페르소나를 재사용합니다. 새 표본은 기본적으로 연령대별 균등 배분입니다. **분포에 비례**는 필터에 맞는 합성 DB의 연령대별 인원으로 배분하며, 집계가 불가능하면 연령 구간 폭을 사용했다고 리포트에 표시합니다. 기본 만 20~50세 범위의 마지막 구간에는 만 50세만 포함됩니다.

| 설정 | 동작 |
| --- | --- |
| `primary_metric` | `weighted` 또는 `interest`, `click_intent`, `purchase_intent`, `trust` 중 하나를 선택합니다. |
| `metric_weights` | 네 지표의 기본 비중은 순서대로 25%, 25%, 35%, 15%입니다. 지정한 값의 합으로 정규화합니다. |
| `sampling_mode` | `balanced` 또는 `proportional`을 선택합니다. |
| `cohort_job_id` | 표본을 저장한 완료 작업 번호입니다. 직접 복제할 때 다시 검색하려면 `{"resample": true}`를 전달합니다. |

### 통계 리포트 읽기

- 평균이 높은 안과 더 많은 페르소나가 선호한 안은 다를 수 있습니다. 개별 점수가 같으면 무승부로 집계합니다. 전체 평균이 같으면 `tie`, 표본 부족이나 부분 실패로 추천이 보류되면 `inconclusive`입니다.
- 완료 상태에서도 `report_summary.partial`을 확인하세요. 유효한 평가가 한 건도 없으면 작업은 실패합니다. 텍스트가 같은 두 안은 등록 전에 수정하세요.
- A−B 점수 차이의 95% 구간은 평가된 쌍을 2,000회 재표집해 계산합니다. 구간에 0이 포함되면 표본 평균이 앞서는 안도 우세가 불확실합니다.
- **비교 기준**을 바꾸면 저장된 점수로 같은 표본을 다시 집계합니다. **같은 표본으로 재검증**은 새 작업을 등록합니다. 후자는 모델에 따라 비용이 발생합니다.
- **작업 메뉴**에서 현재 기준의 개별 점수를 CSV로, 원래 보고서를 JSON으로 저장합니다. **인쇄 · PDF**에는 현재 통계와 차트를 담습니다. 수동으로 실행하는 **AI 종합 분석**은 원래 검증 기준으로 생성합니다.

| API | 용도 |
| --- | --- |
| `GET /jobs/{id}/events` | 작업 상태와 진행 변화를 SSE로 수신 |
| `GET /jobs/{id}/report/statistics` | 다섯 기준의 평균, 무승부, 재표집 구간, 표본 번호별 점수 조회 |
| `POST /jobs/{id}/clone` | 새 작업으로 재검증 |
| `POST /jobs/{id}/report/synthesize` | 생성형 모델에 종합 분석 요청 |

[통계 조회 서비스](backend/services/report_statistics.py)는 DB에 확정된 점수를 먼저 사용하고, 이전 작업은 보관된 개별 결과 JSONL을 읽습니다. 점수나 인원이 맞지 않으면 `available=false`와 사유를 반환합니다. 화면에는 원래 보고서에 남아 있는 통계만 표시됩니다. 조회 시 모델 호출이나 원본 파일 수정은 발생하지 않습니다.

## 운영 시 참고할 점

- 기본 작업 DB는 SQLite입니다. API와 워커가 같은 절대 경로를 사용하도록 `APP_SQLITE_PATH`를 설정할 수 있습니다. PostgreSQL 관련 지원 범위는 [작업 DB 안내](docs/database.md)에서 확인하세요.
- [Docker Compose](docker-compose.yml)로 실행하려면 인덱스를 준비한 뒤 `docker compose up --build`를 실행하세요. API와 워커가 `persona_db/`와 `outputs/`를 공유하고 SQLite 파일은 `nemotron-data` 볼륨에 보관합니다.
- 웹에서 직접 지정하는 모델 주소는 서버에서 연결 가능한 신뢰할 수 있는 주소를 사용하세요. 외부 모델을 선택하면 해당 서비스로 문구와 평가용 데이터가 전달될 수 있습니다.
- DB, 모델, 원본 페르소나, 키, 로그와 리포트를 Git에 포함하지 마세요. 기존 보고서를 복구하려면 DB와 `outputs/`를 함께 보관하세요.

## 라이선스 / 외부 의존물

라이선스는 **역할별로 다릅니다.** 혼동하지 않도록 아래 표를 참고하세요.

| 구분 | 라이선스 | 설명 |
|------|----------|------|
| **본 저장소 소스 코드** | [**Apache-2.0**](LICENSE) | `nemotron_ab/`, `backend/`, `frontend/`, `scripts/` 등. [NOTICE](NOTICE) 에 요약·서드파티 안내. |
| **페르소나 데이터·벡터DB** | [**CC-BY-4.0**](https://creativecommons.org/licenses/by/4.0/) | [`nvidia/Nemotron-Personas-Korea`](https://huggingface.co/datasets/nvidia/Nemotron-Personas-Korea) 파생물. `target_personas_20_59.jsonl`, `persona_db/`, HF [`renew-dev/nemotron-ab-persona-db-bge-m3`](https://huggingface.co/datasets/renew-dev/nemotron-ab-persona-db-bge-m3). **출처 표기·변경 사실** 의무. |
| **기본 임베딩 모델** | **MIT** | [`BAAI/bge-m3`](https://huggingface.co/BAAI/bge-m3) — 가중치는 런타임에 HF에서 받으며 본 저장소에 포함되지 않음. |
| **LLM 평가기** | **모델별 상이** | 로컬 [Ollama](https://ollama.com/) 등 사용자가 지정한 모델 라이선스를 각자 확인. |

CC-BY-4.0 데이터를 사용·재배포할 때는 NVIDIA 데이터셋 링크와 “19~59세 필터 + bge-m3 임베딩 + Chroma 인덱스” 등 **가공 내역**을 함께 밝혀 주세요. HF 배포본은 `persona_db/manifest.json` 및 데이터셋 카드 README를 따릅니다.

### Third-party (요약)

전체 목록·권장 attribution 문구: **[NOTICE](NOTICE)**. 주요 런타임 의존성 버전은 `pyproject.toml`, `frontend/package.json` 을 참고하세요.

웹에 포함된 Pretendard의 사용 조건은 [글꼴 라이선스](frontend/public/licenses/Pretendard.txt)에서 확인하세요.
