/**
 * timeline.js — 타임라인 렌더링 엔진
 * 게임 데이터(games.json)를 받아 가로형 Gantt 타임라인을 DOM에 그린다.
 */

'use strict';

const Timeline = (() => {

  /* ── 설정 ── */
  const CFG = {
    dayPx: 28,           // 1일당 픽셀 (CSS --day-px와 동기화)
    pastDays: 30,        // 오늘 기준 과거 표시 일수
    futureDays: 60,      // 오늘 기준 미래 표시 일수
    rowH: 44,            // 행 높이 (레인이 하나일 때)
    laneH: 32,           // 겹친 일정을 나눠 담는 레인 높이
    rulerH: 52,          // 눈금자 높이
    labelW: 120,         // 게임 이름 컬럼 너비
  };

  /* ── 화면 폭별 치수 ──
     바 좌표를 JS가 계산하므로 CSS 미디어쿼리로 --day-px를 바꾸면 계산과 어긋난다.
     치수는 여기서 정하고 CSS 변수는 updateCSSVars()로 파생시킨다. */
  const METRICS = [
    { maxWidth: 600,      dayPx: 20, labelW: 76,  rowH: 38, laneH: 28 },
    { maxWidth: 1024,     dayPx: 24, labelW: 100, rowH: 42, laneH: 30 },
    { maxWidth: Infinity, dayPx: 28, labelW: 120, rowH: 44, laneH: 32 },
  ];

  /* ── 행 높이(밀도) ── 화면 폭 기준 치수에 배율을 곱한다 ── */
  const DENSITY = { compact: 0.72, normal: 1, roomy: 1.4 };
  let density = 'normal';
  try {
    const saved = localStorage.getItem('tl-density');
    if (saved && DENSITY[saved]) density = saved;
  } catch (e) {}

  function applyResponsiveMetrics() {
    const m = METRICS.find(x => window.innerWidth <= x.maxWidth);
    const k = DENSITY[density] || 1;
    const rowH  = Math.round(m.rowH * k);
    const laneH = Math.round(m.laneH * k);
    const changed = CFG.dayPx !== m.dayPx || CFG.labelW !== m.labelW
                 || CFG.rowH !== rowH || CFG.laneH !== laneH;
    CFG.dayPx = m.dayPx;
    CFG.labelW = m.labelW;
    CFG.rowH = rowH;
    CFG.laneH = laneH;
    return changed;
  }

  function setupDensityControl() {
    const sel = document.getElementById('density-select');
    if (!sel) return;
    sel.value = density;
    sel.addEventListener('change', () => {
      if (!DENSITY[sel.value]) return;
      density = sel.value;
      try { localStorage.setItem('tl-density', density); } catch (e) {}
      applyResponsiveMetrics();
      updateCSSVars();
      renderRuler();
      renderGames();
      renderTodayLine();
    });
  }

  let data = null;
  let today = null;

  // 바 엘리먼트 → { game, entry, key } (DOM에 JSON을 직렬화해 두지 않기 위한 참조 테이블)
  const barData  = new WeakMap();
  // 안정 키 → 바 엘리먼트 (상세 패널에서 O(1) 조회)
  const barIndex = new Map();
  let startDate = null;
  let totalDays = 0;

  /* ── 날짜 유틸 ── */
  const D = {
    parse(s) {
      const [y, m, d] = s.split('-').map(Number);
      return new Date(y, m - 1, d);
    },
    fmt(d) {
      return `${d.getFullYear()}.${String(d.getMonth()+1).padStart(2,'0')}.${String(d.getDate()).padStart(2,'0')}`;
    },
    fmtShort(d) {
      return `${d.getMonth()+1}/${d.getDate()}`;
    },
    addDays(d, n) {
      const r = new Date(d);
      r.setDate(r.getDate() + n);
      return r;
    },
    diffDays(a, b) {
      return Math.round((b - a) / 86400000);
    },
    monthName(d) {
      const names = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return names[d.getMonth()];
    },
    monthNameKo(d) {
      return `${d.getFullYear()}년 ${d.getMonth()+1}월`;
    },
  };

  /* ── 게임별 '오늘' ── */
  // 일정 날짜는 KST 날짜만 담는다. 게임은 저마다 일일 초기화 시각(resetHour, KST 시)에
  // 하루가 넘어가므로, 초기화 전 새벽은 아직 전날로 본다 (원신 05시 → 04:59까지는 어제).
  // resetHour가 없는 게임과 눈금·오늘선은 KST 자정 기준이다.
  const KST_OFFSET_H = 9;
  function gameToday(game) {
    const h = game && Number.isFinite(game.resetHour) ? game.resetHour : 0;
    const k = new Date(Date.now() + (KST_OFFSET_H - h) * 3600000);
    return new Date(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate());
  }

  /* ── 종료 시각 · 카운트다운 ── */
  // 파서가 정확한 종료 시각(endAt, ISO 8601)을 주면 그것을 쓴다.
  // 날짜만 있으면 종료일 당일까지 진행으로 치고, 마감은 다음 날 게임의 초기화 시각(KST)으로 잡는다.
  const endMsCache = new WeakMap();
  function entryEndMs(entry, game) {
    if (endMsCache.has(entry)) return endMsCache.get(entry);
    const ms = calcEndMs(entry, game);
    endMsCache.set(entry, ms);
    return ms;
  }

  function calcEndMs(entry, game) {
    if (entry.endAt) {
      const ms = Date.parse(entry.endAt);
      // 59초로 끝나는 마감은 다음 초 정각에 끝난 것으로 본다
      if (Number.isFinite(ms)) return ms % 60000 === 59000 ? ms + 1000 : ms;
    }
    const [y, m, d] = entry.end.split('-').map(Number);
    const h = game && Number.isFinite(game.resetHour) ? game.resetHour : 0;
    return Date.UTC(y, m - 1, d + 1, h - KST_OFFSET_H);
  }

  function isEnded(entry, game) {
    return Date.now() >= entryEndMs(entry, game);
  }

  // epoch ms → 그 순간의 KST 날짜 (D.parse와 같은 로컬 자정 Date)
  function kstDate(ms) {
    const k = new Date(ms + KST_OFFSET_H * 3600000);
    return new Date(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate());
  }

  function fmtKstTime(ms) {
    const k = new Date(ms + KST_OFFSET_H * 3600000);
    const pad = n => String(n).padStart(2, '0');
    return `${k.getUTCFullYear()}.${pad(k.getUTCMonth() + 1)}.${pad(k.getUTCDate())} ` +
      `${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())} KST`;
  }

  function fmtCountdown(ms) {
    if (ms <= 0) return t('countdownEnded', '종료됨');
    const sec = Math.floor(ms / 1000);
    const days = Math.floor(sec / 86400);
    const pad = n => String(n).padStart(2, '0');
    const hms = `${pad(Math.floor(sec % 86400 / 3600))}:${pad(Math.floor(sec % 3600 / 60))}:${pad(sec % 60)}`;
    return days > 0
      ? t('countdownFmt', '{d}일 {hms}').replace('{d}', days).replace('{hms}', hms)
      : hms;
  }

  /* ── 현재 시각(KST) + 목록형 카운트다운, 1초마다 갱신 ── */
  // 탭을 켜둔 채 날짜가 넘어가면 오늘선·눈금·상태가 전날 기준으로 남는다.
  // KST 날짜가 바뀌면 전부 다시 그리고, 게임별 초기화 시각이 지나면 상태만 갱신한다.
  let dayKey = '';
  function currentDayKey() {
    return [gameToday(null), ...data.games.map(g => gameToday(g))].map(d => d.getTime()).join();
  }
  function syncDay() {
    const key = currentDayKey();
    if (!dayKey) { dayKey = key; return false; }
    if (key === dayKey) return false;
    const kstChanged = key.split(',')[0] !== dayKey.split(',')[0];
    dayKey = key;
    if (kstChanged) {
      today = gameToday(null);
      setRange(CFG.pastDays, CFG.futureDays);   // 리스트 뷰도 renderGames → applySearch가 다시 그린다
    } else {
      tooltipCache.clear();
      syncEndedBars();
      if (currentView !== 'gantt') renderListView();
    }
    return true;
  }

  // 정확한 마감 시각(endAt)은 하루 중간에도 지나가므로 간트 바의 종료 표시를 따로 맞춘다
  function syncEndedBars() {
    let changed = false;
    barIndex.forEach(bar => {
      const rec = barData.get(bar);
      if (!rec) return;
      const ended = isEnded(rec.entry, rec.game);
      if (ended !== bar.classList.contains('is-ended')) {
        bar.classList.toggle('is-ended', ended);
        changed = true;
      }
    });
    if (changed) tooltipCache.clear();
  }

  function startClock() {
    const clockEl = document.getElementById('now-clock');
    let ticks = 0;
    const tick = () => {
      if (clockEl) {
        const k = new Date(Date.now() + KST_OFFSET_H * 3600000);
        const pad = n => String(n).padStart(2, '0');
        const wd = (WEEKDAYS[curLang()] || WEEKDAYS.ko)[k.getUTCDay()];
        clockEl.textContent = `${t('nowLabel', '현재')} ${k.getUTCFullYear()}.${pad(k.getUTCMonth() + 1)}.${pad(k.getUTCDate())} (${wd}) ` +
          `${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}:${pad(k.getUTCSeconds())} KST`;
      }
      if (data && syncDay()) return;
      if (currentView === 'gantt') {
        if (++ticks % 10 === 0) syncEndedBars();
        return;
      }
      const now = Date.now();
      let expired = false;
      document.querySelectorAll('#list-container .list-countdown').forEach(el => {
        const left = Number(el.dataset.end) - now;
        el.textContent = `⏳ ${fmtCountdown(left)}`;
        el.classList.toggle('soon', left < 86400000);
        if (left <= 0) expired = true;
      });
      // 마감이 지나면 진행중 → 종료 그룹으로 옮겨야 하므로 목록을 다시 그린다
      if (expired) renderListView();
    };
    tick();
    // 숨겨진 탭에서는 그리지 않는다. 다시 보일 때 한 번에 따라잡는다(날짜 넘어감 포함).
    setInterval(() => { if (!document.hidden) tick(); }, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }

  /* ── 날짜 → X픽셀 (ruler-dates 기준) ── */
  function dateToX(date) {
    const diff = D.diffDays(startDate, date);
    return diff * CFG.dayPx;
  }

  /* ── 초기화 ── */
  async function init() {
    // 스켈레톤 표시
    const skeleton = document.getElementById('skeleton-container');
    if (skeleton) skeleton.classList.remove('hidden');

    try {
      const res = await fetch('data/games.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (e) {
      console.error('games.json 로드 실패:', e);
      data = null;
      if (skeleton) skeleton.classList.add('hidden');
      // 빈 화면과 '로딩 중...'만 남지 않도록 실패를 알린다
      const msg = t('loadFailed', '일정 데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.');
      const luEl = document.getElementById('last-updated');
      if (luEl) luEl.textContent = msg;
      const rows = document.getElementById('game-rows');
      if (rows) {
        const err = document.createElement('div');
        err.className = 'list-empty';
        err.setAttribute('role', 'alert');
        err.textContent = msg;
        rows.appendChild(err);
      }
      return;
    }

    applyResponsiveMetrics();

    // 오늘 날짜 (KST 자정 기준). 게임별 판정은 gameToday(game)을 쓴다.
    today = gameToday(null);

    // 표시 범위
    startDate = D.addDays(today, -CFG.pastDays);
    totalDays = CFG.pastDays + CFG.futureDays + 1;

    renderLastUpdated();

    // 코드 목록은 타임라인과 별개 파일이다. 실패해도 나머지는 그대로 그린다.
    await loadCodes();
    // 드롭스도 별도 파일이다. 받아서 각 게임 일정에 'drop' 타입으로 끼워 넣는다.
    await loadDrops();

    applyHashState();
    restoreOrder();
    buildFilters();
    applyHashFilters();
    setupSearch();
    setupBulkFilters();
    renderRuler();
    renderGames();
    renderTodayLine();
    setupTooltip();
    setupSortable();
    setupDetailPanel();
    setupEntryModal();
    setupDensityControl();
    setupViewToggle();
    setupTodayButton();
    setupIcsExport();
    setupCodesPanel();
    startClock();
    updateCSSVars();
    scrollToToday(false);

    // 렌더 완료 후 스켈레톤 숨김
    if (skeleton) {
      skeleton.classList.add('hidden');
      setTimeout(() => { skeleton.style.display = 'none'; }, 300);
    }

    // 화면 폭이 바뀌면 치수를 다시 정하고 그릴 때만 재렌더한다
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (!applyResponsiveMetrics()) return;
        updateCSSVars();
        renderRuler();
        renderGames();   // 리스트 뷰는 renderGames → applySearch가 다시 그린다
        renderTodayLine();
      }, 150);
    });

    // 언어 전환 시 렌더 텍스트 갱신 (행 레이블·오늘선·리스트 뷰)
    document.addEventListener('tl-langchange', () => {
      renderLastUpdated();
      buildFilters();   // 칩 이름도 언어를 따라간다
      restoreFilters();
      renderGames();   // 리스트 뷰는 renderGames → applySearch가 다시 그린다
      renderTodayLine();
    });
  }

  /* ── 마지막 업데이트 표시 — 언어를 바꾸면 접두어도 따라 바뀐다 ── */
  function renderLastUpdated() {
    const luEl = document.getElementById('last-updated');
    if (luEl && data && data.meta) {
      const prefix = t('dataUpdated', '데이터 기준:');   // 번역 파일이 없으면 키가 그대로 찍힌다
      luEl.textContent = `${prefix} ${data.meta.lastUpdated}`;
    }
  }

  /* ── 해시의 hide= 필터를 1회 적용 후 localStorage에 반영 ── */
  function applyHashFilters() {
    if (!hashHiddenGames) return;
    document.querySelectorAll('.game-chip').forEach(chip => {
      const active = !hashHiddenGames.has(chip.dataset.gameId);
      chip.classList.toggle('active', active);
      chip.classList.toggle('inactive', !active);
      chip.setAttribute('aria-pressed', String(active));
    });
    saveFilters();
    hashHiddenGames = null;
  }

  /* ── CSS 변수 갱신 ── */
  function updateCSSVars() {
    const root = document.documentElement;
    root.style.setProperty('--day-px', CFG.dayPx + 'px');
    root.style.setProperty('--label-w', CFG.labelW + 'px');
    root.style.setProperty('--row-h', CFG.rowH + 'px');
    root.style.setProperty('--lane-h', CFG.laneH + 'px');
    // 레인이 좁아지면 바도 같이 줄어야 넘치지 않는다
    root.style.setProperty('--bar-h', Math.min(28, CFG.laneH - 4) + 'px');
    root.style.setProperty('--ruler-h', CFG.rulerH + 'px');
  }

  /* ── 날짜 범위 변경 ── */
  function setRange(pastDays, futureDays) {
    CFG.pastDays = pastDays;
    CFG.futureDays = futureDays;
    startDate = D.addDays(today, -CFG.pastDays);
    totalDays = CFG.pastDays + CFG.futureDays + 1;
    renderRuler();
    renderGames();
    renderTodayLine();
    restoreFilters();
    // 리스트 뷰는 renderGames → applySearch가 이미 다시 그렸다
    updateHash();
  }

  /* ── i18n 헬퍼 (미로드 시 fallback) ── */
  function t(key, fallback) {
    if (typeof I18n !== 'undefined') {
      const v = I18n.t(key);
      if (v !== key) return v;
    }
    return fallback;
  }

  /* ── 채운 바 위에서 읽히는 글자색 ──
     게임 컬러가 #ffcc80 파스텔부터 #c2185b 원색까지 섞여 있어
     흑백 중 하나로 고정하면 어느 한쪽은 반드시 대비가 무너진다. */
  function readableOn(hex) {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '#fff';
    const h = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
    const ch = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
    const lin = v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    const L = 0.2126 * lin(ch[0]) + 0.7152 * lin(ch[1]) + 0.0722 * lin(ch[2]);
    return L > 0.42 ? '#0b0e16' : '#ffffff';
  }

  /* ── CSS url() 에 끼울 수 있는 값인지 확인 ──
     bgUrl·iconUrl은 파서가 외부 사이트에서 주워 온 문자열이다. 그대로 넣으면
     따옴표·괄호로 선언을 닫고 다른 CSS를 이어 붙일 수 있다. */
  function safeCssUrl(u) {
    return /^https:\/\/[^\s"'()\\;]+$/.test(String(u || '')) ? `url("${u}")` : null;
  }

  /* ── HTML 이스케이프 (파서가 외부 사이트에서 수집한 문자열 무해화) ── */
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ── 못 불러온 이미지 정리 ──
     CSP가 인라인 onerror를 막으므로 한곳에서 받는다. error는 버블링하지 않아 캡처로 듣는다. */
  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.dataset.imgFallback === 'remove') img.remove();
    else if (img.dataset.imgFallback === 'hide') img.style.display = 'none';
  }, true);

  /* ── 언어별 게임 이름 (nameEn/nameKo가 없으면 name으로 폴백) ── */
  function curLang() {
    return (typeof I18n !== 'undefined') ? I18n.current() : 'ko';
  }

  function gameName(game) {
    return curLang() === 'en'
      ? (game.nameEn || game.name)
      : (game.nameKo || game.name);
  }

  function gameFullName(game) {
    return curLang() === 'en'
      ? (game.nameEn || game.fullName || game.name)
      : (game.fullName || game.name);
  }

  /* ── 언어별 일정 제목 ──
     titleEn 은 영어 소스의 원래 제목이라 캐릭터 이름까지 들어 있다. 한국어 부제는 붙이지 않는다. */
  function entryTitle(entry) {
    return (curLang() === 'en' && entry.titleEn) || entry.title;
  }

  function entrySubtitle(entry) {
    return curLang() === 'en' && entry.titleEn ? '' : entry.subtitle;
  }

  /* ── 화면에 그리는 일정 종류 ──
     버전 기간은 배너·이벤트와 축이 달라 행만 차지해 제외한다.
     데이터에는 남겨 두고 표시만 하지 않는다. */
  const VISIBLE_TYPES = new Set(['banner', 'event', 'drop']);

  function visibleEntries(game) {
    return (game.entries || []).filter(e => VISIBLE_TYPES.has(e.type));
  }

  /* ── 엔트리 안정 키 — 재렌더·언어 전환에도 동일하게 유지된다 ── */
  function entryKey(game, entry) {
    return entry.id || `${game.id}|${entry.type}|${entry.start}|${entry.end}|${entry.title}`;
  }

  /* ── URL 해시 상태 (뷰·범위·숨긴 게임 공유) ── */
  let hashHiddenGames = null; // 최초 로드 시 해시의 hide= 값 (1회 적용 후 해제)

  function applyHashState() {
    const params = new URLSearchParams(location.hash.slice(1));
    const hv = params.get('view');
    if (hv === 'list' || hv === 'deadline') currentView = hv;
    const range = (params.get('range') || '').split(',').map(Number);
    if (range.length === 2 && range[0] > 0 && range[1] > 0) {
      CFG.pastDays = range[0];
      CFG.futureDays = range[1];
      const sel = document.getElementById('range-select');
      if (sel && [...sel.options].some(o => o.value === `${range[0]},${range[1]}`)) {
        sel.value = `${range[0]},${range[1]}`;
      }
    }
    const hide = params.get('hide');
    if (hide) hashHiddenGames = new Set(hide.split(','));
  }

  function updateHash() {
    const params = new URLSearchParams();
    if (currentView !== 'gantt') params.set('view', currentView);
    if (CFG.pastDays !== 30 || CFG.futureDays !== 60) {
      params.set('range', `${CFG.pastDays},${CFG.futureDays}`);
    }
    const hidden = [...document.querySelectorAll('.game-chip.inactive')]
      .map(c => c.dataset.gameId);
    if (hidden.length) params.set('hide', hidden.join(','));
    const s = params.toString();
    history.replaceState(null, '', s ? '#' + s : location.pathname + location.search);
  }

  /* ── 필터 (게임 on/off) ── */
