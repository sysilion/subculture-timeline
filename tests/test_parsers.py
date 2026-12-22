from datetime import date

import pytest
import requests

from parsers import base, game8
from parsers.codes import arca


# ── game8 연말 범위 ──

def fake_today(monkeypatch, day):
    class Day(date):
        @classmethod
        def today(cls):
            return cls(day.year, day.month, day.day)
    monkeypatch.setattr(game8, "date", Day)


def game8_rows(monkeypatch, *rows):
    html = "<p>2026 2026 2026</p><table>" + "".join(
        "<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows) + "</table>"
    monkeypatch.setattr(game8, "fetch", lambda url: html)
    return [(e["title"], e["start"], e["end"]) for e in game8.parse("g", ["https://x/1"])]


@pytest.mark.parametrize("row", [
    ("12/20 ~ 01/10", "Winter"),
    ("12/20/2026 ~ 01/10", "Winter"),
    ("12/20 ~ 01/10/2027", "Winter"),
    ("Winter", "Dec 20 - Jan 10, 2027"),
])
def test_game8_range_over_new_year(monkeypatch, row):
    fake_today(monkeypatch, date(2026, 12, 22))
    assert game8_rows(monkeypatch, row) == [("Winter", "2026-12-20", "2027-01-10")]


def test_game8_start_end_rows_over_new_year(monkeypatch):
    fake_today(monkeypatch, date(2026, 12, 22))
    assert game8_rows(monkeypatch, ("Winter", "Start", "12/20"), ("End", "01/10")) == [
        ("Winter", "2026-12-20", "2027-01-10")]


def test_game8_range_after_reference_year_moved_on(monkeypatch):
    fake_today(monkeypatch, date(2027, 1, 5))
    assert game8._parse_range("12/20", "01/10", 2027) == (date(2026, 12, 20), date(2027, 1, 10))


def test_game8_reversed_range_is_dropped_with_log(monkeypatch, capsys):
    fake_today(monkeypatch, date(2026, 12, 22))
    assert game8_rows(monkeypatch, ("12/20/2026 ~ 12/10/2026", "Broken")) == []
    assert "Broken" in capsys.readouterr().out


def test_game8_same_year_range_unchanged(monkeypatch):
    fake_today(monkeypatch, date(2026, 12, 22))
    assert game8_rows(monkeypatch, ("12/01 ~ 12/30", "Plain")) == [("Plain", "2026-12-01", "2026-12-30")]


# ── 위키 요청 ──

class Response:
    text = "ok"

    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


@pytest.mark.parametrize("call, data, expected", [
    (lambda: base.wiki_parse_html("https://w/api", "P"), {"parse": {"text": "<p>"}}, "<p>"),
    (lambda: base.cargo_query("https://w/api", "t", "f"), {"cargoquery": [{"title": {"a": 1}}]}, [{"a": 1}]),
])
def test_wiki_requests_retry_through_proxy(monkeypatch, call, data, expected):
    monkeypatch.setenv("SYNC_PROXY", "socks5h://proxy:1")
    calls = []

    def get(url, **kw):
        calls.append(kw)
        if len(calls) < 3:
            raise requests.ConnectionError("일시적")
        return Response(data)
    monkeypatch.setattr(base.requests, "get", get)
    assert call() == expected
    assert len(calls) == 3
    assert all(c["proxies"] == {"http": "socks5h://proxy:1", "https": "socks5h://proxy:1"} for c in calls)


# ── arca 코드 추출 ──

@pytest.mark.parametrize("token, strict, ok", [
    ("GENSHINGIFT", True, True), ("SP777", True, True), ("ABCD1234", True, True),
    ("LETS", False, True), ("LETS", True, False),          # 짧은 낱말은 표에서만
    ("Genshin", False, False), ("abc", False, False),
    ("COUPON", False, False), ("REDEEM", False, False), ("closed", False, False),
])
def test_arca_is_code(token, strict, ok):
    assert arca._is_code(token, strict) is ok


def arca_parse(monkeypatch, body, game="silverpalace"):
    class R:
        text = f'<div class="article-body"><div class="fr-view">{body}</div></div>'

        def raise_for_status(self):
            pass

    class Day(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 22)
    monkeypatch.setattr(arca, "date", Day)
    monkeypatch.setattr(arca, "_get", lambda path: R())
    return {c["code"]: (c["reward"], c["expires"]) for c in arca.parse(game)}


def test_arca_table(monkeypatch):
    got = arca_parse(monkeypatch, """<table>
      <tr><td>CODE</td><td>보상</td></tr>
      <tr><td>SP777</td><td>사용 가능</td><td>재화 100</td></tr>
      <tr><td>WINTER2026</td><td>재화 50 ~ 12/31</td></tr>
      <tr><td>만료</td></tr>
      <tr><td>OLDCODE1</td><td>재화 10</td></tr></table>""")
    assert got == {"SP777": ("재화 100", ""), "WINTER2026": ("재화 50", "2026-12-31")}


def test_arca_lines(monkeypatch):
    got = arca_parse(monkeypatch, """<p>FILES 안내</p><p>1. SILVER2026</p><p>- 재화 100개</p><p>- 티켓 1개</p>
      <p>교환 코드: PALACE99</p><p>내용: 재화 30</p><p>유효 기간: ~ 2027년 1월 5일</p>
      <p>만료 코드</p><p>EXPIRED2025</p>""")
    assert got == {"SILVER2026": ("재화 100개, 티켓 1개", ""), "PALACE99": ("재화 30", "2027-01-05")}
