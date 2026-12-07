/*
 * app.js — C·H·N·O Timer (카페인 수면 타이머)
 *
 * • 음료 DB: data/caffeine_beverages_ko.json (브랜드 공식 표기·라벨·식약처 자료)
 * • 계산: js/caffeine.js (지수 반감기 모델 + 나이·체중 보정)
 * • 저장: localStorage (프로필 / 기록 / 즐겨찾기 / 최근 / 마지막 사이즈)
 */
(function () {
  'use strict';

  var C = window.CHNO;
  var KEY = {
    profile: 'chno.profile.v1',
    doses: 'chno.doses.v1',
    favorites: 'chno.fav.v1',
    recent: 'chno.recent.v1',
    lastVariant: 'chno.lastVariant.v1',
    notified: 'chno.notified.v1',
    briefing: 'chno.briefing.v1',
    celebrated: 'chno.celebrated.v1',
    warned: 'chno.warned.v1'
  };

  /* ── 제휴 · 광고 슬롯 ──────────────────────────────────────────
     섭취 가드 모달의 "대신 이건 어때요" 아래에 들어가는 자리다.
     나중에 쿠팡 파트너스 링크, 애드센스(반응형/네이티브), AdMob 네이티브 광고를
     붙일 때 이 객체만 고치면 된다.

       PARTNER_RECOMMENDATION_SLOT.enabled = true;
       PARTNER_RECOMMENDATION_SLOT.render = function () {
         return '<a class="partner-card" href="https://link.coupang.com/..." target="_blank" rel="sponsored noopener">...</a>';
       };

     render()가 빈 값을 돌려주면 아래 기본 자리 표시가 그대로 보인다. */
  var PARTNER_RECOMMENDATION_SLOT = {
    id: 'partner-recommendation',
    enabled: false,
    title: '제휴 추천 자리',
    subtitle: '쿠팡 파트너스 · 애드센스 · AdMob 네이티브 광고를 연결할 수 있는 슬롯입니다. (코드에서 PARTNER_RECOMMENDATION_SLOT 설정)',
    render: null
  };

  var CATEGORIES = [
    { id: 'all', label: '전체' },
    { id: 'fav', label: '★ 즐겨찾기' },
    { id: 'recent', label: '최근' },
    { id: 'franchise', label: '프랜차이즈' },
    { id: 'rtd', label: '편의점' },
    { id: 'energy', label: '에너지' },
    { id: 'tea_soda', label: '차·탄산' },
    { id: 'etc', label: '기준값' }
  ];

  var CATEGORY_INITIAL = {
    franchise: '카페',
    rtd: '편의점',
    energy: '에너지드링크',
    tea_soda: '차·탄산',
    etc: '기준값'
  };

  var state = {
    data: null,
    itemsById: new Map(),
    profile: Object.assign({}, C.DEFAULT_PROFILE),
    doses: [],
    favorites: new Set(),
    recent: [],
    lastVariant: {},
    filter: 'all',
    favOnly: false,
    query: '',
    openItemId: null,
    lastRemoved: null,
    toastTimer: null,
    notifiedKey: null,
    briefingSkipDate: null,
    celebratedKey: null,
    warnedKey: null,
    pendingLog: null,
    warnShownAt: 0,
    lastChartAt: 0,
    installPrompt: null,
    modalOpen: false,
    sheetOpen: false,
    audio: null
  };

  // ── 작은 도우미 ─────────────────────────────────────────────
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (error) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* 저장 공간이 없거나 사생활 보호 모드 — 앱은 계속 동작한다 */
    }
  }

  function normalizeProfile(raw) {
    var p = Object.assign({}, C.DEFAULT_PROFILE, raw && typeof raw === 'object' ? raw : {});
    var age = Number(p.age);
    var weight = Number(p.weightKg);
    var base = Number(p.baseHalfLifeHours);
    p.age = isFinite(age) ? Math.min(120, Math.max(1, Math.round(age))) : C.DEFAULT_PROFILE.age;
    p.weightKg = isFinite(weight) ? Math.min(200, Math.max(30, Math.round(weight))) : C.DEFAULT_PROFILE.weightKg;
    p.baseHalfLifeHours = isFinite(base) ? Math.min(7, Math.max(3.5, Math.round(base * 10) / 10)) : C.DEFAULT_PROFILE.baseHalfLifeHours;
    if (!C.SENSITIVITY[p.sensitivity]) p.sensitivity = 'normal';
    if (p.thresholdMode !== 'manual') p.thresholdMode = 'auto';
    var th = Number(p.thresholdMg);
    p.thresholdMg = isFinite(th) ? Math.min(300, Math.max(0, Math.round(th))) : C.DEFAULT_PROFILE.thresholdMg;
    if (typeof p.bedtime !== 'string' || !/^\d{1,2}:\d{2}$/.test(p.bedtime)) p.bedtime = C.DEFAULT_PROFILE.bedtime;
    p.notify = !!p.notify;
    p.mute = !!p.mute;
    return p;
  }

  function loadState() {
    state.profile = normalizeProfile(loadJSON(KEY.profile, null));

    var storedDoses = loadJSON(KEY.doses, []);
    if (Array.isArray(storedDoses)) {
      state.doses = storedDoses
        .filter(function (d) {
          return d && isFinite(d.mg) && d.mg >= 0 && isFinite(d.atMs);
        })
        .map(function (d) {
          return {
            id: String(d.id || ''),
            itemId: String(d.itemId || 'custom'),
            brand: String(d.brand || '직접 입력'),
            name: String(d.name || '음료'),
            label: String(d.label || ''),
            volumeMl: Number(d.volumeMl) || 0,
            mg: Number(d.mg) || 0,
            atMs: Number(d.atMs)
          };
        })
        .slice(-80);
    }

    var favs = loadJSON(KEY.favorites, []);
    state.favorites = new Set(Array.isArray(favs) ? favs.map(String) : []);

    var recent = loadJSON(KEY.recent, []);
    state.recent = Array.isArray(recent) ? recent.map(String).slice(0, 12) : [];

    var lastVariant = loadJSON(KEY.lastVariant, {});
    state.lastVariant = lastVariant && typeof lastVariant === 'object' ? lastVariant : {};

    state.notifiedKey = loadJSON(KEY.notified, null);
    state.celebratedKey = loadJSON(KEY.celebrated, null);
    var briefing = loadJSON(KEY.briefing, null);
    state.briefingSkipDate = briefing && briefing.date ? String(briefing.date) : null;
    state.warnedKey = loadJSON(KEY.warned, null);
  }

  function saveDoses() { saveJSON(KEY.doses, state.doses); }
  function saveProfile() { saveJSON(KEY.profile, state.profile); }

  // ── 데이터 로드 ────────────────────────────────────────────
  async function loadData() {
    var response = await fetch('data/caffeine_beverages_ko.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error('DB 응답 ' + response.status);
    var data = await response.json();
    if (!data || !Array.isArray(data.items)) throw new Error('DB 형식 오류');
    state.data = data;
    state.itemsById.clear();
    data.items.forEach(function (item) {
      state.itemsById.set(item.id, item);
    });
  }

  // ── 필터/검색 ─────────────────────────────────────────────
  function matchesQuery(item, query) {
    if (!query) return true;
    var haystack = [item.name, item.name_en, item.brand]
      .concat(item.tags || [])
      .join(' ')
      .toLowerCase();
    // 공백을 무시한 검색도 허용 ("아메 리카노")
    var compact = haystack.replace(/\s+/g, '');
    var q = query.toLowerCase().trim();
    return haystack.indexOf(q) >= 0 || compact.indexOf(q.replace(/\s+/g, '')) >= 0;
  }

  function currentItems() {
    if (!state.data) return [];
    var list = state.data.items.filter(function (item) {
      if (state.favOnly && !state.favorites.has(item.id)) return false;
      if (state.filter === 'fav' && !state.favorites.has(item.id)) return false;
      if (state.filter === 'recent' && state.recent.indexOf(item.id) < 0) return false;
      if (state.filter !== 'all' && state.filter !== 'fav' && state.filter !== 'recent' &&
          item.category !== state.filter) return false;
      return matchesQuery(item, state.query);
    });
    if (state.filter === 'recent') {
      list.sort(function (a, b) {
        return state.recent.indexOf(a.id) - state.recent.indexOf(b.id);
      });
    }
    return list;
  }

  function mgRange(item) {
    var values = item.variants.map(function (v) { return Number(v.caffeine_mg) || 0; });
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    return { min: min, max: max };
  }

  function isEstimated(item) {
    return item.variants.every(function (v) { return v.confidence === 'estimated'; });
  }

  // ── 렌더: 칩 ─────────────────────────────────────────────
  function renderChips() {
    var wrap = $('#chips');
    if (!wrap || !state.data) return;
    var counts = { all: state.data.items.length };
    state.data.items.forEach(function (item) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    });
    counts.fav = state.favorites.size;
    counts.recent = state.recent.length;

    wrap.innerHTML = CATEGORIES.map(function (cat) {
      var n = counts[cat.id] || 0;
      if ((cat.id === 'fav' || cat.id === 'recent') && n === 0) return '';
      var selected = state.filter === cat.id ? 'true' : 'false';
      return '<button type="button" class="chip" role="tab" aria-selected="' + selected + '" data-filter="' +
        cat.id + '">' + escapeHtml(cat.label) + '<span class="n">' + n + '</span></button>';
    }).join('');
  }

  // ── 렌더: 음료 목록 ───────────────────────────────────────
  function variantSummary(item) {
    if (item.variants.length === 1) return item.variants[0].label;
    var volumes = item.variants.map(function (v) { return v.volume_ml; });
    var minV = Math.min.apply(null, volumes);
    var maxV = Math.max.apply(null, volumes);
    var size = minV === maxV ? minV + 'ml' : minV + '~' + maxV + 'ml';
    return size + ' · ' + item.variants.length + '가지';
  }

  function rowHtml(item) {
    var range = mgRange(item);
    var single = item.variants.length === 1;
    var fav = state.favorites.has(item.id);
    var last = state.lastVariant[item.id];
    var mgText;
    var approx = single && isEstimated(item) ? '≈' : '';
    if (single || Math.round(range.min) === Math.round(range.max)) {
      mgText = '<b>' + approx + Math.round(range.min) + '</b><span>mg</span>';
    } else {
      mgText = '<b>' + Math.round(range.min) + '–' + Math.round(range.max) + '</b><span>mg</span>';
    }
    var quick = '';
    if (last) {
      quick = '<button type="button" class="quick" data-quick="' + escapeHtml(item.id) +
        '" aria-label="' + escapeHtml(last + ' 사이즈로 바로 기록') + '">+' + escapeHtml(last) + '</button>';
    }
    var est = isEstimated(item) ? '<span class="est" title="공식 수치가 없어 계산한 근사값">추정</span>' : '';
    return '' +
      '<div class="drink" data-row="' + escapeHtml(item.id) + '">' +
        '<button type="button" class="drink-main" data-item="' + escapeHtml(item.id) + '">' +
          '<span class="drink-text">' +
            '<span class="drink-name">' + escapeHtml(item.name) + est + '</span>' +
            '<span class="drink-meta">' + escapeHtml(variantSummary(item)) + '</span>' +
          '</span>' +
          '<span class="drink-mg' + (single ? '' : ' multi') + '">' + mgText + '</span>' +
        '</button>' +
        quick +
        '<button type="button" class="star" data-fav="' + escapeHtml(item.id) +
          '" aria-pressed="' + (fav ? 'true' : 'false') + '" aria-label="' + escapeHtml(item.name) + ' 즐겨찾기">★</button>' +
      '</div>';
  }

  function renderList() {
    var list = currentItems();
    var wrap = $('#beverage-list');
    var empty = $('#empty');
    $('#list-count').textContent = list.length + '개 음료';

    if (!list.length) {
      wrap.innerHTML = '';
      empty.hidden = false;
      $('#btn-empty-custom').hidden = false;
      return;
    }
    empty.hidden = true;

    if (state.filter === 'recent') {
      wrap.innerHTML = list.map(function (item) {
        return '<div class="brand-group">' + rowHtml(item) + '</div>';
      }).join('');
      return;
    }

    var groups = new Map();
    list.forEach(function (item) {
      if (!groups.has(item.brand)) groups.set(item.brand, []);
      groups.get(item.brand).push(item);
    });

    var html = '';
    groups.forEach(function (items, brand) {
      html += '<div class="brand-group"><div class="brand-head">' + escapeHtml(brand) + '</div>' +
        items.map(rowHtml).join('') + '</div>';
    });
    wrap.innerHTML = html;
  }

  // ── 렌더: 오늘 기록 ───────────────────────────────────────
  function todayDoses() {
    var start = C.startOfToday(Date.now());
    return state.doses.filter(function (d) { return d.atMs >= start; });
  }

  function renderLog() {
    var listEl = $('#log-list');
    var emptyEl = $('#log-empty');
    var clearBtn = $('#btn-clear-day');
    var today = todayDoses();
    var total = today.reduce(function (sum, d) { return sum + d.mg; }, 0);
    $('#log-total').textContent = Math.round(total) + 'mg';
    clearBtn.hidden = today.length === 0;

    if (!today.length) {
      listEl.innerHTML = '';
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;
    var hl = C.effectiveHalfLifeHours(state.profile);
    var now = Date.now();
    listEl.innerHTML = today.slice().sort(function (a, b) { return b.atMs - a.atMs; }).map(function (d) {
      var nowMg = C.remainingMg(d, now, hl);
      var sub = d.mg + 'mg' + (d.volumeMl ? ' · ' + d.volumeMl + 'ml' : '') +
        ' · 지금 ' + Math.round(nowMg) + 'mg';
      return '<li class="log-item">' +
        '<span class="log-time">' + C.formatClock(d.atMs) + '</span>' +
        '<span class="log-body">' +
          '<span class="log-name">' + escapeHtml(d.brand) + ' ' + escapeHtml(d.name) +
            (d.label ? ' <span class="log-sub" style="display:inline">' + escapeHtml(d.label) + '</span>' : '') +
          '</span>' +
          '<span class="log-sub">' + escapeHtml(sub) + '</span>' +
        '</span>' +
        '<button type="button" class="log-del" data-del="' + escapeHtml(d.id) + '" aria-label="기록 삭제">×</button>' +
      '</li>';
    }).join('');
  }

  // ── 렌더: 타이머 ─────────────────────────────────────────
  function computeNow() {
    var now = Date.now();
    var hl = C.effectiveHalfLifeHours(state.profile);
    var doses = state.doses;
    var total = C.totalAt(doses, now, hl);
    var threshold = C.sleepThresholdMg(state.profile);
    var minutes = C.minutesUntilBelow(doses, threshold, hl, now);
    var forecast = C.forecastAtBedtime(doses, state.profile, now);
    var dayTotal = C.totalIntakeSince(doses, C.startOfToday(now));
    return {
      now: now,
      halfLife: hl,
      total: total,
      threshold: threshold,
      minutes: minutes,
      safeAt: minutes === Infinity ? Infinity : now + minutes * C.MINUTE_MS,
      forecast: forecast,
      dayTotal: dayTotal,
      dailyLimit: C.dailyLimitMg(state.profile)
    };
  }

  function renderTimer() {
    var c = computeNow();
    var weight = state.profile.weightKg;

    $('#now-mg').textContent = c.total >= 100 ? Math.round(c.total) : (Math.round(c.total * 10) / 10);
    $('#now-mgkg').textContent = C.mgPerKg(c.total, weight).toFixed(2) + ' mg/kg';
    $('#now-plasma').textContent = C.plasmaMgPerL(c.total, weight).toFixed(1) + ' mg/L';
    $('#now-half').textContent = '반감기 ' + c.halfLife.toFixed(1) + 'h';

    var status = C.statusFor(c.forecast.mg, c.threshold);
    var badge = $('#status-badge');
    badge.dataset.status = status;
    badge.textContent = status === 'safe' ? '숙면 안전' : status === 'care' ? '주의' : '위험';

    $('#sleep-countdown').textContent = c.total <= c.threshold
      ? '지금 안전'
      : (c.minutes === Infinity ? '48시간 내 불가' : C.formatDuration(c.minutes));
    $('#safe-clock').textContent = c.total <= c.threshold
      ? C.formatClock(c.now)
      : (c.safeAt === Infinity ? '—' : C.formatClock(c.safeAt));
    $('#threshold-label').textContent = Math.round(c.threshold) + 'mg';

    $('#bedtime-label').textContent = state.profile.bedtime;
    $('#bedtime-mg').textContent = Math.round(c.forecast.mg) + 'mg';
    var bedStatus = $('#bedtime-status');
    bedStatus.textContent = status === 'safe' ? '안전' : status === 'care' ? '주의' : '위험';
    bedStatus.style.color = status === 'safe' ? 'var(--mint)' : status === 'care' ? 'var(--amber)' : 'var(--danger)';

    var pct = Math.min(100, (c.dayTotal / Math.max(1, c.dailyLimit)) * 100);
    $('#gauge-fill').style.width = pct.toFixed(1) + '%';
    $('#daily-gauge').setAttribute('aria-valuemax', String(c.dailyLimit));
    $('#daily-gauge').setAttribute('aria-valuenow', String(Math.round(c.dayTotal)));
    var limitLabel = C.isYouth(state.profile)
      ? '청소년 권고 ' + c.dailyLimit + 'mg (2.5mg/kg)'
      : '성인 권고 ' + c.dailyLimit + 'mg';
    $('#daily-line').textContent = '오늘 ' + Math.round(c.dayTotal) + 'mg · ' + limitLabel;

    // 미니 바
    $('#mini-mg').textContent = Math.round(c.total);
    $('#mini-sleep').textContent = c.total <= c.threshold
      ? '지금 안전'
      : (c.minutes === Infinity ? '—' : C.formatDuration(c.minutes));

    // 문서 제목에 남은 시간
    document.title = (c.total > 0 ? Math.round(c.total) + 'mg · ' : '') + '카페인 수면 타이머';

    maybeRing(c);
    return c;
  }

  // ── 차트 ─────────────────────────────────────────────────
  function drawChart() {
    var svg = $('#curve');
    var wrap = $('#chart-wrap');
    if (!svg || !wrap) return;

    var width = Math.max(260, wrap.clientWidth || 340);
    var height = width < 520 ? 152 : 196;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    svg.setAttribute('height', String(height));

    var pad = { l: 38, r: 10, t: 10, b: 20 };
    var now = Date.now();
    var hl = C.effectiveHalfLifeHours(state.profile);
    var threshold = C.sleepThresholdMg(state.profile);
    var forecast = C.forecastAtBedtime(state.doses, state.profile, now);
    var today = todayDoses();

    var earliest = now;
    today.forEach(function (d) { if (d.atMs < earliest) earliest = d.atMs; });
    var start = Math.min(now - 45 * C.MINUTE_MS, earliest - 10 * C.MINUTE_MS);
    start = Math.max(start, now - 8 * C.HOUR_MS);
    var end = Math.max(now + 12 * C.HOUR_MS, forecast.atMs + 30 * C.MINUTE_MS);

    var samples = C.decayCurve(state.doses, hl, start, end, 140);
    var maxMg = Math.max(60, threshold * 1.6, forecast.mg * 1.2);
    samples.forEach(function (s) { if (s.mg > maxMg) maxMg = s.mg; });
    maxMg = maxMg * 1.08;

    var plotW = width - pad.l - pad.r;
    var plotH = height - pad.t - pad.b;
    function xOf(t) { return pad.l + ((t - start) / (end - start)) * plotW; }
    function yOf(mg) { return pad.t + plotH - (mg / maxMg) * plotH; }

    var line = samples.map(function (s, i) {
      return (i ? 'L' : 'M') + xOf(s.t).toFixed(1) + ' ' + yOf(s.mg).toFixed(1);
    }).join(' ');
    var area = line + ' L' + xOf(end).toFixed(1) + ' ' + yOf(0).toFixed(1) +
      ' L' + xOf(start).toFixed(1) + ' ' + yOf(0).toFixed(1) + ' Z';

    var grid = '';
    [0, 0.25, 0.5, 0.75, 1].forEach(function (f) {
      var y = (pad.t + plotH * f).toFixed(1);
      grid += '<line x1="' + pad.l + '" y1="' + y + '" x2="' + (width - pad.r) + '" y2="' + y +
        '" stroke="var(--line-soft)" stroke-width="1" />';
    });

    // y축 라벨 (0, 절반, 최대)
    var yLabels = '';
    [[0, maxMg], [0.5, maxMg / 2], [1, maxMg]].forEach(function (pair) {
      var value = pair[1];
      var y = yOf(value) + 4;
      yLabels += '<text x="' + (pad.l - 6) + '" y="' + y.toFixed(1) +
        '" text-anchor="end" font-size="9.5" fill="var(--text-3)">' + Math.round(value) + '</text>';
    });

    // x축 라벨
    var xLabels = '';
    [0, 0.25, 0.5, 0.75, 1].forEach(function (f) {
      var t = start + (end - start) * f;
      var anchor = f === 0 ? 'start' : f === 1 ? 'end' : 'middle';
      xLabels += '<text x="' + xOf(t).toFixed(1) + '" y="' + (height - 6) +
        '" text-anchor="' + anchor + '" font-size="9.5" fill="var(--text-3)">' +
        C.formatClock(t) + '</text>';
    });

    // 임계선
    var thY = yOf(threshold);
    var thresholdLine = '<line x1="' + pad.l + '" y1="' + thY.toFixed(1) + '" x2="' + (width - pad.r) +
      '" y2="' + thY.toFixed(1) + '" stroke="var(--mint)" stroke-width="1.4" stroke-dasharray="5 4" opacity="0.85" />' +
      '<text x="' + (width - pad.r - 2) + '" y="' + (thY - 5).toFixed(1) +
      '" text-anchor="end" font-size="9.5" fill="var(--mint)">임계 ' + Math.round(threshold) + 'mg</text>';

    // 취침선
    var bedX = xOf(forecast.atMs);
    var bedLine = bedX >= pad.l && bedX <= width - pad.r
      ? '<line x1="' + bedX.toFixed(1) + '" y1="' + pad.t + '" x2="' + bedX.toFixed(1) + '" y2="' +
        (pad.t + plotH) + '" stroke="var(--violet)" stroke-width="1.3" stroke-dasharray="4 4" opacity="0.9" />' +
        '<text x="' + (bedX - 4).toFixed(1) + '" y="' + (pad.t + 10) +
        '" text-anchor="end" font-size="9.5" fill="var(--violet)">취침</text>'
      : '';

    // 섭취 지점 표시
    var dots = today.map(function (d) {
      if (d.atMs < start) return '';
      var cx = xOf(d.atMs).toFixed(1);
      return '<circle cx="' + cx + '" cy="' + (pad.t + plotH).toFixed(1) +
        '" r="2.6" fill="var(--amber)" opacity="0.75" />';
    }).join('');

    // 지금 점
    var nowX = xOf(now);
    var nowY = yOf(C.totalAt(state.doses, now, hl));
    var nowDot = '<circle cx="' + nowX.toFixed(1) + '" cy="' + nowY.toFixed(1) +
      '" r="4.6" fill="var(--amber)" stroke="var(--bg)" stroke-width="2" />';

    svg.innerHTML =
      '<defs>' +
        '<linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="var(--amber)" stop-opacity="0.42" />' +
          '<stop offset="100%" stop-color="var(--amber)" stop-opacity="0.02" />' +
        '</linearGradient>' +
      '</defs>' +
      grid +
      '<path d="' + area + '" fill="url(#areaGrad)" />' +
      '<path d="' + line + '" fill="none" stroke="var(--amber)" stroke-width="2.2" stroke-linejoin="round" />' +
      thresholdLine + bedLine + dots + nowDot + yLabels + xLabels;

    state.lastChartAt = Date.now();
  }

  // ── 알림 ─────────────────────────────────────────────────
  function notificationSupported() {
    return typeof window.Notification === 'function';
  }

  function todayKey(c) {
    var d = new Date(c.now);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  /* 숙면 안전 도달 "타이머 종료" — 하루 한 번, 차임 + 알림 + 안내 모달 */
  function maybeRing(c) {
    if (!state.booted) return;
    if (c.dayTotal <= 0) return;
    if (c.total > c.threshold) return;
    if (state.modalOpen || state.sheetOpen) return;

    var key = dateKey(c.now);
    if (state.celebratedKey === key) return;

    // 방금 마신 직후에는 아직 "도달"이 아니므로 잠시 기다린다
    var last = 0;
    todayDoses().forEach(function (d) { if (d.atMs > last) last = d.atMs; });
    if (Date.now() - last < 15 * 60 * 1000) return;

    state.celebratedKey = key;
    saveJSON(KEY.celebrated, key);

    if (state.profile.notify && notificationSupported() && Notification.permission === 'granted' &&
        state.notifiedKey !== key) {
      state.notifiedKey = key;
      saveJSON(KEY.notified, key);
      try {
        new Notification('숙면 안전 구간에 들어왔어요', {
          body: '체내 카페인 ' + Math.round(c.total) + 'mg — 숙면 기준 ' + Math.round(c.threshold) +
            'mg 아래로 내려갔습니다.',
          icon: 'icons/icon-192.png',
          tag: 'chno-safe'
        });
      } catch (error) { /* 알림 실패는 무시 */ }
    }
    playChime();
    showSafeModal(c, false);
  }

  /* 앱을 열었을 때 이미 취침 때 기준을 넘을 것으로 예상되면 한 번 알려준다 */
  function maybeLaunchWarning() {
    if (state.modalOpen) return false;
    var c = computeNow();
    if (c.forecast.status === 'safe' || c.forecast.mg < c.threshold) return false;
    var key = dateKey(Date.now());
    if (state.warnedKey === key) return false;
    state.warnedKey = key;
    saveJSON(KEY.warned, key);
    showCareModal(c, false);
    return true;
  }

  /* 첫 방문·날짜가 바뀐 첫 실행에 부작용 브리핑을 보여준다 */
  function maybeShowBriefing() {
    var key = dateKey(Date.now());
    if (state.briefingSkipDate === key) return false;
    showBriefing();
    return true;
  }

  async function setNotify(on) {
    if (!on) {
      state.profile.notify = false;
      saveProfile();
      return;
    }
    if (!notificationSupported()) {
      showToast('이 브라우저는 알림을 지원하지 않아요');
      state.profile.notify = false;
      return;
    }
    var permission = Notification.permission;
    if (permission === 'default') {
      try { permission = await Notification.requestPermission(); } catch (error) { permission = 'denied'; }
    }
    if (permission === 'granted') {
      state.profile.notify = true;
      saveProfile();
      showToast('숙면 안전 시각에 알려드릴게요');
    } else {
      state.profile.notify = false;
      showToast('브라우저 설정에서 알림을 허용해야 해요');
    }
  }

  // ── 시트 ─────────────────────────────────────────────────
  function openSheet(title, sub, bodyHtml) {
    $('#sheet-title').textContent = title;
    $('#sheet-sub').textContent = sub || '';
    $('#sheet-body').innerHTML = bodyHtml;
    var sheet = $('#sheet');
    var backdrop = $('#backdrop');
    sheet.hidden = false;
    backdrop.hidden = false;
    // 다음 프레임에 열어 트랜지션이 보이게 한다
    requestAnimationFrame(function () {
      sheet.classList.add('is-open');
      backdrop.classList.add('is-open');
    });
    state.sheetOpen = true;
    syncScrollLock();
    var first = sheet.querySelector('button, input');
    if (first) first.focus({ preventScroll: true });
  }

  function syncScrollLock() {
    document.documentElement.style.overflow = state.sheetOpen || state.modalOpen ? 'hidden' : '';
  }

  function closeSheet() {
    var sheet = $('#sheet');
    var backdrop = $('#backdrop');
    sheet.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    state.sheetOpen = false;
    syncScrollLock();
    state.openItemId = null;
    window.setTimeout(function () {
      if (!sheet.classList.contains('is-open')) {
        sheet.hidden = true;
        backdrop.hidden = true;
        $('#sheet-body').innerHTML = '';
      }
    }, 240);
  }

  function confidenceNote(variant) {
    if (variant.confidence === 'official') return '브랜드 공식 영양정보 표기';
    if (variant.confidence === 'label') return '제품 라벨 표기';
    if (variant.confidence === 'mfds') return '식약처 자료';
    if (variant.confidence === 'secondary') return '공식 표를 인용한 자료';
    return '공식 수치 없음 · 계산한 근사값';
  }

  function openSizeSheet(itemId) {
    var item = state.itemsById.get(itemId);
    if (!item) return;
    state.openItemId = itemId;
    var body = '<div class="size-list">' + item.variants.map(function (variant, index) {
      var approx = variant.confidence === 'estimated' ? '≈' : '';
      return '<button type="button" class="size-btn" data-size="' + index + '">' +
        '<span><span class="s-label">' + escapeHtml(variant.label) + '</span>' +
        '<span class="s-vol">' + variant.volume_ml + 'ml · ' + escapeHtml(confidenceNote(variant)) + '</span></span>' +
        '<span class="s-mg">' + approx + (Math.round(variant.caffeine_mg * 10) / 10) + '<small>mg</small></span>' +
      '</button>';
    }).join('') + '</div>';

    var source = (state.data.sources || []).filter(function (s) { return s.id === item.source_id; })[0];
    if (source) {
      body += '<p class="sheet-note">출처: ' + escapeHtml(source.label) + ' · 확인 ' + escapeHtml(source.checked) + '</p>';
    }
    openSheet(item.name, item.brand + ' · 사이즈를 고르면 바로 기록됩니다', body);
  }

  function openCustomSheet() {
    openSheet('직접 입력', '목록에 없는 음료도 카페인 mg만 알면 기록할 수 있어요.', '' +
      '<form class="form" id="custom-form">' +
        '<div class="field">' +
          '<label for="custom-name">음료 이름</label>' +
          '<input id="custom-name" type="text" maxlength="40" placeholder="예: 집에서 내린 커피" required />' +
        '</div>' +
        '<div class="grid-2">' +
          '<div class="field">' +
            '<label for="custom-mg">카페인 (mg)</label>' +
            '<input id="custom-mg" type="number" inputmode="numeric" min="0" max="1000" step="1" value="100" required />' +
          '</div>' +
          '<div class="field">' +
            '<label for="custom-ml">용량 (ml, 선택)</label>' +
            '<input id="custom-ml" type="number" inputmode="numeric" min="0" max="3000" step="10" placeholder="355" />' +
          '</div>' +
        '</div>' +
        '<button type="submit" class="primary-btn" style="width:100%;height:48px;">기록하고 타이머 시작</button>' +
      '</form>');
  }

  function settingsSummary() {
    var p = state.profile;
    var hl = C.effectiveHalfLifeHours(p);
    var threshold = C.sleepThresholdMg(p);
    var limit = C.dailyLimitMg(p);
    var factor = C.ageHalfLifeFactor(p.age);
    return '<div class="summary-box">' +
      '나이 <b>' + p.age + '세</b> · 몸무게 <b>' + p.weightKg + 'kg</b> 기준<br />' +
      '유효 반감기 <b>' + hl.toFixed(1) + '시간</b> (기본 ' + p.baseHalfLifeHours.toFixed(1) + 'h × 나이 보정 ' + factor.toFixed(2) + ')<br />' +
      '숙면 임계값 <b>' + (Math.round(threshold * 10) / 10) + 'mg</b>' +
      (p.thresholdMode === 'manual' ? ' (직접 지정)' : ' (' + C.SENSITIVITY[p.sensitivity].label + ' ' + C.SENSITIVITY[p.sensitivity].mgPerKg + 'mg/kg × ' + p.weightKg + 'kg)') + '<br />' +
      (C.isYouth(p) ? '청소년 1일 권고량 <b>' + limit + 'mg</b> (2.5mg/kg)' : '성인 1일 권고량 <b>' + limit + 'mg</b>') +
      '</div>';
  }

  function openSettingsSheet() {
    var p = state.profile;
    var body = '<form class="form" id="settings-form" autocomplete="off">' +
      '<div class="grid-2">' +
        '<div class="field"><label for="set-age">나이 (세)</label>' +
          '<input id="set-age" type="number" inputmode="numeric" min="1" max="120" value="' + p.age + '" /></div>' +
        '<div class="field"><label for="set-weight">몸무게 (kg)</label>' +
          '<input id="set-weight" type="number" inputmode="numeric" min="30" max="200" value="' + p.weightKg + '" /></div>' +
      '</div>' +
      '<div class="field"><label>카페인 민감도</label>' +
        '<div class="segmented" role="group" aria-label="카페인 민감도">' +
          ['sensitive', 'normal', 'tolerant'].map(function (key) {
            return '<button type="button" data-sens="' + key + '" aria-pressed="' +
              (p.sensitivity === key ? 'true' : 'false') + '">' +
              C.SENSITIVITY[key].label + '</button>';
          }).join('') +
        '</div>' +
        '<p class="help">숙면 임계값 = 몸무게 × 민감도 계수 (민감 0.5 · 보통 0.7 · 둔감 1.0 mg/kg)</p>' +
      '</div>' +
      '<div class="field"><label for="set-bedtime">취침 예정 시각</label>' +
        '<input id="set-bedtime" type="time" value="' + escapeHtml(p.bedtime) + '" /></div>' +
      '<div class="field"><label for="set-half">카페인 반감기 (기본값)</label>' +
        '<div class="range-row">' +
          '<input id="set-half" type="range" min="3.5" max="7" step="0.1" value="' + p.baseHalfLifeHours + '" />' +
          '<span class="range-value" id="half-value">' + p.baseHalfLifeHours.toFixed(1) + 'h</span>' +
        '</div>' +
        '<p class="help">성인 평균 5시간. 나이에 따라 자동 보정됩니다(청소년 −8%, 50세 이상 +10%, 65세 이상 +20%).</p>' +
      '</div>' +
      '<div class="field"><label>숙면 임계값</label>' +
        '<div class="segmented" role="group" aria-label="임계값 방식">' +
          '<button type="button" data-thmode="auto" aria-pressed="' + (p.thresholdMode === 'auto' ? 'true' : 'false') + '">체중 기준</button>' +
          '<button type="button" data-thmode="manual" aria-pressed="' + (p.thresholdMode === 'manual' ? 'true' : 'false') + '">직접 지정</button>' +
        '</div>' +
        '<div class="grid-2" style="margin-top:8px;" id="manual-th-wrap"' + (p.thresholdMode === 'manual' ? '' : ' hidden') + '>' +
          '<div class="field"><label for="set-threshold">임계값 (mg)</label>' +
            '<input id="set-threshold" type="number" inputmode="numeric" min="0" max="300" value="' + p.thresholdMg + '" /></div>' +
        '</div>' +
      '</div>' +
      '<div class="summary-box" id="settings-summary">' + settingsSummary().replace(/^<div class="summary-box">|<\/div>$/g, '') + '</div>' +
      '<div class="switch-row">' +
        '<span><strong style="font-size:13px;">숙면 안전 알림</strong><br />' +
        '<span class="help">임계값 아래로 내려가면 브라우저 알림으로 알려드려요.</span></span>' +
        '<label class="switch"><input type="checkbox" id="set-notify" ' + (p.notify ? 'checked' : '') +
        ' aria-label="숙면 안전 알림" /><span></span></label>' +
      '</div>' +
      '<div class="switch-row">' +
        '<span><strong style="font-size:13px;">알림음 (차임)</strong><br />' +
        '<span class="help">숙면 안전에 도달하면 부드러운 종소리를 재생해요.</span></span>' +
        '<label class="switch"><input type="checkbox" id="set-mute" ' + (!p.mute ? 'checked' : '') +
        ' aria-label="알림음 켜기" /><span></span></label>' +
      '</div>' +
      '<div class="preview-row">' +
        '<span class="help">소리와 안내 화면을 미리 확인해 볼 수 있어요.</span>' +
        '<button type="button" class="preview-btn" id="btn-preview">알림 화면 미리보기</button>' +
      '</div>' +
      '<button type="button" class="ghost-btn" id="btn-reset">모든 기록·설정 초기화</button>' +
    '</form>' +
    '<p class="sheet-note">이 계산은 카페인 1차 반감기 모델에 나이·체중 보정을 더한 <b>추정</b>입니다. ' +
    '개인차·복용약·간 기능·흡연·임신 여부에 따라 실제와 다를 수 있으니 의료적 판단의 근거로 쓰지 마세요.</p>';

    openSheet('설정 · 개인화', '나이와 몸무게로 숙면 임계값과 반감기를 보정합니다', body);
  }

  function openSourcesSheet() {
    if (!state.data) return;
    var body = '<ul class="source-list">' + (state.data.sources || []).map(function (source) {
      return '<li><a href="' + escapeHtml(source.url) + '" target="_blank" rel="noopener">' +
        escapeHtml(source.label) + '</a><span class="meta">확인 ' + escapeHtml(source.checked) +
        (source.note ? ' · ' + escapeHtml(source.note) : '') + '</span></li>';
    }).join('') + '</ul>' +
      '<p class="sheet-note">값마다 신뢰도가 다릅니다. <b>추정</b> 표시는 공식 수치가 없어 같은 제품의 다른 용량·샷 비율로 계산한 근사값입니다. ' +
      '제품이 리뉴얼되면 실제와 달라질 수 있습니다.</p>';
    openSheet('데이터 출처', '총 ' + state.data.items.length + '개 음료 · 기준일 ' + state.data.checked_at, body);
  }

  // ── 기록 ─────────────────────────────────────────────────
  function logDrink(item, variant, options) {
    var opts = options || {};
    if (!opts.skipGuard) {
      var guard = evaluateGuard(item, variant);
      if (guard) {
        closeSheet();
        showGuardModal(item, variant, guard);
        return;
      }
    }
    var now = Date.now();
    var dose = {
      id: 'd' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      itemId: item.id,
      brand: item.brand,
      name: item.name,
      label: variant.label,
      volumeMl: variant.volume_ml,
      mg: Number(variant.caffeine_mg) || 0,
      atMs: now
    };
    state.doses.push(dose);

    // 즐겨찾기/최근/마지막 사이즈 기억 (가상 항목은 제외)
    if (item.id !== 'rest' && item.id !== 'custom') {
      state.lastVariant[item.id] = variant.label;
      saveJSON(KEY.lastVariant, state.lastVariant);
      state.recent = [item.id].concat(state.recent.filter(function (id) { return id !== item.id; })).slice(0, 12);
      saveJSON(KEY.recent, state.recent);
    }

    saveDoses();
    closeSheet();
    if (state.modalOpen) closeModal();
    renderAll();
    showToast(dose.mg > 0
      ? item.name + ' ' + variant.label + ' · ' + Math.round(dose.mg) + 'mg 기록'
      : item.name + ' · 카페인 0mg으로 기록했어요');
  }

  function deleteDose(id) {
    var index = -1;
    for (var i = 0; i < state.doses.length; i++) {
      if (state.doses[i].id === id) { index = i; break; }
    }
    if (index < 0) return;
    var removed = state.doses.splice(index, 1)[0];
    state.lastRemoved = removed;
    saveDoses();
    renderAll();
    showToast('기록을 지웠어요', true);
  }

  function undoDelete() {
    if (!state.lastRemoved) return;
    state.doses.push(state.lastRemoved);
    state.lastRemoved = null;
    saveDoses();
    renderAll();
    hideToast();
  }

  function showToast(message, withUndo) {
    var toast = $('#toast');
    $('#toast-text').textContent = message;
    $('#toast-undo').hidden = !withUndo;
    toast.hidden = false;
    requestAnimationFrame(function () { toast.classList.add('is-open'); });
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(hideToast, withUndo ? 5200 : 2400);
  }

  function hideToast() {
    var toast = $('#toast');
    toast.classList.remove('is-open');
    window.setTimeout(function () { toast.hidden = true; }, 200);
  }

  // ── 알림음 (Web Audio) ───────────────────────────────────
  function playChime() {
    if (state.profile.mute) return;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!state.audio) state.audio = new Ctx();
      var ctx = state.audio;
      if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
      var t0 = ctx.currentTime + 0.02;
      // 부드러운 3음 차임 (C5–E5–G5), 각 음은 지수 감쇠
      [[523.25, 0], [659.25, 0.16], [783.99, 0.32]].forEach(function (note) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = note[0];
        var start = t0 + note[1];
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.09, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.6);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 1.7);
      });
    } catch (error) {
      /* 오디오를 못 쓰는 브라우저에서는 조용히 넘어간다 */
    }
  }

  // ── 모달 ─────────────────────────────────────────────────
  function openModal(html) {
    var modal = $('#modal');
    var backdrop = $('#modal-backdrop');
    $('#modal-body').innerHTML = html;
    modal.hidden = false;
    backdrop.hidden = false;
    state.modalOpen = true;
    syncScrollLock();
    requestAnimationFrame(function () {
      modal.classList.add('is-open');
      backdrop.classList.add('is-open');
    });
    var target = modal.querySelector('.primary-btn') || modal.querySelector('button');
    if (target) target.focus({ preventScroll: true });
  }

  function closeModal() {
    var modal = $('#modal');
    var backdrop = $('#modal-backdrop');
    modal.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    state.modalOpen = false;
    syncScrollLock();
    window.setTimeout(function () {
      if (!modal.classList.contains('is-open')) {
        modal.hidden = true;
        backdrop.hidden = true;
        $('#modal-body').innerHTML = '';
      }
    }, 220);
  }

  function dateKey(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  var SIDE_EFFECTS = [
    { icon: '😴', title: '잠들기까지 길어져요', desc: '아데노신 수용체를 막아 졸림을 미루고, 취침 6시간 전에 마셔도 잠자리에 드는 시간이 늘어날 수 있어요.' },
    { icon: '🌙', title: '깊은 잠이 줄어요', desc: '서파수면(깊은 잠)과 렘수면이 줄어, 잠은 자도 개운하지 않고 꿈이 자주 끊길 수 있어요.' },
    { icon: '💓', title: '두근거림 · 심박 상승', desc: '각성 효과로 안정시 심박수가 오르고 예민해지거나 손이 떨릴 수 있어요.' },
    { icon: '🔥', title: '속쓰림 · 위산', desc: '위산 분비를 늘려 공복에 마시면 속이 쓰리거나 역류가 심해질 수 있어요.' },
    { icon: '💧', title: '이뇨 · 탈수', desc: '소변량이 늘어 수분이 빠지고, 늦게 마시면 밤중에 화장실에 가게 돼요.' },
    { icon: '🔁', title: '내성 · 반동 피로', desc: '자주 마시면 같은 양으로 덜 깨어나고, 줄이면 피로가 몰려옵니다. 며칠 쉬면 되돌아와요.' }
  ];

  function effectListHtml(items) {
    return '<ul class="effect-list">' + items.map(function (e) {
      return '<li><span class="ico" aria-hidden="true">' + e.icon + '</span>' +
        '<span class="txt"><b>' + escapeHtml(e.title) + '</b>' +
        '<span class="desc">' + escapeHtml(e.desc) + '</span></span></li>';
    }).join('') + '</ul>';
  }

  function limitsHtml() {
    var p = state.profile;
    var limit = C.dailyLimitMg(p);
    var threshold = C.sleepThresholdMg(p);
    return '<div class="limit-box">' +
      '<div><span class="k">성인 1일 권고 (식약처)</span><span class="v">400<small>mg</small></span></div>' +
      '<div><span class="k">내 기준 1일 권고</span><span class="v">' + limit + '<small>mg</small></span></div>' +
      '<div><span class="k">숙면 안전 임계값</span><span class="v">' + Math.round(threshold) + '<small>mg</small></span></div>' +
      '<div><span class="k">유효 반감기</span><span class="v">' + C.effectiveHalfLifeHours(p).toFixed(1) + '<small>시간</small></span></div>' +
    '</div>' +
    '<p class="modal-note">' + (C.isYouth(p)
      ? '만 19세 미만은 체중 1kg당 2.5mg이 1일 권고량이에요. (' + p.weightKg + 'kg × 2.5mg = ' + limit + 'mg)'
      : '성인은 하루 400mg, 임산부는 300mg이 식약처 권고 상한이에요.') +
    '</p>';
  }

  function showBriefing() {
    var p = state.profile;
    var html = '<div class="modal-card">' +
      '<div class="modal-icon" aria-hidden="true">☕</div>' +
      '<p class="modal-kicker">C·H·N·O · 카페인 브리핑</p>' +
      '<h2 id="modal-title">마시기 전에, 몸에 남는 시간을 알고 마셔요</h2>' +
      '<p class="modal-sub">카페인은 반감기 <b>' + C.effectiveHalfLifeHours(p).toFixed(1) +
        '시간</b>마다 절반씩 줄어들어요. 지금 마신 한 잔이 잠자리에 얼마나 남을지 아래에서 확인하세요.</p>' +
      effectListHtml(SIDE_EFFECTS) +
      limitsHtml() +
      '<div class="modal-actions">' +
        '<button type="button" class="primary-btn" data-modal="close">확인 · 타이머 시작하기</button>' +
      '</div>' +
      '<label class="modal-check"><input type="checkbox" id="briefing-skip" /> 오늘은 이 안내 다시 보지 않기</label>' +
    '</div>';
    openModal(html);
  }

  function showSafeModal(context, isPreview) {
    var p = state.profile;
    var limit = C.dailyLimitMg(p);
    // 미리보기는 실제 잔량 대신 "기준을 막 통과한" 예시값을 쓴다
    var c = isPreview
      ? {
          total: context.threshold * 0.7,
          threshold: context.threshold,
          dayTotal: Math.min(limit * 0.55, 240),
          mgPerKgValue: (context.threshold * 0.7) / p.weightKg
        }
      : context;
    var pct = Math.round((c.dayTotal / Math.max(1, limit)) * 100);
    var html = '<div class="modal-card">' +
      '<div class="modal-icon" data-tone="mint" aria-hidden="true">✓</div>' +
      '<p class="modal-kicker">' + (isPreview ? '알림 미리보기 · 예시 값' : '숙면 안전 도달') + '</p>' +
      '<h2 id="modal-title">숙면 안전 구간에 들어왔어요</h2>' +
      '<p class="modal-sub">체내 카페인 <b>' + Math.round(c.total) + 'mg</b> — 숙면 기준 ' +
        Math.round(c.threshold) + 'mg 이하로 내려갔습니다. 이제 자도 깊은 잠을 크게 방해받지 않아요.' +
        (isPreview ? ' (지금 기록이 아니라 <b>예시</b>로 보여드리는 화면입니다)' : '') + '</p>' +
      '<div class="limit-box">' +
        '<div><span class="k">오늘 마신 카페인</span><span class="v">' + Math.round(c.dayTotal) + '<small>mg</small></span></div>' +
        '<div><span class="k">내 1일 기준</span><span class="v">' + limit + '<small>mg</small></span></div>' +
        '<div><span class="k">기준 대비</span><span class="v">' + pct + '<small>%</small></span></div>' +
        '<div><span class="k">지금 농도</span><span class="v">' + C.mgPerKg(c.total, p.weightKg).toFixed(2) + '<small>mg/kg</small></span></div>' +
      '</div>' +
      effectListHtml([
        { icon: '💧', title: '물 한 잔 먼저', desc: '카페인은 이뇨 작용으로 수분을 빼앗아요. 자기 전 물 한 잔으로 탈수와 두통을 줄여 주세요.' },
        { icon: '🔥', title: '위산은 아직 남아 있어요', desc: '잠들기 전 속쓰림이 있다면 상체를 조금 높이고 누우세요.' },
        { icon: '📵', title: '화면은 조금만', desc: '카페인이 빠져도 밝은 화면은 잠들기를 늦춰요. 조명을 낮추고 20분 안에 누워 보세요.' }
      ]) +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-modal="close">좋아요, 잘 자겠습니다</button></div>' +
    '</div>';
    openModal(html);
  }

  function showCareModal(c, isPreview) {
    var p = state.profile;
    var bed = c.forecast;
    var html = '<div class="modal-card">' +
      '<div class="modal-icon" data-tone="danger" aria-hidden="true">🌙</div>' +
      '<p class="modal-kicker">' + (isPreview ? '알림 미리보기' : '취침 전 주의') + '</p>' +
      '<h2 id="modal-title">이대로면 잠이 얕아질 수 있어요</h2>' +
      '<p class="modal-sub">취침 ' + escapeHtml(p.bedtime) + '에 체내 카페인이 <b>' + Math.round(bed.mg) +
        'mg</b> 남을 것으로 예상돼요. 숙면 기준 <b>' + Math.round(c.threshold) + 'mg</b>을 넘습니다.</p>' +
      effectListHtml([
        { icon: '⏳', title: '잠들기까지 오래 걸려요', desc: '카페인은 졸림을 미루는 신호를 막아, 누워도 30분 이상 뒤척일 수 있어요.' },
        { icon: '🌊', title: '깊은 잠 · 렘수면 감소', desc: '서파수면이 줄어 자다 깨거나 꿈이 끊기고, 아침에 개운하지 않을 수 있어요.' },
        { icon: '💓', title: '안정시 심박 상승', desc: '자기 전 심박이 높게 유지되면 몸이 긴장 상태로 잠들어요.' }
      ]) +
      '<p class="modal-kicker" style="margin-top:14px;">지금 할 수 있는 것</p>' +
      '<ul class="effect-list">' +
        '<li><span class="ico">🍵</span><span class="txt"><b>디카페인 · 허브티로 바꾸기</b><span class="desc">루이보스·캐모마일은 카페인 0mg, 따뜻한 물은 이완에 도움을 줘요.</span></span></li>' +
        '<li><span class="ico">💧</span><span class="txt"><b>물 한 컵</b><span class="desc">이뇨로 빠진 수분을 채우고 두통을 예방해요.</span></span></li>' +
        '<li><span class="ico">🚶</span><span class="txt"><b>가벼운 스트레칭 3분</b><span class="desc">남은 각성을 풀고 몸을 이완시켜요.</span></span></li>' +
      '</ul>' +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-modal="close">알겠어요</button></div>' +
    '</div>';
    openModal(html);
  }

  // ── 제휴/광고 슬롯 (ready-to-connect) ─────────────────────
  function partnerSlotHtml() {
    var slot = PARTNER_RECOMMENDATION_SLOT;
    if (slot.enabled && typeof slot.render === 'function') {
      try {
        var custom = slot.render();
        if (custom) return String(custom);
      } catch (error) { /* 커스텀 렌더 실패 시 기본 자리 표시 */ }
    }
    return '<div class="partner-slot" id="" data-partner-slot="' + escapeHtml(slot.id) + '">' +
      '<span class="ps-tag">제휴 · 광고 자리</span>' +
      '<p class="ps-title">' + escapeHtml(slot.title) + '</p>' +
      '<p class="ps-sub">' + escapeHtml(slot.subtitle) + '</p>' +
    '</div>';
  }

  function showGuardModal(item, variant, guard) {
    state.pendingLog = { item: item, variant: variant };
    var reasons = guard.reasons.map(function (reason) {
      return '<li><span class="ico" aria-hidden="true">!</span><span class="txt"><b>' +
        escapeHtml(reason.title) + '</b><span class="desc">' + escapeHtml(reason.desc) + '</span></span></li>';
    }).join('');

    var alternatives = [
      { name: '루이보스 티', icon: '🍵' },
      { name: '캐모마일 허브티', icon: '🌼' },
      { name: '디카페인 아메리카노', icon: '☕' },
      { name: '탄산수', icon: '💧' },
      { name: '보리차', icon: '🫖' }
    ];

    var html = '<div class="modal-card">' +
      '<div class="modal-icon" data-tone="danger" aria-hidden="true">⚠️</div>' +
      '<p class="modal-kicker">한 번만 확인할게요</p>' +
      '<h2 id="modal-title">' + escapeHtml(item.name) + ' ' + escapeHtml(variant.label) + ' — 지금은 조금 무거워요</h2>' +
      '<p class="modal-sub">' + escapeHtml(item.brand) + ' · ' + Math.round(guard.mg) + 'mg</p>' +
      '<ul class="effect-list guard-reasons">' + reasons + '</ul>' +
      '<p class="modal-kicker" style="margin-top:14px;">대신 이건 어때요</p>' +
      '<div class="alt-grid">' + alternatives.map(function (alt) {
        return '<button type="button" class="alt-btn" data-alt="' + escapeHtml(alt.name) + '">' +
          '<span aria-hidden="true">' + alt.icon + '</span>' + escapeHtml(alt.name) +
          '<small>0mg</small></button>';
      }).join('') + '</div>' +
      partnerSlotHtml() +
      '<p class="modal-kicker" style="margin-top:14px;">쉬어가는 팁</p>' +
      '<ul class="tip-list">' +
        '<li>15~20분 파워납 — 짧게 자면 각성과 피로가 함께 풀려요.</li>' +
        '<li>물 한 컵 — 갈증과 두통을 줄이고 이뇨로 빠진 수분을 채워요.</li>' +
        '<li>가벼운 스트레칭 — 어깨·목을 3분만 풀어도 졸음이 가셔요.</li>' +
      '</ul>' +
      '<div class="modal-actions">' +
        '<button type="button" class="primary-btn" data-guard="rest">대신 휴식/대체음료 기록</button>' +
        '<button type="button" class="ghost-btn" data-guard="force">그래도 마시고 타이머 시작</button>' +
      '</div>' +
    '</div>';
    openModal(html);
  }

  function logRest(name) {
    var item = { id: 'rest', brand: '휴식', name: name, category: 'etc', variants: [] };
    logDrink(item, { label: '카페인 0mg', volume_ml: 0, caffeine_mg: 0 }, { skipGuard: true });
    closeModal();
  }

  // ── 섭취 가드 ────────────────────────────────────────────
  function evaluateGuard(item, variant) {
    var mg = Number(variant.caffeine_mg) || 0;
    if (mg <= 0) return null;
    var p = state.profile;
    var now = Date.now();
    var hl = C.effectiveHalfLifeHours(p);
    var threshold = C.sleepThresholdMg(p);
    var limit = C.dailyLimitMg(p);
    var dayTotal = C.totalIntakeSince(state.doses, C.startOfToday(now)) + mg;
    var projected = state.doses.concat([{ mg: mg, atMs: now }]);
    var bed = C.forecastAtBedtime(projected, p, now);
    var reasons = [];

    if (dayTotal > limit) {
      reasons.push({
        title: '오늘 권장량을 넘어요',
        desc: '지금까지 ' + Math.round(dayTotal - mg) + 'mg + 이 음료 ' + Math.round(mg) +
          'mg = ' + Math.round(dayTotal) + 'mg. 내 1일 권고량 ' + limit + 'mg를 ' +
          Math.round(dayTotal - limit) + 'mg 초과합니다.'
      });
    }
    if (bed.mg > threshold) {
      reasons.push({
        title: '취침 때까지 카페인이 남아요',
        desc: '취침 ' + p.bedtime + ' 예상 잔류 ' + Math.round(bed.mg) + 'mg — 숙면 기준 ' +
          Math.round(threshold) + 'mg보다 ' + Math.round(bed.mg - threshold) + 'mg 높아요.'
      });
    }
    if (!reasons.length) return null;

    return { mg: mg, dayTotal: dayTotal, limit: limit, bed: bed, threshold: threshold, reasons: reasons };
  }

  // ── 전체 렌더 ────────────────────────────────────────────
  function renderAll() {
    renderChips();
    renderList();
    renderLog();
    renderTimer();
    drawChart();
  }

  // ── 이벤트 ───────────────────────────────────────────────
  function bindEvents() {
    // 음료 목록 (위임)
    $('#beverage-list').addEventListener('click', function (event) {
      var star = event.target.closest('[data-fav]');
      if (star) {
        var favId = star.getAttribute('data-fav');
        if (state.favorites.has(favId)) state.favorites.delete(favId);
        else state.favorites.add(favId);
        saveJSON(KEY.favorites, Array.from(state.favorites));
        renderChips();
        renderList();
        return;
      }
      var quick = event.target.closest('[data-quick]');
      if (quick) {
        var qItem = state.itemsById.get(quick.getAttribute('data-quick'));
        if (!qItem) return;
        var label = state.lastVariant[qItem.id];
        var qVariant = qItem.variants.filter(function (v) { return v.label === label; })[0];
        if (qVariant) logDrink(qItem, qVariant);
        return;
      }
      var main = event.target.closest('[data-item]');
      if (main) {
        var item = state.itemsById.get(main.getAttribute('data-item'));
        if (!item) return;
        if (item.variants.length === 1) logDrink(item, item.variants[0]);
        else openSizeSheet(item.id);
      }
    });

    // 사이즈 시트 안의 선택
    $('#sheet-body').addEventListener('click', function (event) {
      var sizeBtn = event.target.closest('[data-size]');
      if (sizeBtn && state.openItemId) {
        var item = state.itemsById.get(state.openItemId);
        var variant = item && item.variants[Number(sizeBtn.getAttribute('data-size'))];
        if (item && variant) logDrink(item, variant);
      }
    });

    // 필터 칩
    $('#chips').addEventListener('click', function (event) {
      var chip = event.target.closest('[data-filter]');
      if (!chip) return;
      state.filter = chip.getAttribute('data-filter');
      state.favOnly = false;
      $('#btn-fav-only').setAttribute('aria-pressed', 'false');
      renderChips();
      renderList();
    });

    // 검색
    var search = $('#search');
    search.addEventListener('input', function () {
      state.query = search.value;
      $('#btn-clear').hidden = !search.value;
      renderList();
    });
    $('#btn-clear').addEventListener('click', function () {
      search.value = '';
      state.query = '';
      $('#btn-clear').hidden = true;
      renderList();
      search.focus();
    });

    $('#btn-fav-only').addEventListener('click', function () {
      state.favOnly = !state.favOnly;
      this.setAttribute('aria-pressed', state.favOnly ? 'true' : 'false');
      renderList();
    });

    // 직접 입력 / 설정 / 출처
    $('#btn-custom').addEventListener('click', openCustomSheet);
    $('#btn-empty-custom').addEventListener('click', openCustomSheet);
    $('#btn-settings').addEventListener('click', openSettingsSheet);
    $('#btn-sources').addEventListener('click', openSourcesSheet);
    var sourcesBtn2 = $('#btn-sources-2');
    if (sourcesBtn2) sourcesBtn2.addEventListener('click', openSourcesSheet);
    $('#mini-add').addEventListener('click', function () {
      document.getElementById('beverages').scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.setTimeout(function () { search.focus({ preventScroll: true }); }, 350);
    });

    // 시트/모달 닫기
    $('#sheet-close').addEventListener('click', closeSheet);
    $('#backdrop').addEventListener('click', closeSheet);
    $('#modal-backdrop').addEventListener('click', closeModal);
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (state.modalOpen) closeModal();
      else closeSheet();
    });

    // 안내 · 가드 모달
    $('#btn-info').addEventListener('click', showBriefing);
    $('#modal-body').addEventListener('click', function (event) {
      var closeBtn = event.target.closest('[data-modal="close"]');
      if (closeBtn) { closeModal(); return; }

      var alt = event.target.closest('[data-alt]');
      if (alt) { logRest(alt.getAttribute('data-alt')); return; }

      var guardBtn = event.target.closest('[data-guard]');
      if (guardBtn) {
        var action = guardBtn.getAttribute('data-guard');
        if (action === 'rest') { logRest('물 한 컵과 짬짬이 휴식'); return; }
        if (action === 'force' && state.pendingLog) {
          var pending = state.pendingLog;
          state.pendingLog = null;
          logDrink(pending.item, pending.variant, { skipGuard: true });
        }
      }
    });
    $('#modal-body').addEventListener('change', function (event) {
      if (event.target.id === 'briefing-skip') {
        var skip = event.target.checked;
        state.briefingSkipDate = skip ? dateKey(Date.now()) : null;
        saveJSON(KEY.briefing, skip ? { date: state.briefingSkipDate, skip: true } : null);
      } else if (event.target.id === 'set-mute') {
        state.profile.mute = !event.target.checked;
        saveProfile();
        if (!state.profile.mute) playChime();
      }
    });
    $('#modal-body').addEventListener('click', function (event) {
      if (event.target.id !== 'btn-preview') return;
      playChime();
      showSafeModal(computeNow(), true);
    });

    // 오늘 기록
    $('#log-list').addEventListener('click', function (event) {
      var del = event.target.closest('[data-del]');
      if (del) deleteDose(del.getAttribute('data-del'));
    });
    $('#btn-clear-day').addEventListener('click', function () {
      var start = C.startOfToday(Date.now());
      var removed = state.doses.filter(function (d) { return d.atMs >= start; });
      state.doses = state.doses.filter(function (d) { return d.atMs < start; });
      state.lastRemoved = null;
      saveDoses();
      renderAll();
      showToast(removed.length + '건을 지웠어요');
    });
    $('#toast-undo').addEventListener('click', undoDelete);

    // 설정 시트 내부 (이벤트 위임으로 동적 폼 처리)
    $('#sheet-body').addEventListener('input', function (event) {
      var p = state.profile;
      var target = event.target;
      if (target.id === 'set-age') {
        p.age = Number(target.value) || p.age;
        p.age = Math.min(120, Math.max(1, Math.round(p.age)));
      } else if (target.id === 'set-weight') {
        p.weightKg = Number(target.value) || p.weightKg;
        p.weightKg = Math.min(200, Math.max(30, Math.round(p.weightKg)));
      } else if (target.id === 'set-bedtime') {
        if (/^\d{2}:\d{2}$/.test(target.value)) p.bedtime = target.value;
      } else if (target.id === 'set-half') {
        p.baseHalfLifeHours = Number(target.value);
        $('#half-value').textContent = p.baseHalfLifeHours.toFixed(1) + 'h';
      } else if (target.id === 'set-threshold') {
        p.thresholdMg = Math.min(300, Math.max(0, Math.round(Number(target.value) || 0)));
      } else {
        return;
      }
      saveProfile();
      var summary = $('#settings-summary');
      if (summary) summary.innerHTML = settingsSummary().replace(/^<div class="summary-box">|<\/div>$/g, '');
      renderTimer();
      drawChart();
    });

    $('#sheet-body').addEventListener('change', function (event) {
      if (event.target.id === 'set-notify') setNotify(event.target.checked);
    });

    $('#sheet-body').addEventListener('click', function (event) {
      if (event.target.id !== 'btn-preview') return;
      playChime();
      showSafeModal(computeNow(), true);
    });

    $('#sheet-body').addEventListener('click', function (event) {
      var sens = event.target.closest('[data-sens]');
      if (sens) {
        state.profile.sensitivity = sens.getAttribute('data-sens');
        state.profile.thresholdMode = 'auto';
        saveProfile();
        $$('[data-sens]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b === sens));
        });
        $$('[data-thmode]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b.getAttribute('data-thmode') === 'auto'));
        });
        var wrap = $('#manual-th-wrap');
        if (wrap) wrap.hidden = true;
        var summary = $('#settings-summary');
        if (summary) summary.innerHTML = settingsSummary().replace(/^<div class="summary-box">|<\/div>$/g, '');
        renderTimer();
        drawChart();
        return;
      }
      var thmode = event.target.closest('[data-thmode]');
      if (thmode) {
        state.profile.thresholdMode = thmode.getAttribute('data-thmode');
        saveProfile();
        $$('[data-thmode]').forEach(function (b) {
          b.setAttribute('aria-pressed', String(b === thmode));
        });
        var manualWrap = $('#manual-th-wrap');
        if (manualWrap) manualWrap.hidden = state.profile.thresholdMode !== 'manual';
        var box = $('#settings-summary');
        if (box) box.innerHTML = settingsSummary().replace(/^<div class="summary-box">|<\/div>$/g, '');
        renderTimer();
        drawChart();
      }
    });

    // 직접 입력 폼 제출 (시트 위임)
    $('#sheet-body').addEventListener('submit', function (event) {
      if (event.target.id !== 'custom-form') return;
      event.preventDefault();
      var name = ($('#custom-name').value || '').trim();
      var mg = Number($('#custom-mg').value);
      var ml = Number($('#custom-ml').value) || 0;
      if (!name) { $('#custom-name').focus(); return; }
      if (!isFinite(mg) || mg < 0) { $('#custom-mg').focus(); return; }
      var pseudoItem = {
        id: 'custom',
        brand: '직접 입력',
        name: name,
        category: 'etc',
        variants: []
      };
      logDrink(pseudoItem, { label: ml ? ml + 'ml' : '직접 입력', volume_ml: ml, caffeine_mg: mg });
    });

    // 초기화
    $('#sheet-body').addEventListener('click', function (event) {
      if (event.target.id !== 'btn-reset') return;
      state.doses = [];
      state.favorites = new Set();
      state.recent = [];
      state.lastVariant = {};
      state.notifiedKey = null;
      state.profile = Object.assign({}, C.DEFAULT_PROFILE);
      saveDoses();
      saveJSON(KEY.favorites, []);
      saveJSON(KEY.recent, []);
      saveJSON(KEY.lastVariant, {});
      saveJSON(KEY.notified, null);
      saveProfile();
      closeSheet();
      renderAll();
      showToast('모두 초기화했어요');
    });

    // 미니 바 + 리사이즈
    var ticking = false;
    window.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(function () {
        var card = $('#timer-card');
        var visible = card && card.getBoundingClientRect().bottom < 0;
        $('#mini-timer').classList.toggle('is-visible', !!visible);
        $('#mini-timer').setAttribute('aria-hidden', visible ? 'false' : 'true');
        ticking = false;
      });
    }, { passive: true });

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(drawChart, 150);
    });

    // PWA 설치 안내
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      state.installPrompt = event;
      $('#btn-install').hidden = false;
    });
    $('#btn-install').addEventListener('click', async function () {
      if (!state.installPrompt) return;
      state.installPrompt.prompt();
      try { await state.installPrompt.userChoice; } catch (error) { /* 무시 */ }
      state.installPrompt = null;
      $('#btn-install').hidden = true;
    });
  }

  // ── 타이머 루프 ──────────────────────────────────────────
  function startTick() {
    window.setInterval(function () {
      renderTimer();
      if (Date.now() - state.lastChartAt > 60000) drawChart();
      renderLog();
    }, 1000);
  }

  // ── 시작 ─────────────────────────────────────────────────
  async function init() {
    var params = new URLSearchParams(window.location.search || '');
    var isPreviewMode = params.get('preview') === '1';
    loadState();
    try {
      await loadData();
    } catch (error) {
      $('#beverage-list').innerHTML =
        '<div class="empty"><p>음료 데이터를 불러오지 못했어요.</p>' +
        '<p style="font-size:12px;color:var(--text-3)">' + escapeHtml(error.message) +
        '<br />인터넷 연결을 확인한 뒤 새로고침해 주세요.</p></div>';
    }
    bindEvents();
    renderAll();
    startTick();

    // 첫 실행(또는 날짜가 바뀐 첫 실행)에는 부작용 브리핑을, 그게 아니면
    // 취침 위험 안내를 한 번 보여준다. (?preview=1 은 임베드·스크린샷용으로 건너뛴다)
    if (!isPreviewMode) {
      var briefingShown = maybeShowBriefing();
      if (!briefingShown) maybeLaunchWarning();
    }
    state.booted = true;

    // 설치 버튼 (이미 설치된 경우 숨김)
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
      $('#btn-install').hidden = true;
    }

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      try {
        await navigator.serviceWorker.register('sw.js');
      } catch (error) {
        /* 오프라인 캐시 실패는 앱 동작에 영향 없음 */
      }
    }
  }

  window.CHNOApp = {
    state: state,
    render: renderAll,
    openSizeSheet: openSizeSheet,
    openSettingsSheet: openSettingsSheet,
    logDrink: logDrink,
    showBriefing: showBriefing,
    showSafeModal: function () { showSafeModal(computeNow(), true); },
    showCareModal: function () { showCareModal(computeNow(), true); },
    evaluateGuard: evaluateGuard,
    partnerSlot: PARTNER_RECOMMENDATION_SLOT
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
