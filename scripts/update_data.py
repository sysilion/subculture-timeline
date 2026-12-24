#!/usr/bin/env python3
"""
서브컬쳐 게임 타임라인 — 배너/이벤트 일정 자동 갱신 스크립트
매일 GitHub Actions cron에서 실행 (UTC 00:00 = KST 09:00)

실행 방법:
  pip install -r scripts/requirements.txt
  python scripts/update_data.py
"""
import json, sys, os, re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).parent.parent
DATA_FILE = ROOT / "data" / "games.json"
TITLES_FILE = Path(__file__).parent / "titles_ko.json"

sys.path.insert(0, str(Path(__file__).parent))
from parsers import (
    genshin, game8 as g8, hoyoverse,
    nikke as nikke_parser, bluearchive as ba_parser,
    umamusume as uma_parser, endfield as ef_parser,
    limbus as limbus_parser, wuwa as wuwa_parser,
    nte as nte_parser, azurpromilia as azur_parser,
)
from parsers.base import PartialFailure

KST = timezone(timedelta(hours=9))

# GitHub Actions의 데이터센터 IP에서는 아래 소스가 차단되어 항상 0건이 된다.
# (game8은 2KB짜리 차단 페이지, nikke.gg는 429) 자동 갱신 대상에서 빼두고,
# 로컬에서 손으로 돌릴 때는 UPDATE_ALL=1 로 강제 실행한다.
CI_BLOCKED = {
    "wuwa":      "wuwatracker.com이 403, game8.co도 차단 페이지 반환",
    "mongil":    "game8.co가 데이터센터 IP에 차단 페이지 반환",
    "nikke":     "nikke.gg가 429(Too Many Requests) 반환",
}

# SYNC_PROXY(주거/사설망 출구)가 있으면 다시 뚫리는 소스.
# game8은 프록시를 거쳐도 202 Cloudflare 챌린지를 돌려주므로 제외 대상에 남긴다.
PROXY_UNBLOCKS = {"wuwa", "nikke"}

# 전체 일정이 아니라 일부(최근 패치노트 몇 편, 페이지별 표)만 읽는 소스.
# 이번 결과에 없다고 해서 취소되거나 날짜가 바뀐 일정이라고 볼 수 없다.
INCOMPLETE_SOURCES = {"nikke.gg", "game8.co"}

# 1차 소스가 죽었을 때만 쓰는 소스. 제목 표기가 달라 병합 키로는 중복이 걸러지지 않는다.
FALLBACK_SOURCES = {"paimon.moe", "game8.co"}

FORCE_ALL = os.environ.get("UPDATE_ALL") == "1"


def blocked_games() -> dict:
    """이번 실행에서 건너뛸 게임 목록."""
    if os.environ.get("SYNC_PROXY", "").strip():
        return {k: v for k, v in CI_BLOCKED.items() if k not in PROXY_UNBLOCKS}
    return CI_BLOCKED


def load_games() -> dict:
    # 한글·일본어 제목이 들어가므로 인코딩을 로케일에 맡기지 않는다
    with open(DATA_FILE, encoding="utf-8") as f:
        return json.load(f)


def load_titles() -> dict:
    """영어 소스의 제목 → 공식 한국어 제목. 공식 캘린더 이미지를 보고 채운다."""
    with open(TITLES_FILE, encoding="utf-8") as f:
        return json.load(f)


def localize(entries: list, titles: dict) -> None:
    """자동 항목의 영어 제목을 한국어로 바꾼다. 원래 제목은 영어 화면용으로 titleEn 에 남긴다.

    병합 키가 제목이므로 기존 항목과 새 항목 양쪽에 똑같이 적용해야 중복이 생기지 않는다.
    """
    for e in entries:
        ko = titles.get(e.get("title")) if e.get("_auto") else None
        if not ko:
            continue
        title, subtitle = ko if isinstance(ko, list) else (ko, "")
        e["titleEn"] = e["title"]
        e["title"] = title
        if subtitle:
            e["subtitle"] = subtitle