function buildFilters() {
  // 칩은 전용 컨테이너에 담는다 — 검색창·일괄 버튼과 섞이면 순서가 흐트러진다
  const bar = document.getElementById('chip-list') || document.getElementById('filter-bar');
  const existing = bar.querySelectorAll('.game-chip');
  existing.forEach(el => el.remove());

  data.games.forEach(game => {
    const chip = document.createElement('button');
    chip.className = 'game-chip active';
    chip.dataset.gameId = game.id;
    chip.type = 'button';
    chip.setAttribute('aria-pressed', 'true');
    chip.style.setProperty('--chip-color', game.color);

    const iconHtml = game.iconUrl
      ? `<img class="chip-icon-img" src="${esc(game.iconUrl)}" alt="${esc(gameName(game))}" data-img-fallback="hide">`
      : `<span class="chip-icon">${esc(game.icon)}</span>`;

    const entryCount = visibleEntries(game).length;
    chip.innerHTML = `${iconHtml}<span class="chip-name">${esc(gameName(game))}</span><span class="chip-count">${entryCount}</span>`;
    chip.addEventListener('click', () => toggleGame(game.id, chip));
    bar.appendChild(chip);
  });

  // 칩 재구성 후 현재 검색어 재적용
  applySearch(document.getElementById('game-search').value);
  setupChipOverflow();
}

/* ── 칩 넘침 ──
   게임이 늘면서 칩 줄이 화면 두 배를 넘어 가로 스크롤 끝의 게임은 있는 줄도 몰랐다.
   기본은 한 줄만 보이고, 넘친 개수를 버튼으로 알려 누르면 여러 줄로 펼친다. */
let chipsExpanded = false;
let chipObserver = null;

function updateChipOverflow() {
  const list = document.getElementById('chip-list');
  const btn = document.getElementById('chip-more');
  if (!list || !btn) return;
  list.classList.toggle('expanded', chipsExpanded);
  const chips = [...list.querySelectorAll('.game-chip')].filter(c => c.style.display !== 'none');
  let hidden = 0;
  if (!chipsExpanded) {
    const right = list.getBoundingClientRect().right;
    hidden = chips.filter(c => c.getBoundingClientRect().right > right + 1).length;
  }
  btn.hidden = !chipsExpanded && hidden === 0;
  btn.textContent = chipsExpanded ? t('chipsLess', '접기') + ' ▴' : `+${hidden} ▾`;
  btn.setAttribute('aria-expanded', String(chipsExpanded));
}

function setupChipOverflow() {
  const list = document.getElementById('chip-list');
  if (!list) return;
  let btn = document.getElementById('chip-more');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'chip-more';
    btn.type = 'button';
    btn.className = 'filter-bulk-btn chip-more';
    btn.addEventListener('click', () => {
      chipsExpanded = !chipsExpanded;
      updateChipOverflow();
      // 필터 바 높이가 바뀌면 타임라인 위치도 바뀐다
      window.dispatchEvent(new Event('resize'));
    });
    list.after(btn);
  }
  if (!chipObserver && 'ResizeObserver' in window) {
    chipObserver = new ResizeObserver(() => updateChipOverflow());
    chipObserver.observe(list);
  }
  updateChipOverflow();
}

/* ── 게임 검색 (칩 + 타임라인 행 + 리스트 뷰 연동) ── */
let searchTerm = '';

function gameMatchesSearch(game) {
  if (!searchTerm) return true;
  return [game.nameKo, game.nameEn, game.name, game.fullName]
    .some(n => n && n.toLowerCase().includes(searchTerm));
}

function applySearch(term) {
  searchTerm = term.trim().toLowerCase();
  data.games.forEach(game => {
    const match = gameMatchesSearch(game);
    const chip = document.querySelector(`.game-chip[data-game-id="${game.id}"]`);
    if (chip) chip.style.display = match ? 'inline-flex' : 'none';
    const section = document.querySelector(`.game-section[data-id="${game.id}"]`);
    if (section) section.classList.toggle('search-hidden', !match);
  });
  updateChipOverflow();
  if (currentView !== 'gantt') renderListView();
}

function setupSearch() {
  const searchInput = document.getElementById('game-search');
  const clearButton = document.getElementById('clear-search');

  searchInput.addEventListener('input', () => applySearch(searchInput.value));

  clearButton.addEventListener('click', () => {
    searchInput.value = '';
    applySearch('');
    searchInput.focus();
  });
}

/* ── 필터 전체 켜기/끄기 ── */
function setAllGames(active) {
  document.querySelectorAll('.game-chip').forEach(chip => {
    chip.classList.toggle('active', active);
    chip.classList.toggle('inactive', !active);
    chip.setAttribute('aria-pressed', String(active));
    const section = document.querySelector(`.game-section[data-id="${chip.dataset.gameId}"]`);
    if (section) section.classList.toggle('hidden', !active);
  });
  saveFilters();
  updateHash();
  if (currentView !== 'gantt') renderListView();
}

