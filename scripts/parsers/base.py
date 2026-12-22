"""공통 유틸리티 — HTTP 페치, 날짜 파싱"""
import json, os, re, time, requests
from datetime import datetime, date, timedelta
from bs4 import BeautifulSoup

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")

# 일부 사이트(game8 등)는 UA만 보는 요청에 데이터센터 IP 기준으로 다른 응답을 준다.
# 실제 브라우저와 같은 헤더 세트를 보내 정상 페이지를 받도록 한다.
BROWSER_HEADERS = {
    "User-Agent": UA,
    "Accept": ("text/html,application/xhtml+xml,application/xml;q=0.9,"
               "image/avif,image/webp,*/*;q=0.8"),
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7,ja;q=0.6",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}

MONTH_MAP = {
    'jan':1,'feb':2,'mar':3,'apr':4,'may':5,'jun':6,
    'jul':7,'aug':8,'sep':9,'oct':10,'nov':11,'dec':12
}


def proxies() -> dict | None:
    """SYNC_PROXY가 있으면 requests용 프록시 매핑을 돌려준다.

    데이터센터 IP를 막는 사이트(wuwatracker·nikke.gg)를 CI에서 읽기 위한 통로다.
    값 예: socks5h://user:pass@fly-app:8080 (socks5h = DNS도 프록시에서 해석)
    """
    p = os.environ.get("SYNC_PROXY", "").strip()
    return {"http": p, "https": p} if p else None


def _get(url: str, params: dict | None = None, timeout=20, retries=2,
         headers: dict | None = None, use_proxy: bool = True) -> requests.Response:
    """브라우저 유사 헤더로 GET. 일시적 실패는 지수 백오프로 재시도한다."""
    hdr = dict(BROWSER_HEADERS)
    if headers:
        hdr.update(headers)
    prox = proxies() if use_proxy else None
    last_err = None
    for attempt in range(retries + 1):
        try:
            r = requests.get(url, headers=hdr, params=params, timeout=timeout, proxies=prox)
            r.raise_for_status()
            return r
        except Exception as e:
            last_err = e
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
    raise last_err


def fetch(url: str, timeout=20, retries=2, headers: dict | None = None,
          use_proxy: bool = True) -> str:
    return _get(url, timeout=timeout, retries=retries, headers=headers,
                use_proxy=use_proxy).text


class PartialFailure(Exception):
    """섹션 일부만 읽은 결과. 읽은 것(entries)은 쓰되 실패(failed)는 드러내야 한다."""

    def __init__(self, entries: list[dict], failed: list[str]):
        super().__init__(f"일부 섹션 실패: {', '.join(failed)}")
        self.entries = entries
        self.failed = failed


def parse_sections(game_id: str, sections: list[tuple]) -> list[dict]:
    """(이름, 유형, 파서) 목록을 차례로 돌린다. 하나라도 실패하면 PartialFailure 를 던진다."""
    entries: list[dict] = []
    failed: list[str] = []
    for label, etype, fn in sections:
        try:
            got = fn()
            entries.extend(got)
            print(f"  [{game_id}] {label} {len(got)}개")
        except Exception as e:
            print(f"  [{game_id}] {label} 파싱 실패: {e}")
            failed.append(etype)
    if failed:
        raise PartialFailure(entries, failed)
    return entries


def soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, "lxml")


# ── schema.org 구조화 데이터 ──
# 일부 사이트는 일정을 <script type="application/ld+json">에 Event로 노출한다.
# 표준 마크업이라 페이지 레이아웃이 바뀌어도 잘 깨지지 않는다.

_LD_JSON = re.compile(
    r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', re.S | re.I)


def _collect_events(node, out: list) -> None:
    if isinstance(node, dict):
        if node.get("@type") == "Event":
            out.append(node)
        for v in node.values():
            _collect_events(v, out)
    elif isinstance(node, list):
        for v in node:
            _collect_events(v, out)


def ld_json_events(html: str) -> list[dict]:
    """HTML의 ld+json 블록에서 schema.org Event 객체를 모두 모은다."""
    out: list[dict] = []
    for block in _LD_JSON.findall(html):
        try:
            _collect_events(json.loads(block), out)
        except ValueError:
            continue
    return out


# ── MediaWiki 위키 소스 공통 유틸 ──
# HTML 스크래핑과 달리 레이아웃 변경에 깨지지 않는다.
# 단, bluearchive.wiki는 데이터센터 IP에 403을 주므로 SYNC_PROXY를 경유한다.

def cargo_query(api: str, tables: str, fields: str, where: str = "",
                order_by: str = "", limit: int = 200) -> list[dict]:
    """Cargo 확장이 설치된 위키에서 구조화된 행을 가져온다."""
    params = {
        "action": "cargoquery",
        "tables": tables,
        "fields": fields,
        "limit":  str(limit),
        "format": "json",
    }
    if where:
        params["where"] = where
    if order_by:
        params["order_by"] = order_by

    data = _get(api, params=params).json()
    if "error" in data:
        raise RuntimeError(data["error"].get("info", "cargo error"))
    return [row.get("title", {}) for row in data.get("cargoquery", [])]


def wiki_datetime(s: str, is_end: bool = False) -> date | None:
    """'2026-08-09 04:00:00' → date.

    종료 시각이 새벽이면(예: 03:59:59) 실질적인 마지막 날은 전날이므로 하루 뺀다.
    """
    s = (s or "").strip()
    if not s:
        return None
    try:
        dt = datetime.strptime(s, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        try:
            return date.fromisoformat(s[:10])
        except ValueError:
            return None
    d = dt.date()
    if is_end and dt.hour < 6:
        d -= timedelta(days=1)
    return d


def wiki_parse_html(api: str, page: str) -> str:
    """MediaWiki parse API로 문서의 렌더된 HTML을 받는다.

    Cargo가 없는 위키(DPL 등 서버 렌더 확장을 쓰는 곳)에서 표를 읽을 때 사용한다.
    """
    data = _get(api, timeout=25, params={
        "action": "parse",
        "page": page,
        "prop": "text",
        "format": "json",
        "formatversion": "2",
    }).json()
    if "error" in data:
        raise RuntimeError(data["error"].get("info", "parse error"))
    return data["parse"]["text"]


def within_window(start: date | None, end: date | None, past_days: int = 90,
                  future_days: int | None = None) -> bool:
    """표시 범위에 들어오는 일정인지 판단.

    past_days: 끝난 지 이만큼 지난 일정까지만 남긴다.
    future_days: 지정하면 그보다 먼 미래의 일정은 버린다.
                 (예측 일정을 수년치 제공하는 소스를 다룰 때 쓴다.)
    """
    if not (start and end and end >= start):
        return False
    today = date.today()
    if (today - end).days > past_days:
        return False
    if future_days is not None and (start - today).days > future_days:
        return False
    return True
