/*
 * caffeine.test.js — js/caffeine.js 순수 함수 테스트
 *
 * 브라우저: 페이지에서 CHNO.test.runTests() 로 실행 (개발용 콘솔)
 * quickjs/python: tools/run_tests.py 가 이 파일을 그대로 실행한다.
 */
(function () {
  'use strict';

  var C = typeof globalThis !== 'undefined' ? globalThis.CHNO : null;
  if (!C && typeof require === 'function') {
    C = require('../js/caffeine.js');
  }

  var passed = 0;
  var failures = [];

  function ok(cond, name, extra) {
    if (cond) {
      passed++;
    } else {
      failures.push(name + (extra ? ' — ' + extra : ''));
    }
  }

  function near(actual, expected, tol, name) {
    var diff = Math.abs(actual - expected);
    ok(diff <= tol, name, 'got ' + actual + ', expected ' + expected + ' ±' + tol);
  }

  var H = C.HOUR_MS;
  var M = C.MINUTE_MS;
  var T0 = new Date(2026, 11, 8, 9, 0, 0).getTime(); // 2026-12-08 09:00 로컬

  // ── 반감기 수학 ──────────────────────────────────────────────
  var one = [{ mg: 200, atMs: T0 }];
  near(C.totalAt(one, T0, 5), 200, 0.001, '섭취 직후 100%');
  near(C.totalAt(one, T0 + 5 * H, 5), 100, 0.001, '5시간 뒤 절반');
  near(C.totalAt(one, T0 + 10 * H, 5), 50, 0.001, '10시간 뒤 1/4');
  near(C.totalAt(one, T0 + 24 * H, 5), 200 * Math.pow(0.5, 24 / 5), 0.01, '24시간 뒤');

  // 미래 섭취는 아직 체내에 없다
  var future = [{ mg: 150, atMs: T0 + H }];
  near(C.totalAt(future, T0, 5), 0, 0.001, '미래 섭취 제외');

  // 여러 잔 합산
  var multi = [
    { mg: 150, atMs: T0 },
    { mg: 240, atMs: T0 + 2 * H }
  ];
  var expectMulti = 150 * Math.pow(0.5, 6 / 5) + 240 * Math.pow(0.5, 4 / 5);
  near(C.totalAt(multi, T0 + 6 * H, 5), expectMulti, 0.01, '두 잔 합산');

  // ── 임계값까지 남은 시간 ─────────────────────────────────────
  var t1 = C.minutesUntilBelow(one, 50, 5, T0);
  near(t1, 600, 1, '200mg → 50mg (반감기 5h) = 10시간');

  var t2 = C.minutesUntilBelow(one, 100, 5, T0);
  near(t2, 300, 1, '200mg → 100mg = 5시간');

  ok(C.minutesUntilBelow(one, 300, 5, T0) === 0, '이미 임계 이하이면 0분');

  var t3 = C.minutesUntilBelow(multi, 50, 5, T0 + 6 * H);
  var check = C.totalAt(multi, T0 + 6 * H + t3 * M, 5);
  ok(check <= 50.01 && check > 49.5, '다잔 합산 임계 도달 시점 검증', 'mg=' + check);

  // ── 나이 보정 반감기 ────────────────────────────────────────
  near(C.ageHalfLifeFactor(35), 1.0, 0.001, '35세 계수 1.0');
  near(C.ageHalfLifeFactor(16), 0.92, 0.001, '16세 계수 0.92');
  near(C.ageHalfLifeFactor(55), 1.1, 0.001, '55세 계수 1.1');
  near(C.ageHalfLifeFactor(70), 1.2, 0.001, '70세 계수 1.2');
  near(C.effectiveHalfLifeHours({ age: 35, baseHalfLifeHours: 5 }), 5.0, 0.001, '35세 유효 반감기 5.0h');
  near(C.effectiveHalfLifeHours({ age: 60, baseHalfLifeHours: 5 }), 5.5, 0.001, '60세 유효 반감기 5.5h');
  near(C.effectiveHalfLifeHours({ age: 70, baseHalfLifeHours: 5 }), 6.0, 0.001, '70세 유효 반감기 6.0h');

  // 나이가 많을수록(반감기 길수록) 숙면까지 더 오래 걸린다
  var youngT = C.minutesUntilBelow(one, C.sleepThresholdMg({ weightKg: 70, sensitivity: 'normal' }), C.effectiveHalfLifeHours({ age: 25, baseHalfLifeHours: 5 }), T0);
  var oldT = C.minutesUntilBelow(one, C.sleepThresholdMg({ weightKg: 70, sensitivity: 'normal' }), C.effectiveHalfLifeHours({ age: 70, baseHalfLifeHours: 5 }), T0);
  ok(oldT > youngT, '고령일수록 숙면 도달이 늦다', youngT + ' vs ' + oldT);

  // ── 체중·민감도 임계값 ──────────────────────────────────────
  near(C.sleepThresholdMg({ weightKg: 70, sensitivity: 'normal' }), 49, 0.05, '70kg 보통 = 49mg');
  near(C.sleepThresholdMg({ weightKg: 50, sensitivity: 'normal' }), 35, 0.05, '50kg 보통 = 35mg');
  near(C.sleepThresholdMg({ weightKg: 70, sensitivity: 'sensitive' }), 35, 0.05, '70kg 민감 = 35mg');
  near(C.sleepThresholdMg({ weightKg: 70, sensitivity: 'tolerant' }), 70, 0.05, '70kg 둔감 = 70mg');
  near(C.sleepThresholdMg({ thresholdMode: 'manual', thresholdMg: 25, weightKg: 90 }), 25, 0.001, '직접 지정 임계값 우선');
  near(C.sleepThresholdMg({}), 49, 0.05, '프로필 없음 → 기본 70kg·보통');

  // 체중이 클수록 임계값이 높아 빨리 '안전'해진다
  var lightT = C.minutesUntilBelow(one, C.sleepThresholdMg({ weightKg: 50, sensitivity: 'normal' }), 5, T0);
  var heavyT = C.minutesUntilBelow(one, C.sleepThresholdMg({ weightKg: 90, sensitivity: 'normal' }), 5, T0);
  ok(heavyT < lightT, '체중이 크면 숙면 도달이 빠르다', lightT + ' vs ' + heavyT);

  // ── 1일 권고량 ─────────────────────────────────────────────
  ok(C.dailyLimitMg({ age: 35 }) === 400, '성인 1일 400mg');
  ok(C.dailyLimitMg({ age: 16, weightKg: 50 }) === 125, '청소년 50kg = 125mg');
  ok(C.dailyLimitMg({ age: 18, weightKg: 60 }) === 150, '18세 60kg = 150mg');
  ok(C.isYouth({ age: 18 }) === true && C.isYouth({ age: 19 }) === false, '청소년 경계 19세');

  // ── 농도 환산 ──────────────────────────────────────────────
  near(C.mgPerKg(200, 70), 2.857, 0.001, 'mg/kg');
  near(C.plasmaMgPerL(200, 70), 4.7619, 0.001, '혈장 농도 mg/L (Vd 0.6L/kg)');
  near(C.mgPerKg(100, 0), 100 / 70, 0.001, '체중 0 → 기본값 70kg');

  // ── 상태 판정 ──────────────────────────────────────────────
  ok(C.statusFor(30, 49) === 'safe', '임계 이하 = safe');
  ok(C.statusFor(49, 49) === 'safe', '임계 동일 = safe');
  ok(C.statusFor(70, 49) === 'care', '임계~2배 = care');
  ok(C.statusFor(120, 49) === 'risk', '2배 초과 = risk');

  // ── 취침 시각 ──────────────────────────────────────────────
  var bed = C.bedtimeDate(new Date(2026, 11, 8, 9, 0).getTime(), '23:30');
  ok(bed.getDate() === 8 && bed.getHours() === 23 && bed.getMinutes() === 30, '오늘 23:30');
  var bed2 = C.bedtimeDate(new Date(2026, 11, 8, 23, 45).getTime(), '23:30');
  ok(bed2.getDate() === 9, '취침 시각이 지났으면 내일');

  // 저녁 19시에 300mg을 마시고 23:30에 자면 4.5시간 뒤 → 161mg (임계 49mg 초과) = 위험
  var evening = new Date(2026, 11, 8, 19, 0, 0).getTime();
  var f = C.forecastAtBedtime([{ mg: 300, atMs: evening }], { age: 35, weightKg: 70, sensitivity: 'normal', bedtime: '23:30', baseHalfLifeHours: 5 }, evening);
  near(f.threshold, 49, 0.05, '취침 예측 임계값');
  ok(f.mg > 0 && f.mg < 300, '취침 예측은 0과 현재 사이');
  ok(f.status === 'risk', '19시 300mg → 23:30 취침은 위험', 'mg=' + f.mg);

  // 아침 9시에 마신 300mg은 23:30에 40mg → 안전
  var morning = C.forecastAtBedtime([{ mg: 300, atMs: T0 }], { age: 35, weightKg: 70, sensitivity: 'normal', bedtime: '23:30', baseHalfLifeHours: 5 }, T0);
  ok(morning.status === 'safe', '아침 300mg → 23:30은 안전', 'mg=' + morning.mg);

  // ── 표시 형식 ─────────────────────────────────────────────
  ok(C.formatDuration(192) === '3시간 12분', '192분 표기', C.formatDuration(192));
  ok(C.formatDuration(45) === '45분', '45분 표기');
  ok(C.formatDuration(120) === '2시간', '120분 표기');
  ok(C.formatDuration(0) === '0분', '0분 표기');
  ok(C.formatClock(new Date(2026, 11, 8, 7, 5).getTime()) === '07:05', '시계 표기');
  ok(C.formatDuration(Infinity) === '—', '무한대 표기');

  // ── 곡선 ──────────────────────────────────────────────────
  var curve = C.decayCurve(one, 5, T0, T0 + 12 * H, 24);
  ok(curve.length === 25, '곡선 샘플 수');
  ok(curve[0].mg > curve[curve.length - 1].mg, '곡선은 감소한다');
  near(curve[0].mg, 200, 0.001, '곡선 시작 = 현재');
  near(curve[10].mg, 100, 0.01, '곡선 5시간 지점 = 절반');

  // ── 오늘 섭취량 ────────────────────────────────────────────
  ok(C.totalIntakeSince(multi, C.startOfToday(T0)) === 390, '오늘 총 섭취 390mg');

  var result = {
    passed: passed,
    failed: failures.length,
    failures: failures
  };
  if (typeof globalThis !== 'undefined') {
    globalThis.__TEST_RESULT__ = result;
  }
  return result;
})();