function setupBulkFilters() {
  document.getElementById('filter-all').addEventListener('click', () => setAllGames(true));
  document.getElementById('filter-none').addEventListener('click', () => setAllGames(false));
}

  function toggleGame(id, chip) {
    const section = document.querySelector(`.game-section[data-id="${id}"]`);
    if (!section) return;
    const isActive = chip.classList.contains('active');
    chip.classList.toggle('active', !isActive);
    chip.classList.toggle('inactive', isActive);
    chip.setAttribute('aria-pressed', String(!isActive));
    section.classList.toggle('hidden', isActive);
    saveFilters();
    updateHash();
    if (currentView !== 'gantt') renderListView();
  }

function showToast(message) {
  const toast = document.createElement('div');
  toast.className = 'toast-notification';
  toast.textContent = message;
  toast.setAttribute('role', 'status');
  document.body.appendChild(toast);

  // 애니메이션 트리거
  setTimeout(() => {
    toast.classList.add('show');
  }, 10);

  // 3초 후 제거
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => {
      toast.remove();
    }, 300);
  }, 3000);
}

function saveFilters() {
  const state = {};
  document.querySelectorAll('.game-chip').forEach(c => {
    state[c.dataset.gameId] = c.classList.contains('active');
  });
  try {
    localStorage.setItem('tl-filters', JSON.stringify(state));
  } catch(e) {
    console.error('Failed to save filters:', e);
    showToast('필터 저장 실패: 로컬 스토리지 접근 불가');
  }
}

  function restoreFilters() {
    let state = null;
    try { state = JSON.parse(localStorage.getItem('tl-filters')); } catch(e) {}
    if (!state) return;
    document.querySelectorAll('.game-chip').forEach(chip => {
      const id = chip.dataset.gameId;
      if (id in state) {
        const active = state[id];
        chip.classList.toggle('active', active);
        chip.classList.toggle('inactive', !active);
        chip.setAttribute('aria-pressed', String(active));
        const section = document.querySelector(`.game-section[data-id="${id}"]`);
        if (section) section.classList.toggle('hidden', !active);
      }
    });
  }

  /* ── 날짜 눈금자 렌더링 ── */
  function renderRuler() {
    const rulerDates = document.getElementById('ruler-dates');
    const canvas = document.getElementById('timeline-canvas');
    const gameRowsEl = document.getElementById('game-rows');

    const totalW = totalDays * CFG.dayPx;
    rulerDates.style.width = totalW + 'px';
    canvas.style.width = (CFG.labelW + totalW) + 'px';

    rulerDates.innerHTML = '';

    // 격자선 컨테이너 초기화
    let gridContainer = document.getElementById('grid-lines');
    if (!gridContainer) {
      gridContainer = document.createElement('div');
      gridContainer.id = 'grid-lines';
      gridContainer.style.cssText = 'position:absolute;top:0;left:0;bottom:0;width:100%;pointer-events:none;';
      gameRowsEl.appendChild(gridContainer);
    }
    gridContainer.innerHTML = '';
    // 주말 음영은 CSS 반복 그라디언트로 그린다. 첫 토요일의 x만 넘기면 된다.
    const firstSat = (6 - startDate.getDay() + 7) % 7;
    gridContainer.style.setProperty('--weekend-x', (CFG.labelW + firstSat * CFG.dayPx) + 'px');

    const seenMonths = new Set();

    for (let i = 0; i <= totalDays; i++) {
      const d = D.addDays(startDate, i);
      const x = i * CFG.dayPx;
      const dow = d.getDay();
      const dom = d.getDate();

      // 월 표시 (1일 또는 첫날)
      if (dom === 1 || i === 0) {
        const monthKey = `${d.getFullYear()}-${d.getMonth()}`;
        if (!seenMonths.has(monthKey)) {
          seenMonths.add(monthKey);
          const monthEl = document.createElement('div');
          monthEl.className = 'ruler-month';
          monthEl.style.left = x + 'px';
          monthEl.textContent = D.monthNameKo(d);
          rulerDates.appendChild(monthEl);

          // 월 경계 격자선
          if (i > 0) {
            const gline = document.createElement('div');
            gline.className = 'grid-line month-line';
            gline.style.left = (CFG.labelW + x) + 'px';
            gridContainer.appendChild(gline);
          }
        }
      }

      // 주 눈금 (월요일 or 7일 간격)
      if (dow === 1) {
        const tick = document.createElement('div');
        tick.className = 'ruler-week-tick';
        tick.style.left = x + 'px';
        rulerDates.appendChild(tick);

        const label = document.createElement('div');
        label.className = 'ruler-day';
        label.style.left = x + 'px';
        const isToday = D.diffDays(today, d) === 0;
        if (isToday) label.classList.add('today-label');
        label.textContent = D.fmtShort(d);
        rulerDates.appendChild(label);

        // 주 격자선
        const gline = document.createElement('div');
        gline.className = 'grid-line';
        gline.style.left = (CFG.labelW + x) + 'px';
        gridContainer.appendChild(gline);
      }
    }
  }

  /* ── 게임 행 렌더링 ── */
  function renderGames() {
    const container = document.getElementById('game-rows');
    // 기존 섹션 제거 (grid-lines 제외)
    container.querySelectorAll('.game-section').forEach(el => el.remove());

    // 이전 렌더의 바 참조·툴팁 캐시 폐기 (누적되면 메모리 누수)
    barIndex.clear();
    tooltipCache.clear();

    if (!data) return;

    data.games.forEach(game => {
      const section = buildGameSection(game);
      container.appendChild(section);
    });

    restoreFilters();
    applySearch(document.getElementById('game-search').value);
  }

  function buildGameSection(game) {
    const section = document.createElement('div');
    section.className = 'game-section';
    section.dataset.id = game.id;

    // 타입별 분리 (버전 기간은 표시하지 않는다)
    const banners = game.entries.filter(e => e.type === 'banner');
    const events  = groupSamePeriod(game.entries.filter(e => e.type === 'event'), game);
    const drops   = game.entries.filter(e => e.type === 'drop');

    const rows = [];
    if (banners.length > 0) rows.push({ kind: 'banners', items: banners });
    if (events.length > 0)  rows.push({ kind: 'events',  items: events });
    if (drops.length > 0)   rows.push({ kind: 'drops',   items: drops });

    // 겹치는 일정을 레인으로 나누고, 그 결과로 행·라벨 높이를 정한다
    rows.forEach(r => {
      // 접힌 상태에서는 앞쪽 4레인만 보인다. 시작일 순으로 채운 레인을 그대로 두면
      // 지난 일정이 보이는 자리를 차지하고 진행 중인 일정이 '더 보기' 뒤로 숨는다.
      // 끝나지 않은 일정이 있는 레인을 앞으로 올린다 (sort는 안정 정렬).
      const live = lane => lane.some(e => !isEnded(e, game)) ? 0 : 1;
      r.lanes = packLanes(r.items).sort((a, b) => live(a) - live(b));
      r.key = `${game.id}:${r.kind}`;
      r.expanded = expandedRows.has(r.key);
      r.hiddenLanes = r.expanded ? 0 : Math.max(0, r.lanes.length - MAX_VISIBLE_LANES);
      r.shownLanes = r.lanes.length - r.hiddenLanes;
      r.laneH = r.lanes.length > 1 ? CFG.laneH : CFG.rowH;
      // 접기·펼치기 줄이 붙는 행은 그만큼 높이를 더 잡는다.
      // 펼친 상태(hiddenLanes === 0)를 빼먹으면 '접기'가 행을 넘쳐 다음 행에 겹친다.
      r.hasToggle = r.hiddenLanes > 0 || r.expanded;
      r.height = Math.max(r.shownLanes, 1) * r.laneH
               + (r.hasToggle ? TOGGLE_H : 0);
    });
    const totalHeight = rows.reduce((sum, r) => sum + r.height, 0) || CFG.rowH;

    // 게임 라벨 (첫 행만 sticky, rowspan은 CSS로 처리)
    const headerRow = document.createElement('div');
    headerRow.className = 'game-header-row';

    const label = document.createElement('div');
    label.className = 'game-label';
    label.tabIndex = 0;
    label.setAttribute('role', 'button');
    label.setAttribute('aria-label', `${gameName(game)} ${t('detailHint', '상세보기')}`);
    label.style.borderLeft = `3px solid ${game.color}`;
    label.style.height = totalHeight + 'px';

    // 라벨에 게임 이미지를 cover로 깔면 행이 높아질수록(명조는 960px까지 갔다)
    // 캐릭터 전신이 확대돼 이름을 덮는다. 이미지는 일정 행 배경으로 옮기고
    // 라벨은 게임 컬러만 옅게 쓴다.
    // backgroundImage만 건드린다 — background 단축으로 쓰면 CSS의 불투명한
    // --surface 배경까지 지워져 라벨이 반투명해지고 뒤의 바가 비친다.
    label.style.backgroundImage =
      `linear-gradient(160deg, ${game.color}2e, transparent 62%)`;

    const iconHtml = /^https:\/\//.test(game.iconUrl || '')
      ? `<img class="game-label-icon-img" src="${esc(game.iconUrl)}" alt="" data-img-fallback="remove">`
      : '';

    label.innerHTML = `
      <div class="game-label-drag" title="${esc(t('dragHint', '드래그하여 순서 변경'))}"></div>
      ${iconHtml}
      <div class="game-label-content">
        <div class="game-label-name">${esc(gameName(game))}</div>
        <div class="game-label-dev">${esc(game.developer)}</div>
        ${(() => {
          const n = launchCountdown(game);
          return n ? `<div class="game-label-launch">${esc(t('launchDdayFmt', 'D-{n} 출시').replace('{n}', n))}</div>` : '';
        })()}
      </div>
      <div class="game-label-hint">${esc(t('detailHint', '상세보기'))}</div>
    `;

    const entriesWrapper = document.createElement('div');
    entriesWrapper.className = 'game-entries';
    entriesWrapper.style.width = (totalDays * CFG.dayPx) + 'px';
    entriesWrapper.style.minHeight = totalHeight + 'px';

    // 일정 바 뒤에 게임 이미지를 아주 연하게 깔아 어느 게임의 행인지 보이게 한다.
    // 이미지가 없는 5개 게임(블루아카·니케·우마무스메·림버스·트릭컬)은
    // CSS가 --game-color 그라디언트로 대신 채운다.
    const bg = safeCssUrl(game.bgUrl);
    entriesWrapper.style.setProperty('--game-color', game.color);
    if (bg) {
      // 별도 레이어로 두는 이유: ::before(absolute)는 sticky가 되지 않아
      // 가로로 스크롤하면 이미지가 왼쪽으로 빠져나가 사라진다.
      // 음수 margin으로 흐름에서 빼내 아래 행들이 이 위에 겹치게 한다.
      const bgLayer = document.createElement('div');
      bgLayer.className = 'game-bg-layer';
      bgLayer.style.setProperty('--game-bg', bg);
      bgLayer.style.height = totalHeight + 'px';
      bgLayer.style.marginBottom = -totalHeight + 'px';
      entriesWrapper.appendChild(bgLayer);
    }

    rows.forEach(rowGroup => {
      const rowEl = document.createElement('div');
      rowEl.className = `entry-row entry-row-${rowGroup.kind}`;
      rowEl.style.height = rowGroup.height + 'px';

      // 행 타입 레이블
      const labelText = rowGroup.kind === 'versions' ? t('rowVersions', '버전')
        : rowGroup.kind === 'banners' ? t('rowBanners', '배너')
        : rowGroup.kind === 'drops' ? t('rowDrops', '드롭스') : t('rowEvents', '이벤트');
      const label = document.createElement('div');
      label.className = `entry-row-label label-${rowGroup.kind}`;
      label.textContent = labelText;
      rowEl.appendChild(label);

      rowGroup.lanes.slice(0, rowGroup.shownLanes).forEach(laneItems => {
        const laneEl = document.createElement('div');
        laneEl.className = 'entry-lane';
        laneEl.style.height = rowGroup.laneH + 'px';
        laneItems.forEach(entry => {
          const bar = buildBar(entry, game);
          if (bar) laneEl.appendChild(bar);
        });
        rowEl.appendChild(laneEl);
      });

      if (rowGroup.hasToggle) {
        rowEl.appendChild(buildLaneToggle(game, rowGroup));
      }

      entriesWrapper.appendChild(rowEl);
    });

    headerRow.appendChild(label);
    headerRow.appendChild(entriesWrapper);
    section.appendChild(headerRow);

    return section;
  }

