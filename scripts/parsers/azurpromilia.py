"""아주르 프로밀리아 파서 — 넥슨 공식 홈페이지 이벤트 게시판(내부 JSON API)

글 제목 끝에 기간이 붙는다. 예) [인게임] 「월하가인」 운명 관측 (2026/12/17 ~ 2027/1/5)
종료 시각은 본문 요약(summary)에 '1월 5일(화) 오전 4시 59분' 꼴로 적혀 있다.
웹 이벤트·당첨자 발표도 같은 게시판에 올라오므로 [인게임] 글만 읽는다.
"""
import html
import re
from datetime import date, datetime, timedelta, timezone

from .base import _get, within_window

API = "https://azurpromilia.nexon.com/api/community/board/6811/threads"
LINK = "https://azurpromilia.nexon.com/news/event/{}"
SOURCE = "azurpromilia.nexon.com"
KST = timezone(timedelta(hours=9))

_PERIOD = re.compile(r"\(([^()~]+)~([^()~]+)\)\s*$")
_DATE = re.compile(r"(?:(\d{2,4})/)?(\d{1,2})/(\d{1,2})")
_PREFIX = re.compile(r"^\s*(?:\[[^\]]*\]|\([^)]*\))\s*")
_SUFFIX = re.compile(r"\s*(?:이벤트\s*안내|이벤트|안내)\s*$")


def _date(text: str, default_year: int) -> date | None:
    m = _DATE.search(text)
    if not m:
        return None
    year = int(m[1]) if m[1] else default_year
    if year < 100:
        year += 2000
    try:
        return date(year, int(m[2]), int(m[3]))
    except ValueError:
        return None


def _end_time(summary: str, end: date) -> datetime | None:
    """본문에서 종료일 바로 뒤에 적힌 시각. 시작일과 헷갈리지 않게 날짜로 찾는다."""
    m = re.search(rf"~.*?{end.month}월\s*{end.day}일\s*(?:\([^)]*\))?\s*"
                  r"(오전|오후)\s*(\d{1,2})시(?:\s*(\d{1,2})분)?", summary, re.S)
    if not m:
        return None
    hour = int(m[2]) % 12 + (12 if m[1] == "오후" else 0)
    minute = int(m[3] or 0)
    if minute > 59:
        return None
    return datetime(end.year, end.month, end.day, hour, minute, tzinfo=KST)


def _title(raw: str) -> str:
    title = _PERIOD.sub("", raw).strip()
    while _PREFIX.match(title):
        title = _PREFIX.sub("", title, count=1)
    return _SUFFIX.sub("", title).strip()


def _entry(thread: dict) -> dict | None:
    raw = html.unescape(thread.get("title") or "").strip()
    period = _PERIOD.search(raw)
    if "[인게임]" not in raw or not period:
        return None
    posted = datetime.fromtimestamp(int(thread["createDate"]), KST)
    start = _date(period[1], posted.year)
    title = _title(raw)
    if not start or not title:
        return None

    entry = {
        "type":      "banner" if "관측" in title else "event",
        "title":     title[:120],
        "start":     str(start),
        "end":       None,
        "version":   "",
        "tentative": False,
        "source":    SOURCE,
        "link":      LINK.format(thread["threadId"]),
        "_auto":     True,
    }
    end = _date(period[2], start.year)
    if end:
        if end < start:   # 연도 없이 해를 넘긴 표기 (12/28 ~ 1/5)
            end = _date(period[2], start.year + 1)
        at = _end_time(html.unescape(thread.get("summary") or ""), end)
        if at:
            entry["endAt"] = at.replace(second=59 if at.minute == 59 else 0).isoformat()
            if at.hour < 6:   # 새벽 점검 전에 끝나면 마지막 날은 전날이다
                end -= timedelta(days=1)
        entry["end"] = str(end)
    if entry["type"] == "banner":
        entry["rarity"] = 5
    return entry


def parse() -> list[dict]:
    try:
        threads = _get(API, params={"pageSize": "100"}).json()["threads"]
        found = [e for e in map(_entry, threads) if e]
    except Exception as e:
        print(f"  [azurpromilia] 파싱 실패: {e}")
        return []

    # '별도 안내 시까지'는 종료일이 없다. 지금 버전에서 가장 늦게 끝나는 일정까지로 두고 미확정으로 표시한다.
    today = datetime.now(KST).date().isoformat()
    last = max((e["end"] for e in found if e["end"]), default="")
    entries = []
    for e in found:
        if e["end"] is None:
            if last < today:
                continue
            e.update(end=last, tentative=True, subtitle="별도 안내 시까지")
        if within_window(date.fromisoformat(e["start"]), date.fromisoformat(e["end"])):
            entries.append(e)

    banners = sum(e["type"] == "banner" for e in entries)
    print(f"  [azurpromilia] 배너 {banners}개, 이벤트 {len(entries) - banners}개")
    return entries
