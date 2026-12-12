# ANMOK 테스트

아래 명령은 저장소 루트와 활성화한 Python 3.11 가상환경을 기준으로 합니다. 운영 인스턴스가 사용하지 않는 별도 작업 복사본에서 실행하세요.

## 외부 모델 없이 확인하기

```bash
python -m pip install -e '.[dev]'
env -u DATABASE_URL -u LLM_API_KEY -u OPENAI_API_KEY \
  HF_HUB_OFFLINE=1 PERSONA_PREWARM=0 ANONYMIZED_TELEMETRY=False \
  python -m pytest -q tests/unit
```

[공통 픽스처](conftest.py)는 테스트용 SQLite와 모의 응답을 제공합니다. 기본 pytest 설정은 통합 테스트를 제외합니다. 단위 테스트로 확인하는 범위는 입력 검증, 큐 상태, 점수 처리, 토큰 집계, 보고서 생성 등입니다. 모델의 실제 정확도와 처리 속도는 별도로 검증합니다.

## 프런트엔드

Node.js 22.6 이상에서 실행합니다. 실제 서비스를 제공 중인 `.next` 경로에서 빌드하지 마세요.

```bash
cd frontend
npm ci
node --experimental-strip-types --test tests/variant-paste.test.mjs
npm run lint
npm run build
```

붙여넣기 검사는 두 줄, 두 문단, 스프레드시트 두 칸, A/B 순서 교환과 모호한 입력 거부를 확인합니다. 정적 내보내기 방법은 [데모 가이드](../docs/demo-deploy.md)를 따르세요.

### 브라우저에서 확인할 흐름

1. [구독 안내 예시](https://munggae-dev.github.io/ANMOK/jobs/901/)에서 종합 점수와 유료 구매 의향으로 전환합니다. 표본 수는 유지되고 우세한 안이 달라져야 합니다.
2. 같은 표본으로 재검증해 문구를 수정하고, 새 보고서에 입력 내용과 공통 표본 비교가 나오는지 확인합니다.
3. 새 검증에서 두 문구를 한 번에 붙여넣고 인원을 8명으로 바꿉니다. 완료 후 같은 탭을 새로고침해 보고서와 초안 복원을 확인합니다.
4. 모바일 폭과 다크 모드에서 표, 실행 버튼, 연령대별 필터를 확인합니다. CSV와 JSON이 각각 현재 기준과 저장된 보고서에 대응하는지 확인합니다.

## 통합 테스트

통합 테스트는 작업 DB 외에 저장소의 `persona_db/`, `outputs/`를 사용할 수 있습니다. 데이터와 산출물은 별도 복사본에 준비하세요. 실행 전 대상 모델과 경로를 확인합니다.

| 테스트 | 요구 사항 |
| --- | --- |
| [웹과 워커의 모의 평가](integration/test_e2e_mock.py) | 로컬 페르소나 DB와 검색용 임베딩 모델 |
| [Ollama 실평가](integration/test_e2e_llm.py) | 위 조건과 실행 중인 Ollama, 설치된 모델 |
| [PostgreSQL 저장 계층](integration/test_db_postgres.py) | `psycopg`와 폐기 가능한 전용 데이터베이스 |

```bash
env -u DATABASE_URL python -m pytest -m integration tests/integration/test_e2e_mock.py
env -u DATABASE_URL LLM_BASE_URL=http://localhost:11434/v1 \
  python -m pytest -m integration tests/integration/test_e2e_llm.py
```

**PostgreSQL 테스트는 실행 전후에 테이블을 `DROP TABLE ... CASCADE`로 삭제합니다.** 운영·개발·공용 DB를 사용하지 마세요. 아래 예시는 별도로 준비한 빈 테스트 DB 주소를 이 명령에만 전달합니다.

```bash
python -m pip install -e '.[dev,postgres]'
DATABASE_URL="${ANMOK_TEST_DATABASE_URL:?폐기 가능한 빈 테스트 DB 주소를 지정하세요}" \
  python -m pytest -m needs_postgres tests/integration/test_db_postgres.py
```

환경 조건이 맞지 않으면 해당 테스트는 건너뛸 수 있습니다. 실행 결과에서 통과와 건너뜀을 구분하세요.
