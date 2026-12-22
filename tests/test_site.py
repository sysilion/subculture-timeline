"""CSP가 막는 인라인 스크립트가 다시 들어오지 않는지 확인한다."""
import re
from pathlib import Path

ROOT = Path(__file__).parent.parent
HTML = (ROOT / "index.html").read_text(encoding="utf-8")


def test_csp_blocks_inline_script():
    csp = re.search(r'http-equiv="Content-Security-Policy" content="([^"]+)"', HTML)[1]
    script = next(d for d in csp.split(";") if d.strip().startswith("script-src"))
    assert script.split() == ["script-src", "'self'"]


def test_no_inline_handlers_or_scripts():
    js = "".join((ROOT / "js" / f).read_text(encoding="utf-8") for f in ("timeline.js", "i18n.js"))
    assert not re.findall(r'<[a-z][^<>]*\son[a-z]+\s*=\s*["\']', HTML + js)
    assert all("src=" in tag for tag in re.findall(r"<script[^>]*>", HTML))
