#!/usr/bin/env python3
"""
서브컬쳐 게임 타임라인 — 게임별 리딤 코드 자동 수집 스크립트
update_data.py와 같은 주기로 GitHub Actions에서 실행된다.

실행 방법:
  pip install -r scripts/requirements.txt
  python scripts/update_codes.py
"""
import json, os, sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).parent.parent
GAMES_FILE = ROOT / "data" / "games.json"
CODES_FILE = ROOT / "data" / "codes.json"

sys.path.insert(0, str(Path(__file__).parent))
from parsers.codes import arca, hoyo, pockettactics as pt

# 웹 교환 페이지가 있는 게임만 링크를 둔다. 나머지는 게임 안에서만 입력할 수 있다.
REDEEM_URLS = {
    "genshin":  "https://genshin.hoyoverse.com/ko/gift",
    "starrail": "https://hsr.hoyoverse.com/gift",
    "zzz":      "https://zenless.hoyoverse.com/redemption",
}

# 게임별 수집기 (소스 이름, 파서). 앞에 둔 소스의 보상 문구가 우선한다.
# 아카라이브 공지는 보상이 한국어이고 기한이 적혀 있어 맨 앞에 둔다.
ARCA = (arca.SOURCE, arca.parse)
HOYO = (hoyo.SOURCE, hoyo.parse)
PT   = (pt.SOURCE, pt.parse)

COLLECTORS = {
    "genshin":     [ARCA, HOYO, PT],
    "starrail":    [ARCA, HOYO, PT],
    "zzz":         [ARCA, HOYO, PT],
    "wuwa":        [ARCA, PT],
    "nikke":       [ARCA, PT],
    "bluearchive": [PT],
    "umamusume":   [PT],
    "endfield":    [PT],
    "nte":         [ARCA, PT],
    "aniimo":      [ARCA, PT],
    "mongil":      [ARCA, PT],
    "trickcal":    [ARCA],
    "petitplanet": [ARCA, HOYO],
    "silverpalace": [ARCA],
}

# 코드가 있던 소스가 갑자기 0건(또는 대부분 누락)을 주면 전부 만료됐다기보다 파서가 깨졌을
# 가능성이 크다. 이만큼의 날 동안 계속 같은 결과일 때만 만료로 받아들인다.
HOLD_DAYS = 7
# 코드가 이만큼은 있던 소스에서 절반 넘게 사라졌을 때도 같은 방식으로 보류한다.
BULK_MIN = 5

# pockettactics.com이 데이터센터 IP를 막을 경우를 대비해 프록시 유무를 기록해 둔다.
PROXY = os.environ.get("SYNC_PROXY", "").strip()


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_codes(data: dict) -> None:
    """임시 파일에 쓴 뒤 교체 — 도중에 끊겨도 codes.json이 깨지지 않는다."""
    tmp = CODES_FILE.with_name(CODES_FILE.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, CODES_FILE)


def collect(game_id: str) -> tuple[list[dict], dict[str, int]]:
    """게임 하나의 코드를 모은다. (코드 목록, 이번에 응답한 소스 → 건수)"""
    merged: dict[str, dict] = {}
    answered: dict[str, int] = {}

    for source, fn in COLLECTORS.get(game_id, []):
        try:
            got = fn(game_id)
        except Exception as e:
            print(f"  [{game_id}] {source} 실패: {e}")
            continue
        answered[source] = len(got)
        for item in got:
            key = item["code"].upper()
            # 먼저 들어온 소스를 신뢰한다. 보상·기한이 비어 있을 때만 뒷 소스로 채운다.
            if key in merged:
                for field in ("reward", "expires"):
                    if not merged[key].get(field) and item.get(field):
                        merged[key][field] = item[field]
                continue
            merged[key] = dict(item)

    return list(merged.values()), answered


def hold_sources(existing: list, fresh: list, answered: dict[str, int],
                 state: dict, now: str) -> tuple[set[str], dict]:
    """코드가 의심스럽게 사라져 삭제를 보류할 소스와, 다음 실행에 넘길 보류 기록.

    기록은 {소스: {"days": 그런 결과를 본 날 수, "last": 마지막으로 본 날}} 이다.
    소스가 응답조차 하지 않은 날은 판단할 근거가 없으므로 기록을 그대로 둔다.
    """
    seen = {c["code"].upper() for c in fresh}
    held: set[str] = set()
    next_state: dict = {k: v for k, v in state.items() if k not in answered}

    for source, count in answered.items():
        had = [c for c in existing if c.get("source") == source and not c.get("expires")]
        lost = [c for c in had if c.get("code", "").upper() not in seen]
        bulk = len(had) >= BULK_MIN and len(lost) * 2 > len(had)
        if not lost or not (count == 0 or bulk):
            continue
        prev = state.get(source, {})
        # 하루에 여러 번 돌려도 하루로 센다
        days = prev.get("days", 0) + (prev.get("last") != now)
        if days > HOLD_DAYS:
            continue
        held.add(source)
        next_state[source] = {"days": days, "last": now}
    return held, next_state