/* ── 같은 기간 이벤트 묶기 ──
   출시 직후 게임은 '정식 출시 후 ~ 별도 안내 시까지' 이벤트가 열 개씩 같은 기간으로 나온다.
   한 줄에 하나씩 쌓으면 행만 길어지고 읽을 정보는 같다. 같은 기간·같은 확정 여부인
   이벤트가 GROUP_MIN개 이상이면 바 하나로 합치고, 목록은 툴팁·상세 모달에서 보여준다. */
const GROUP_MIN = 3;

function groupSamePeriod(items, game) {
  const buckets = new Map();
  items.forEach(e => {
    if (e.launch) { buckets.set(Symbol(), [e]); return; }
    const k = `${e.start}|${e.end}|${!!e.tentative}`;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(e);
  });
  const out = [];
  buckets.forEach(list => {
    if (list.length < GROUP_MIN) { out.push(...list); return; }
    const first = list[0];
    // 번역되지 않은 영어 제목이 묶음의 대표로 나오지 않게 한다
    const lead = (curLang() === 'ko' && list.find(e => /[가-힣]/.test(e.title))) || first;
    const same = f => list.every(e => (e[f] || '') === (first[f] || '')) ? first[f] : undefined;
    out.push({
      type: first.type,
      title: t('groupTitleFmt', '{t} 외 {n}개').replace('{t}', entryTitle(lead)).replace('{n}', list.length - 1),
      subtitle: same('subtitle') || t('groupSubtitleFmt', '이벤트 {n}개').replace('{n}', list.length),
      start: first.start,
      end: first.end,
      endAt: same('endAt'),
      tentative: first.tentative,
      version: same('version'),
      source: same('source'),
      link: same('link'),
      id: `${game.id}|group|${first.start}|${first.end}|${!!first.tentative}`,
      group: list,
    });
  });
  return out;
}

/* 출시일 표시는 하루짜리라 폭이 0이다. 막대 대신 핀 + 글자로 그리고, 글자 자리만큼 레인을 잡는다. */
const LAUNCH_W = 168;

/* 출시 전이면 남은 일수, 아니면 null */
function launchCountdown(game) {
  const launch = (game.entries || []).find(e => e.launch);
  if (!launch) return null;
  const days = D.diffDays(gameToday(game), D.parse(launch.start));
  return days > 0 ? days : null;
}

/* ── 바의 x·너비 계산 (표시 범위 밖이면 null) ── */
function barGeometry(entry) {
  if (entry.launch) {
    const d = D.parse(entry.start);
    if (d < startDate || d >= D.addDays(startDate, totalDays)) return null;
    return { x: dateToX(d), w: LAUNCH_W };
  }
  const entryStart = D.parse(entry.start);
  const entryEnd   = D.parse(entry.end);
  const rangeEnd   = D.addDays(startDate, totalDays);

  if (entryEnd <= startDate || entryStart >= rangeEnd) return null;

  const clippedStart = entryStart < startDate ? startDate : entryStart;
  const clippedEnd   = entryEnd > rangeEnd ? rangeEnd : entryEnd;

  return {
    x: dateToX(clippedStart),
    w: Math.max(4, D.diffDays(clippedStart, clippedEnd) * CFG.dayPx),
  };
}

/* ── 겹치는 일정을 레인으로 분배 ──
   한 행에 몰아 그리면 서로 가려 제목도 못 읽고 클릭도 위쪽 바가 가로챈다. */
const LANE_GAP = 6;    // 인접한 바 사이 최소 간격(px)
const MAX_LANES = 24;  // 극단적인 데이터에서 행이 끝없이 높아지지 않도록 둔 상한

/* 한 버전의 캐릭터·무기 배너는 같은 날 동시에 시작한다. 그대로 쌓으면
   명조 한 게임이 한 화면(30레인, 960px)을 넘겨 게임 간 비교가 불가능해진다.
   기본은 이만큼만 펼치고 나머지는 행별 '더 보기'로 접는다. */
const MAX_VISIBLE_LANES = 4;
const TOGGLE_H = 20;              // '더 보기' 줄 높이(px)
const expandedRows = new Set();   // `${gameId}:${kind}` — 펼쳐 둔 행

/* 접은 레인을 펼치는 줄. 가로로 스크롤해도 따라오도록 sticky로 둔다. */
function buildLaneToggle(game, rowGroup) {
  const wrap = document.createElement('div');
  wrap.className = 'lane-toggle-wrap';
  wrap.style.height = TOGGLE_H + 'px';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lane-toggle';
  const n = rowGroup.lanes.length - MAX_VISIBLE_LANES;
  btn.textContent = rowGroup.expanded
    ? `${t('laneCollapse', '접기')} \u25b4`
    : `+${n}${t('laneMore', '개 더 보기')} \u25be`;
  btn.setAttribute('aria-expanded', String(!!rowGroup.expanded));
  btn.addEventListener('click', ev => {
    ev.stopPropagation();
    if (expandedRows.has(rowGroup.key)) expandedRows.delete(rowGroup.key);
    else expandedRows.add(rowGroup.key);
    rebuildSection(game);
  });

  wrap.appendChild(btn);
  return wrap;
}

/* 한 게임만 다시 그린다 — 전체 renderRows는 필터·검색·스크롤 상태를 흔든다. */
function rebuildSection(game) {
  const oldEl = document.querySelector(`.game-section[data-id="${game.id}"]`);
  if (!oldEl) return;
  // 사라지는 바가 barIndex에 남으면 하이라이트가 유령 노드를 가리킨다
  oldEl.querySelectorAll('.entry-bar').forEach(b => {
    const rec = barData.get(b);
    if (rec) barIndex.delete(rec.key);
  });
  const fresh = buildGameSection(game);
  fresh.className = oldEl.className;   // hidden·search-hidden 유지
  oldEl.replaceWith(fresh);
  renderTodayLine();                   // 섹션 높이가 바뀌면 오늘 선도 다시 재야 한다
}

function packLanes(items) {
  const placed = items
    .map(entry => ({ entry, geo: barGeometry(entry) }))
    .filter(o => o.geo)
    .sort((a, b) => a.geo.x - b.geo.x || a.geo.w - b.geo.w);

  const lanes = [];
  for (const o of placed) {
    let lane = lanes.find(l => o.geo.x >= l.end + LANE_GAP);
    if (!lane) {
      if (lanes.length >= MAX_LANES) {
        // 상한을 넘으면 가장 일찍 비는 레인에 얹는다 (이 경우만 겹침을 허용)
        lane = lanes.reduce((a, b) => (a.end <= b.end ? a : b));
      } else {
        lane = { end: -Infinity, items: [] };
        lanes.push(lane);
      }
    }
    lane.items.push(o.entry);
    lane.end = Math.max(lane.end, o.geo.x + o.geo.w);
  }
  return lanes.map(l => l.items);
}

function buildBar(entry, game) {
  const geo = barGeometry(entry);
  if (!geo) return null;
  const { x, w } = geo;

  const bar = document.createElement('div');
  bar.className = `entry-bar type-${entry.type}`;
  if (entry.launch) bar.classList.add('is-launch');
  if (entry.group) bar.classList.add('is-group');
  if (entry.tentative) bar.classList.add('tentative');
  // 지난 일정은 흐리게 — 진행 중인 일정이 먼저 눈에 들어와야 한다
  if (isEnded(entry, game)) bar.classList.add('is-ended');

  bar.style.left  = x + 'px';
  bar.style.width = w + 'px';

  // 색은 게임 컬러 하나만 넘기고, 배너=채움 / 이벤트=윤곽선 해석은 CSS가 맡는다.
  // 예전에는 둘 다 game.color로 꽉 채워 범례(파랑/초록)와 실물이 어긋났다.
  bar.style.setProperty('--bar-color', game.color);
  if (entry.type === 'version') {
    bar.style.borderColor = game.color;
    bar.style.color = game.color;
  } else if (entry.type === 'banner') {
    // 파스텔부터 원색까지 섞여 있어 글자색을 고정하면 한쪽이 반드시 안 읽힌다
    bar.style.color = readableOn(game.color);
  }

  if (entry.launch) {
    const d = D.parse(entry.start);
    bar.innerHTML = `<span class="launch-pin" aria-hidden="true"></span>
      <span class="bar-text">${esc(entryTitle(entry))} <span class="bar-subtitle">${d.getMonth() + 1}/${d.getDate()}${entry.tentative ? ' (?)' : ''}</span></span>`;
  } else if (w > 32) {
    // 텍스트 (너비가 충분할 때만)
    const textEl = document.createElement('div');
    textEl.className = 'bar-text';
    if (entry.type === 'version') {
      textEl.textContent = entryTitle(entry);
    } else {
      textEl.innerHTML = `${esc(entryTitle(entry))}${entrySubtitle(entry) ? `<span class="bar-subtitle">${esc(entrySubtitle(entry))}</span>` : ''}`;
    }
    // version이 없을 경우 텍스트 렌더링 생략
    if (entry.type !== 'version' || entry.version) {
      bar.appendChild(textEl);
    }
  }

  // 툴팁·하이라이트용 참조 — DOM에 JSON을 직렬화해 두지 않는다
  const key = entryKey(game, entry);
  barData.set(bar, { game, entry, key });
  barIndex.set(key, bar);
  // 묶인 이벤트를 상세 패널에서 고르면 묶음 바가 강조되도록 원래 키도 이 바를 가리킨다
  if (entry.group) entry.group.forEach(m => barIndex.set(entryKey(game, m), bar));

  // 340개 바가 모두 탭 대상이면 키보드로 푸터까지 가는 데 수백 번이 걸린다.
  // 바는 탭 순서에서 빼고(프로그램적 포커스는 가능) 목록 탐색은 상세 패널이 맡는다.
  bar.tabIndex = -1;
  bar.setAttribute('aria-label',
    `${gameName(game)} — ${entryTitle(entry)} (${entry.start} ~ ${entry.end})`);

  return bar;
}

  /* ── 오늘 세로선 ── */
  function renderTodayLine() {
    let line = document.getElementById('today-line');
    if (!line) {
      line = document.createElement('div');
      line.id = 'today-line';
      document.getElementById('game-rows').appendChild(line);
    }
    const x = CFG.labelW + dateToX(today);
    line.style.left = x + 'px';
    line.dataset.label = t('legendToday', '오늘');
  }

  /* ── 툴팁 ── */
  // AbortController를 사용하여 이벤트 리스너 중복 방지
  let tooltipController = null;
  // 툴팁 내용 캐시 (entry.id → HTML 문자열) — IIFE 스코프에서 공유
  const tooltipCache = new Map();

  function setupTooltip() {
    if (tooltipController) tooltipController.abort();
    tooltipController = new AbortController();
    const { signal } = tooltipController;

    const tooltip = document.getElementById('tooltip');
    const scroll  = document.getElementById('timeline-scroll');

    let currentBar = null;
    let hoverDelayTimer = null;
    let pendingBar = null;
    const HOVER_DELAY = 200; // ms

    let rafId = null;

    // ── requestAnimationFrame 쓰로틀 ──
    // 이벤트 객체는 재사용될 수 있으므로 좌표만 복사해 둔다
    const lastPos = { clientX: 0, clientY: 0 };
    function schedulePositionUpdate() {
      if (rafId === null) {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (tooltip.classList.contains('visible')) {
            positionTooltip(tooltip, lastPos);
          }
        });
      }
    }

    function showDelayed(bar) {
      if (bar === currentBar) return;
      clearTimeout(hoverDelayTimer);
      pendingBar = bar;
      hoverDelayTimer = setTimeout(() => {
        currentBar = pendingBar;
        pendingBar = null;
        // 좌표를 넘기지 않으면 positionTooltip에서 TypeError가 난다
        showTooltip(bar, tooltip, lastPos);
      }, HOVER_DELAY);
    }

    function hideTooltip() {
      clearTimeout(hoverDelayTimer);
      pendingBar = null;
      currentBar = null;
      tooltip.classList.remove('visible');
    }

    // 마우스 이벤트 리스너
    scroll.addEventListener('mouseover', (e) => {
      const bar = e.target.closest('.entry-bar');
      if (!bar || !barData.has(bar)) return;
      lastPos.clientX = e.clientX;
      lastPos.clientY = e.clientY;
      showDelayed(bar);
    }, { signal });

    scroll.addEventListener('mousemove', (e) => {
      // hover 딜레이 중에도 좌표를 최신으로 유지해야 첫 표시 위치가 맞는다
      lastPos.clientX = e.clientX;
      lastPos.clientY = e.clientY;
      if (!tooltip.classList.contains('visible')) return;
      schedulePositionUpdate();
    }, { signal });

    scroll.addEventListener('mouseout', (e) => {
      const bar = e.target.closest('.entry-bar');
      if (bar && (bar === currentBar || bar === pendingBar)) {
        const related = e.relatedTarget;
        if (!related || !related.closest('.entry-bar')) {
          hideTooltip();
        }
      }
    }, { signal });

    document.addEventListener('mouseleave', hideTooltip, { signal });

    // 키보드 접근성: 포커스 이동 시 툴팁 즉시 표시 (딜레이 없음)
    document.addEventListener('focusin', (e) => {
      const bar = e.target.closest ? e.target.closest('.entry-bar') : null;
      if (bar && barData.has(bar)) {
        clearTimeout(hoverDelayTimer);
        pendingBar = null;
        currentBar = bar;
        const rect = bar.getBoundingClientRect();
        showTooltip(bar, tooltip, {
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2
        });
      }
    }, { signal });

    document.addEventListener('focusout', (e) => {
      if (!e.relatedTarget || !e.relatedTarget.closest('.entry-bar')) {
        hideTooltip();
      }
    }, { signal });

    // 바를 누르면 상세를 연다 (마우스·터치 공통)
    scroll.addEventListener('click', (e) => {
      const bar = e.target.closest('.entry-bar');
      if (!bar) return;
      const rec = barData.get(bar);
      if (!rec) return;
      hideTooltip();
      openEntryModal(rec.game, rec.entry);
    }, { signal });
  }
  function showTooltip(bar, tooltip, e) {
    const rec = barData.get(bar);
    if (!rec) return;
    const { game, entry, key } = rec;

    // 캐시를 언어별로 분리 — 언어 전환 후 이전 언어 툴팁이 남는 것을 막는다
    const cacheKey = `${key}|${curLang()}`;
    const cached = tooltipCache.get(cacheKey);
    if (cached) {
      tooltip.innerHTML = cached;
    } else {
      const start = D.parse(entry.start);
      const end   = D.parse(entry.end);
      const dur   = D.diffDays(start, end);

      const status = entryStatus(entry, game);
      const icon = status.cls === 'status-ended' ? '⏹' : status.cls === 'status-upcoming' ? '🔜' : '▶';
      const statusText = `<div class="tooltip-status ${status.cls}">${icon} ${esc(status.label)}</div>`;

      const gameIcon = game.iconUrl
        ? `<img class="game-icon" src="${esc(game.iconUrl)}" alt="" data-img-fallback="remove">`
        : esc(game.icon || '');

      const html = `
        <div class="tooltip-inner">
          <div class="tooltip-game">
            <span class="tooltip-color-dot" style="background:${esc(game.color)}"></span>
            ${gameIcon} ${esc(gameFullName(game))}
          </div>
          <div class="tooltip-title">${esc(entryTitle(entry))}</div>
          ${entrySubtitle(entry) ? `<div class="tooltip-subtitle">${esc(entrySubtitle(entry))}</div>` : ''}
          ${entry.group ? `<ul class="tooltip-group">${entry.group.map(m => `<li>${esc(entryTitle(m))}</li>`).join('')}</ul>` : ''}
          <div class="tooltip-dates">
            <div><span>${esc(t('tooltipStart', '시작:'))}</span> ${D.fmt(start)}</div>
            <div><span>${esc(t('tooltipEnd', '종료:'))}</span> ${D.fmt(end)}</div>
          </div>
          ${statusText}
          <div class="tooltip-duration">${esc(t('tooltipDuration', '기간'))}: ${esc(fmtDuration(dur))} · v${esc(entry.version || '?')}</div>
          ${entry.tentative ? `<div class="tooltip-tentative">${esc(t('tooltipTentative', '⚠ 미확정 일정 (변동 가능)'))}</div>` : ''}
          ${entry.source ? `<div class="tooltip-source">${esc(t('tooltipSource', '출처:'))} ${esc(entry.source)}</div>` : ''}
        </div>
      `;
      tooltipCache.set(cacheKey, html);
      tooltip.innerHTML = html;
    }

    tooltip.classList.add('visible');
    positionTooltip(tooltip, e);
  }

  function positionTooltip(tooltip, e) {
    const margin = 12;
    const tw = tooltip.offsetWidth || 280;
    const th = tooltip.offsetHeight || 160;
    let x = e.clientX + margin;
    let y = e.clientY + margin;
    if (x + tw > window.innerWidth  - margin) x = e.clientX - tw - margin;
    if (y + th > window.innerHeight - margin) y = e.clientY - th - margin;
    tooltip.style.left = x + 'px';
    tooltip.style.top  = y + 'px';
  }

  /* ── 날짜 범위 드롭다운 ── */
  function setupRangeControl() {
    const sel = document.getElementById('range-select');
    if (!sel) return;
    sel.addEventListener('change', () => {
      const [p, f] = sel.value.split(',').map(Number);
      setRange(p, f);
    });
  }

  /* ── Sortable 드래그 (게임 순서 변경) ── */
  function setupSortable() {
    if (typeof Sortable === 'undefined') return;
    const container = document.getElementById('game-rows');
    Sortable.create(container, {
      draggable: '.game-section',
      handle: '.game-label-drag',
      ghostClass: 'sortable-ghost',
      dragClass: 'sortable-drag',
      animation: 150,
      onEnd(evt) {
        // data.games 배열 순서 동기화
        const newOrder = [...container.querySelectorAll('.game-section[data-id]')]
          .map(el => el.dataset.id);
        data.games.sort((a, b) => newOrder.indexOf(a.id) - newOrder.indexOf(b.id));
        // 필터 칩도 순서 맞추기
        buildFilters();
        restoreFilters();
        saveOrder(newOrder);
      }
    });
  }

