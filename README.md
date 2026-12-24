# 서브컬쳐 게임 타임라인

여러 서브컬쳐 가챠 게임의 배너·이벤트·버전 일정을 한 화면에서 비교하는 정적 타임라인 사이트.

## 실행 방법

```bash
# Python 3
python3 -m http.server 8765

# Node.js
npx serve .
```

브라우저에서 `http://localhost:8765` 접속.

## 파일 구조

```
.
├── index.html              # 메인 페이지
├── css/style.css           # 다크 테마 + 간트 레이아웃
├── js/
│   ├── timeline.js         # 타임라인 렌더링 엔진
│   └── i18n.js             # 언어 지원 (한국어/영어)
├── data/
│   ├── games.json          # 📝 게임·배너 일정 데이터 (여기만 편집)
│   ├── codes.json          # 리딤 코드 (자동)
│   ├── codes.xml           # 새 리딤 코드 Atom 피드 (자동)
│   ├── drops.json          # 드롭스 캠페인 (자동)
│   └── i18n/               # 번역 JSON 파일
├── scripts/
│   ├── update_data.py      # 배너/이벤트 자동 갱신 스크립트
│   ├── update_codes.py     # 리딤 코드 수집 → codes.json
│   ├── update_drops.py     # 드롭스 캠페인 수집 → drops.json
│   ├── notify_codes.py     # 새 코드 알림(Discord·Telegram·ntfy) + codes.xml 피드
│   ├── import_schedule.py  # 일정 이미지 → games.json 수동 반영 임포터
│   ├── clean_games.py      # games.json 유령 중복 일괄 정리 (필요할 때만 수동)
│   ├── make_icons.py       # 파비콘·앱 아이콘 생성
│   ├── requirements.in     # 직접 쓰는 Python 의존성 (여기를 고친다)
│   ├── requirements.txt    # 위에서 만든 잠금 파일 (requirements-dev.* 는 테스트용)
│   └── parsers/
│       ├── base.py         # 공통 HTTP·날짜·위키 API 유틸리티
│       ├── hoyoverse.py    # 원신·스타레일·젠레스 (api.ennead.cc, 한국어)
│       ├── bluearchive.py  # 블루 아카이브 (위키 Cargo API)
│       ├── endfield.py     # 엔드필드 (위키 Cargo API, 아시아 서버)
│       ├── limbus.py       # 림버스 컴퍼니 (위키 parse API)
│       ├── nte.py          # 이환 (ntebuild.com schema.org Event)
│       ├── umamusume.py    # 우마무스메 (uma.moe 리소스 API)
│       ├── wuwa.py         # 명조 (wuwatracker RSC 페이로드)
│       ├── nikke.py        # 니케 (nikke.gg 패치노트)
│       ├── genshin.py      # 원신 paimon.moe 폴백 (vm 샌드박스 평가)
│       ├── game8.py        # Game8 범용 파서 (CI에서는 차단됨)
│       └── codes/          # 리딤 코드 수집기
│           ├── arca.py            # 아카라이브 채널의 '리딤코드 모음' 글 (arca.live)
│           ├── hoyo.py            # 원신·스타레일·젠레스·쁘띠플래닛 (hoyo-codes.seria.moe)
│           └── pockettactics.py   # 나머지 게임 범용 (pockettactics.com)
├── tests/                  # pytest (네트워크·알림 없이 픽스처로만)
├── .github/
│   ├── dependabot.yml      # 의존성·액션 월간 갱신 PR
│   └── workflows/
│       ├── update-data.yml # 매일 자동 데이터·코드 갱신 (cron)
│       ├── test.yml        # push·PR 테스트
│       └── deploy.yml      # GitHub Pages 배포 (index.html·assets·css·data·js 만)
└── README.md
```

새 게임을 자동 수집에 넣을 때 고치는 곳:

- 일정 — `scripts/parsers/`에 파서를 두고 `scripts/update_data.py`의 `run()`에 분기를 추가
- 리딤 코드 — `scripts/update_codes.py`의 `COLLECTORS`와 `scripts/parsers/codes/`의 소스별 표(`POSTS`·`URLS`·`SLUG`)
- 드롭스 — 게임 이름으로 찾으므로 보통 고칠 것이 없다 (`dropsNames`로 덮어쓰기)