def merge(existing: list, fresh: list, today: str, answered: set[str]) -> list[dict]:
    """
    기존 목록과 새로 수집한 목록을 합친다.
    - 기한(expires)이 지난 코드는 출처와 상관없이 지운다
    - 기한이 있는 코드는 소스에서 사라져도 기한까지 남긴다
    - 기한이 없는 코드는 응답한 소스에서 빠지면 만료된 것으로 보고 지운다 (손으로 넣은 것도 같다)
    - 출처(source)가 없는 손 입력 코드는 판단할 소스가 없으므로 남긴다
    - 이미 알던 코드는 처음 본 날짜(added)와 기한을 유지한다
    - 이번에 응답하지 않은 소스의 코드는 판단할 근거가 없으므로 그대로 둔다
      (소스 한 곳이 잠깐 죽었다고 그쪽 코드가 통째로 사라지면 안 된다)
    """
    # 기한 판정 기준일. 첫 수집(today="")이어도 기한은 실제 날짜로 비교한다.
    now = today or str(date.today())
    alive = lambda c: not c.get("expires") or c["expires"] >= now

    known = {c.get("code", "").upper(): c for c in existing}
    out: list[dict] = []

    for item in fresh:
        key = item["code"].upper()
        prev = known.get(key) or {}
        entry = {
            "code":   item["code"],
            "reward": item.get("reward", "") or prev.get("reward", ""),
            "source": item.get("source", ""),
            "added":  prev.get("added", today),
            "_auto":  True,
        }
        expires = item.get("expires") or prev.get("expires", "")
        if expires:
            entry["expires"] = expires
        if alive(entry):
            out.append(entry)

    seen = {c["code"].upper() for c in fresh}
    for c in existing:
        if c.get("code", "").upper() in seen or not alive(c):
            continue
        if c.get("expires") or not c.get("source") or c.get("source") not in answered:
            out.append(c)

    # 최근에 추가된 코드가 위로 온다
    out.sort(key=lambda c: (c.get("added", ""), c.get("code", "")), reverse=True)
    return out


def report(failed: list, empty: list, counts: dict, emptied: list) -> None:
    """failed: 응답이 없거나 삭제를 보류한 소스, emptied: 코드가 있다가 이번에 비게 된 게임"""
    total = sum(counts.values())
    print(f"\n수집 완료: {len(counts)}개 게임, 코드 {total}개")
    if empty:
        print(f"코드 없음: {', '.join(empty)}")
    if failed:
        print(f"⚠ 소스 응답 없음·이상 ({len(failed)}개): {', '.join(failed)}")
    if emptied:
        print(f"⚠ 코드가 모두 사라짐: {', '.join(emptied)}")

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"codes_failed={','.join(failed)}\n")
            f.write(f"codes_failed_count={len(failed)}\n")
            f.write(f"codes_emptied={','.join(emptied)}\n")
            f.write(f"codes_total={total}\n")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write("\n## 리딤 코드 수집\n\n")
            f.write(f"- 수집한 코드: **{total}개** ({len(counts)}개 게임)\n")
            if empty:
                f.write(f"- 코드 없음: {', '.join(empty)}\n")
            if failed:
                f.write(f"- ⚠ 소스 응답 없음·이상: **{', '.join(failed)}**\n")
            if emptied:
                f.write(f"- ⚠ 코드가 모두 사라짐: **{', '.join(emptied)}**\n")


def run() -> bool:
    print("=== 리딤 코드 수집 시작 ===")
    if PROXY:
        print("프록시 설정 감지 — 차단 소스도 시도한다")

    games = load_json(GAMES_FILE)
    prev = load_json(CODES_FILE)
    prev_games = prev.get("games", {})

    # 첫 수집에서는 전부 오늘 처음 본 코드가 되어 화면이 NEW 배지로 뒤덮인다.
    # 기준이 될 이전 목록이 없으면 수집일을 비워 두고, 다음 실행부터 기록한다.
    now = str(date.today())
    today = now if prev_games else ""
    result: dict[str, dict] = {}
    failed, empty, emptied, counts = [], [], [], {}

    for game in games.get("games", []):
        gid = game["id"]
        if gid not in COLLECTORS:
            # 수집기가 없는 게임도 손으로 넣은 코드는 그대로 남긴다
            if prev_games.get(gid, {}).get("codes"):
                result[gid] = prev_games[gid]
            continue

        print(f"\n[{gid}] 코드 수집 중...")
        existing = prev_games.get(gid, {}).get("codes", [])
        fresh, answered = collect(gid)

        if not answered:
            # 소스가 전부 죽었을 때 기존 목록을 지우면 화면이 빈다. 그대로 둔다.
            failed.append(gid)
            if existing:
                result[gid] = prev_games[gid]
            continue

        held, state = hold_sources(existing, fresh, answered,
                                   prev_games.get(gid, {}).get("held", {}), now)
        for source in sorted(held):
            print(f"  [{gid}] {source}: 있던 코드가 대부분 사라져 삭제를 보류한다"
                  f" ({state[source]['days']}/{HOLD_DAYS}일)")
            failed.append(f"{gid}:{source}")

        codes = merge(existing, fresh, today, set(answered) - held)
        if not codes:
            (emptied if existing else empty).append(gid)
            continue

        entry = {"codes": codes}
        if state:
            entry["held"] = state
        url = REDEEM_URLS.get(gid)
        if url:
            entry["redeemUrl"] = url
        result[gid] = entry
        counts[gid] = len(codes)

    report(failed, empty, counts, emptied)

    data = {
        "meta": {
            "lastUpdated": today,
            "note": "리딤 코드는 지역·계정 조건에 따라 사용할 수 없을 수 있습니다.",
        },
        "games": result,
    }

    if prev.get("games") == result:
        print("\n변경 없음. 종료.")
        return False

    save_codes(data)
    print(f"\n=== {CODES_FILE.relative_to(ROOT)} 갱신 완료 ===")
    return True


if __name__ == "__main__":
    run()  # 종료 코드는 항상 0 — 커밋 여부는 Actions가 git diff로 판단한다
    sys.exit(0)
