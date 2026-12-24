import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

import clean_games
import update_data as ud
from parsers import bluearchive, endfield, hoyoverse, umamusume
from parsers.base import PartialFailure

TODAY = date(2026, 12, 22)


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch):
    monkeypatch.setattr(ud, "today_kst", lambda: TODAY)
    monkeypatch.setattr(clean_games, "today_kst", lambda: TODAY)


def entry(title, start, end, source="uma.moe", type="banner", auto=True, **kw):
    """start·end 는 오늘 기준 일수"""
    e = {"type": type, "title": title, "start": str(TODAY + timedelta(days=start)),
         "end": str(TODAY + timedelta(days=end)), "source": source, "tentative": False, **kw}
    if auto:
        e["_auto"] = True
    return e


def merged(existing, fresh):
    return ud.merge_entries(existing, fresh)[0]


def test_moved_prediction_replaces_old_dates():
    old = [entry("A", 10, 20, tentative=True), entry("A", 12, 22, tentative=True)]
    fresh = [entry("A", 15, 25, tentative=True)]
    assert merged(old, fresh) == fresh


def test_prediction_that_already_ended_is_dropped_too():
    fresh = [entry("A", 1, 10)]
    assert merged([entry("A", -20, -10, tentative=True)], fresh) == fresh


def test_moved_confirmed_entry_is_replaced():
    fresh = [entry("A", 3, 12)]
    assert merged([entry("A", 1, 10)], fresh) == fresh


@pytest.mark.parametrize("end", [0, -30, -90])
def test_finished_confirmed_entry_is_kept(end):
    old, new = entry("A", end - 10, end), entry("B", 1, 10)
    assert merged([old], [new]) == [old, new]


def test_finished_entry_expires_after_90_days():
    new = entry("B", 1, 10)
    assert merged([entry("A", -100, -91)], [new]) == [new]


def test_type_that_did_not_answer_is_kept():
    banner, event = entry("A", 1, 10), entry("E", 1, 10, type="event")
    assert merged([banner], [event]) == [banner, event]


def test_other_source_does_not_remove_entries():
    old = entry("가", 1, 10, source="api.ennead.cc")
    new = entry("B", 3, 30, source="paimon.moe")
    assert merged([old], [new]) == [old, new]


def test_incomplete_source_keeps_running_entries():
    old = entry("Special Recruit", -5, 10, source="nikke.gg")
    new = entry("Special Recruit", 0, 14, source="nikke.gg")
    assert merged([old], [new]) == [old, new]


def test_manual_entry_wins_over_auto():
    manual = entry("A", 1, 10, source="수동", auto=False)
    assert merged([manual, entry("A", 1, 10)], [entry("A", 1, 10)]) == [manual]


def test_manual_prediction_is_never_dropped():
    manual = entry("A", 1, 10, tentative=True, auto=False)
    new = entry("B", 3, 12)
    assert merged([manual], [new]) == [manual, new]


def test_fallback_source_does_not_duplicate_primary_banner():
    primary = entry("캐릭터 기원", -1, 20, source="api.ennead.cc")
    fallback = [entry("Snowy Night", -1, 19, source="paimon.moe"),
                entry("Snowy Night - X Banner", -1, 20, source="paimon.moe", type="event")]
    assert ud.merge_entries([primary], fallback) == ([primary], 0)
    assert merged(fallback, [dict(primary)]) == [primary]


def test_fallback_event_kept_when_primary_has_fewer():
    primary = [entry("가", 1, 9, source="api.ennead.cc", type="event")]
    fallback = [entry(t, 1, 9, source="paimon.moe", type="event") for t in ("X", "Y")]
    assert merged(primary, fallback) == primary + fallback
    assert merged(primary, fallback[:1]) == primary


def test_fallback_event_with_comparable_title():
    primary = entry("Drifting Mist 7-Day Login", 1, 9, source="wuwatracker.com", type="event")
    same = entry("Drifting Mist", 1, 10, source="game8.co", type="event")
    other = entry("Exploration", 1, 9, source="game8.co", type="event")
    assert ud.drop_fallback_duplicates([primary, same, other]) == [primary, other]


