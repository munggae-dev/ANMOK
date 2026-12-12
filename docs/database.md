# ANMOK 작업 DB와 중단 복구

API와 워커는 **같은 작업 DB와 같은 출력 경로**를 사용해야 합니다. 작업 DB는 SQLite 또는 PostgreSQL입니다. 페르소나 검색에는 별도의 [Chroma 벡터 DB](vectordb-metadata.md)를 사용합니다.

## 연결 설정

프로젝트 루트에서 실행합니다. 직접 실행할 때는 아래 환경변수를 API와 워커 양쪽의 셸에 설정합니다.

```bash
# SQLite를 사용하는 경우
unset DATABASE_URL
export APP_SQLITE_PATH="$PWD/nemotron_ab/app.sqlite3"
```

| 우선순위 | 설정 | 동작 |
| --- | --- | --- |
| 1 | `DATABASE_URL` | `sqlite:///relative/path.db`, `sqlite:////absolute/path.db` 또는 `postgresql+psycopg://…` |
| 2 | `APP_SQLITE_PATH` | SQLite 파일 경로. 상대 경로는 저장소 루트를 기준으로 해석 |
| 3 | 기본 경로 | `nemotron_ab/app.sqlite3` |

워커에 명시한 `--database-url` 또는 `--db-path`가 환경변수보다 우선합니다. 둘 다 주면 `--database-url`을 사용합니다. 보통 두 프로세스에 같은 환경변수를 설정하고 워커 인자는 생략합니다.

- API와 워커가 서로 다른 컨테이너나 호스트에 있으면 `outputs/`를 **동일한 절대 경로**로 공유하세요. DB에는 리포트 파일 경로를 저장합니다. SQLite라면 DB 파일도 공유합니다.
- Decisions는 API와 워커가 같은 `.nemotron-secrets/queue.key`를 읽어야 합니다. SQLite URL을 지정했다면 그 DB 파일의 상위 폴더에, 그 외에는 `APP_SQLITE_PATH` 또는 기본 파일 경로의 상위 폴더에 `.nemotron-secrets/`를 만듭니다. PostgreSQL 환경에서도 이 폴더를 공유해야 합니다. 키 파일을 저장소나 공개 이미지에 넣지 마세요.
- `GET /health`는 API 응답 여부만 확인합니다. `GET /meta/queue-stats`와 `GET /jobs/{id}`에서 실제 상태 전이도 확인하세요.

## PostgreSQL로 실행하기

`pip install -e '.[postgres]'`로 드라이버를 설치합니다. 개발용 Compose 설정은 [docker-compose.yml](../docker-compose.yml)에 있습니다.

```bash
docker compose --profile postgres up -d postgres
docker compose --profile postgres exec -T postgres pg_isready -U nemotron -d nemotron
```

DB 컨테이너를 시작한 뒤 실행 위치에 맞는 URL을 양쪽에 설정합니다. 아래 값은 저장소의 로컬 개발용 기본 계정입니다. 실제 배포 환경에서는 별도 계정을 사용하세요.

| API와 워커 실행 위치 | 개발용 `DATABASE_URL` |
| --- | --- |
| 호스트 | `postgresql+psycopg://nemotron:nemotron@127.0.0.1:5432/nemotron` |
| 동일 Compose 네트워크 | `postgresql+psycopg://nemotron:nemotron@postgres:5432/nemotron` |

`--profile postgres`만 선택해도 API와 워커의 DB가 자동 전환되지는 않습니다. URL을 바꾸면 지정한 DB를 사용하며 기존 작업을 자동으로 이전하지 않습니다. 이 저장소에는 SQLite와 PostgreSQL 사이의 데이터 이전 스크립트가 없습니다.

## 작업 등록부터 결과 조회까지

1. API가 `jobs`에 작업을 `preparing`으로 등록합니다. 페르소나별 평가를 사용하면 백그라운드에서 표본을 검색하거나 기존 작업의 표본을 복사합니다.
2. 선택한 페르소나와 캠페인 입력을 `job_tasks`에 저장하고 작업을 `pending`으로 전환합니다. `cohort_job_id`로 재사용할 때는 원본 작업이 완료됐고 태스크가 남아 있어야 합니다. 준비가 끝난 복제 작업에는 독립된 입력 사본이 있습니다.
3. 워커의 `claim_task_batch()`가 일반 작업은 태스크 한 건씩, Decisions는 같은 작업에서 대기 중인 태스크를 한꺼번에 선점합니다. SQLite는 `BEGIN IMMEDIATE`, PostgreSQL은 `FOR UPDATE OF j, t SKIP LOCKED`를 사용합니다. 태스크가 없는 레거시 작업은 별도의 서브프로세스로 처리합니다.
4. `complete_task()`가 완료 상태와 `task_scores`의 점수를 한 트랜잭션에 기록합니다. 태스크가 모두 끝나면 확정된 점수와 완료 건수를 대조하고 결과를 내보냅니다.
5. 결과가 없거나 건수가 일치하지 않으면 작업을 실패 처리합니다. 유효한 결과가 있어도 평가 실패 또는 표본 부족이 있으면 `status="completed"`, `report_summary.partial=true`, `final_winner="inconclusive"`로 기록합니다.