def drop_repeated_auto(entries: list) -> list:
    """소스가 제목의 구두점만 바꾸면 ("A — B" → "A: B") 한국어 제목이 같아진 자동 항목이 둘 남는다."""
    seen, out = set(), []
    for e in entries:
        key = entry_key(e)
        if e.get("_auto") and "titleEn" in e:
            if key in seen:
                continue
            seen.add(key)
        out.append(e)
    return out


def games_without_schedule(games: list) -> list[str]:
    """진행 중이거나 예정된 배너·이벤트가 하나도 없는 게임.

    파서가 지난 일정만 돌려줘도, 파서가 아예 없어도 화면은 똑같이 비어 보인다.
    """
    today = today_kst()
    return [g["id"] for g in games if g.get("enabled", True) and not any(
        e.get("type") != "version" and (span := _span(e)) and span[1] >= today
        for e in g.get("entries", []))]


def save_games(data: dict) -> None:
    """임시 파일에 쓴 뒤 교체 — 도중에 중단되어도 games.json이 깨지지 않는다."""
    tmp = DATA_FILE.with_name(DATA_FILE.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, DATA_FILE)


def entry_key(e: dict) -> str:
    """병합용 키. 수동 항목에 필드가 빠져 있어도 KeyError로 죽지 않게 한다."""
    return f"{e.get('title', '')}|{e.get('start', '')}"


def sanitize_text(s: str) -> str:
    if not s:
        return ""
    return re.sub(r'<[^>]+>', '', s).strip()


def today_kst() -> date:
    """일정 날짜는 KST 기준이다. 러너의 UTC 날짜로 비교하면 하루 어긋난다."""
    return datetime.now(KST).date()


def _group(e: dict) -> tuple:
    """소스가 '응답했다'고 볼 단위. 배너만 실패한 날 배너까지 지우지 않도록 유형을 나눈다."""
    return e.get("source", ""), e.get("type", "event")


def is_stale(e: dict, answered: set, today: date) -> bool:
    """소스가 응답했는데 이번 결과에 없는 자동 항목 e 를 버려도 되는지.

    예측 일정은 날짜가 바뀔 때마다 새 키로 들어오므로 옛 날짜가 유령으로 남는다.
    - 미확정(tentative): 끝난 것으로 보여도 실제로 열린 적이 없는 예측이므로 버린다
    - 확정: 아직 끝나지 않았는데 사라졌다면 날짜가 바뀌었거나 취소된 것이다.
      끝나는 날에는 소스가 먼저 내리기도 하므로 종료 당일부터는 지난 일정으로 보고 남긴다
    """
    if e.get("source") in INCOMPLETE_SOURCES or _group(e) not in answered:
        return False
    if e.get("tentative"):
        return True
    try:
        return date.fromisoformat(e.get("end", "")) > today
    except (TypeError, ValueError):
        return True


def _span(e: dict) -> tuple | None:
    try:
        return date.fromisoformat(e["start"]), date.fromisoformat(e["end"])
    except (KeyError, TypeError, ValueError):
        return None


def _is_banner(e: dict) -> bool:
    # paimon.moe 타임라인은 배너도 "… - Flins Banner" 라는 이벤트로 한 번 더 준다
    return e.get("type") == "banner" or e.get("title", "").endswith(" Banner")


def _norm_title(e: dict) -> str:
    return re.sub(r"[\W_]+", "", e.get("title", "").lower())


