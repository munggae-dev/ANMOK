# ANMOK 데모 사용과 배포

[공개 데모 열기](https://munggae-dev.github.io/ANMOK/) · [새 검증](https://munggae-dev.github.io/ANMOK/jobs/new/) · [리포트 목록](https://munggae-dev.github.io/ANMOK/reports/)

**공개 데모는 브라우저에서 텍스트 A/B 평가 흐름을 체험하는 용도입니다.** 이미지 업로드와 API 키 입력은 제공하지 않습니다. FastAPI, 워커, 페르소나 DB, 외부 AI 모델 없이 동작합니다.

## 먼저 체험하기

| 예시 리포트 | 표본 | 살펴볼 내용 |
| --- | ---: | --- |
| [#901 구독 안내](https://munggae-dev.github.io/ANMOK/jobs/901/) | 24명 | 무료 체험과 즉시 할인 중 어느 안이 앞서는지 종합 점수와 유료 구매 의향으로 비교 |
| [#902 회원 가입 버튼](https://munggae-dev.github.io/ANMOK/jobs/902/) | 16명 | 클릭 의향과 연령대별 점수 확인 |
| [#903 장바구니 알림](https://munggae-dev.github.io/ANMOK/jobs/903/) | 32명 | 연령 구간 폭에 비례해 배분한 표본에서 유료 구매 의향 확인 |

1. [#901을 유료 구매 의향으로 열고](https://munggae-dev.github.io/ANMOK/jobs/901/?goal=purchase_intent) **비교 기준**을 종합 가중 점수로 바꿔 보세요. 같은 표본에서 기준에 따라 앞서는 안이 달라집니다.
2. **같은 표본으로 재검증**을 눌러 문구 하나를 수정하거나, **새 검증**에서 **한 번에 붙여넣기**를 눌러 두 문구를 한 줄씩 입력하세요.
3. **평가 대상**에서 기존 표본을 고르거나 새로 추출하세요. 새 표본은 8~200명, 만 19~59세 범위에서 연령대별 균등 배분 또는 연령 구간 폭에 비례한 배분을 지원합니다.
4. 주 지표나 종합 점수의 가중치를 선택하고 **검증 실행**을 누르세요. 약 1초 뒤 열리는 리포트에서 연령대를 누르면 개인별 점수를 볼 수 있습니다. 작업 메뉴에서 현재 기준의 개별 점수 CSV나 원본 JSON을 저장할 수 있습니다.

### 점수의 의미

[데모 계산 코드](../frontend/lib/mock/statistics.ts)는 문구, 상황, 시드와 가상 표본 정보를 바탕으로 재현 가능한 난수를 생성합니다. ‘무료’나 ‘체험’이 들어가면 관심도·클릭 의향·신뢰도에, ‘할인’이나 ‘쿠폰’이 들어가면 구매 의향에 예시 가점을 줍니다. 95% 구간은 이 모의 점수의 A−B 차이를 2,000회 재표집해 얻습니다. [종합 분석 예시](../frontend/lib/mock/fixtures.ts)도 집계값을 문장으로 조합합니다. 이 수치와 해석으로 실제 고객의 선호나 전환율을 추정할 수 없습니다.

## 실행 방식과 저장 범위

| 방식 | 처리 위치 | 작업과 리포트 보관 |
| --- | --- | --- |
| GitHub Pages 또는 정적 내보내기 | 현재 브라우저 탭 | `sessionStorage`에 저장해 같은 탭에서 새로고침해도 복원 |
| `npm run dev:demo` 또는 Docker 데모 | Next.js의 `/nemotron-mock-api` | 서버 프로세스 메모리에 저장하며 같은 인스턴스의 방문자끼리 공유될 수 있음 |

- 정적 데모에서 직접 만든 작업은 해당 탭에서만 열립니다. URL을 전달해도 다른 브라우저에서 같은 결과를 볼 수 없습니다. 탭을 닫거나 상단의 **데모 초기화**를 누르면 체험 기록과 초안이 지워집니다. 브라우저가 저장을 차단하면 새로고침할 때도 사라질 수 있습니다.
- 기본 예시 3개는 삭제할 수 없습니다. [작업 번호 범위](../frontend/lib/mock/static-params.ts)는 #901~#920이며, 추가 작업 17개를 모두 채우면 직접 만든 작업을 삭제해 번호를 재사용할 수 있습니다.
- 서버 방식에서도 입력 초안은 탭에 보관합니다. 제출한 내용은 서버로 전송되므로 여러 사람이 함께 쓰는 데모에는 공개 가능한 예시 문구만 입력하세요.

## 로컬 실행

프런트엔드 개발에는 Node.js 22와 npm을 사용할 수 있습니다. 아래 두 방법 중 하나를 선택하세요. 기본 주소는 [localhost:3000](http://localhost:3000/)입니다.

```bash
# 저장소 루트에서 Next.js 개발 서버 실행
cd frontend
npm ci
npm run dev:demo
```

```bash
# 저장소 루트에서 Docker 데모 실행
docker compose -f docker-compose.demo.yml up --build
```

개발 서버와 Docker는 `NEXT_PUBLIC_DEMO_MODE=1`로 실행합니다. 정적 빌드 스크립트는 여기에 `NEXT_PUBLIC_DEMO_STATIC=1`을 추가해 모의 요청을 브라우저 안에서 처리합니다.

## 정적 빌드와 미리보기

[빌드 스크립트](../frontend/scripts/build-static-demo.mjs)는 기존 `frontend/.next`를 지우고 빌드하는 동안 모의 API 라우트 디렉터리를 임시로 옮깁니다. 실행 중인 웹 서비스가 같은 폴더를 사용한다면 별도 작업 복사본에서 빌드하세요.

루트 경로에서 열려면 아래 명령을 저장소 루트에서 실행한 뒤 [localhost:3456](http://localhost:3456/)에 접속하세요.

```bash
cd frontend
npm ci
NEXT_PUBLIC_BASE_PATH= npm run build:demo:static
python3 -m http.server 3456 --bind 127.0.0.1 --directory out
```

GitHub Pages와 같은 경로를 확인하려면 아래 명령을 저장소 루트에서 실행한 뒤 [localhost:3456/ANMOK/](http://localhost:3456/ANMOK/)에 접속하세요. 경로의 대소문자가 일치해야 CSS와 스크립트가 로드됩니다.

```bash
cd frontend
npm ci
NEXT_PUBLIC_BASE_PATH=/ANMOK npm run build:demo:static
preview_dir=$(mktemp -d)
ln -s "$PWD/out" "$preview_dir/ANMOK"
python3 -m http.server 3456 --bind 127.0.0.1 --directory "$preview_dir"
```

완성된 `frontend/out/`에는 HTML, JavaScript, CSS, 글꼴, 아이콘과 `.nojekyll`이 포함됩니다. 정적 호스팅에는 Node.js 서버가 필요하지 않습니다.

## GitHub Pages 배포

[배포 워크플로](../.github/workflows/demo-pages.yml)는 `main` 또는 `master`로 푸시한 변경에 `frontend/**`나 `.github/workflows/demo-pages.yml`이 포함될 때 실행됩니다. **문서만 변경한 푸시는 자동 배포를 시작하지 않습니다.**

저장소의 **Settings → Pages**에서 배포 소스를 **GitHub Actions**로 설정하세요. 워크플로는 저장소 이름을 사용해 `NEXT_PUBLIC_BASE_PATH`를 정하고 `frontend/out/`을 게시합니다. 현재 ANMOK의 배포 브랜치는 `master`입니다. 수동 배포는 [Actions의 Deploy UI demo (static)](https://github.com/munggae-dev/ANMOK/actions/workflows/demo-pages.yml)에서 **Run workflow**와 `master`를 선택하세요.

배포 후 공개 데모 첫 화면과 #901 직접 링크를 각각 열어 지표 전환, 새 검증 등록, 같은 탭에서 새로고침 후 복원, 데모 초기화를 확인하세요.
