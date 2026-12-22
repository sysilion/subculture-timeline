#!/usr/bin/env python3
"""
서브컬쳐 게임 타임라인 — Twitch·Kick·치지직 드롭스 캠페인 수집 스크립트

ttvdrops.lovinator.space 가 공개하는 MCP 서버(읽기 전용, 인증 없음)에
JSON-RPC 로 직접 묻는다. games.json 의 게임마다 영문·한글 이름으로 캠페인을 찾고,
캠페인마다 보상 목록을 받아 data/drops.json 에 쓴다.

실행 방법:
  python scripts/update_drops.py
"""
import json, os, re, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).parent.parent
GAMES_FILE = ROOT / "data" / "games.json"
DROPS_FILE = ROOT / "data" / "drops.json"

SITE = "https://ttvdrops.lovinator.space"
MCP_URL = f"{SITE}/mcp"
SOURCE = "ttvdrops.lovinator.space"
KST = timezone(timedelta(hours=9))

# 끝난 캠페인도 타임라인 과거 구간에 보이도록 이만큼은 남긴다
KEEP_ENDED_DAYS = 30

HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "User-Agent": "Mozilla/5.0 (compatible; drops-sync/1.0)",
}


class SourceDown(Exception):
    """MCP 서버가 응답하지 않거나 형식이 깨졌다."""


_rpc_id = 0


def call_tool(name: str, args: dict) -> dict:
    global _rpc_id
    _rpc_id += 1
    body = {"jsonrpc": "2.0", "id": _rpc_id, "method": "tools/call",
            "params": {"name": name, "arguments": args}}
    try:
        r = requests.post(MCP_URL, json=body, headers=HEADERS, timeout=30)
        r.raise_for_status()
        res = r.json()["result"]
    except (requests.RequestException, ValueError, KeyError) as e:
        raise SourceDown(f"{name}: {e}") from e
    if res.get("isError"):
        # 잘못된 인자 같은 개별 오류. 서버는 살아 있다.
        raise ValueError(res["content"][0]["text"])
    data = res.get("structuredContent")
    if data is None:
        data = json.loads(res["content"][0]["text"])
    return data


def norm(s: str) -> str:
    return re.sub(r"[\s:_\-]+", "", (s or "").lower())


def name_candidates(game: dict) -> list[str]:
    """ttvdrops 의 게임명 검색어. 서버가 부분 일치(icontains)로 찾는다.

    치지직은 '명조:워더링 웨이브'처럼 띄어쓰기가 달라 짧은 이름(name)도 같이 넣는다.
    엉뚱한 게임이 걸리면 games.json 에 dropsNames 를 두어 덮어쓴다.
    """
    if game.get("dropsNames"):
        return list(game["dropsNames"])
    seen, out = set(), []
    for n in (game.get("nameEn"), game.get("nameKo"), game.get("name")):
        if n and n not in seen:
            seen.add(n)
            out.append(n)
    return out


def parse_iso(s: str | None) -> datetime | None:
    if not s:
        return None
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def cover_url(u: str) -> str:
    """치지직 배너처럼 외부 https 이미지만 쓴다.

    ttvdrops 가 보관한 Twitch 캠페인 이미지(/media/...)는 160px 정사각형이고
    상당수가 기본 상자 아이콘이라 모달 커버로 늘리면 깨져 보인다.
    개인 서버에 방문자 트래픽을 핫링크로 얹지 않으려는 이유도 있다.
    """
    return u if (u or "").startswith("https://") else ""


REQ_RE = re.compile(r"Watch (\d+) minutes?")
SUB_RE = re.compile(r"Requires (\d+) subscriptions?")


def reward(r: dict) -> dict:
    req = r.get("requirement") or ""
    out = {"name": r["name"]}
    if m := REQ_RE.search(req):
        out["minutes"] = int(m.group(1))
    if m := SUB_RE.search(req):
        out["subs"] = int(m.group(1))
    return out