def drop_fallback_duplicates(entries: list) -> list:
    """1차 소스가 이미 담은 일정을 fallback 소스가 다른 제목으로 한 번 더 넣은 것을 뺀다.

    확실한 것만 뺀다.
    - 배너: 1차 소스에 같은 기간(±1일)의 배너가 있다
    - 이벤트: 기간(±1일)이 같고 한쪽 제목이 다른 쪽에 들어 있다
    - 언어가 달라 제목을 비교할 수 없으면, 기간이 똑같은 1차 이벤트가 fallback 이벤트보다
      적지 않을 때만 (적으면 1차 소스에 없는 이벤트가 섞여 있다)
    """
    auto = [e for e in entries if e.get("_auto") and _span(e)]
    primary = [e for e in auto if e.get("source") not in FALLBACK_SOURCES]
    fallback = [e for e in auto if e.get("source") in FALLBACK_SOURCES]
    if not primary or not fallback:
        return entries

    hangul = lambda e: bool(re.search(r"[가-힣]", e.get("title", "")))

    def near(a: dict, b: dict) -> bool:
        (s1, e1), (s2, e2) = _span(a), _span(b)
        return abs((s1 - s2).days) <= 1 and abs((e1 - e2).days) <= 1

    def covered(f: dict) -> bool:
        if _is_banner(f):
            return any(_is_banner(p) and near(f, p) for p in primary)
        events = [p for p in primary if not _is_banner(p)]
        name = _norm_title(f)
        for p in events:
            other = _norm_title(p)
            if near(f, p) and name and other and (name in other or other in name):
                return True
        same = [p for p in events if _span(p) == _span(f)]
        if not same or any(hangul(p) == hangul(f) for p in same):
            return False
        rivals = [x for x in fallback if not _is_banner(x) and _span(x) == _span(f)]
        return len(rivals) <= len(same)

    drop = {id(f) for f in fallback if covered(f)}
    return [e for e in entries if id(e) not in drop]


def merge_entries(existing: list, fresh: list, broken: list | None = None) -> tuple[list, int]:
    """
    기존 entries와 새로 파싱한 entries를 병합.
    - 수동 작성(_auto 없는) 항목 보존
    - 자동 항목은 title+start 키로 dedupe, 새 것으로 교체
    - 응답한 소스의 결과에서 사라진 예측·미종료 항목 제거 (is_stale)
    - 1차 소스와 겹치는 fallback 소스 항목 제거 (drop_fallback_duplicates)
    - 90일 이상 지난 자동 항목 제거

    broken: 이번에 일부만 읽힌 유형. 결과가 있어도 전체 목록이 아니므로 사라진 항목을 판단하지 않는다
    """
    today = today_kst()
    answered = {_group(e) for e in fresh if e.get("type", "event") not in (broken or [])}
    # fresh 항목 위생화
    for e in fresh:
        if "title" in e:
            e["title"] = sanitize_text(e["title"])
        if "subtitle" in e:
            e["subtitle"] = sanitize_text(e["subtitle"])

    # existing 항목 위생화 (기존 _auto 항목 내 잔존 태그 제거)
    for e in existing:
        if e.get("_auto"):
            if "title" in e:
                e["title"] = sanitize_text(e["title"])
            if "subtitle" in e:
                e["subtitle"] = sanitize_text(e["subtitle"])

    auto_fresh = {entry_key(e): e for e in fresh}
    manual_keys = {entry_key(e) for e in existing if not e.get("_auto")}

    kept = []
    for e in existing:
        if not e.get("_auto"):
            kept.append(e)  # 수동 항목은 항상 유지
            # 수동 항목과 같은 키의 fresh 항목이 있다면 중복 방지를 위해 제거
            auto_fresh.pop(entry_key(e), None)
            continue
        key = entry_key(e)
        if key in manual_keys:
            continue  # 수동 항목이 같은 키를 갖고 있으면 기존 자동 항목은 버린다
        if key in auto_fresh:
            kept.append(auto_fresh.pop(key))  # 갱신
        else:
            if is_stale(e, answered, today):
                continue
            # 오래된 자동 항목 제거 (90일 초과)
            try:
                end = date.fromisoformat(e.get("end", ""))
                if (today - end).days <= 90:
                    kept.append(e)
            except Exception:
                pass

    # 새로 발견된 항목 추가
    added = list(auto_fresh.values())
    kept = drop_fallback_duplicates(kept + added)
    kept_ids = {id(e) for e in kept}
    new_count = sum(1 for e in added if id(e) in kept_ids)

    # 타입 순서 정렬: version → banner → event
    order = {"version": 0, "banner": 1, "event": 2}
    kept.sort(key=lambda e: (order.get(e.get("type","event"), 2), e.get("start","9999")))

    return kept, new_count


