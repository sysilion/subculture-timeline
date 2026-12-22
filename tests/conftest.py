import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))


@pytest.fixture(autouse=True)
def no_side_effects(monkeypatch):
    """네트워크·알림·Actions 출력으로 새어 나가지 않게 막는다."""
    import requests
    from curl_cffi import requests as cr

    def blocked(*a, **k):
        raise AssertionError("테스트에서 네트워크 요청")

    monkeypatch.setattr(requests.Session, "request", blocked)
    monkeypatch.setattr(cr, "get", blocked)
    monkeypatch.setattr("time.sleep", lambda s: None)
    for name in ("SYNC_PROXY", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "DISCORD_WEBHOOK_URL",
                 "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "NTFY_TOPIC"):
        monkeypatch.delenv(name, raising=False)
