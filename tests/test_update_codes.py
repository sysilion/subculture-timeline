import json

import pytest

import update_codes as uc

TODAY = "2026-12-22"


def code(c, source="pt", **kw):
    return {"code": c, "reward": "", "source": source, "added": "2026-12-01", "_auto": True, **kw}


def found(*codes, source="pt"):
    return [{"code": c, "reward": "", "source": source} for c in codes]


def names(codes):
    return {c["code"] for c in codes}


# ── merge ──

def test_missing_code_is_expired_only_if_source_answered():
    old = [code("A"), code("B")]
    assert names(uc.merge(old, found("A"), TODAY, {"pt"})) == {"A"}
    assert names(uc.merge(old, [], TODAY, set())) == {"A", "B"}


def test_expiry_date_wins_and_manual_code_stays():
    old = [code("PAST", expires="2026-12-21"), code("LATER", expires="2026-12-23"),
           {"code": "MANUAL"}]
    assert names(uc.merge(old, [], TODAY, {"pt"})) == {"LATER", "MANUAL"}


def test_known_code_keeps_added_date():
    assert uc.merge([code("a")], found("A"), TODAY, {"pt"})[0]["added"] == "2026-12-01"


# ── 0건·대량 누락 보류 ──

@pytest.fixture
def world(monkeypatch, tmp_path):
    """endfield(소스 pt 하나)만 있는 수집 환경. run(날짜, 소스 결과) → (codes.json, 출력)"""
    games, codes, out = tmp_path / "games.json", tmp_path / "codes.json", tmp_path / "out"
    games.write_text(json.dumps({"games": [{"id": "endfield"}]}))
    monkeypatch.setattr(uc, "ROOT", tmp_path)
    monkeypatch.setattr(uc, "GAMES_FILE", games)
    monkeypatch.setattr(uc, "CODES_FILE", codes)
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))

    def run(day, got):
        class Day:
            @staticmethod
            def today():
                return day

        def source(gid):
            if isinstance(got, Exception):
                raise got
            return got
        monkeypatch.setattr(uc, "date", Day)
        monkeypatch.setattr(uc, "COLLECTORS", {"endfield": [("pt", source)]})
        out.write_text("")
        uc.run()
        data = json.loads(codes.read_text()) if codes.exists() else {"games": {}}
        return data["games"].get("endfield"), dict(l.split("=", 1) for l in out.read_text().splitlines())

    run.seed = lambda *cs: codes.write_text(json.dumps({"games": {"endfield": {"codes": list(cs)}}}))
    return run


def test_zero_result_keeps_codes_and_warns(world):
    world.seed(code("A"), code("B"))
    game, out = world("2026-12-22", [])
    assert names(game["codes"]) == {"A", "B"}
    assert out["codes_failed"] == "endfield:pt" and out["codes_failed_count"] == "1"


def test_zero_result_is_accepted_after_hold_days(world):
    world.seed(code("A"))
    for d in range(uc.HOLD_DAYS):
        world(f"2026-12-{10 + d}", [])
        game, _ = world(f"2026-12-{10 + d}", [])   # 같은 날 두 번 돌려도 하루
        assert names(game["codes"]) == {"A"}
    game, out = world("2026-12-20", [])
    assert game is None and out["codes_emptied"] == "endfield"
    _, out = world("2026-12-21", [])               # 원래 빈 게임은 매일 경고하지 않는다
    assert out["codes_emptied"] == "" and out["codes_failed_count"] == "0"


def test_recovery_resets_hold_and_code_is_not_new(world):
    world.seed(code("A"))
    world("2026-12-20", [])
    game, out = world("2026-12-21", found("A"))
    assert "held" not in game and out["codes_failed_count"] == "0"
    assert game["codes"][0]["added"] == "2026-12-01"


def test_no_answer_day_keeps_hold_count(world):
    world.seed(code("A"))
    before, _ = world("2026-12-20", [])
    after, _ = world("2026-12-21", RuntimeError("down"))
    assert after["held"] == before["held"]


def test_bulk_loss_is_held_but_small_loss_is_not(world):
    six = [code(c) for c in "ABCDEF"]
    world.seed(*six)
    game, out = world("2026-12-22", found("A", "N"))
    assert names(game["codes"]) == set("ABCDEFN") and out["codes_failed"] == "endfield:pt"
    world.seed(*six)
    game, out = world("2026-12-22", found("A", "B", "C", "D"))
    assert names(game["codes"]) == set("ABCD") and out["codes_failed_count"] == "0"


def test_expired_codes_do_not_trigger_hold(world):
    world.seed(code("A", expires="2026-12-01"))
    game, out = world("2026-12-22", [])
    assert game is None and out["codes_failed_count"] == "0"
