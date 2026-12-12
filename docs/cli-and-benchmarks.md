# CLI 실행과 벤치마크

[빠른 시작](../README.md)에서 설치한 가상환경을 사용합니다. 파일 기반 모의 평가는 전체 페르소나 DB 없이 실행할 수 있습니다.

## 여러 문구 비교

```bash
python scripts/ab_validator.py \
  --persona-source file \
  --persona-file examples/sample_personas_20_59.jsonl \
  --campaign-file examples/sample_campaigns.json \
  --evaluator mock --seed 42 --max-personas 24 \
  --output-dir outputs/batch
```

[캠페인 파일](../examples/sample_campaigns.json)은 `id`, `context`, `text_a`, `text_b`가 있는 객체의 배열입니다. 서로 다른 ID를 사용하세요. 각 ID별로 개별 결과 JSONL과 JSON·Markdown 보고서가 만들어집니다. 반복 실행은 별도 출력 디렉터리로 구분하는 것이 좋습니다.

| 옵션 | 역할 |
| --- | --- |
| `--persona-source file` | `--persona-file`로 지정한 JSONL을 읽습니다. |
| `--persona-source vectordb` | Chroma에서 후보를 검색합니다. [페르소나 DB 안내](vectordb-metadata.md)를 확인하세요. |
| `--profile` | `small`은 기본 최대 40명, `standard`는 기본 최대 80명입니다. |
| `--max-personas` | CLI는 0이면 프로파일 값을 사용합니다. 웹의 기본 인원은 24명입니다. |
| `--evaluator` | CLI는 `mock` 또는 `ollama`를 사용합니다. 이미지 평가에는 웹의 비전 모델을 사용하세요. |
| `--seed` | 추출 순서 재현에 사용합니다. 후보 집합이 바뀌면 같은 시드도 다른 표본을 고릅니다. |

이 브랜치의 CLI는 `--primary-metric purchase_intent`와 `--metric-weights`도 지원합니다. 가중치 인자는 `'{"interest":25,"click_intent":25,"purchase_intent":35,"trust":15}'` 형식의 JSON입니다. [LAYA](laya-evaluator.md)와 Decisions를 쓰려면 API와 워커를 실행하세요.

## Ollama로 텍스트 평가

Ollama에 설치한 모델 이름을 지정하세요. CLI의 기본 주소는 `http://localhost:11434/api/generate`이며 웹 평가기의 OpenAI 호환 주소는 `http://localhost:11434/v1`입니다.

```bash
python scripts/ab_validator.py \
  --persona-source vectordb --db-path persona_db \
  --collection-name marketing_personas \
  --campaign-file examples/sample_campaigns.json \
  --evaluator ollama --ollama-model gemma4:e4b-it-q4_K_M \
  --retrieval-device auto --eval-concurrency 2 \
  --max-personas 24 --retrieval-k-per-bucket 80 \
  --output-dir outputs/ollama_run
```

## 반복 실행과 처리 시간

아래 두 보조 스크립트는 저장소의 `venv/bin/python`을 사용합니다. [파일럿](../scripts/run_pilot.py)은 회차마다 시드를 바꿉니다. [Ollama 벤치마크](../scripts/benchmark_ollama.py)는 첫 캠페인과 CUDA 검색 설정으로 동시성을 달리합니다. 같은 표본에서 모델을 직접 비교할 때는 회차별 ID와 실행 조건도 확인하세요.

```bash
python scripts/run_pilot.py \
  --persona-file examples/sample_personas_20_59.jsonl \
  --campaign-file examples/sample_campaigns.json --profile small --runs 3

python scripts/benchmark_ollama.py \
  --campaign-file examples/sample_campaigns.json --concurrency-values 1,2,4,6 \
  --max-personas 16 --retrieval-k-per-bucket 80
```

## 임베딩 모델 선택

2026년 5월의 검색 벤치마크 기록입니다. 하드웨어·샘플 수·질문에 따라 달라집니다. 검색 지표는 A/B 문구를 선택하는 모델의 정확도와 별개입니다.

**이미 `BAAI/bge-m3` 로 `persona_db` 를 빌드했거나 Hub DB 를 받았다면 그대로 쓰는 것을 권장합니다.** 후보 대안으로 [kekeappa/kor-static-embedding-512](https://huggingface.co/kekeappa/kor-static-embedding-512)(512d, static·~68MB)를 같은 페르소나 임베딩 텍스트 스키마로 비교했으나, **페르소나 검색 품질은 bge-m3가 같거나 우세**하고 kor-static은 **인코딩·빌드 속도**에서만 크게 유리했습니다. 차원이 달라(1024 vs 512) **모델만 바꿔 기존 DB에 쿼리할 수 없으며**, 전환 시 전체 재빌드·`manifest.json` 갱신이 필요합니다.

동일 `target_personas_20_59.jsonl` 샘플·Chroma 메모리 인덱스 (`scripts/benchmark_embedding_models.py`). 상세 JSON은 `outputs/benchmark_embeddings/` 에 저장.

**CUDA (NVIDIA GPU)**

| 지표 | BAAI/bge-m3 | kor-static-512 | 비고 |
|------|-------------|----------------|------|
| 차원 | 1024 | 512 | |
| metadata hit@5 (연령·성별 쿼리 4종) | 0.80 (10k) / 0.75 (20k) | 0.70 (10k) / 0.80 (20k) | top-5 정합 |
| metadata hit@10 | **0.90** / **0.83** | 0.65 / 0.68 | top-10 정합 |
| self-retrieval@10 | **1.00** | 0.99~1.00 | 동일 문서 재검색 |
| 쿼리 인코딩 | ~17–20 ms | **~0.7–1.2 ms** | |
| 인덱싱 (rows/s) | ~190 | **~11k–13k** | bge-m3 전체 빌드 ~90–120분 |

**CPU (저사양 서버·Mac CPU 가정, 샘플 1k·`encode-batch-size=32`)**

| 지표 | BAAI/bge-m3 | kor-static-512 | 비고 |
|------|-------------|----------------|------|
| metadata hit@5 | **0.90** | 0.35 | 소표본·품질 격차 더 큼 |
| metadata hit@10 | **0.83** | 0.33 | |
| 쿼리 인코딩 | ~87 ms | **~0.6 ms** | job당 검색 1회 기준 체감 차 큼 |
| 인덱싱 (rows/s) | **~2** | **~8k** | CPU에서 bge-m3 전량 빌드는 비현실적 |

인덱스와 검색 모델의 임베딩 차원은 같아야 합니다. 다른 모델을 사용하려면 별도 경로에 해당 모델로 인덱스를 다시 만들고 검색용 `EMBED_MODEL_NAME`을 맞추세요.

```bash
# GPU (기본)
./venv/bin/python scripts/benchmark_embedding_models.py \
  --sample-size 10000 \
  --device cuda

# CPU / 저사양·Mac CPU 가정 (샘플·배치 축소)
./venv/bin/python scripts/benchmark_embedding_models.py \
  --sample-size 1000 --device cpu --encode-batch-size 32 \
  --output outputs/benchmark_embeddings/summary_cpu_1k.json

# Apple Silicon
./venv/bin/python scripts/benchmark_embedding_models.py \
  --sample-size 2000 --device mps --encode-batch-size 64
```