### 테스트와 의존성

```bash
pip install -r scripts/requirements-dev.txt
python -m pytest tests

# 의존성을 바꿀 때 (Python 3.12, scripts/ 안에서)
pip-compile --generate-hashes --strip-extras --output-file=requirements.txt requirements.in
pip-compile --generate-hashes --strip-extras --output-file=requirements-dev.txt requirements-dev.in
```

## 기능

- **게임 순서 드래그 & localStorage 저장** — 게임 라벨 좌측 `⋯` 핸들로 순서 변경, 새로고침해도 유지됨
- **게임 상세 패널** — 게임 이름 클릭 시 우측 패널에서 전체 배너/이벤트 목록 확인 (ESC/배경 클릭으로 닫힘)
- **타입별 행 구분** — 각 행에 `버전` / `배너` / `이벤트` 레이블 표시
- **리딤 코드 목록** — 타임라인 상단 `🎁 리딤 코드` 버튼으로 게임별 코드 확인, 클릭 시 클립보드 복사
- **언어 전환** — 한국어/영어 지원 (헤더 우측 버튼)
- **표시 범위 조절** — 과거/미래 일수 선택 가능
- **게임 필터** — 각 게임 on/off 토글

## 리딤 코드

타임라인 상단 `🎁 리딤 코드` 버튼으로 게임별 코드 목록을 연다. 코드를 클릭하면 클립보드로 복사되고,
공식 웹 교환 페이지가 있는 게임은 링크가 함께 뜬다. 게임 상세 패널 맨 위에도 같은 목록이 붙는다.

데이터는 `data/codes.json`이며 `scripts/update_codes.py`가 갱신한다.

| 소스 | 대상 | 비고 |
|------|------|------|
| arca.live 채널 공지 | 원신 · 스타레일 · 젠레스 · 명조 · 니케 · 이환 · 애니모 · 몬길 · 트릭컬 · 쁘띠플래닛 · 실버 팰리스 | 유저가 관리하는 '리딤코드 모음' 글. 보상이 한국어이고 기한(`expires`)이 적혀 있다. Cloudflare 때문에 `curl_cffi`로 브라우저 TLS 지문을 흉내 낸다 |
| hoyo-codes.seria.moe | 원신 · 스타레일 · 젠레스 · 쁘띠플래닛 | 보상 항목까지 구조화된 JSON |
| pockettactics.com | 위 3종 + 명조 · 니케 · 블루 아카이브 · 엔드필드 · 이환 · 애니모 · 몬길 · 우마무스메 | 본문 첫 목록의 `코드 - 보상` 줄을 읽는다 |

- 림버스 컴퍼니는 코드 페이지가 없어 수집 대상에서 빠져 있다.
- 아카라이브 글 번호는 `scripts/parsers/codes/arca.py` 의 `POSTS` 에 있다. 글이 바뀌면 여기만 고친다.
- 우마무스메는 페이지는 있으나 글로벌 서버에 배포된 코드가 아직 없다.
- **소스에서 사라진 자동 코드는 만료로 보고 지운다.** 단, 그 소스가 이번 실행에서 응답하지
  않았다면 판단을 미루고 그대로 둔다. 소스 한 곳이 잠깐 죽었다고 코드가 통째로 날아가면 안 된다.
- **있던 코드가 갑자기 0건이 되거나 5건 이상 중 절반 넘게 사라지면** 파서가 깨진 것으로 보고 지우지 않고
  경고만 남긴다. 7일 동안 계속 같은 결과면 그때 만료로 받아들인다. 진행 상황은 `codes.json`의 `held`에 적힌다.
- **기한(`expires`)이 있는 코드는 그 날짜까지 남고, 지나면 출처와 상관없이 지운다.**
- 기한이 없는 코드는 손으로 넣은 것이라도 `source` 가 응답했는데 목록에서 빠지면 지운다.
  `source` 없이 손으로 넣은 코드만 소스와 무관하게 유지된다.
