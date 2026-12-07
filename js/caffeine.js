/*
 * caffeine.js — 카페인 체내 잔량 계산 (순수 함수만 모은 모듈)
 *
 * 1차(지수) 반감기 모델:
 *   C(t) = Σ Ci · 0.5^((t - ti) / t½)
 *
 * 이 파일은 DOM을 모르므로 그대로 node/quickjs에서 테스트할 수 있다.
 * 브라우저에서는 window.CHNO 로, 테스트에서는 module.exports 로 노출된다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CHNO = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MINUTE_MS = 60 * 1000;
  var HOUR_MS = 60 * MINUTE_MS;

  /* 민감도별 숙면 안전 임계 농도 (mg/kg). 출처: 카페인 1일 권고량 대비 야간 잔량 기준을
   * 개인 체중에 맞춰 환산한 실용 기준값이다. 의학적 진단 기준이 아니다. */
  var SENSITIVITY = {
    sensitive: { mgPerKg: 0.5, label: '민감' },
    normal: { mgPerKg: 0.7, label: '보통' },
    tolerant: { mgPerKg: 1.0, label: '둔감' }
  };

  /* 카페인의 겉보기 분포용적(Vd) ≈ 0.6 L/kg — 혈장 농도 추정에 쓴다. */
  var VD_L_PER_KG = 0.6;

  var DEFAULT_PROFILE = {
    age: 35,
    weightKg: 70,
    sensitivity: 'normal',
    baseHalfLifeHours: 5.0,
    bedtime: '23:30',
    thresholdMode: 'auto', // 'auto' = 체중·민감도 기준, 'manual' = 직접 지정
    thresholdMg: 50,
    notify: false
  };

  function clamp(value, min, max) {
    if (!isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
  }

  /* 나이에 따른 반감기 보정 계수.
   * 20~49세를 기준(1.0)으로, 청소년은 대사가 빨라 짧게, 50세 이상은 길게 잡는다.
   * (간 대사능 저하로 카페인 청소율이 떨어지는 경향을 단순화한 값) */
  function ageHalfLifeFactor(age) {
    var a = Number(age);
    if (!isFinite(a) || a <= 0) return 1.0;
    if (a < 19) return 0.92;
    if (a < 50) return 1.0;
    if (a < 65) return 1.1;
    return 1.2;
  }

  function effectiveHalfLifeHours(profile) {
    var p = profile || {};
    var base = Number(p.baseHalfLifeHours);
    if (!isFinite(base) || base <= 0) base = DEFAULT_PROFILE.baseHalfLifeHours;
    return base * ageHalfLifeFactor(p.age);
  }

  /* 숙면 안전 임계값(mg). 자동 모드에서는 체중 × 민감도 계수. */
  function sleepThresholdMg(profile) {
    var p = profile || {};
    if (p.thresholdMode === 'manual') {
      var manual = Number(p.thresholdMg);
      return isFinite(manual) && manual >= 0 ? manual : 50;
    }
    var weight = Number(p.weightKg);
    if (!isFinite(weight) || weight <= 0) weight = DEFAULT_PROFILE.weightKg;
    var sens = SENSITIVITY[p.sensitivity] || SENSITIVITY.normal;
    return Math.round(weight * sens.mgPerKg * 10) / 10;
  }

  /* 식약처 1일 카페인 섭취권고량: 만 19세 미만 2.5mg/kg, 성인 400mg/일. */
  function dailyLimitMg(profile) {
    var p = profile || {};
    var age = Number(p.age);
    if (isFinite(age) && age > 0 && age < 19) {
      var weight = Number(p.weightKg);
      if (!isFinite(weight) || weight <= 0) weight = DEFAULT_PROFILE.weightKg;
      return Math.round(weight * 2.5);
    }
    return 400;
  }

  function isYouth(profile) {
    var age = Number((profile || {}).age);
    return isFinite(age) && age > 0 && age < 19;
  }

  /* 특정 시각의 잔량. dose = { mg, atMs } */
  function remainingMg(dose, atMs, halfLifeHours) {
    if (!dose) return 0;
    var hl = Number(halfLifeHours);
    if (!isFinite(hl) || hl <= 0) return 0;
    var elapsedH = (atMs - dose.atMs) / HOUR_MS;
    if (elapsedH < 0) return 0; // 아직 마시지 않은(미래 시각) 잔은 체내에 없다
    return (Number(dose.mg) || 0) * Math.pow(0.5, elapsedH / hl);
  }

  /* 여러 잔의 합. doses = [{ mg, atMs }] */
  function totalAt(doses, atMs, halfLifeHours) {
    var list = doses || [];
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      sum += remainingMg(list[i], atMs, halfLifeHours);
    }
    return sum;
  }

  /* 지금 섭취량이 임계값 아래로 내려가기까지 남은 시간(분).
   * 여러 잔이 서로 다른 시각에 들어와도 되도록 이분법으로 푼다. */
  function minutesUntilBelow(doses, thresholdMg, halfLifeHours, nowMs) {
    var threshold = Number(thresholdMg);
    if (!isFinite(threshold) || threshold < 0) threshold = 0;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var current = totalAt(doses, now, halfLifeHours);
    if (current <= threshold) return 0;

    var lo = 0;
    var hi = 48 * 60; // 최대 48시간
    if (totalAt(doses, now + hi * MINUTE_MS, halfLifeHours) > threshold) {
      return Infinity;
    }
    for (var i = 0; i < 60; i++) {
      var mid = (lo + hi) / 2;
      if (totalAt(doses, now + mid * MINUTE_MS, halfLifeHours) > threshold) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return hi;
  }

  /* 체중 대비 섭취량 (mg/kg) */
  function mgPerKg(mg, weightKg) {
    var w = Number(weightKg);
    if (!isFinite(w) || w <= 0) w = DEFAULT_PROFILE.weightKg;
    return (Number(mg) || 0) / w;
  }

  /* 혈장 농도 추정 (mg/L) — Vd 0.6 L/kg */
  function plasmaMgPerL(mg, weightKg) {
    var w = Number(weightKg);
    if (!isFinite(w) || w <= 0) w = DEFAULT_PROFILE.weightKg;
    return (Number(mg) || 0) / (w * VD_L_PER_KG);
  }

  /* 취침 예정 시각(오늘 또는 내일)의 Date */
  function bedtimeDate(nowMs, hhmm) {
    var now = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    var parts = String(hhmm || '23:30').split(':');
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!isFinite(h)) h = 23;
    if (!isFinite(m)) m = 30;
    var target = new Date(now.getTime());
    target.setHours(h, m, 0, 0);
    if (target.getTime() <= now.getTime()) {
      target.setDate(target.getDate() + 1);
    }
    return target;
  }

  /* 취침 시점 예상 잔량과 상태 */
  function forecastAtBedtime(doses, profile, nowMs) {
    var p = profile || DEFAULT_PROFILE;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var hl = effectiveHalfLifeHours(p);
    var bedtime = bedtimeDate(now, p.bedtime);
    var mg = totalAt(doses, bedtime.getTime(), hl);
    var threshold = sleepThresholdMg(p);
    return {
      atMs: bedtime.getTime(),
      mg: mg,
      threshold: threshold,
      status: statusFor(mg, threshold)
    };
  }

  /* 숙면 상태: 안전(임계 이하) / 주의(임계~2배) / 위험(2배 초과) */
  function statusFor(mg, threshold) {
    var t = Number(threshold);
    if (!isFinite(t) || t <= 0) t = 1;
    if (mg <= t) return 'safe';
    if (mg <= t * 2) return 'care';
    return 'risk';
  }

  /* 분 → "3시간 12분" (60분 미만은 "12분") */
  function formatDuration(minutes) {
    var m = Math.round(Number(minutes) || 0);
    if (m <= 0) return '0분';
    if (!isFinite(m)) return '—';
    var h = Math.floor(m / 60);
    var rest = m % 60;
    if (h === 0) return rest + '분';
    if (rest === 0) return h + '시간';
    return h + '시간 ' + rest + '분';
  }

  function formatClock(ms) {
    var d = new Date(ms);
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? '0' + h : String(h)) + ':' + (m < 10 ? '0' + m : String(m));
  }

  /* 감쇠 곡선용 샘플. fromMs ~ toMs 구간을 steps 개로 나눈다. */
  function decayCurve(doses, halfLifeHours, fromMs, toMs, steps) {
    var n = Math.max(2, Math.round(steps || 60));
    var out = [];
    var span = toMs - fromMs;
    for (var i = 0; i <= n; i++) {
      var t = fromMs + (span * i) / n;
      out.push({ t: t, mg: totalAt(doses, t, halfLifeHours) });
    }
    return out;
  }

  /* 오늘(로컬 자정 기준) 섭취한 총 카페인 */
  function totalIntakeSince(doses, sinceMs) {
    var list = doses || [];
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].atMs >= sinceMs) sum += Number(list[i].mg) || 0;
    }
    return sum;
  }

  function startOfToday(nowMs) {
    var d = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  return {
    MINUTE_MS: MINUTE_MS,
    HOUR_MS: HOUR_MS,
    SENSITIVITY: SENSITIVITY,
    VD_L_PER_KG: VD_L_PER_KG,
    DEFAULT_PROFILE: DEFAULT_PROFILE,
    clamp: clamp,
    ageHalfLifeFactor: ageHalfLifeFactor,
    effectiveHalfLifeHours: effectiveHalfLifeHours,
    sleepThresholdMg: sleepThresholdMg,
    dailyLimitMg: dailyLimitMg,
    isYouth: isYouth,
    remainingMg: remainingMg,
    totalAt: totalAt,
    minutesUntilBelow: minutesUntilBelow,
    mgPerKg: mgPerKg,
    plasmaMgPerL: plasmaMgPerL,
    bedtimeDate: bedtimeDate,
    forecastAtBedtime: forecastAtBedtime,
    statusFor: statusFor,
    formatDuration: formatDuration,
    formatClock: formatClock,
    decayCurve: decayCurve,
    totalIntakeSince: totalIntakeSince,
    startOfToday: startOfToday
  };
});
