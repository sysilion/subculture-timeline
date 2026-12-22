#!/usr/bin/env python3
"""
data/games.json 에 쌓인 유령 중복 일정을 한 번 정리한다.

자동 갱신(update_data.py)과 같은 규칙을 쓰되, 지우기만 하고 추가·수정은 하지 않는다.
  - 1차 소스와 겹치는 fallback 소스 항목 (모든 게임)
  - --snapshot 으로 넘긴 소스의 현재 목록에 없는 예측 항목
확정 일정이 소스에서 빠진 이유는 스냅샷만으로 알 수 없으므로 지우지 않고 목록만 출력한다.

실행:
  python scripts/clean_games.py --dry-run
  python scripts/clean_games.py --snapshot umamusume=fresh.json --report removed.md
스냅샷은 그 게임 파서의 parse() 결과를 JSON 배열로 저장한 파일이다.
"""
import argparse, json, sys
from pathlib import Path

from update_data import (
    _group, drop_fallback_duplicates, entry_key, is_stale, load_games, save_games, today_kst,
)


def clean(entries: list, snapshot: list | None) -> tuple[list, list, list]:
    """(남길 항목, 지울 항목, 소스에 없지만 확실하지 않아 남긴 확정 항목)"""
    kept = drop_fallback_duplicates(entries)
    unsure = []
    if snapshot:
        fresh_keys = {entry_key(e) for e in snapshot}
        answered = {_group(e) for e in snapshot}
        stale = [e for e in kept if e.get("_auto") and entry_key(e) not in fresh_keys
                 and is_stale(e, answered, today_kst())]
        unsure = [e for e in stale if not e.get("tentative")]
        drop = {id(e) for e in stale if e.get("tentative")}
        kept = [e for e in kept if id(e) not in drop]
    kept_ids = {id(e) for e in kept}
    return kept, [e for e in entries if id(e) not in kept_ids], unsure


def line(e: dict) -> str:
    return f"{e.get('type')} | {e.get('start')} ~ {e.get('end')} | {e.get('title')} | {e.get('source')}"


def main() -> int:
    ap = argparse.ArgumentParser(description="games.json 의 유령 중복 일정 정리")
    ap.add_argument("--snapshot", action="append", default=[], metavar="게임=파일")
    ap.add_argument("--report", type=Path, help="지운 항목 목록을 마크다운으로 쓴다")
    ap.add_argument("--dry-run", action="store_true", help="저장하지 않는다")
    args = ap.parse_args()

    snapshots = {}
    for item in args.snapshot:
        gid, _, path = item.partition("=")
        snapshots[gid] = json.loads(Path(path).read_text(encoding="utf-8"))

    data = load_games()
    out = []
    total = 0
    for game in data["games"]:
        kept, removed, unsure = clean(game.get("entries", []), snapshots.get(game["id"]))
        for e in unsure:
            print(f"  ? [{game['id']}] 소스에 없지만 확정 일정이라 남김: {line(e)}")
        if not removed:
            continue
        print(f"[{game['id']}] {len(kept) + len(removed)} → {len(kept)} ({len(removed)}건 제거)")
        out += [f"### {game['id']} ({len(removed)}건)", ""] + [f"- {line(e)}" for e in removed] + [""]
        game["entries"] = kept
        total += len(removed)

    if args.report:
        args.report.write_text("\n".join(out), encoding="utf-8")
    if total and not args.dry_run:
        save_games(data)
    print(f"총 {total}건 제거{' (dry-run)' if args.dry_run else ''}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