def missing_types(existing: list, fresh: list) -> list[str]:
    """직전에는 있었는데 같은 소스가 이번에 하나도 주지 않은 유형.

    이벤트는 한동안 없을 수 있어 진행 중·예정 항목이 있었을 때만 본다.
    배너는 늘 열려 있으므로 끝난 것(90일 보관)만 남았어도 센다. 그래야 파서를 고칠 때까지 경고가 이어진다.
    """
    today = today_kst()
    sources = {e.get("source") for e in fresh}
    answered = {_group(e) for e in fresh}
    lost = set()
    for e in existing:
        span = _span(e)
        if (e.get("_auto") and e.get("source") in sources and _group(e) not in answered
                and span and (e.get("type") == "banner" or span[1] > today)):
            lost.add(e.get("type", "event"))
    return sorted(lost)


def report(attempted: list, failed: list, updated: list, total_new: int,
           skipped: list | None = None, partial: list | None = None,
           empty: list | None = None) -> None:
    """실행 결과를 콘솔과 GitHub Actions(output/summary)에 남긴다.

    파서가 조용히 0건을 반환해도 워크플로우가 초록불로 끝나던 문제를 막기 위해,
    실패 목록을 후속 스텝이 읽을 수 있는 형태로 내보낸다.
    """
    skipped = skipped or []
    partial = partial or []
    empty = empty or []
    if empty:
        print(f"\n⚠ 진행 중·예정 일정 없음 ({len(empty)}개): {', '.join(empty)}")
    if partial:
        print(f"\n⚠ 일부 섹션 실패 ({len(partial)}개): {', '.join(partial)}")
    if skipped:
        print(f"\n자동 갱신 제외 ({len(skipped)}개): {', '.join(skipped)}")
    if failed:
        print(f"⚠ 파싱 실패/무수확 ({len(failed)}/{len(attempted)}): {', '.join(failed)}")
    else:
        print(f"모든 파서 정상 ({len(attempted)}개)")

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as f:
            f.write(f"failed={','.join(failed)}\n")
            f.write(f"failed_count={len(failed)}\n")
            f.write(f"attempted_count={len(attempted)}\n")
            f.write(f"partial={','.join(partial)}\n")
            f.write(f"partial_count={len(partial)}\n")
            f.write(f"empty={','.join(empty)}\n")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write("## 배너/이벤트 자동 갱신\n\n")
            f.write(f"- 파서 실행: **{len(attempted)}개**\n")
            f.write(f"- 갱신된 게임: **{len(updated)}개** (신규 {total_new}건)\n")
            if skipped:
                f.write(f"- 제외(소스 차단): {', '.join(skipped)}\n")
            if partial:
                f.write(f"- ⚠ 일부 섹션 실패: **{', '.join(partial)}**\n")
            if empty:
                f.write(f"- ⚠ 진행 중·예정 일정 없음: **{', '.join(empty)}**\n")
            if failed:
                f.write(f"- ⚠ 결과 없음: **{', '.join(failed)}**\n")
            else:
                f.write("- ✅ 실패 없음\n")