def test_only_source_is_not_treated_as_duplicate():
    only = [entry("A", 1, 9, source="game8.co"), entry("B", 1, 9, source="game8.co")]
    assert ud.drop_fallback_duplicates(only) == only


def test_broken_dates_do_not_crash():
    broken = {"type": "event", "title": "A", "start": None, "end": None, "source": "uma.moe", "_auto": True}
    new = entry("B", 1, 9, type="event")
    assert merged([broken], [new]) == [new]


def test_umamusume_fixture_drops_stale_predictions(monkeypatch):
    raw = (Path(__file__).parent / "fixtures" / "uma_banner_timeline.json").read_text(encoding="utf-8")
    monkeypatch.setattr(umamusume, "_artifact_path", lambda name: "/x.json")
    monkeypatch.setattr(umamusume, "fetch", lambda url: raw)
    monkeypatch.setattr(umamusume, "within_window", lambda s, e, **k: True)
    fresh = umamusume.parse()
    vol4 = next(e for e in fresh if e["title"].endswith("Vol. 4"))
    ghosts = [{**vol4, "start": s, "end": e} for s, e in
              (("2026-12-13", "2026-12-26"), ("2026-12-18", "2026-12-31"), ("2027-01-06", "2027-01-19"))]
    result = merged(ghosts, fresh)
    assert len(result) == len(fresh)
    assert [e["start"] for e in result if e["title"] == vol4["title"]] == ["2026-12-21"]


def test_clean_only_removes_and_leaves_confirmed():
    moved, confirmed = entry("A", 1, 9, tentative=True), entry("C", 1, 9)
    current = entry("A", 2, 10, tentative=True)
    kept, removed, unsure = clean_games.clean([moved, confirmed, current], [current, entry("NEW", 1, 2)])
    assert (kept, removed, unsure) == ([confirmed, current], [moved], [confirmed])


# ── 섹션 일부 실패 ──

@pytest.mark.parametrize("parser", [bluearchive, endfield])
def test_section_failure_is_reported(monkeypatch, parser):
    ev = entry("E", 1, 10, type="event")
    monkeypatch.setattr(parser, "_parse_banners", lambda: 1 / 0)
    monkeypatch.setattr(parser, "_parse_events", lambda: [ev])
    with pytest.raises(PartialFailure) as e:
        parser.parse()
    assert e.value.entries == [ev] and e.value.failed == ["banner"]


def run_with(monkeypatch, tmp_path, entries, parse):
    f, out = tmp_path / "games.json", tmp_path / "out"
    out.write_text("")
    f.write_text(json.dumps({"meta": {}, "games": [{"id": "bluearchive", "entries": entries}]}))
    monkeypatch.setattr(ud, "DATA_FILE", f)
    monkeypatch.setattr(ud.ba_parser, "parse", parse)
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    ud.run()
    output = dict(line.split("=", 1) for line in out.read_text().splitlines())
    return json.loads(f.read_text())["games"][0]["entries"], output


def test_run_keeps_banners_and_warns_on_partial_failure(monkeypatch, tmp_path):
    banner, ev = entry("A", 1, 10, source="w"), entry("E", 1, 10, source="w", type="event")

    def parse():
        raise PartialFailure([ev], ["banner"])
    entries, out = run_with(monkeypatch, tmp_path, [banner], parse)
    assert entries == [banner, ev]
    assert (out["partial"], out["partial_count"], out["failed_count"]) == ("bluearchive:banner", "1", "0")


