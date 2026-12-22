import json
from datetime import datetime, timedelta, timezone

import pytest

import update_drops as ud


@pytest.fixture
def world(monkeypatch, tmp_path):
    games, drops, out = tmp_path / "games.json", tmp_path / "drops.json", tmp_path / "out"
    games.write_text(json.dumps({"games": [{"id": "g", "name": "G"}]}))
    monkeypatch.setattr(ud, "ROOT", tmp_path)
    monkeypatch.setattr(ud, "GAMES_FILE", games)
    monkeypatch.setattr(ud, "DROPS_FILE", drops)
    monkeypatch.setenv("GITHUB_OUTPUT", str(out))
    out.write_text("")

    def run(tool, end_days=5):
        end = (datetime.now(timezone.utc) + timedelta(days=end_days)).date().isoformat()
        drops.write_text(json.dumps({"games": {"g": [{"id": "twitch:1", "end": end}]}}))
        monkeypatch.setattr(ud, "call_tool", tool)
        code = ud.main()
        return code, json.loads(drops.read_text())["games"], out.read_text()
    return run


def bad_argument(name, args):
    raise ValueError("isError")


@pytest.mark.parametrize("tool", [
    bad_argument,                                  # 개별 오류 응답
    lambda name, args: {"results": []},            # 스키마 변경
    lambda name, args: {"items": [{"id": 1}]},     # 항목 스키마 변경
    lambda name, args: {"items": []},              # 갑자기 전부 0건
])
def test_failure_keeps_file_and_reports(world, tool):
    code, games, out = world(tool)
    assert code == 1 and "g" in games and "drops_failed=1" in out


def test_empty_result_is_accepted_when_nothing_is_left(world):
    code, games, out = world(lambda name, args: {"items": []}, end_days=-40)
    assert code == 0 and games == {} and out == ""


def test_success_writes_file(world, tmp_path):
    now = datetime.now(timezone.utc)
    item = {"id": 2, "platform": "kick", "name": "N", "starts_at": now.isoformat(),
            "ends_at": (now + timedelta(days=3)).isoformat()}
    tool = lambda name, args: {"items": [item]} if name == "search_drops" else {"rewards": [{"name": "R"}]}
    code, games, _ = world(tool)
    assert code == 0 and games["g"][0]["id"] == "kick:2"
    assert not list(tmp_path.glob("*.tmp"))