def run():
    print("=== 배너/이벤트 자동 갱신 시작 ===")
    blocked = blocked_games()
    proxy = os.environ.get("SYNC_PROXY", "").strip()
    if proxy:
        # 자격증명이 로그에 남지 않도록 가린다
        print(f"프록시 경유: {re.sub(r'//[^@]*@', '//***@', proxy)}")
    data = load_games()
    titles = load_titles()
    today = str(date.today())
    total_new = 0
    updated_games = []
    failed_games = []
    attempted_games = []
    skipped_games = []
    partial_games = []   # "게임:섹션" — 일부만 실패해 나머지로 갱신한 것

    for game in data["games"]:
        gid = game["id"]

        if gid in blocked and not FORCE_ALL:
            print(f"\n[{gid}] 자동 갱신 제외 — {blocked[gid]}")
            skipped_games.append(gid)
            continue

        print(f"\n[{gid}] 파싱 중...")
        broken = []

        try:
            if gid == "genshin":
                # api.ennead.cc 우선, 실패 시 paimon.moe fallback
                fresh = hoyoverse.parse("genshin")
                if not fresh:
                    fresh = genshin.parse()
            elif gid == "starrail":
                fresh = hoyoverse.parse(gid)
            elif gid == "zzz":
                # api.ennead.cc가 zenless calendar를 한국어로 제공한다 (game8은 fallback)
                fresh = hoyoverse.parse(gid)
                if not fresh and gid in g8.GAME8_URLS:
                    fresh = g8.parse(gid, g8.GAME8_URLS[gid])
            elif gid == "nikke":
                fresh = nikke_parser.parse()
            elif gid == "bluearchive":
                fresh = ba_parser.parse()
            elif gid == "umamusume":
                fresh = uma_parser.parse()
            elif gid == "endfield":
                # game8 대신 위키 Cargo API (아시아 서버 = 한국 일정)
                fresh = ef_parser.parse()
            elif gid == "limbus":
                fresh = limbus_parser.parse()
            elif gid == "nte":
                # game8 대신 ntebuild.com의 schema.org 이벤트 캘린더
                fresh = nte_parser.parse()
            elif gid == "azurpromilia":
                fresh = azur_parser.parse()
            elif gid == "wuwa":
                # wuwatracker 타임라인(JSON 페이로드), game8은 fallback
                fresh = wuwa_parser.parse()
                if not fresh and gid in g8.GAME8_URLS:
                    fresh = g8.parse(gid, g8.GAME8_URLS[gid])
            elif gid in g8.GAME8_URLS:
                fresh = g8.parse(gid, g8.GAME8_URLS[gid])
            else:
                print(f"  [{gid}] 파서 없음, 건너뜀")
                continue
            attempted_games.append(gid)
        except PartialFailure as e:
            attempted_games.append(gid)
            fresh, broken = e.entries, e.failed
        except Exception as e:
            print(f"  [{gid}] 파서 예외: {e}")
            failed_games.append(gid)
            continue

        if not fresh:
            print(f"  [{gid}] 결과 없음")
            failed_games.append(gid)
            continue

        before = json.dumps(game.get("entries", []), ensure_ascii=False)
        localize(game.get("entries", []), titles.get(gid, {}))
        game["entries"] = drop_repeated_auto(game.get("entries", []))
        localize(fresh, titles.get(gid, {}))

        broken = sorted(set(broken) | set(missing_types(game.get("entries", []), fresh)))
        partial_games += [f"{gid}:{name}" for name in broken]

        new_entries, new_count = merge_entries(game.get("entries", []), fresh, broken)
        # 항목 수가 같아도 내용(이미지·설명 등)이 바뀌었을 수 있다
        if json.dumps(new_entries, ensure_ascii=False) != before:
            game["entries"] = new_entries
            updated_games.append(gid)
            total_new += new_count
            print(f"  [{gid}] 항목 갱신: 총 {len(new_entries)}개 (+{new_count} 신규)")

    report(attempted_games, failed_games, updated_games, total_new, skipped_games, partial_games,
           games_without_schedule(data["games"]))

    if not updated_games:
        print("\n변경 없음. 종료.")
        return False

    data["meta"]["lastUpdated"] = today
    data["meta"]["autoUpdated"] = today

    save_games(data)

    print(f"\n=== 갱신 완료: {len(updated_games)}개 게임, {total_new}개 신규 항목 ===")
    print(f"업데이트된 게임: {', '.join(updated_games)}")
    return True


if __name__ == "__main__":
    run()  # 종료 코드는 항상 0 — 커밋 여부는 Actions가 git diff로 판단한다
    sys.exit(0)
