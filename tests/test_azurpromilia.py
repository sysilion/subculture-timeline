"""넥슨 게시판 글 → 일정 변환. 글 제목·요약은 2026-12 실제 글에서 옮겼다."""
from datetime import datetime

import pytest

from parsers import azurpromilia as az


def thread(title, summary="", created="2026-12-17", tid="1"):
    ts = int(datetime.fromisoformat(created + "T12:00:00+09:00").timestamp())
    return {"threadId": tid, "title": title, "summary": summary, "createDate": str(ts)}


def test_early_morning_end_belongs_to_the_previous_day():
    e = az._entry(thread(
        "[인게임] 「월하가인」 운명 관측 (2026/12/17 ~ 2027/1/5)",
        "이벤트 기간: 2026년 12월 17일(목) 업데이트 후 ~ 2027년 1월 5일(화) 오전 4시 59분"))
    assert (e["type"], e["title"]) == ("banner", "「월하가인」 운명 관측")
    assert (e["start"], e["end"], e["endAt"]) == (
        "2026-12-17", "2027-01-04", "2027-01-05T04:59:59+09:00")


@pytest.mark.parametrize("raw,title", [
    ("(추가) [인게임] 「이어진 도화의 인연」 이벤트 안내 (11/26 ~ 12/17)", "「이어진 도화의 인연」"),
    ("[인게임][정식 출시 기념] 여정의 시작, 별빛 동행 이벤트 (11/26 ~ 12/17)", "여정의 시작, 별빛 동행"),
    ("[인게임] 심연 업데이트 – 변화의 고리 (2026/12/22 ~ 2027/1/5)", "심연 업데이트 – 변화의 고리"),
])
def test_title_cleanup(raw, title):
    assert az._entry(thread(raw))["title"] == title


def test_two_digit_and_missing_years():
    a = az._entry(thread("[인게임] A (26/12/17 ~ 27/1/5)"))
    b = az._entry(thread("[인게임] B (12/17 ~ 1/5)"))
    assert (a["start"], a["end"]) == (b["start"], b["end"]) == ("2026-12-17", "2027-01-05")


@pytest.mark.parametrize("raw", [
    "[웹] 드롭스 이벤트 안내 (2026/12/17 ~ 2027/1/4)", "'미리보기' 당첨자 안내", "[인게임] 기간 없는 글"])
def test_unrelated_posts_are_ignored(raw):
    assert az._entry(thread(raw)) is None


def test_open_ended_events_end_with_the_version(monkeypatch):
    monkeypatch.setattr(az, "within_window", lambda s, e: True)
    class R:
        def json(self):
            return {"threads": [thread("[인게임] A (2026/11/26 ~ 2099/1/5)"),
                                thread("[인게임] B 이벤트 안내 (11/26 ~ 별도 안내 시)")]}
    monkeypatch.setattr(az, "_get", lambda *a, **k: R())
    a, b = az.parse()
    assert (b["end"], b["tentative"]) == (a["end"], True)


def test_api_failure_returns_nothing(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError
    monkeypatch.setattr(az, "_get", boom)
    assert az.parse() == []