function saveOrder(order) {
  try {
    localStorage.setItem('tl-order', JSON.stringify(order));
  } catch(e) {
    console.error('Failed to save order:', e);
    showToast('순서 저장 실패: 로컬 스토리지 접근 불가');
  }
}

  function restoreOrder() {
    let order;
    try { order = JSON.parse(localStorage.getItem('tl-order')); } catch(e) {}
    if (!order || !order.length) return;
    data.games.sort((a, b) => {
      const ai = order.indexOf(a.id), bi = order.indexOf(b.id);
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }

  /* ── 게임 상세 패널 ── */
  let currentDetailGame = null;
  let lastFocusedBeforeDetail = null;

function openDetail(game) {
  currentDetailGame = game;
  const panel = document.getElementById('detail-panel');
  const overlay = document.getElementById('detail-overlay');
  const titleEl = panel.querySelector('.detail-panel-title');
  const content = document.getElementById('detail-panel-content');

  const iconHtml = game.iconUrl
    ? `<img src="${esc(game.iconUrl)}" alt="" class="game-icon game-icon-lg">`
    : esc(game.icon || '');
  titleEl.innerHTML = `<span class="detail-modal-icon">${iconHtml}</span>${esc(gameFullName(game))}`;

  content.innerHTML = '';

  // 코드가 있으면 일정 위에 먼저 보여준다 (패널은 진행 중 일정으로 스크롤되므로
  // 위로 올렸을 때 자연스럽게 눈에 들어온다)
  const codeInfo = gameCodes(game.id);
  if (codeInfo) {
    const sep = document.createElement('div');
    sep.className = 'detail-type-sep sep-codes';
    sep.textContent = `${t('codesTitle', '리딤 코드')} · ${codeInfo.codes.length}`;
    content.appendChild(sep);
    content.appendChild(buildCodeList(codeInfo, game.id));
  }

  // 타입 순서: version → banner → event, 같은 타입 내 시작일 오름차순
  const typeOrder = { version: 0, banner: 1, event: 2, drop: 3 };
  const sorted = visibleEntries(game).sort((a, b) => {
    const ta = typeOrder[a.type] ?? 9;
    const tb = typeOrder[b.type] ?? 9;
    if (ta !== tb) return ta - tb;
    const byStart = a.start.localeCompare(b.start);
    return byStart !== 0 ? byStart : a.end.localeCompare(b.end);
  });

  let lastType = null;
  // 아직 끝나지 않은 첫 항목 — 패널을 열었을 때 여기가 보이도록 스크롤한다
  let firstCurrent = null;
  sorted.forEach(entry => {
    const start = D.parse(entry.start);
    const end = D.parse(entry.end);
    const dur = D.diffDays(start, end);

    const status = entryStatus(entry, game);

    // 타입 구분선
    if (entry.type !== lastType) {
      const sep = document.createElement('div');
      const typeLabel = entry.type === 'version' ? t('rowVersions', '버전')
        : entry.type === 'banner' ? t('legendBanner', '뽑기 배너')
        : entry.type === 'drop' ? t('rowDrops', '드롭스') : t('rowEvents', '이벤트');
      sep.className = `detail-type-sep sep-${entry.type}`;
      sep.textContent = typeLabel;
      content.appendChild(sep);
      lastType = entry.type;
    }

    const item = document.createElement('div');
    item.className = `detail-entry detail-entry-${entry.type}`;
    item.tabIndex = 0;
    item.dataset.entryId = entryKey(game, entry);
    item.innerHTML = `
      <div class="detail-entry-bar-indicator type-${entry.type}${entry.tentative ? ' tentative' : ''}"></div>
      <div class="detail-entry-main">
        <div class="detail-entry-title-row">
          <span class="detail-entry-title">${esc(entryTitle(entry))}</span>
          ${entry.tentative ? `<span class="detail-entry-tentative-badge">⚠ ${esc(t('legendTentative', '미확정'))}</span>` : ''}
        </div>
        ${entrySubtitle(entry) ? `<div class="detail-entry-subtitle">${esc(entrySubtitle(entry))}</div>` : ''}
      </div>
      <div class="detail-entry-dates">
        <span class="detail-date-range">${D.fmtShort(start)} → ${D.fmtShort(end)}</span>
        <span class="detail-date-dur">${esc(fmtDuration(dur))}${entry.version ? ` · v${esc(entry.version)}` : ''}</span>
      </div>
      <div class="detail-entry-status ${status.cls}">${esc(status.label)}</div>
    `;
    content.appendChild(item);

    if (!firstCurrent && !isEnded(entry, game)) firstCurrent = item;
  });

  // 시작일 오름차순이라 과거 항목이 위에 쌓인다.
  // 오늘 진행 중인(또는 다음에 올) 항목이 첫 화면에 오도록 맞춘다.
  scrollDetailToToday(content, firstCurrent);

  panel.classList.add('open');
  overlay.classList.add('open');

  // 포커스 관리: 열릴 때 닫기 버튼으로 이동, 닫힐 때 복원
  lastFocusedBeforeDetail = document.activeElement;
  document.getElementById('detail-panel-close').focus();

  // 상세 패널에서 타임라인 동기화
  document.querySelectorAll('.detail-entry').forEach(entryEl => {
    entryEl.addEventListener('click', () => {
      highlightTimelineEntry(entryEl.dataset.entryId);
    });
  });
}

/* ── 개별 일정 상세 모달 ── */
let lastFocusedBeforeEntry = null;

function safeUrl(u) {
  return (typeof u === 'string' && /^https:\/\//.test(u)) ? u : '';
}

function openEntryModal(game, entry) {
  const modal   = document.getElementById('entry-modal');
  const overlay = document.getElementById('entry-modal-overlay');
  const body    = document.getElementById('entry-modal-body');
  if (!modal || !entry) return;

  const start = D.parse(entry.start);
  const end   = D.parse(entry.end);
  const status = entryStatus(entry, game);
  const typeLabel = entry.type === 'banner' ? t('legendBanner', '뽑기 배너')
    : entry.type === 'drop' ? t('rowDrops', '드롭스') : t('legendEvent', '이벤트');

  const img = safeUrl(entry.image);
  const cover = img
    ? `<img class="entry-modal-cover" src="${esc(img)}" alt="" loading="lazy" data-img-fallback="remove">`
    : '';
  const icon = game.iconUrl
    ? `<img src="${esc(game.iconUrl)}" alt="" data-img-fallback="remove">`
    : `<span>${esc(game.icon || '')}</span>`;
  const link = safeUrl(entry.link);

  body.innerHTML = `
    ${cover}
    <div class="entry-modal-content">
      <div class="entry-modal-game">${icon}${esc(gameFullName(game))}</div>
      <div class="entry-modal-title" id="entry-modal-title">${esc(entryTitle(entry))}</div>
      ${entrySubtitle(entry) ? `<div class="entry-modal-subtitle">${esc(entrySubtitle(entry))}</div>` : ''}
      <div class="entry-modal-badges">
        <span class="entry-modal-badge type-${esc(entry.type)}">${esc(typeLabel)}</span>
        <span class="entry-modal-badge ${status.cls}">${esc(status.label)}</span>
        ${entry.tentative
          ? `<span class="entry-modal-badge tentative">⚠ ${esc(t('legendTentative', '미확정'))}</span>`
          : ''}
      </div>
      <div class="entry-modal-dates">
        <div><span>${esc(t('tooltipStart', '시작:'))}</span> ${D.fmt(start)}</div>
        <div><span>${esc(t('tooltipEnd', '종료:'))}</span> ${D.fmt(end)}</div>
        <div><span>${esc(t('tooltipDuration', '기간'))}:</span> ${esc(fmtDuration(D.diffDays(start, end)))}</div>
      </div>
      ${entry.group ? `<ul class="entry-modal-group">${entry.group.map(m => {
        const l = safeUrl(m.link);
        const name = `${esc(entryTitle(m))}${entrySubtitle(m) ? ` <span>${esc(entrySubtitle(m))}</span>` : ''}`;
        return `<li>${l && l !== link ? `<a href="${esc(l)}" target="_blank" rel="noopener noreferrer">${name} ↗</a>` : name}</li>`;
      }).join('')}</ul>` : ''}
      ${entry.description ? `<div class="entry-modal-desc">${esc(entry.description)}</div>` : ''}
      ${entry.drop ? buildDropRewards(entry.drop) : ''}
      <div class="entry-modal-links">
        ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(t('entryMoreInfo', '자세히 보기'))} ↗</a>` : ''}
        ${entry.source ? `<span class="entry-modal-source">${esc(t('tooltipSource', '출처:'))} ${esc(entry.source)}</span>` : ''}
      </div>
    </div>`;

  lastFocusedBeforeEntry = document.activeElement;
  modal.hidden = false;
  overlay.hidden = false;
  document.getElementById('entry-modal-close').focus();
}

function closeEntryModal() {
  const modal   = document.getElementById('entry-modal');
  const overlay = document.getElementById('entry-modal-overlay');
  if (!modal || modal.hidden) return false;
  modal.hidden = true;
  overlay.hidden = true;
  if (lastFocusedBeforeEntry && document.contains(lastFocusedBeforeEntry)) {
    lastFocusedBeforeEntry.focus();
  }
  lastFocusedBeforeEntry = null;
  return true;
}

function setupEntryModal() {
  document.getElementById('entry-modal-close')
    .addEventListener('click', closeEntryModal);
  document.getElementById('entry-modal-overlay')
    .addEventListener('click', closeEntryModal);
  // 게임 상세 패널의 ESC보다 먼저 잡도록 캡처 단계에서 듣는다
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeEntryModal()) e.stopPropagation();
  }, true);
}

/* ── 상세 패널을 오늘 위치로 맞춤 ── */
function scrollDetailToToday(content, target) {
  if (!target) {
    // 전부 지난 일정이면 가장 최근(맨 아래)을 보여준다
    content.scrollTop = content.scrollHeight;
    return;
  }
  // content와 항목이 같은 offsetParent를 공유하므로 그 차이가 곧 내부 오프셋이다
  // (transform이 걸린 패널에서도 getBoundingClientRect와 달리 영향받지 않는다)
  const sep = content.querySelector('.detail-type-sep');
  const stickyH = sep ? sep.offsetHeight : 0;
  content.scrollTop = Math.max(0, target.offsetTop - content.offsetTop - stickyH);
}

function highlightTimelineEntry(entryKeyStr) {
  // 리스트 뷰에서는 간트로 전환해야 하이라이트가 보임
  if (currentView !== 'gantt') setView('gantt');

  // 기존 하이라이트 제거
  document.querySelectorAll('.entry-bar.highlight').forEach(el => {
    el.classList.remove('highlight');
  });

  // 안정 키로 바로 조회 (표시 범위 밖 엔트리는 바가 없어 undefined)
  const targetBar = barIndex.get(entryKeyStr);
  if (!targetBar) return;
  const gameSection = targetBar.closest('.game-section');
  if (!gameSection) return;

  // 하이라이트 적용
  targetBar.classList.add('highlight');

  // 타임라인 스크롤 위치 조정
  const timelineScroll = document.getElementById('timeline-scroll');
  const scrollRect = timelineScroll.getBoundingClientRect();

  // 수직 스크롤 (게임 섹션이 보이도록)
  const gameRect = gameSection.getBoundingClientRect();
  if (gameRect.top < scrollRect.top || gameRect.bottom > scrollRect.bottom) {
    gameSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // 수평 스크롤 (엔트리 바가 보이도록)
  const scrollLeft = targetBar.offsetLeft - scrollRect.width / 2 + targetBar.offsetWidth / 2;
  timelineScroll.scrollTo({ left: scrollLeft, behavior: 'smooth' });
}

  function closeDetail() {
    document.getElementById('detail-panel').classList.remove('open');
    document.getElementById('detail-overlay').classList.remove('open');
    currentDetailGame = null;
    if (lastFocusedBeforeDetail && document.contains(lastFocusedBeforeDetail)) {
      lastFocusedBeforeDetail.focus();
    }
    lastFocusedBeforeDetail = null;
  }

function setupDetailPanel() {
  // 게임 라벨 클릭으로 상세 패널 열기 (드래그 핸들 제외)
  document.getElementById('game-rows').addEventListener('click', (e) => {
    const label = e.target.closest('.game-label');
    if (!label) return;
    // 드래그 핸들 클릭은 무시
    if (e.target.closest('.game-label-drag')) return;
    const section = label.closest('.game-section');
    if (!section) return;
    const gid = section.dataset.id;
    const game = data.games.find(g => g.id === gid);
    if (game) openDetail(game);
  });

  document.getElementById('detail-panel-close').addEventListener('click', closeDetail);
  document.getElementById('detail-overlay').addEventListener('click', closeDetail);

  // ESC 키
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.getElementById('detail-panel').classList.contains('open')) {
      closeDetail();
    }
  });

  // 키보드 접근성 추가
  document.getElementById('game-rows').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const label = e.target.closest('.game-label');
      if (label && !e.target.closest('.game-label-drag')) {
        const section = label.closest('.game-section');
        if (section) {
          const gid = section.dataset.id;
          const game = data.games.find(g => g.id === gid);
          if (game) {
            openDetail(game);
            e.preventDefault();
          }
        }
      }
    }
  });

  // 포커스 트랩: Tab 순환을 패널 내부로 제한
  document.getElementById('detail-panel').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const panel = document.getElementById('detail-panel');
    const focusables = panel.querySelectorAll('button, [tabindex="0"]');
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  // 상세 패널 내 키보드 탐색
  document.getElementById('detail-panel-content').addEventListener('keydown', (e) => {
    // 항목은 tabIndex=0으로 포커스는 되지만 click만 걸려 있어 키보드로는 실행이 안 됐다
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('detail-entry')) {
      e.preventDefault();
      highlightTimelineEntry(e.target.dataset.entryId);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const entries = document.querySelectorAll('.detail-entry');
      if (entries.length === 0) return;

      let currentIndex = -1;
      entries.forEach((entry, index) => {
        if (entry === document.activeElement || entry.contains(document.activeElement)) {
          currentIndex = index;
        }
      });

      if (e.key === 'ArrowDown') {
        const nextIndex = (currentIndex + 1) % entries.length;
        entries[nextIndex].focus();
      } else {
        const prevIndex = (currentIndex - 1 + entries.length) % entries.length;
        entries[prevIndex].focus();
      }
      e.preventDefault();
    }
  });
}

  /* ── 뷰 전환 (간트 ↔ 리스트) ── */
  let currentView = 'gantt';
  const VIEWS = ['gantt', 'list', 'deadline'];
  try {
    const v = localStorage.getItem('tl-view');
    if (VIEWS.includes(v)) currentView = v;
  } catch(e) {}

  function setView(view) {
    const prevView = currentView;
    currentView = view;
    try { localStorage.setItem('tl-view', view); } catch(e) {}
    const isList = view !== 'gantt';
    const timelineEl = document.getElementById('timeline-scroll');
    const listEl = document.getElementById('list-scroll');

    // 페이드 아웃 → 전환 → 페이드 인
    const fromEl = isList ? timelineEl : listEl;
    const toEl   = isList ? listEl : timelineEl;

    ['gantt', 'list', 'deadline'].forEach(v => {
      const btn = document.getElementById(`${v}-view`);
      btn.classList.toggle('active', view === v);
      btn.setAttribute('aria-pressed', String(view === v));
    });
    updateHash();

    // 리스트 ↔ 마감순은 같은 컨테이너라 페이드 없이 다시 그린다
    if (isList && prevView !== 'gantt' && !listEl.hidden) {
      renderListView();
      return;
    }

    fromEl.classList.add('view-fade-out');

    setTimeout(() => {
      // 이전 뷰는 어느 방향이든 숨긴다.
      // display만 비우면 간트로 돌아올 때 리스트가 남아 그대로 겹쳐 보였다.
      fromEl.hidden = true;
      fromEl.style.display = 'none';
      fromEl.classList.remove('view-fade-out');

      toEl.hidden = false;
      toEl.style.display = '';
      toEl.classList.add('view-fade-out');
      // 강제 리플로우 후 페이드 인
      toEl.offsetHeight;
      toEl.classList.remove('view-fade-out');

      if (isList) renderListView();
    }, 200); // CSS transition duration과 일치
  }

  function setupViewToggle() {
    document.getElementById('gantt-view').addEventListener('click', () => setView('gantt'));
    document.getElementById('list-view').addEventListener('click', () => setView('list'));
    document.getElementById('deadline-view').addEventListener('click', () => setView('deadline'));
    if (currentView !== 'gantt') setView(currentView);
  }

  /* ── 엔트리 상태 계산 ── */
  function entryStatus(entry, game) {
    const now = gameToday(game);
    const endMs = entryEndMs(entry, game);
    if (Date.now() >= endMs) {
      const ago = D.diffDays(kstDate(endMs - 1), gameToday(null));
      return { cls: 'status-ended',
        label: ago > 0 ? t('statusEndedFmt', '종료 ({n}일 전)').replace('{n}', ago) : t('listEnded', '종료') };
    }
    const startDiff = D.diffDays(now, D.parse(entry.start));
    if (startDiff > 0) {
      return { cls: 'status-upcoming',
        label: t('statusUpcomingFmt', '{n}일 후 시작').replace('{n}', startDiff) };
    }
    const left = Math.floor((endMs - Date.now()) / 86400000);
    return { cls: 'status-active',
      label: left > 0
        ? t('statusOngoingFmt', '진행중 · {n}일 남음').replace('{n}', left)
        : t('statusLastDay', '진행중 · 오늘 마감') };
  }

  function fmtDuration(days) {
    return t('durationFmt', '{n}일').replace('{n}', days);
  }

  /* ── 리스트 뷰 그룹 접기 상태 ── */
  // 진행중 항목이 100건을 넘는 경우가 있어, 지난 일정은 기본으로 접어둔다
  let listCollapsed = new Set(['ended']);
  try {
    const saved = JSON.parse(localStorage.getItem('tl-list-collapsed'));
    if (Array.isArray(saved)) listCollapsed = new Set(saved);
  } catch (e) {}

  function saveListCollapsed() {
    try {
      localStorage.setItem('tl-list-collapsed', JSON.stringify([...listCollapsed]));
    } catch (e) {}
  }

  /* ── 리스트 뷰 렌더링 ── */
  function renderListView() {
    const container = document.getElementById('list-container');
    container.innerHTML = '';
    if (!data) return;

    const rangeEnd = D.addDays(startDate, totalDays);
    const activeIds = new Set(
      [...document.querySelectorAll('.game-chip.active')].map(c => c.dataset.gameId)
    );

    const items = [];
    data.games.forEach(game => {
      if (!activeIds.has(game.id)) return;
      visibleEntries(game).forEach(entry => {
        const s = D.parse(entry.start);
        const e = D.parse(entry.end);
        if (e <= startDate || s >= rangeEnd) return; // 표시 범위 밖 제외
        items.push({ game, entry, s, e, endMs: entryEndMs(entry, game) });
      });
    });

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = t('listEmpty', '표시할 일정이 없습니다.');
      container.appendChild(empty);
      return;
    }

    if (currentView === 'deadline') {
      renderDeadlineGroups(container, items);
      return;
    }

    const now = Date.now();
    const groups = [
      { key: 'ongoing',  title: t('listOngoing', '진행중'),
        items: items.filter(it => it.s <= gameToday(it.game) && it.endMs > now).sort((a, b) => a.endMs - b.endMs) },
      { key: 'upcoming', title: t('listUpcoming', '예정'),
        items: items.filter(it => it.s > gameToday(it.game) && it.endMs > now).sort((a, b) => a.s - b.s) },
      { key: 'ended',    title: t('listEnded', '종료'),
        items: items.filter(it => it.endMs <= now).sort((a, b) => b.endMs - a.endMs) },
    ];

    groups.forEach(group => {
      if (group.items.length === 0) return;

      const collapsed = listCollapsed.has(group.key);

      const titleEl = document.createElement('button');
      titleEl.type = 'button';
      titleEl.className = `list-section-title list-sec-${group.key}`;
      titleEl.setAttribute('aria-expanded', String(!collapsed));
      titleEl.innerHTML =
        `<span class="list-sec-caret" aria-hidden="true">▾</span>` +
        `<span>${esc(group.title)} (${group.items.length})</span>`;
      titleEl.addEventListener('click', () => {
        if (listCollapsed.has(group.key)) listCollapsed.delete(group.key);
        else listCollapsed.add(group.key);
        saveListCollapsed();
        renderListView();
      });
      container.appendChild(titleEl);

      const body = document.createElement('div');
      body.className = 'list-section-body';
      body.hidden = collapsed;
      container.appendChild(body);

      group.items.forEach(({ game, entry, s, e }) => {
        body.appendChild(buildListEntry(game, entry, s, e));
      });
    });
  }

  /* ── 리스트 항목 한 줄 ── */
  function buildListEntry(game, entry, s, e) {
    const dur = D.diffDays(s, e);
    const status = entryStatus(entry, game);
    let countdown = '';
    if (status.cls === 'status-active') {
      const endMs = entryEndMs(entry, game);
      const left = endMs - Date.now();
      countdown = `<span class="list-countdown${left < 86400000 ? ' soon' : ''}" data-end="${endMs}"` +
        ` title="${esc(t('tooltipEnd', '종료:'))} ${esc(fmtKstTime(endMs))}">⏳ ${esc(fmtCountdown(left))}</span>`;
      // 남은 시간은 카운트다운이 보여주므로 뱃지는 상태만 남긴다
      status.label = t('listOngoing', '진행중');
    }

    const iconHtml = game.iconUrl
      ? `<img class="chip-icon-img" src="${esc(game.iconUrl)}" alt="" data-img-fallback="hide">`
      : `<span class="chip-icon">${esc(game.icon || '')}</span>`;

    const item = document.createElement('div');
    item.className = 'list-entry';
    item.tabIndex = 0;
    item.setAttribute('role', 'button');
    item.innerHTML = `
      <div class="detail-entry-bar-indicator type-${entry.type}${entry.tentative ? ' tentative' : ''}"></div>
      <div class="list-entry-game" style="--chip-color:${esc(game.color)}">
        ${iconHtml}<span class="list-entry-game-name">${esc(gameName(game))}</span>
      </div>
      <div class="detail-entry-main">
        <div class="detail-entry-title-row">
          <span class="detail-entry-title">${esc(entryTitle(entry))}</span>
          ${entry.tentative ? `<span class="detail-entry-tentative-badge">⚠ ${esc(t('legendTentative', '미확정'))}</span>` : ''}
        </div>
        ${entrySubtitle(entry) ? `<div class="detail-entry-subtitle">${esc(entrySubtitle(entry))}</div>` : ''}
      </div>
      <div class="detail-entry-dates">
        <span class="detail-date-range">${D.fmtShort(s)} → ${D.fmtShort(e)}</span>
        <span class="detail-date-dur">${esc(fmtDuration(dur))}${entry.version ? ` · v${esc(entry.version)}` : ''}</span>
        ${countdown}
      </div>
      <div class="detail-entry-status ${status.cls}">${esc(status.label)}</div>
    `;
    const open = () => openEntryModal(game, entry);
    item.addEventListener('click', open);
    item.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
    return item;
  }

  /* ── 마감순 뷰 — 게임 구분 없이 종료일이 가까운 순, 종료일별로 묶는다 ── */
  const WEEKDAYS = {
    ko: ['일', '월', '화', '수', '목', '금', '토'],
    en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  };

  function renderDeadlineGroups(container, items) {
    const now = Date.now();
    const live = items
      .filter(it => it.endMs > now)
      .sort((a, b) => (a.endMs - b.endMs) || (a.s - b.s));

    if (live.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = t('listEmpty', '표시할 일정이 없습니다.');
      container.appendChild(empty);
      return;
    }

    const wd = WEEKDAYS[curLang()] || WEEKDAYS.ko;
    let body = null;
    let lastKey = null;
    const kstToday = gameToday(null);
    live.forEach(({ game, entry, s, e, endMs }) => {
      // 실제 마감 순간의 KST 날짜로 묶는다. 헤더 시계와 같은 달력을 쓰므로
      // 초기화 전 새벽(게임 기준으론 아직 전날)에 끝나는 일정도 날짜가 어긋나지 않는다.
      const day = kstDate(endMs - 1);
      const key = day.getTime();
      if (key !== lastKey) {
        lastKey = key;
        const n = D.diffDays(kstToday, day);
        const when = n === 0 ? t('deadlineToday', '오늘 종료')
          : n === 1 ? t('deadlineTomorrow', '내일 종료')
          : `D-${n}`;
        const head = document.createElement('div');
        head.className = `list-section-title deadline-head${n <= 1 ? ' deadline-soon' : ''}`;
        head.innerHTML =
          `<span>${D.fmtShort(day)} (${esc(wd[day.getDay()])})</span>` +
          `<span class="deadline-when">${esc(when)}</span>`;
        container.appendChild(head);
        body = document.createElement('div');
        body.className = 'list-section-body';
        container.appendChild(body);
      }
      body.appendChild(buildListEntry(game, entry, s, e));
    });
  }

  /* ── 오늘 위치로 스크롤 ── */
  function scrollToToday(smooth = true) {
    const scroll = document.getElementById('timeline-scroll');
    const x = CFG.labelW + dateToX(today);
    const target = Math.max(0, x - scroll.clientWidth * 0.35);
    scroll.scrollTo({ left: target, behavior: smooth ? 'smooth' : 'auto' });
  }

  function setupTodayButton() {
    document.getElementById('today-btn').addEventListener('click', () => {
      if (currentView !== 'gantt') setView('gantt');
      scrollToToday(true);
    });
  }

  /* ── iCalendar(.ics) 내보내기 ── */
  function icsEscape(s) {
    return String(s ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function icsDate(d) {
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  function buildIcs() {
    const activeIds = new Set(
      [...document.querySelectorAll('.game-chip.active')].map(c => c.dataset.gameId)
    );
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//subculture-timeline//KO',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
    ];
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z/, 'Z');
    let seq = 0;

    data.games.forEach(game => {
      if (!activeIds.has(game.id)) return;
      visibleEntries(game).forEach(entry => {
        const end = D.parse(entry.end);
        if (isEnded(entry, game)) return; // 종료된 일정은 제외
        const start = D.parse(entry.start);
        const gName = gameName(game);
        const descParts = [];
        if (entrySubtitle(entry)) descParts.push(entrySubtitle(entry));
        if (entry.tentative) descParts.push(t('tooltipTentative', '⚠ 미확정 일정 (변동 가능)'));
        if (entry.source) descParts.push(`${t('tooltipSource', '출처:')} ${entry.source}`);
        lines.push(
          'BEGIN:VEVENT',
          `UID:${game.id}-${entry.id || seq++}-${entry.start}@subculture-timeline`,
          `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${icsDate(start)}`,
          `DTEND;VALUE=DATE:${icsDate(D.addDays(end, 1))}`, // DTEND는 exclusive
          `SUMMARY:${icsEscape(`[${gName}] ${entryTitle(entry)}`)}`,
          descParts.length ? `DESCRIPTION:${icsEscape(descParts.join('\n'))}` : null,
          'END:VEVENT'
        );
      });
    });

    lines.push('END:VCALENDAR');
    return lines.filter(Boolean).join('\r\n');
  }

  function setupIcsExport() {
    document.getElementById('ics-btn').addEventListener('click', () => {
      const blob = new Blob([buildIcs()], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'subculture-timeline.ics';
      a.click();
      // 클릭과 동시에 revoke하면 일부 브라우저에서 다운로드가 취소된다
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  /* ═══════════════════════════════════════
     리딤 코드 (codes.json)
     ═══════════════════════════════════════ */

  let codesData = null;
  let lastFocusedBeforeCodes = null;

  // 처음 수집된 지 이만큼 안 된 코드에 NEW 배지를 단다
  const CODE_NEW_DAYS = 7;

  // 새 코드 구독 경로. NTFY_TOPIC은 워크플로우의 vars.NTFY_TOPIC과 같게 둔다. 비우면 링크를 숨긴다.
  const NTFY_TOPIC = '';
  const CODES_FEED = 'data/codes.xml';

  /* 안 본 코드 — 마지막으로 코드 패널을 연 뒤 새로 생긴 코드.
     NEW 배지(수집 후 7일)와 달리 방문자마다 다르다. 기기에만 남는 편의 기능이라 localStorage로 충분하다. */
  const SEEN_KEY = 'tl-codes-seen';
  let unseenCodes = new Set();

  const codeKey = (gameId, code) => `${gameId}:${String(code).toUpperCase()}`;

  function allCodeKeys() {
    const keys = [];
    const games = codesData && codesData.games ? codesData.games : {};
    Object.entries(games).forEach(([gid, info]) => {
      (info.codes || []).forEach(c => keys.push(codeKey(gid, c.code)));
    });
    return keys;
  }

  function saveSeen(keys) {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(keys)); } catch (e) {}
  }

  function loadUnseen() {
    const keys = allCodeKeys();
    let seen = null;
    try { seen = JSON.parse(localStorage.getItem(SEEN_KEY)); } catch (e) {}
    if (!Array.isArray(seen)) {
      // 첫 방문이면 지금 있는 코드를 전부 본 것으로 친다. 처음부터 배지가 수십 개 뜨면 의미가 없다.
      saveSeen(keys);
      unseenCodes = new Set();
      return;
    }
    const seenSet = new Set(seen);
    unseenCodes = new Set(keys.filter(k => !seenSet.has(k)));
  }

  // 지금 목록만 저장해 사라진 코드가 쌓이지 않게 한다
  function markCodesSeen() {
    if (!codesData) return;
    saveSeen(allCodeKeys());
    unseenCodes = new Set();
    updateCodesBadge();
  }

  function updateCodesBadge() {
    const btn = document.getElementById('codes-btn');
    if (!btn) return;
    let badge = btn.querySelector('.codes-badge');
    const n = unseenCodes.size;
    if (!n) {
      if (badge) badge.remove();
      btn.removeAttribute('aria-description');
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'codes-badge';
      btn.appendChild(badge);
    }
    badge.textContent = n > 99 ? '99+' : String(n);
    btn.setAttribute('aria-description', fmtKey('codesUnseenFmt', '새 코드 {n}개', n));
  }

  /* codes.json은 게임 일정과 갱신 주기가 달라 따로 받는다.
     없거나 깨져도 타임라인은 그대로 동작해야 하므로 실패를 삼킨다. */
  async function loadCodes() {
    try {
      const res = await fetch('data/codes.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      codesData = await res.json();
    } catch (e) {
      console.warn('codes.json 로드 실패:', e);
      codesData = null;
    }
  }

  /* ── 드롭스 (drops.json) ──
     scripts/update_drops.py 가 ttvdrops 에서 모은 Twitch·Kick·치지직 캠페인.
     games.json 에는 쓰지 않고, 불러올 때 각 게임 entries 에 type 'drop' 으로 붙인다.
     그래서 타임라인·상세 패널·목록·마감순·ICS 가 따로 손대지 않아도 드롭스를 다룬다. */
  const DROP_PLATFORMS = { twitch: 'Twitch', kick: 'Kick', chzzk: 'CHZZK' };

  async function loadDrops() {
    let drops = null;
    try {
      const res = await fetch('data/drops.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      drops = await res.json();
    } catch (e) {
      console.warn('drops.json 로드 실패:', e);
      return;
    }
    const byGame = (drops && drops.games) || {};
    data.games.forEach(game => {
      const list = byGame[game.id];
      if (!Array.isArray(list)) return;
      game.entries = (game.entries || []).concat(list.map(d => ({
        type: 'drop',
        id: `${game.id}|drop|${d.id}`,
        title: d.name,
        subtitle: DROP_PLATFORMS[d.platform] || d.platform,
        start: d.start,
        end: d.end,
        endAt: d.endAt,
        link: d.url,
        image: d.image,
        description: d.description,
        source: drops.source,
        drop: d,
      })));
    });
  }

  function buildDropRewards(d) {
    if (!Array.isArray(d.rewards) || !d.rewards.length) return '';
    const req = r => {
      const parts = [];
      if (r.minutes) parts.push(t('dropsWatchFmt', '{n}분 시청').replace('{n}', r.minutes));
      if (r.subs) parts.push(t('dropsSubsFmt', '구독 {n}회').replace('{n}', r.subs));
      return parts.join(' · ');
    };
    return `<div class="entry-modal-rewards">
      <div class="entry-modal-rewards-title">${esc(t('dropsRewards', '보상'))} · ${d.rewards.length}</div>
      <ul>${d.rewards.map(r => `<li><span class="reward-name">${esc(r.name)}</span>${
        req(r) ? `<span class="reward-req">${esc(req(r))}</span>` : ''}</li>`).join('')}</ul>
    </div>`;
  }

  function gameCodes(gameId) {
    const info = codesData && codesData.games ? codesData.games[gameId] : null;
    return (info && Array.isArray(info.codes) && info.codes.length) ? info : null;
  }

  function isNewCode(item) {
    if (!item.added) return false;
    const days = D.diffDays(D.parse(item.added), today);
    return days >= 0 && days <= CODE_NEW_DAYS;
  }

  function fmtKey(key, fallback, n) {
    return t(key, fallback).replace('{n}', n);
  }

  /* ── 클립보드 복사 ── */
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    return ok;
  }

  function copyCode(code) {
    const done = () => showToast(`${code} · ${t('codesCopied', '복사했습니다')}`);
    const fail = () => showToast(t('codesCopyFailed', '복사 실패 — 코드를 직접 선택해 주세요'));
    // clipboard API는 보안 컨텍스트(https/localhost)에서만 동작한다
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(code).then(done, () => (fallbackCopy(code) ? done() : fail()));
      return;
    }
    fallbackCopy(code) ? done() : fail();
  }

  /* ── 코드 한 줄 ── */
  function buildCodeRow(item, gameId) {
    const row = document.createElement('div');
    row.className = 'code-row';
    if (gameId && unseenCodes.has(codeKey(gameId, item.code))) row.classList.add('code-unseen');
    const meta = [item.source, item.added].filter(Boolean).join(' · ');
    row.innerHTML = `
      <button class="code-copy" type="button" data-code="${esc(item.code)}"
              title="${esc(t('codesCopy', '클릭하면 복사됩니다'))}">
        <span class="code-text">${esc(item.code)}</span>
        <span class="code-copy-icon" aria-hidden="true">⧉</span>
      </button>
      <div class="code-reward"${meta ? ` title="${esc(meta)}"` : ''}>${esc(item.reward || '')}${item.expires
        ? ` <span class="code-until">${esc(t('codesUntil', '~{d}까지').replace('{d}', item.expires.slice(5).replace('-', '/')))}</span>`
        : ''}</div>
      ${isNewCode(item) ? `<span class="code-new">${esc(t('codesNew', 'NEW'))}</span>` : ''}
    `;
    return row;
  }

  function buildCodeList(info, gameId) {
    const list = document.createElement('div');
    list.className = 'code-list';
    info.codes.forEach(item => list.appendChild(buildCodeRow(item, gameId)));
    return list;
  }

  /* ── 게임별 접기 ──
     게임이 늘어 전부 펼치면 원하는 게임까지 한참 스크롤해야 한다.
     처음에는 새 코드(NEW·안 본 코드)가 있는 게임만 펼치고, 사용자가 바꾼 상태는 기억한다. */
  const CODES_OPEN_KEY = 'tl-codes-open';
  function loadCodesOpen() {
    try {
      const v = JSON.parse(localStorage.getItem(CODES_OPEN_KEY));
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  }
  function saveCodesOpen(state) {
    try { localStorage.setItem(CODES_OPEN_KEY, JSON.stringify(state)); } catch (e) {}
  }
  function hasFreshCodes(gameId, info) {
    return info.codes.some(c => isNewCode(c) || unseenCodes.has(codeKey(gameId, c.code)));
  }

  /* ── 게임 한 덩어리 (아이콘 + 이름 + 코드 목록) ── */
  function buildCodesGameSection(game, info, open) {
    const wrap = document.createElement('div');
    wrap.className = 'codes-game';
    wrap.id = `codes-game-${game.id}`;
    wrap.classList.toggle('collapsed', !open);

    const iconHtml = game.iconUrl
      ? `<img src="${esc(game.iconUrl)}" alt="" class="game-icon">`
      : esc(game.icon || '');
    const redeem = safeUrl(info.redeemUrl)
      ? `<a class="codes-redeem" href="${esc(info.redeemUrl)}" target="_blank" rel="noopener">${esc(t('codesRedeemLink', '공식 교환 페이지'))} ↗</a>`
      : `<span class="codes-ingame">${esc(t('codesInGame', '게임 내 입력'))}</span>`;

    const head = document.createElement('div');
    head.className = 'codes-game-head';
    head.style.setProperty('--game-color', game.color || 'var(--text-muted)');
    const fresh = hasFreshCodes(game.id, info);
    head.innerHTML = `
      <button type="button" class="codes-game-toggle" aria-expanded="${open}">
        <span class="codes-chevron" aria-hidden="true">▸</span>
        <span class="codes-game-icon">${iconHtml}</span>
        <span class="codes-game-name">${esc(gameFullName(game))}</span>
        <span class="codes-game-count">${esc(fmtKey('codesCountFmt', '{n}개', info.codes.length))}</span>
        ${fresh ? `<span class="code-new">${esc(t('codesNew', 'NEW'))}</span>` : ''}
      </button>
      ${redeem}
    `;
    head.querySelector('.codes-game-toggle').addEventListener('click', () => {
      const nowOpen = wrap.classList.toggle('collapsed') === false;
      head.querySelector('.codes-game-toggle').setAttribute('aria-expanded', String(nowOpen));
      const state = loadCodesOpen();
      state[game.id] = nowOpen;
      saveCodesOpen(state);
    });
    wrap.appendChild(head);
    wrap.appendChild(buildCodeList(info, game.id));
    return wrap;
  }

  /* ── 패널 위쪽 게임 바로가기 ── */
  function buildCodesNav(sections) {
    const nav = document.createElement('nav');
    nav.className = 'codes-nav';
    nav.setAttribute('aria-label', t('codesNavLabel', '게임 바로가기'));
    sections.forEach(({ game, info }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'codes-nav-chip';
      b.style.setProperty('--game-color', game.color || 'var(--text-muted)');
      const icon = game.iconUrl
        ? `<img src="${esc(game.iconUrl)}" alt="" data-img-fallback="remove">`
        : `<span>${esc(game.icon || '')}</span>`;
      b.innerHTML = `${icon}${esc(gameName(game))}<span class="codes-nav-count">${info.codes.length}</span>${
        hasFreshCodes(game.id, info) ? '<span class="codes-nav-dot" aria-hidden="true"></span>' : ''}`;
      b.addEventListener('click', () => {
        const sec = document.getElementById(`codes-game-${game.id}`);
        if (!sec) return;
        if (sec.classList.contains('collapsed')) sec.querySelector('.codes-game-toggle').click();
        sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      nav.appendChild(b);
    });
    return nav;
  }

  /* ── 코드 패널 ── */
  function renderCodesPanel() {
    const content = document.getElementById('codes-panel-content');
    if (!content) return;
    content.innerHTML = '';

    const updatedEl = document.getElementById('codes-updated');
    if (updatedEl) {
      const when = codesData && codesData.meta ? codesData.meta.lastUpdated : '';
      updatedEl.textContent = when ? `${t('dataUpdated', '데이터 기준:')} ${when}` : '';
    }

    // 게임 순서는 타임라인과 같게 (드래그로 바꾼 순서를 그대로 따른다)
    const sections = (data && data.games ? data.games : [])
      .map(game => ({ game, info: gameCodes(game.id) }))
      .filter(x => x.info);

    if (!sections.length) {
      const empty = document.createElement('div');
      empty.className = 'codes-empty';
      empty.textContent = t('codesEmpty', '수집된 리딤 코드가 없습니다.');
      content.appendChild(empty);
      return;
    }

    content.appendChild(buildCodesSubscribe());
    content.appendChild(buildCodesNav(sections));

    const saved = loadCodesOpen();
    const anyFresh = sections.some(({ game, info }) => hasFreshCodes(game.id, info));
    sections.forEach(({ game, info }, i) => {
      // 저장한 상태가 우선. 없으면 새 코드가 있는 게임만, 그것도 없으면 첫 게임만 펼친다.
      const open = game.id in saved ? !!saved[game.id]
        : anyFresh ? hasFreshCodes(game.id, info) : i === 0;
      content.appendChild(buildCodesGameSection(game, info, open));
    });

    const note = document.createElement('div');
    note.className = 'codes-note';
    note.textContent = t('codesNote', '지역·계정 조건에 따라 쓸 수 없는 코드가 있을 수 있습니다.');
    content.appendChild(note);
  }

  /* ── 새 코드 알림 받기 ── */
  function buildCodesSubscribe() {
    const wrap = document.createElement('div');
    wrap.className = 'codes-subscribe';
    const links = [];
    if (NTFY_TOPIC) {
      links.push(`<a href="https://ntfy.sh/${encodeURIComponent(NTFY_TOPIC)}" target="_blank" rel="noopener"
        title="${esc(t('codesNtfyHint', 'ntfy 앱이나 브라우저에서 구독하면 새 코드가 푸시로 옵니다'))}">${esc(t('codesNtfy', '푸시 알림 (ntfy)'))} ↗</a>`);
    }
    links.push(`<a href="${esc(CODES_FEED)}" target="_blank" rel="noopener"
      title="${esc(t('codesFeedHint', 'RSS 리더에 이 주소를 넣으면 새 코드를 받아볼 수 있습니다'))}">${esc(t('codesFeed', 'RSS 피드'))} ↗</a>`);
    wrap.innerHTML = `<span class="codes-subscribe-label">${esc(t('codesSubscribe', '새 코드 알림 받기'))}</span>${links.join('')}`;
    return wrap;
  }

  function codesPanelOpen() {
    const panel = document.getElementById('codes-panel');
    return !!panel && panel.classList.contains('open');
  }

  function openCodesPanel() {
    const panel = document.getElementById('codes-panel');
    const overlay = document.getElementById('codes-overlay');
    if (!panel || !overlay) return;
    // 이번에 연 패널에서는 안 본 코드를 강조해 두고, 배지만 바로 지운다
    renderCodesPanel();
    markCodesSeen();
    panel.classList.add('open');
    overlay.classList.add('open');
    lastFocusedBeforeCodes = document.activeElement;
    document.getElementById('codes-panel-close').focus();
  }

  function closeCodesPanel() {
    const panel = document.getElementById('codes-panel');
    const overlay = document.getElementById('codes-overlay');
    if (!panel || !overlay) return;
    panel.classList.remove('open');
    overlay.classList.remove('open');
    if (lastFocusedBeforeCodes && document.contains(lastFocusedBeforeCodes)) {
      lastFocusedBeforeCodes.focus();
    }
    lastFocusedBeforeCodes = null;
  }

  function setupCodesPanel() {
    const btn = document.getElementById('codes-btn');
    const panel = document.getElementById('codes-panel');
    if (!btn || !panel) return;

    loadUnseen();
    updateCodesBadge();
    btn.addEventListener('click', openCodesPanel);
    document.getElementById('codes-panel-close').addEventListener('click', closeCodesPanel);
    document.getElementById('codes-overlay').addEventListener('click', closeCodesPanel);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && codesPanelOpen()) closeCodesPanel();
    });

    // 포커스 트랩 — Tab 순환을 패널 안으로 제한
    panel.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusables = panel.querySelectorAll('button, a[href], [tabindex="0"]');
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });

    // 코드 버튼은 상세 패널 안에도 생기므로 문서 단위로 한 번만 건다
    document.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('.code-copy');
      if (!copyBtn) return;
      e.preventDefault();
      copyCode(copyBtn.dataset.code || '');
    });

    // 언어를 바꾸면 열려 있는 패널의 문구도 따라간다
    document.addEventListener('tl-langchange', () => {
      if (codesPanelOpen()) renderCodesPanel();
    });
  }

  /* ── Public API ── */
  return { init, setupRangeControl };

})();

document.addEventListener('DOMContentLoaded', async () => {
  // i18n 먼저 로드 (언어 버튼 + 텍스트)
  // 번역 파일을 못 받아도 타임라인은 기본(한국어) 문구로 그린다
  if (typeof I18n !== 'undefined') {
    try { await I18n.init(); } catch (e) { console.error('i18n 로드 실패:', e); }
  }
  Timeline.init();
  Timeline.setupRangeControl();
});
