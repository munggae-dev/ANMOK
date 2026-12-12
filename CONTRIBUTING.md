# Contributing to ANMOK

기여해 주셔서 감사합니다. 본 문서는 개발 환경 구성, 코드 스타일, 커밋·PR 절차를 정리합니다.

## 개발 환경

### Python (백엔드/워커/CLI)

```bash
python -m venv venv
source venv/bin/activate
python -m pip install -e ".[dev]"        # 코어 + ruff/black/pytest
# GPU 사용 시
pip install -e ".[dev,gpu]"
```

### Node.js (프론트엔드)

```bash
cd frontend
npm ci
```

### 데이터·벡터DB

평가·검색 경로는 Chroma 벡터 DB가 필요합니다. [페르소나 DB 안내](docs/vectordb-metadata.md) 를 참고해 다음 순서로 준비하세요.

```bash
python -m pip install datasets
python scripts/download_data.py             # Nemotron-Personas-Korea → target_personas_20_59.jsonl
python scripts/build_vectordb.py --device cuda   # persona_db/ 생성
```

## 코드 스타일

- Python: `ruff check nemotron_ab backend scripts` / `black nemotron_ab backend scripts tests`
- TypeScript: `cd frontend && npm run lint`
- 줄 길이 110. import 정렬은 `ruff check --select I` 기준.
- 주석은 의도·트레이드오프 설명에 사용하고, 코드가 이미 드러내는 사실을 중복 서술하지 않습니다.

## 커밋 규약

- [Conventional Commits](https://www.conventionalcommits.org/) 기반.
- 메시지 언어는 **한국어**.
- 예: `feat: 작업 큐 ETA 추정 로직 추가`, `fix: 벡터 검색 fanout 배수 누락 보정`.

## PR 절차

1. `master`에서 새 브랜치를 만들고 커밋 범위를 확인합니다.
2. [테스트 안내](tests/README.md)에 따라 단위 테스트를 실행합니다. 웹 변경 시 붙여넣기 테스트, 린트와 빌드도 확인합니다.
3. 데모 변경은 [정적 빌드](docs/demo-deploy.md)를 `/ANMOK/` 경로에서 열어 검증합니다. 일반 모드에서도 검증 입력과 기존 리포트 조회가 동작하는지 확인합니다.
4. PR에 변경 범위, 실행한 검증, 생략한 검증을 구분해 적습니다. 모의 응답과 실제 모델 측정 결과를 구분하세요.

[CI 워크플로](.github/workflows/ci.yml)는 PR에서 Python 린트, 단위 테스트와 웹 빌드를 수행합니다. [Pages 워크플로](.github/workflows/demo-pages.yml)는 `master`의 프런트엔드 또는 배포 워크플로 변경을 게시합니다. 문서만 수정하면 자동 배포되지 않습니다.

## 보안·민감 정보

- 데이터셋·실행 로그는 가능하면 `data/`, `outputs/`, `persona_db/` 아래에 두세요(모두 git ignore 대상).
- 이미지 자산은 `outputs/jobs/job_<id>/assets/` 또는 `outputs/staging/` 에 저장됩니다.
- 비밀(API 키 등)은 환경 변수와 `.env` (gitignore) 로 관리합니다.

## 라이선스

- **소스 코드 기여**는 [Apache-2.0](LICENSE) 에 따라 배포됩니다. PR을 내면 동일 조건으로 기여하는 것에 동의한 것으로 봅니다.
- **데이터·벡터DB**(`persona_db/`, HF 사전 빌드 DB 등)는 NVIDIA `Nemotron-Personas-Korea` 파생물로 **CC-BY-4.0** 입니다. 데이터 관련 PR·재배포 시 attribution 을 유지하세요.
- 서드파티 요약: [NOTICE](NOTICE)