- 처음 수집한 날짜(`added`)가 7일 이내면 화면에 `NEW` 배지가 붙는다.

```bash
python3 scripts/update_codes.py      # 코드만 갱신
```

## 드롭스

Twitch·Kick·치지직에서 진행하는 드롭스 캠페인을 게임마다 `드롭스` 행에 보라색 띠 바로 그린다.
바를 누르면 보상 목록과 시청 조건(`15분 시청` 등)이 모달에 뜬다. 상세 패널·목록·마감순·ICS에도 같이 들어간다.

데이터는 `data/drops.json`이고 `scripts/update_drops.py`가 갱신한다.
[ttvdrops.lovinator.space](https://ttvdrops.lovinator.space)의 공개 MCP 서버(`/mcp`, 인증 없음)에
JSON-RPC로 `search_drops`·`get_drop`을 직접 호출한다.

- 게임 매칭은 `nameEn`·`nameKo`·`name`을 검색어로 쓰고 서버가 부분 일치로 찾는다.
  치지직은 `명조:워더링 웨이브`처럼 띄어쓰기가 달라 짧은 이름까지 넣는다.
  엉뚱한 게임이 걸리면 그 게임에 `"dropsNames": ["..."]`를 두어 검색어를 덮어쓴다.
- 끝난 캠페인은 30일까지 남긴다. 이미 받아 둔 보상은 다시 묻지 않는다.
- `games.json`에는 쓰지 않는다. 화면이 불러올 때 각 게임 `entries`에 `type: "drop"`으로 붙인다.
- 커버 이미지는 치지직 배너(외부 https)만 쓴다. Twitch 캠페인 이미지는 ttvdrops 서버의
  160px 기본 아이콘인 경우가 많아 뺐다.
- 소스가 응답하지 않거나, 응답 형식이 바뀌었거나, 보여 줄 캠페인이 남았는데 0건을 주면 기존 `drops.json`을 그대로 두고 워크플로우에 경고만 남긴다.

```bash
python3 scripts/update_drops.py      # 드롭스만 갱신
```

## 자동 데이터 갱신

GitHub Actions가 매일 UTC 00:00 (KST 09:00)에 실행되어 배너·이벤트 일정과 리딤 코드를 갱신합니다.
어느 파서든 결과가 0건이면 워크플로우가 실패로 끝나고, 배너·이벤트 중 한쪽만 비면 경고가 남습니다.
진행 중이거나 예정된 일정이 하나도 없는 게임도 파서 유무와 상관없이 경고로 알립니다.

소스가 응답했는데 이번 결과에 없는 자동 항목은 이렇게 다룹니다(`merge_entries`).

- 미확정(예측) 일정은 버립니다. 날짜가 바뀔 때마다 옛 날짜가 유령으로 남기 때문입니다.
- 확정 일정은 아직 끝나지 않았을 때만 버리고, 끝난 것은 90일 동안 남깁니다.
- 일부만 읽는 소스(nikke.gg, game8.co)와 이번에 비어 온 유형은 판단하지 않고 그대로 둡니다.
- fallback 소스(paimon.moe, game8.co)가 1차 소스와 같은 일정을 넣으면 1차 소스 쪽만 남깁니다.

### 소스 현황

| 게임 | 소스 | 언어 | 자동 갱신 |
|------|------|------|-----------|
| 원신 · 스타레일 · 젠레스 | api.ennead.cc | 한국어 | ✅ |
| 블루 아카이브 | bluearchive.wiki (Cargo API) | 영어 | ✅ |
| 엔드필드 | endfield.wiki.gg (Cargo API, 아시아 서버) | 영어 | ✅ |
| 림버스 컴퍼니 | limbuscompany.wiki.gg (parse API) | 영어 | ✅ |
| 이환 | ntebuild.com (schema.org Event) | 영어 → 한국어 제목 | ✅ |
| 우마무스메 | uma.moe (리소스 API) | 영어 | ✅ |
| 아주르 프로밀리아 | azurpromilia.nexon.com (이벤트 게시판 API) | 한국어 | ✅ |
| 명조 | wuwatracker.com (타임라인 JSON) | 영어 → 한국어 제목 | ⚠️ 프록시 필요 |
| 니케 | nikke.gg | 영어 | ⚠️ 프록시 필요 |
| 몬길 | game8.co | 영어 | ❌ 수동 |

### 한국어 제목 (`scripts/titles_ko.json`)

명조·이환은 소스가 영어라, 공식 한국어 캘린더 이미지에서 읽은 제목을 이 표에 `영어 제목: 한국어 제목`
(배너는 `[제목, 부제]`)으로 적어 둡니다. 갱신할 때 제목을 바꾸고 원래 제목은 `titleEn`에 남겨 영어 화면에 씁니다.
표에 없는 제목은 영어 그대로 나옵니다. 새 버전 캘린더가 나오면 여기에 추가합니다.

### 데이터센터 IP 차단과 프록시 우회

game8.co · nikke.gg · wuwatracker.com은 **GitHub Actions의 데이터센터 IP를 차단**합니다
(각각 2KB 차단 페이지, HTTP 429, HTTP 403). 동일 URL이 로컬에서는 정상 응답합니다.

`SYNC_PROXY`에 SOCKS5 프록시를 주면 **명조·니케는 우회되어 자동 갱신됩니다**.
game8은 프록시를 거쳐도 202(Cloudflare 챌린지)를 반환해 계속 제외 대상입니다.

```bash
# 로컬에서 프록시 경유 갱신
SYNC_PROXY="socks5h://user:pass@proxy-host:8080" python3 scripts/update_data.py

# 프록시 없이 차단 소스까지 강제 실행 (로컬 IP 사용)
UPDATE_ALL=1 python3 scripts/update_data.py
```

CI에서는 러너를 tailnet에 넣어 사설망 프록시에 접근합니다. 아래 시크릿이 **둘 다 있을 때만**
Tailscale 연결과 프록시가 활성화되고, 없으면 조용히 건너뛴 뒤 나머지 소스만 갱신합니다.

| 시크릿 | 용도 |
|--------|------|
| `TS_OAUTH_SECRET` | Tailscale OAuth client secret (`tskey-client-…`) |
| `SYNC_PROXY` | `socks5h://user:pass@host:8080` |

OAuth secret에 client ID가 포함되어 있어 `tailscale/github-action`이 이를 authkey로
그대로 사용합니다. 별도의 client ID 시크릿은 필요하지 않습니다
(`oauth-client-id`는 OIDC Federated Identity 방식에만 씁니다).

Tailscale 쪽에는 `auth_keys` 스코프와 `tag:ci` 태그를 가진 OAuth client, 그리고 그 태그가
프록시 노드에 접근하도록 허용하는 ACL이 필요합니다.

미확정(tentative) 일정은 커뮤니티 추적/리크 기반이며 변동될 수 있습니다.

## 게임별 하루 기준 (`resetHour`)

일정 날짜는 KST 날짜만 담지만, 게임은 저마다 일일 초기화 시각에 하루가 넘어간다.
`data/games.json` 의 게임마다 `resetHour`(KST 시)를 두고, 종료 여부·진행중/예정/종료 분류·D-day·마감순 뷰·
ICS 내보내기는 그 게임의 하루로 판정한다. 예를 들어 원신(05시)은 04:59까지 아직 전날이다.
날짜 눈금과 오늘선은 KST 자정 기준이다.

| 시각 (KST) | 게임 |
|------|------|
| 04시 | 블루 아카이브 · 트릭컬 |
| 05시 | 원신 · 스타레일 · 젠레스 · 명조 · 엔드필드 · 이환 · 니케 · 우마무스메 · 애니모 |
| 06시 | 림버스 컴퍼니 |
| 09시 | 몬길 (GMT 0시) |

`resetHour` 가 없으면 KST 자정으로 본다. 아시아 서버가 UTC+8 04시 초기화인 게임은 KST 05시다.

## 게임 일정 추가/수정

`data/games.json`의 해당 게임 `entries` 배열에 항목 추가:

```jsonc
{
  "type": "banner",          // banner | version
  "title": "캐릭터명 (Debut)",
  "subtitle": "Phase 1",     // 선택
  "rarity": 5,               // 선택
  "start": "2026-06-01",     // YYYY-MM-DD
  "end": "2026-06-24",
  "endAt": "2026-06-24T14:59:59+09:00", // 정확한 종료 시각 (선택, 없으면 다음 날 초기화 시각으로 추정)
  "version": "4.3",
  "tentative": true,         // 미확정이면 true
  "source": "game8.co"       // 출처 (선택)
}
```

### 일정 이미지로 한 번에 넣기

공식 일정표 이미지(버전 업데이트 공지 등)를 읽어 만든 스테이징 JSON을 `scripts/import_schedule.py`가
검증·중복 제거·정렬해서 `games.json`에 병합합니다. 날짜 형식, `end < start`, 같은 `title+start` 중복,
1년을 넘는 비정상 기간을 걸러내므로 손으로 편집하는 것보다 안전합니다.

```bash
python3 scripts/import_schedule.py staging.json --dry-run   # 반영될 항목만 출력
python3 scripts/import_schedule.py staging.json             # 실제 병합
```

스테이징 JSON 형식은 스크립트 상단 docstring 참조. 기존 게임이면 `gameId`만, 새 게임이면 `game` 블록
(`id`/`name`/`color`/`icon` 필수)을 채웁니다. 병합 키는 `title|start` — 같은 키는 교체, 나머지는 추가됩니다.

이미지 판독 자체는 Claude Code 스킬 `.claude/skills/schedule-image/`가 맡습니다. 일정 이미지를 붙여넣고
"일정 추가"라고 하면 게임 식별 → 판독 → 스테이징 JSON → 임포트 순으로 진행합니다. 타입 매핑(픽업은
`banner`, 나머지는 `event`), 회차 분리, 연도 추정 규칙이 거기 적혀 있습니다.

임포트한 항목에는 `_auto`가 붙지 않으므로 자동 갱신이 덮어쓰거나 90일 뒤 지우지 않습니다.
파서가 있는 게임은 `--auto`로 넣으면, 나중에 파서가 같은 일정을 가져왔을 때 그쪽으로 교체되어 중복이 생기지 않습니다.

## 수록 게임

목록의 기준은 `data/games.json`의 `games`이고, 항목마다 `source`에 출처가 적혀 있습니다.

| 게임 | 일정 | 리딤 코드 |
|------|------|-----------|
| 원신 · 스타레일 · 젠레스 | 자동 | 자동 |
| 명조 · 니케 | 자동 (프록시 필요) | 자동 |
| 엔드필드 · 이환 · 블루 아카이브 · 우마무스메 | 자동 | 자동 |
| 림버스 컴퍼니 | 자동 | — |
| 몬길 · 트릭컬 · 애니모 · 쁘띠플래닛 · 실버 팰리스 | 수동 | 자동 |
| 아주르 프로밀리아 · 무한대 | 수동 | — |

> ⚠ 미확정(tentative) 일정은 커뮤니티 추적/리크 기반이며 변동될 수 있습니다.

## 추가 후보 게임

아직 수록하지 않은 후보입니다. `scripts/import_schedule.py`로 새 게임을 추가하면 `games.json`의
`candidates`에서 자동으로 빠집니다.

- 소녀전선 2: 망명 (Sunborn)
- 리버스: 1999 (Bluepoch)
- 스텔라 소라 (Papaya Studio)
- 러브 앤 딥스페이스 (Infold Games)

## 참고 사이트

- [paimon.moe/timeline](https://paimon.moe/timeline) — 원신
- [wuwatracker.com/ko/timeline](https://wuwatracker.com/ko/timeline) — 명조
- [zzz.rng.moe/en/timeline](https://zzz.rng.moe/en/timeline) — 젠레스
- [subgamecals.com](https://www.subgamecals.com/) — 국내 통합 서브컬쳐 일정
