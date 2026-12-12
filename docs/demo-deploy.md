# UI 데모 배포

FastAPI·워커·Chroma·Ollama 없이 ANMOK **UI만** 배포하는 방법입니다.

## 배포 방식 비교

| 방식 | 명령 | 호스팅 예시 | Node 서버 |
|------|------|-------------|-----------|
| **정적 (권장 시연)** | `npm run build:demo:static` | GitHub Pages, S3, Cloudflare Pages | 불필요 |
| Docker 데모 | `docker compose -f docker-compose.demo.yml up` | VM, Railway | 필요 |
| 로컬 개발 | `npm run dev:demo` | — | 필요 |

## 정적 호스팅 (GitHub Pages 등)

목업 API가 **브라우저 안에서** 동작합니다 (`NEXT_PUBLIC_DEMO_STATIC=1`). 빌드 결과는 `frontend/out/` HTML·JS·CSS 뿐입니다.

### 빌드

```bash
cd frontend
npm ci

# 사용자/조직 페이지 (username.github.io) — basePath 없음
npm run build:demo:static

# 프로젝트 페이지 (username.github.io/repo-name/) — basePath 필수
NEXT_PUBLIC_BASE_PATH=/ANMOK npm run build:demo:static
```

로컬 미리보기:

```bash
npx --yes serve out -l 3456
# → http://localhost:3456  (basePath 쓴 경우 경로 포함)
```

### GitHub Pages (Actions 예시)

`.github/workflows/demo-pages.yml` 을 저장소에 두거나, 수동으로 `out/` 을 `gh-pages` 브랜치에 푸시합니다.

핵심 단계:

1. `cd frontend && npm ci`
2. `NEXT_PUBLIC_BASE_PATH=/${{ github.event.repository.name }} npm run build:demo:static`
3. `actions/upload-pages-artifact` / `actions/deploy-pages` 로 `frontend/out` 배포

저장소 **Settings → Pages → Build: GitHub Actions** 를 선택합니다.

### 정적 데모 체험

- 첫 화면에서 종합 가중 점수와 유료 구매 의향을 번갈아 선택하면 같은 문구의 점수 차이를 비교할 수 있습니다. 예시 리포트는 구독 안내(#901), 회원 가입(#902), 장바구니 알림(#903) 세 종류입니다.
- 새 검증에서 직접 문구를 입력하거나 예시를 불러옵니다. 표본 수, 연령 범위, 배분 방식, 시드, 주 지표와 가중치를 바꿀 수 있습니다. 기존 작업을 선택하면 저장 당시 표본을 재사용합니다.
- 점수는 브라우저에서 입력값과 시드로 생성하는 예시입니다. 실제 모델을 호출하거나 운영 데이터베이스를 조회하지 않습니다. 화면의 점수와 재표집 구간은 기능 체험용입니다. 실제 마케팅 판단에 사용하지 마세요.
- 정적 모드에서는 텍스트만 지원합니다. API 키, 외부 모델 설정, 이미지 업로드를 받지 않습니다. 개별 점수, 조건별 통계, 종합 분석 예시와 CSV 내보내기를 제공합니다.
- 기본 예시 외에 탭당 최대 17건(#904~#920)을 보관합니다. 같은 탭에서 새로고침해도 작성한 내용과 보고서가 복원됩니다. 브라우저에서 세션 저장을 차단한 경우 새로고침하면 사라질 수 있습니다. 작업을 삭제하면 빈 번호를 재사용할 수 있습니다.
- 상단의 **데모 초기화**는 현재 탭의 작업과 초안을 지우고 기본 예시로 돌아갑니다. 새로 만든 보고서의 URL만으로는 다른 브라우저에 내용이 전달되지 않습니다.

## Docker (Node 단일 컨테이너)

```bash
docker compose -f docker-compose.demo.yml up --build
```

`NEXT_PUBLIC_DEMO_STATIC` 없이 `/nemotron-mock-api` Route Handler를 사용합니다. 서버 하나에서 목업 상태가 유지됩니다.

## 로컬 개발

```bash
cd frontend
npm run dev:demo          # Node + Route Handler
npm run dev               # + NEXT_PUBLIC_DEMO_STATIC=1 in .env.local → 인라인 목업
```

## 환경 변수

| 변수 | 용도 |
|------|------|
| `NEXT_PUBLIC_DEMO_MODE=1` | 데모 UI와 모의 평가 기능 활성화 |
| `NEXT_PUBLIC_DEMO_STATIC=1` | 정적 export + 인라인 목업 (`build:demo:static`에서 설정) |
| `NEXT_PUBLIC_BASE_PATH=/repo` | GitHub Pages 프로젝트 사이트 하위 경로 |

## 관련 파일

- `frontend/scripts/build-static-demo.mjs` — 정적 빌드 (Route Handler 임시 제거)
- `frontend/lib/mock/` — fixtures·store·handlers
- `frontend/app/jobs/[id]/layout.tsx` — 정적 export용 `generateStaticParams`
- `docker-compose.demo.yml` — Docker 데모