| 테이블 | 보관 내용 |
| --- | --- |
| `jobs` | 제목, 상태, 입력 설정, 시간, 실패 메시지 |
| `job_tasks` | 페르소나별 입력 사본, 시도 횟수, 상태와 토큰 수 |
| `task_scores` | 태스크 ID별 확정 점수 한 건 |
| `decision_calls` | 태스크와 안(A/B)별 전송 상태 및 확인된 토큰 수 |
| `work_leases` | 처리 주체와 만료 시각. 준비 단계와 레거시 작업은 `task_id=0` |
| `job_credentials` | Decisions 키의 임시 암호문. 완료·실패 처리 시 삭제 |
| `job_results` | 요약 JSON과 리포트·개별 평가 파일의 경로 |
| `notifications` | 작업 알림과 읽음 여부 |

`outputs/jobs/job_<id>/result/`에 `job_<id>.report.json`, `job_<id>.report.md`, `job_<id>.partial.jsonl`이 생성됩니다. 백업에는 작업 DB와 출력 파일을 함께 포함하세요. 개별 입력 사본과 내보낸 결과에는 사용자 문구가 포함될 수 있습니다.

## 워커가 중단됐을 때

- 담당 프로세스는 120초의 처리 기한을 받고 작업 중 30초 간격으로 갱신합니다. 워커 루프가 시작 시와 이후 약 15초 간격으로 만료 여부를 확인합니다. 이전 스키마의 담당자 정보가 없는 미완료 행에는 한 차례 유예 시간을 부여합니다.
- 워커를 다시 시작하면 기한이 지난 준비 단계와 레거시 작업은 실패로 마감합니다. 만료된 평가 태스크도 실패로 마감하고 완료된 결과만 집계합니다. 정상 대기 중인 태스크는 계속 처리합니다.
- 전송 결과를 확인할 수 없는 Decisions 호출은 `unknown`으로 남깁니다. 자동 재전송하지 않습니다. 재실행 전 [요청별 사용량](llm-providers.md)을 확인하세요.
- `--once`도 복구 검사를 하고 **실제로 대기 중인 작업을 처리**합니다. 테스트할 때는 별도 DB를 사용하고 작업 ID가 겹치는 출력 폴더에 주의하세요.

## 스키마와 검증

[db.py](../nemotron_ab/db.py)의 `init_db()`가 누락된 테이블과 인덱스를 만들고, 이전 `job_tasks`에 없는 토큰 열을 추가합니다. 자동 증가 ID는 SQLite의 `AUTOINCREMENT`와 PostgreSQL의 `BIGSERIAL`을 사용합니다. [db_engine.py](../nemotron_ab/db_engine.py)의 `DBConnection`은 PostgreSQL 드라이버에서 매개변수와 `RETURNING id`를 처리합니다.

외부 DB 없이 큐 동작을 검사하려면 개발 의존성을 설치하고 다음을 실행합니다.

```bash
env -u DATABASE_URL python -m pytest -q tests/unit/test_db_engine.py \
  tests/unit/test_db_token_columns.py tests/unit/test_job_reliability.py
```

**[PostgreSQL 통합 테스트](../tests/integration/test_db_postgres.py)는 연결된 DB의 기존 테이블을 삭제합니다.** 아래 예시는 개발용 Compose에 비어 있는 별도 테스트 DB를 만들고 해당 명령에서만 URL을 지정합니다. 생성에 실패하면 테스트를 실행하지 않습니다.

```bash
python -m pip install -e '.[dev,postgres]'
test_db="anmok_test_$(date +%s)"
docker compose --profile postgres exec -T postgres createdb -U nemotron "$test_db" &&
  DATABASE_URL="postgresql+psycopg://nemotron:nemotron@127.0.0.1:5432/$test_db" \
  python -m pytest -q -m needs_postgres tests/integration/test_db_postgres.py
```