def to_entry(summary: dict, detail: dict | None) -> dict | None:
    s, e = parse_iso(summary.get("starts_at")), parse_iso(summary.get("ends_at"))
    if not s or not e:
        return None
    # ...59.999 로 끝나는 종료 시각은 초 단위로 내린다
    e = e.replace(microsecond=0)
    s_kst, e_kst = s.astimezone(KST), e.astimezone(KST)
    item = {
        "id": f"{summary['platform']}:{summary['id']}",
        "platform": summary["platform"],
        "name": summary["name"],
        "start": s_kst.date().isoformat(),
        "end": e_kst.date().isoformat(),
        "startAt": s_kst.isoformat(),
        "endAt": e_kst.isoformat(),
        "url": summary.get("url", ""),
    }
    if detail:
        if img := cover_url(detail.get("image_url", "")):
            item["image"] = img
        if detail.get("description"):
            item["description"] = detail["description"].strip()
        item["rewards"] = [reward(r) for r in detail.get("rewards", [])]
    return item


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_drops(payload: dict) -> None:
    """임시 파일에 쓴 뒤 교체 — 도중에 끊겨도 drops.json이 깨지지 않는다."""
    tmp = DROPS_FILE.with_name(DROPS_FILE.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, DROPS_FILE)


def main() -> int:
    try:
        return collect()
    except Exception as e:
        # 서버가 죽은 것이든 응답 형식이 바뀐 것이든 기존 파일을 그대로 두고 드러낸다.
        # 빈 목록으로 덮으면 화면에서 통째로 사라진다.
        print(f"드롭스 수집 실패 — 기존 drops.json 유지: {type(e).__name__}: {e}", file=sys.stderr)
        out = os.environ.get("GITHUB_OUTPUT")
        if out:
            with open(out, "a", encoding="utf-8") as f:
                f.write("drops_failed=1\n")
        return 1


def collect() -> int:
    games = load_json(GAMES_FILE).get("games", [])
    old = load_json(DROPS_FILE)
    old_by_id = {d["id"]: d for lst in old.get("games", {}).values() for d in lst}

    now = datetime.now(timezone.utc)
    since = (now - timedelta(days=KEEP_ENDED_DAYS)).date().isoformat()

    result: dict[str, list] = {}
    claimed: set[str] = set()   # 한 캠페인이 두 게임에 붙지 않게
    for g in games:
        found: dict[str, dict] = {}
        for n in name_candidates(g):
            res = call_tool("search_drops", {"game": n, "ends_after": since, "limit": 100})
            for it in res["items"]:
                key = f"{it['platform']}:{it['id']}"
                if key not in claimed:
                    found[key] = it
        entries = []
        for key, it in found.items():
            prev = old_by_id.get(key)
            ended = (parse_iso(it.get("ends_at")) or now) < now
            # 끝난 캠페인은 보상이 더 바뀌지 않는다. 이미 받아 둔 상세를 쓴다.
            if ended and prev and "rewards" in prev:
                detail = None
                entry = to_entry(it, None)
                if entry:
                    for k in ("image", "description", "rewards"):
                        if k in prev:
                            entry[k] = prev[k]
            else:
                try:
                    detail = call_tool("get_drop", {"platform": it["platform"], "id": it["id"]})
                except ValueError as e:
                    print(f"  ! {key} 상세 실패: {e}", file=sys.stderr)
                    detail = None
                entry = to_entry(it, detail)
            if entry:
                entries.append(entry)
                claimed.add(key)
        entries.sort(key=lambda d: (d["startAt"], d["name"]))
        if entries:
            result[g["id"]] = entries
        print(f"{g['id']:14s} {len(entries)}건")

    # 0건인데 아직 보여 줄 캠페인이 남아 있다면 검색이 깨진 것이다.
    # 남은 것이 모두 보관 기간을 넘겼다면 정말로 비게 된 것이므로 그대로 비운다.
    if not result and any(d.get("end", "") > since for d in old_by_id.values()):
        raise SourceDown("검색 결과가 0건")

    payload = {
        "updated": now.astimezone(KST).isoformat(timespec="seconds"),
        "source": SOURCE,
        "games": result,
    }
    # 내용이 같으면 갱신 시각만 바뀐 커밋이 매일 쌓이지 않게 파일을 건드리지 않는다
    if old.get("games") == result:
        print("변경 없음")
        return 0
    save_drops(payload)
    print(f"저장: {DROPS_FILE.relative_to(ROOT)} ({sum(map(len, result.values()))}건)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
