#!/usr/bin/env python3
"""
새 리딤 코드 알림 + Atom 피드 생성

비교 기준 커밋의 data/codes.json 과 작업 트리의 것을 비교해 새로 생긴 코드를 찾는다.
워크플로우에서는 두 번 나눠 돌린다. 커밋이 실패했는데 알림만 나가면 다음 실행에서
같은 코드가 또 발송되므로, 피드는 커밋 전에 쓰고 알림은 푸시가 끝난 뒤에 보낸다.

  - data/codes.xml : Atom 피드. 코드 변경 여부와 상관없이 매번 다시 쓴다.
  - 알림 채널 (설정된 것만 보낸다. 하나도 없으면 피드만 만든다)
      DISCORD_WEBHOOK_URL            Discord 채널 웹훅
      TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
      NTFY_TOPIC                     ntfy.sh 토픽 (앱·브라우저 푸시)

실행:
  python scripts/notify_codes.py            # 비교 기준: git HEAD
  python scripts/notify_codes.py --dry-run  # 보내지 않고 메시지만 출력
  python scripts/notify_codes.py --feed-only     # 피드만 쓴다 (커밋 전)
  python scripts/notify_codes.py --base <커밋>   # 피드는 두고 <커밋> 이후의 새 코드만 알린다
"""
import argparse, json, os, subprocess, sys
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

import requests

ROOT = Path(__file__).parent.parent
GAMES_FILE = ROOT / "data" / "games.json"
CODES_FILE = ROOT / "data" / "codes.json"
FEED_FILE  = ROOT / "data" / "codes.xml"

SITE_URL = "https://bizu.is-a.dev/subculture-timeline/"
FEED_URL = SITE_URL + "data/codes.xml"
FEED_LIMIT = 60
TIMEOUT = 15


def load(path: Path) -> dict:
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_previous(base: str = "HEAD") -> dict | None:
    """비교 기준 커밋의 codes.json. 없으면 None (첫 수집으로 보고 알리지 않는다)."""
    try:
        out = subprocess.run(
            ["git", "show", f"{base}:data/codes.json"],
            cwd=ROOT, capture_output=True, check=True,
        ).stdout
        return json.loads(out)
    except (subprocess.CalledProcessError, json.JSONDecodeError, FileNotFoundError):
        return None


def game_names() -> dict[str, str]:
    return {g["id"]: g.get("name") or g["id"] for g in load(GAMES_FILE).get("games", [])}


def find_new(prev: dict, cur: dict) -> dict[str, list[dict]]:
    """게임별로 이전에 없던 코드. 대소문자는 무시한다."""
    prev_games = prev.get("games", {})
    new: dict[str, list[dict]] = {}
    for gid, info in cur.get("games", {}).items():
        before = {c["code"].upper() for c in prev_games.get(gid, {}).get("codes", [])}
        fresh = [c for c in info.get("codes", []) if c["code"].upper() not in before]
        if fresh:
            new[gid] = fresh
    return new


# ── 메시지 ──────────────────────────────────────────

def code_detail(c: dict) -> str:
    """보상 · 기한 (없으면 빈 문자열)"""
    parts = []
    if c.get("reward"):
        parts.append(c["reward"])
    if c.get("expires"):
        parts.append(f"~{c['expires']}")
    return " · ".join(parts)


def code_line(c: dict, markdown: bool = False) -> str:
    code = f"`{c['code']}`" if markdown else c["code"]
    detail = code_detail(c)
    return f"{code} — {detail}" if detail else code


def build_text(new: dict, names: dict, cur: dict, markdown: bool) -> tuple[str, str]:
    total = sum(len(v) for v in new.values())
    title = f"새 리딤 코드 {total}개"
    blocks = []
    for gid, codes in new.items():
        head = names.get(gid, gid)
        url = cur["games"][gid].get("redeemUrl")
        lines = [f"**{head}**" if markdown else f"[{head}]"]
        for c in codes:
            lines.append(code_line(c, markdown))
        if url:
            # Discord는 <url> 로 감싸야 링크 미리보기가 붙지 않는다
            lines.append(f"교환: <{url}>" if markdown else f"교환: {url}")
        blocks.append("\n".join(lines))
    return title, "\n\n".join(blocks)


# ── 채널 ────────────────────────────────────────────

def send_discord(url: str, title: str, body: str) -> None:
    content = f"🎁 **{title}**\n\n{body}\n\n<{SITE_URL}>"
    # Discord 메시지는 2000자 제한
    if len(content) > 2000:
        content = content[:1990] + "\n…"
    r = requests.post(url, json={"content": content, "allowed_mentions": {"parse": []}}, timeout=TIMEOUT)
    r.raise_for_status()


def send_telegram(token: str, chat_id: str, title: str, body: str) -> None:
    text = f"🎁 {title}\n\n{body}\n\n{SITE_URL}"
    if len(text) > 4096:
        text = text[:4090] + "\n…"
    r = requests.post(
        f"https://api.telegram.org/bot{token}/sendMessage",
        json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
        timeout=TIMEOUT,
    )
    r.raise_for_status()


