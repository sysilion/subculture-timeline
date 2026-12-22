import json

import pytest

import notify_codes as nc


@pytest.fixture
def run(monkeypatch, tmp_path):
    codes = tmp_path / "codes.json"
    codes.write_text(json.dumps({"games": {"g": {"codes": [{"code": "NEW1", "added": "2026-12-22"}]}}}))
    (tmp_path / "games.json").write_text(json.dumps({"games": [{"id": "g", "name": "G"}]}))
    monkeypatch.setattr(nc, "ROOT", tmp_path)
    monkeypatch.setattr(nc, "CODES_FILE", codes)
    monkeypatch.setattr(nc, "GAMES_FILE", tmp_path / "games.json")
    monkeypatch.setattr(nc, "FEED_FILE", tmp_path / "codes.xml")
    seen = {"base": [], "sent": []}
    monkeypatch.setattr(nc, "load_previous", lambda base="HEAD": seen["base"].append(base) or {"games": {"g": {"codes": []}}})
    monkeypatch.setattr(nc, "notify", lambda new, *a: seen["sent"].append(new) or [])

    def go(*argv):
        monkeypatch.setattr("sys.argv", ["notify_codes.py", *argv])
        assert nc.main() == 0
        return (tmp_path / "codes.xml").exists(), seen["base"], len(seen["sent"])
    return go


def test_feed_only_never_notifies(run):
    assert run("--feed-only") == (True, [], 0)


def test_base_compares_with_commit_and_leaves_feed(run):
    assert run("--base", "abc123") == (False, ["abc123"], 1)
