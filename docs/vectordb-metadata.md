# 페르소나 벡터 DB(Chroma) 메타데이터

서버의 새 검증은 기본적으로 `persona_db/`의 `marketing_personas` 컬렉션에서 표본을 뽑습니다. [공개 정적 데모](demo-deploy.md)는 이 DB를 사용하지 않습니다.

## 데이터 출처

- Hugging Face의 [`nvidia/Nemotron-Personas-Korea`](https://huggingface.co/datasets/nvidia/Nemotron-Personas-Korea)를 사용합니다.
- [`scripts/download_data.py`](../scripts/download_data.py)로 만 19~59세를 추출해 `target_personas_20_59.jsonl`에 저장합니다.
- 적재에는 [`scripts/build_vectordb.py`](../scripts/build_vectordb.py)를 사용합니다.

## 컬렉션·식별자

| 항목 | 기본값 |
|------|--------|
| 저장 경로 | `persona_db/` (저장소 루트 기준, `.gitignore` 대상) |
| 컬렉션 이름 | `marketing_personas` |
| 문서 ID | 원본 레코드 `uuid` (없으면 `persona_{index}` 등 대체) |

## Chroma에 넣는 필드 요약

각 벡터(문서) 1건은 **임베딩용 텍스트**(`documents`)와 **필터용 메타데이터**(`metadatas`)를 가집니다.

### 메타데이터(`metadatas`) — 필드 정의

Chroma `where` 절에서 사용합니다. 타입은 Chroma 규약에 맞게 **문자열 또는 정수**로 통일되어 있습니다.

| 키 | 타입 | 설명 |
|----|------|------|
| `uuid` | string | Nemotron 레코드 식별자 |
| `age` | int | 만 나이 19~59세 |
| `age_bucket` | string | 분석 그룹 `20s`, `30s`, `40s`, `50s` (19세는 `20s`) |
| `sex` | string | `남자` / `여자` 등 데이터셋 값 |
| `occupation` | string | 직업 전체 문자열 (필터는 API에서 부분 일치 후처리) |
| `province` | string | 시·도 |
| `district` | string | 시·군·구 |
| `marital_status` | string | 혼인 상태 (Nemotron 라벨, 빈 문자열 가능) |
| `education_level` | string | 최종 학력 (Nemotron 라벨) |
| `family_type` | string | 가구 종류 (Nemotron 라벨) |
| `housing_type` | string | 주택 유형 (Nemotron 라벨) |
| `military_status` | string | 병역 상태 (Nemotron 라벨) |

`marital_status` 등 후반 메타 필드는 빌드 버전에 따라 달라집니다. 예전 빌드 산출물에는 키가 없을 수 있으며, 그 상태에서 Nemotron 세부 필터를 쓰면 결과가 비거나 필터가 기대와 다를 수 있습니다.

### 임베딩 텍스트(`documents`)

기본 임베딩 모델은 **`BAAI/bge-m3`** (MIT, 1024차원, 다국어/한국어 지원)이며, `EMBED_MODEL_NAME` 환경변수 또는 빌드 스크립트의 `--model-name` 인자로 다른 모델로 교체 가능합니다. **임베딩되는 한 줄 요약 문자열**은 대략 다음 요소를 ` | ` 로 이어 붙여 구성합니다.

- 나이, 성별, 혼인, 학력, 가구, 주택, 병역, 직업, 거주(시도+시군구)
- `persona`, `professional_persona`, `hobbies_and_interests`, `career_goals_and_ambitions`

## 새 표본을 뽑는 기준

1. [검색어 생성](../nemotron_ab/persona_retrieval.py) 단계에서 상황 설명(`context`)이 있으면 그 내용만 사용합니다. 비어 있으면 A와 B 문구를 정렬해 이어 붙입니다. 이때 이미지가 있으면 이미지 포함 문구를 덧붙입니다. 문구의 위치를 바꿔도 검색어는 같습니다.
2. [검색 모듈](../nemotron_ab/services/validator_runner.py)은 나이 조건과 겹치는 연령대마다 후보를 찾습니다. 기본 경로는 질의 임베딩을 한 번 계산하고 최대 네 연령대를 병렬로 조회합니다. `retrieval_k_per_bucket`은 연령대별 후보 수로 기본 80명, 허용 범위는 20~500명입니다.
3. 후보에 세부 조건을 적용하고 연령대 순서대로 시드(`seed`, 기본 42)를 사용해 섞습니다. `max_personas`는 최종 인원으로 기본 24명, 허용 범위는 8~200명입니다. 조건을 통과한 후보가 부족하면 요청보다 적은 인원이 선정될 수 있습니다.

### 필터

- `age_min`과 `age_max` 양끝을 포함합니다. 기본 범위는 20~50세입니다. 성별은 `sex=all`이면 전체입니다.
- 시·도 명칭은 [지역 조건 코드](../nemotron_ab/persona_where.py)에서 정규화합니다. `경기-성남시 분당구`처럼 시·도까지 포함한 지역 코드는 완전 일치로 검색합니다. 짧은 지역명과 직업 키워드(`occupation_contains`)는 후보를 받은 뒤 부분 일치로 거릅니다.
- `GET /meta/regions`와 `GET /meta/persona-filters`에서 지역과 혼인·학력·가구·주택·병역 선택지를 확인할 수 있습니다. `POST /meta/persona-population-estimate`에 필터 객체를 보내면 조건에 맞는 인원 수를 추정합니다. `capped=true`는 일부만 스캔했다는 뜻입니다. 조회된 모집단 수와 실제 평가 인원은 다를 수 있습니다.

### 연령대 배분

| `sampling_mode` | 동작 |
| --- | --- |
| `balanced` (기본) | 후보가 남은 그룹에서 한 명씩 돌아가며 선택합니다. 기본 조건에서 24명을 균등하게 뽑으면 마지막 그룹 6명은 모두 만 50세입니다. |
| `proportional` | 조건에 맞는 합성 DB의 연령대별 인원 비율로 배정합니다. 소수점 나머지가 큰 순으로 남은 자리를 채우고 후보가 부족한 그룹의 몫은 다른 그룹에 재배정합니다. |

비례 배분은 로컬 Chroma 메타데이터를 읽기 전용으로 집계합니다. 성공하면 `cohort.population_basis`에 `filtered_db`를 기록합니다. 호환되지 않는 DB 구조, 조회 시간 초과 등으로 인원 수를 확인할 수 없으면 각 구간에 포함된 나이의 개수를 가중치로 사용하고 `age_span`으로 표시합니다. 실제 인구 비율과는 차이가 있습니다.

`PERSONA_RETRIEVE_BACKEND=langchain_chroma`는 [LangChain 검색](../nemotron_ab/chroma_langchain.py)을 사용합니다. `PERSONA_RETRIEVE_LEGACY=1`은 단일 쿼리로 검색합니다. 비례 배분을 선택하면 이 설정과 관계없이 연령대별로 검색합니다.

## 동일한 표본 재사용

`POST /jobs`의 `cohort_job_id`에 페르소나별 태스크가 있는 완료 작업의 ID를 지정합니다. [표본 선택 모듈](../nemotron_ab/cohorts.py)은 원본의 필터, 시드, 배분 방식과 실제 선정 인원을 복원하고 저장된 페르소나를 순서대로 읽습니다. 이때 원본에서 평가에 실패한 사람도 포함합니다. 시드만 같을 때는 검색어와 DB 변경에 따라 다른 후보가 나올 수 있습니다.

보고서의 `cohort`에는 표본 수, 연령 분포, 출처 작업 ID와 순서를 포함한 표본의 SHA-256 지문이 들어갑니다. 원본 지문이 있으면 재사용 전에 대조합니다. 원본 작업을 삭제하면 이후 그 ID로 새 작업을 만들 수 없습니다.

## 재빌드 절차

### 옵션 A — 직접 빌드

```bash
# 원본 다운로드에 필요한 추가 패키지
./venv/bin/python -m pip install datasets
./venv/bin/python scripts/download_data.py

# 벡터 DB 생성 또는 갱신
./venv/bin/python scripts/build_vectordb.py --device cuda --encode-batch-size 128   # NVIDIA GPU
# ./venv/bin/python scripts/build_vectordb.py --device mps  # Apple Silicon (Metal)
# ./venv/bin/python scripts/build_vectordb.py --device auto # cuda > mps > cpu
# 기본 인코딩 배치는 1024입니다. 위 예시는 메모리 사용량을 줄이기 위해 128을 지정했습니다.

# 검증 및 매니페스트 생성
./venv/bin/python scripts/sanity_check_vectordb.py
./venv/bin/python scripts/build_manifest.py
```

기본 빌드는 같은 ID를 갱신하고 새 ID를 추가합니다. `--resume`은 기존 ID를 건너뛰므로 같은 입력의 중단된 빌드에 사용하세요. 임베딩 모델이나 스키마를 바꾸면 새 디렉터리를 `--db-path`로 지정해 다시 빌드한 뒤 검증하고 교체하세요. `build_manifest.py`의 모델·차원·정밀도 인자도 실제 빌드 설정과 맞춰야 합니다.

### 옵션 B — 미리 빌드된 DB 다운로드

[사전 빌드 DB](https://huggingface.co/datasets/renew-dev/nemotron-ab-persona-db-bge-m3)는 bge-m3로 생성했으며 크기는 약 11.2GB입니다.

```bash
./venv/bin/hf download renew-dev/nemotron-ab-persona-db-bge-m3 \
  --repo-type dataset --local-dir ./persona_db
```

처음으로 Chroma를 열기 전에 `persona_db/manifest.json`에 기록된 크기와 SHA-256을 다운로드한 파일과 대조하세요. 조회에도 빌드와 같은 임베딩 모델과 정규화 설정을 사용하세요. `scripts/sanity_check_vectordb.py`는 건수, 차원, 필터와 의미 검색을 점검합니다.

## 관련 파일

| 파일 | 역할 |
|------|------|
| `scripts/build_vectordb.py` | jsonl → Chroma upsert, 메타·임베딩 구성 |
| `nemotron_ab/persona_where.py` | `persona_filter` → Chroma `where` |
| `nemotron_ab/persona_filter_schema.py` | Nemotron 라벨 집합, 검색 배수 |
| `nemotron_ab/services/validator_runner.py` | 기본 Chroma 검색 |
| `nemotron_ab/chroma_langchain.py` | LangChain Chroma 검색 |