def send_ntfy(topic: str, title: str, body: str) -> None:
    # 헤더 방식은 latin-1만 받으므로 한글 제목을 위해 JSON 방식으로 보낸다
    r = requests.post(
        "https://ntfy.sh/",
        json={"topic": topic, "title": title, "message": body,
              "click": SITE_URL, "tags": ["gift"]},
        timeout=TIMEOUT,
    )
    r.raise_for_status()


def notify(new: dict, names: dict, cur: dict, dry: bool) -> list[str]:
    """보낸 채널, 실패한 채널을 돌려준다."""
    plain_title, plain = build_text(new, names, cur, markdown=False)
    _, md = build_text(new, names, cur, markdown=True)

    channels = []
    if os.environ.get("DISCORD_WEBHOOK_URL"):
        channels.append(("discord", lambda: send_discord(os.environ["DISCORD_WEBHOOK_URL"], plain_title, md)))
    if os.environ.get("TELEGRAM_BOT_TOKEN") and os.environ.get("TELEGRAM_CHAT_ID"):
        channels.append(("telegram", lambda: send_telegram(
            os.environ["TELEGRAM_BOT_TOKEN"], os.environ["TELEGRAM_CHAT_ID"], plain_title, plain)))
    if os.environ.get("NTFY_TOPIC"):
        channels.append(("ntfy", lambda: send_ntfy(os.environ["NTFY_TOPIC"], plain_title, plain)))

    print(f"\n--- {plain_title} ---\n{plain}\n")
    if dry:
        print("(dry-run: 보내지 않음)")
        return []
    if not channels:
        print("설정된 알림 채널 없음")
        return []

    failed = []
    for name, send in channels:
        try:
            send()
            print(f"  {name}: 전송")
        except Exception as e:
            # 토큰이 URL에 들어가는 채널이 있어 예외 문구를 그대로 찍지 않는다
            print(f"  {name}: 실패 ({type(e).__name__})")
            failed.append(name)
    return failed


# ── Atom 피드 ───────────────────────────────────────

def iso(day: str) -> str:
    return f"{day}T09:00:00+09:00"


def build_feed(cur: dict, names: dict) -> str:
    entries = []
    for gid, info in cur.get("games", {}).items():
        for c in info.get("codes", []):
            if c.get("added"):
                entries.append((c["added"], gid, c, info.get("redeemUrl")))
    entries.sort(key=lambda e: (e[0], e[1], e[2]["code"]), reverse=True)
    entries = entries[:FEED_LIMIT]

    updated = iso(entries[0][0]) if entries else datetime.now(timezone.utc).isoformat(timespec="seconds")
    out = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="ko">',
        "  <title>서브컬쳐 타임라인 · 새 리딤 코드</title>",
        f'  <link href="{SITE_URL}"/>',
        f'  <link rel="self" href="{FEED_URL}"/>',
        f"  <id>{FEED_URL}</id>",
        f"  <updated>{updated}</updated>",
        "  <author><name>subculture-timeline</name></author>",
    ]
    for day, gid, c, url in entries:
        name = names.get(gid, gid)
        summary = code_line(c) + (f"\n교환: {url}" if url else "")
        out += [
            "  <entry>",
            "    <title>" + escape(f"[{name}] {c['code']}") + "</title>",
            f"    <id>tag:bizu.is-a.dev,2026:code/{escape(gid)}/{escape(c['code'].upper())}</id>",
            f'    <link href="{escape(url or SITE_URL)}"/>',
            f"    <updated>{iso(day)}</updated>",
            f"    <category term=\"{escape(gid)}\" label=\"{escape(name)}\"/>",
            f"    <summary>{escape(summary)}</summary>",
            "  </entry>",
        ]
    out.append("</feed>")
    return "\n".join(out) + "\n"


def write_feed(cur: dict, names: dict) -> None:
    xml = build_feed(cur, names)
    if FEED_FILE.exists() and FEED_FILE.read_text(encoding="utf-8") == xml:
        return
    tmp = FEED_FILE.with_name(FEED_FILE.name + ".tmp")
    tmp.write_text(xml, encoding="utf-8")
    os.replace(tmp, FEED_FILE)
    print(f"{FEED_FILE.relative_to(ROOT)} 갱신")


def main() -> int:
    ap = argparse.ArgumentParser(description="새 리딤 코드 알림 + Atom 피드 생성")
    ap.add_argument("--dry-run", action="store_true", help="보내지 않고 메시지만 출력")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--feed-only", action="store_true", help="피드만 쓰고 알리지 않는다")
    mode.add_argument("--base", help="이 커밋과 비교해 알리기만 한다 (피드는 쓰지 않는다)")
    args = ap.parse_args()

    if not CODES_FILE.exists():
        print("codes.json 없음. 종료.")
        return 0

    cur = load(CODES_FILE)
    names = game_names()
    if not args.base:
        write_feed(cur, names)
    if args.feed_only:
        return 0

    prev = load_previous(args.base or "HEAD")
    if not prev or not prev.get("games"):
        print("비교할 이전 codes.json 없음 — 알림 생략")
        return 0

    new = find_new(prev, cur)
    total = sum(len(v) for v in new.values())
    print(f"새 코드 {total}개")

    failed = notify(new, names, cur, args.dry_run) if new else []

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"new_codes={total}\n")
            f.write(f"notify_failed={','.join(failed)}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