def test_run_warns_when_a_type_vanishes(monkeypatch, tmp_path):
    ev = entry("E", 1, 10, source="w", type="event")
    _, out = run_with(monkeypatch, tmp_path, [entry("A", 1, 10, source="w")], lambda: [ev])
    assert out["partial"] == "bluearchive:banner"
    # 배너가 모두 끝난 뒤에도 파서를 고칠 때까지 경고가 이어진다
    _, out = run_with(monkeypatch, tmp_path, [entry("A", -9, -1, source="w")], lambda: [ev])
    assert out["partial"] == "bluearchive:banner"
    # 이벤트는 한동안 없을 수 있다
    _, out = run_with(monkeypatch, tmp_path, [entry("E", -9, -1, source="w", type="event")],
                      lambda: [entry("A", 1, 10, source="w")])
    assert out["partial_count"] == "0"


def test_hoyoverse_empty_event_list_keeps_events(monkeypatch):
    ts = lambda days: int((datetime.now(timezone.utc) + timedelta(days=days)).timestamp())
    payload = {"banners": [], "events": [],
               "challenges": [{"name": "나선", "start_time": ts(-1), "end_time": ts(9)}]}
    monkeypatch.setattr(hoyoverse, "fetch", lambda *a, **k: json.dumps(payload))
    with pytest.raises(PartialFailure) as e:
        hoyoverse.parse("genshin")
    assert e.value.failed == ["event"] and len(e.value.entries) == 1
    running = entry("이벤트", -1, 10, source="api.ennead.cc", type="event")
    assert running in ud.merge_entries([running], e.value.entries, e.value.failed)[0]


def test_run_total_failure(monkeypatch, tmp_path):
    def parse():
        raise PartialFailure([], ["banner", "event"])
    banner = entry("A", 1, 10, source="w")
    entries, out = run_with(monkeypatch, tmp_path, [banner], parse)
    assert entries == [banner] and out["failed"] == "bluearchive"


def test_localized_titles_do_not_duplicate_old_english_entries():
    titles = {"Whimpering Wastes": "폐허", "X Anna Banner": ["밤", "안나"]}
    old = [entry("Whimpering Wastes", -1, 10, type="event"), entry("X Anna Banner", 0, 9)]
    fresh = [dict(e) for e in old]
    ud.localize(old, titles)
    ud.localize(fresh, titles)
    ud.localize(fresh, titles)   # 두 번 돌려도 원래 제목이 남는다
    got = merged(old, fresh)
    assert [(e["title"], e.get("subtitle"), e["titleEn"]) for e in got] == [
        ("밤", "안나", "X Anna Banner"), ("폐허", None, "Whimpering Wastes")]


def test_manual_titles_are_not_localized():
    e = entry("A", 0, 1, auto=False)
    ud.localize([e], {"A": "가"})
    assert e["title"] == "A" and "titleEn" not in e


def test_punctuation_variants_collapse_into_one():
    titles = {"Star — Rin": "별", "Star: Rin": "별"}
    old = [entry("Star — Rin", -9, -1), entry("Star: Rin", -9, -1), entry("Star: Rin", 5, 9)]
    ud.localize(old, titles)
    assert [e["titleEn"] for e in ud.drop_repeated_auto(old)] == ["Star — Rin", "Star: Rin"]


def test_different_titles_do_not_share_a_translation():
    """같은 날 시작하는 다른 일정이 같은 이름이 되면 하나가 사라진다. 같은 이름은 표기만 다른 경우뿐이다."""
    norm = lambda t: ud._norm_title({"title": t.split(" — Version")[0]}).replace("banner", "")
    for table in ud.load_titles().values():
        by_ko = {}
        for en, ko in table.items():
            by_ko.setdefault(str(ko), set()).add(norm(en))
        assert [k for k, v in by_ko.items() if len(v) > 1] == []


def test_games_without_schedule():
    games = [
        {"id": "ended", "entries": [entry("A", -10, -1)]},
        {"id": "version_only", "entries": [entry("A", -10, 10, type="version")]},
        {"id": "running", "entries": [entry("A", -10, 0)]},
        {"id": "upcoming", "entries": [entry("A", 5, 9)]},
        {"id": "off", "enabled": False, "entries": []},
    ]
    assert ud.games_without_schedule(games) == ["ended", "version_only"]
