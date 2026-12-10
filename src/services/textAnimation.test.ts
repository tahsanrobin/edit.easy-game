import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  easeOutBounce,
  evaluateTextAnimation,
  evaluateTextKeyframes,
  glowPulseBlur,
  motionAt,
  phaseProgress,
  resolveTextAnimation,
  sanitizeTextKeyframe,
  TEXT_MOTION_DEFAULT_DURATION,
  typewriterDuration,
} from './textAnimation.ts';
import { applyKeyframeEasing } from './keyframeEasing.ts';
import { drawTextOverlay, evaluateClipKeyframes } from './videoCompositor.ts';
import { createRecordingContext, hashLog, legacyCases } from './textOverlayRecorder.testutil.ts';
import { TEMPLATE_PRESETS } from '../data/presets.ts';
import type { KeyframeEasing, TextKeyframe, TextMotionType, TextOverlay, VideoClip } from '../types/editor.ts';

const golden = JSON.parse(readFileSync(new URL('./textOverlay.legacy-golden.json', import.meta.url), 'utf8')) as {
  cases: Record<string, string>;
};

const text = (over: Partial<TextOverlay> = {}): TextOverlay => ({
  id: 't1',
  text: 'Domain Expansion',
  startTime: 2,
  duration: 3,
  stylePreset: 'neon',
  color: '#f0abfc',
  fontSize: 40,
  positionY: 'center',
  ...over,
});

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

// ---- Old projects ------------------------------------------------------------------------------

test('old projects draw exactly as before (476 recorded cases from main f9f9bf0)', () => {
  const changed: string[] = [];
  for (const c of legacyCases()) {
    const { ctx, log } = createRecordingContext();
    drawTextOverlay(ctx, c.overlay as unknown as TextOverlay, c.time, c.width, c.height, [], []);
    assert.ok(golden.cases[c.key], `reference missing for ${c.key}`);
    if (golden.cases[c.key] !== hashLog(log)) changed.push(c.key);
  }
  // The only intended change: glow_pulse now glows on Subtitle, Manga and Killfeed (it did nothing there).
  const unexpected = changed.filter((k) => !/^(subtitle|manga|killfeed)\|glow_pulse\|/.test(k));
  assert.deepEqual(unexpected, [], 'only the glow fix may change old drawings');
  const expectedGlowCases = legacyCases().filter(
    (c) => c.animation === 'glow_pulse' && c.style !== 'neon'
  ).length;
  assert.equal(changed.length, expectedGlowCases, 'every non-neon glow_pulse case now glows');
  assert.equal(legacyCases().length, 476);
});

test('built-in templates contain only old-style text and need no conversion', () => {
  let count = 0;
  for (const tpl of TEMPLATE_PRESETS) {
    for (const o of tpl.buildProject().textOverlays) {
      count++;
      assert.equal(o.animationIn, undefined);
      assert.equal(o.keyframes, undefined);
      const s = evaluateTextAnimation(o, o.startTime + o.duration / 2);
      assert.ok(Number.isFinite(s.alpha) && Number.isFinite(s.scale));
    }
  }
  assert.ok(count > 0);
});

test('original animation values map onto entrance / exit / loop', () => {
  const o = text({ duration: 2 });
  assert.deepEqual(resolveTextAnimation({ ...o, animation: 'fade' }), {
    entrance: { type: 'fade', duration: 0.4 },
    exit: { type: 'fade', duration: 0.4 },
    loop: 'none',
  });
  assert.deepEqual(resolveTextAnimation({ ...o, duration: 1, animation: 'fade' }).entrance, { type: 'fade', duration: 0.3 });
  assert.deepEqual(resolveTextAnimation({ ...o, animation: 'pop' }).entrance, { type: 'pop', duration: 0.25 });
  assert.deepEqual(resolveTextAnimation({ ...o, animation: 'slide_up' }).entrance, { type: 'slide_up', duration: 0.32 });
  assert.deepEqual(resolveTextAnimation({ ...o, animation: 'typewriter' }).entrance, {
    type: 'typewriter',
    duration: typewriterDuration(o.text, 2),
  });
  assert.equal(resolveTextAnimation({ ...o, animation: 'glow_pulse' }).loop, 'glow_pulse');
  for (const a of [undefined, 'none'] as const) {
    const r = resolveTextAnimation({ ...o, animation: a });
    assert.equal(r.entrance.type, 'none');
    assert.equal(r.exit.type, 'none');
    assert.equal(r.loop, 'none');
  }
});

// ---- glow_pulse fix ----------------------------------------------------------------------------

test('glow_pulse now glows on all four styles, on the text and not on the box', () => {
  for (const style of ['subtitle', 'neon', 'manga', 'killfeed'] as const) {
    const o = text({ stylePreset: style, animation: 'glow_pulse', color: '#22d3ee' });
    const { ctx, log } = createRecordingContext();
    drawTextOverlay(ctx, o, 2.3, 1280, 720, [], []);
    const blurs = log.filter((l) => l.startsWith('shadowBlur=')).map((l) => Number(l.split('=')[1]));
    assert.ok(blurs.some((b) => b > 0), `${style}: glow applied`);
    if (style !== 'neon') {
      assert.ok(log.includes('shadowColor="#22d3ee"'), `${style}: glow in the text colour`);
      const glowAt = log.findIndex((l) => l.startsWith('shadowBlur='));
      const firstText = log.findIndex((l) => l.startsWith('fillText(') || l.startsWith('strokeText('));
      const boxFill = log.findIndex((l) => l === 'fill()');
      assert.ok(glowAt < firstText, `${style}: glow set before the text is drawn`);
      if (boxFill >= 0) assert.ok(boxFill < glowAt, `${style}: background box drawn before the glow, so it does not glow`);
    }
  }
});

test('glow pulses over time with the original formula, scaled to the frame', () => {
  const o = text({ stylePreset: 'subtitle', animation: 'glow_pulse' });
  const at = (t: number) => {
    const { ctx, log } = createRecordingContext();
    drawTextOverlay(ctx, o, t, 1440, 810, [], []);
    return Number(log.find((l) => l.startsWith('shadowBlur='))!.split('=')[1]);
  };
  close(at(2.1), glowPulseBlur(0.1) * 2, 1e-6); // 1440 / 720 = 2
  assert.notEqual(at(2.1), at(2.3));
});

test('no glow without glow_pulse; the new loopAnimation field can turn it on or off', () => {
  const plain = createRecordingContext();
  drawTextOverlay(plain.ctx, text({ stylePreset: 'manga', animation: 'pop' }), 2.5, 1280, 720, [], []);
  assert.ok(!plain.log.some((l) => l.startsWith('shadowBlur=')));
  assert.equal(evaluateTextAnimation(text({ loopAnimation: 'glow_pulse' }), 2.5).glowBlurRef, glowPulseBlur(0.5));
  assert.equal(evaluateTextAnimation(text({ animation: 'glow_pulse', loopAnimation: 'none' }), 2.5).glowBlurRef, null);
});

// ---- Entrance and exit motions -------------------------------------------------------------------

const ALL_MOTIONS: TextMotionType[] = [
  'fade',
  'pop',
  'zoom',
  'slide_up',
  'slide_down',
  'slide_left',
  'slide_right',
  'rotate',
  'bounce',
  'typewriter',
];

test('every motion ends exactly in place (no leftover offset, scale, rotation or fade)', () => {
  for (const m of [...ALL_MOTIONS, 'none' as const]) {
    const s = motionAt(m, 1);
    close(s.alpha, 1);
    close(s.scale, 1);
    close(s.rotationDeg, 0);
    close(s.dx, 0);
    close(s.dy, 0);
    if (m === 'typewriter') assert.equal(s.revealRatio, 1);
  }
});

test('each motion starts from its own look', () => {
  assert.equal(motionAt('fade', 0).alpha, 0);
  close(motionAt('pop', 0).scale, 0.6);
  close(motionAt('pop', 0.7).scale, 1.12, 1e-12);
  close(motionAt('zoom', 0).scale, 0.3);
  assert.equal(motionAt('zoom', 0).alpha, 0);
  assert.equal(motionAt('slide_up', 0).dy, 36);
  assert.equal(motionAt('slide_down', 0).dy, -36);
  assert.equal(motionAt('slide_left', 0).dx, 60);
  assert.equal(motionAt('slide_right', 0).dx, -60);
  assert.equal(motionAt('rotate', 0).rotationDeg, -90);
  close(motionAt('rotate', 0).scale, 0.6);
  assert.equal(motionAt('bounce', 0).dy, -60);
  assert.equal(motionAt('bounce', 0).alpha, 0);
  assert.equal(motionAt('typewriter', 0).revealRatio, 0);
});

test('fade, zoom, slide and rotate move steadily towards their final look', () => {
  for (const m of ['fade', 'zoom', 'slide_up', 'slide_left', 'rotate'] as const) {
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const a = motionAt(m, i / 20).alpha;
      assert.ok(a >= prev - 1e-12, `${m} alpha goes backwards at ${i / 20}`);
      prev = a;
    }
  }
});

test('bounce lands at rest and bounces on the way', () => {
  close(easeOutBounce(1), 1);
  assert.equal(easeOutBounce(0), 0);
  const values = Array.from({ length: 101 }, (_, i) => easeOutBounce(i / 100));
  assert.ok(values.some((v, i) => i > 0 && v < values[i - 1]), 'has at least one bounce back');
});

test('exit plays the entrance in reverse, ending at the text end', () => {
  for (const m of ALL_MOTIONS) {
    const o = text({ animationOut: { type: m, duration: 0.5 } });
    const end = o.startTime + o.duration;
    const atEnd = evaluateTextAnimation(o, end);
    const entranceStart = motionAt(m, 0);
    close(atEnd.alpha, entranceStart.alpha);
    close(atEnd.scale, entranceStart.scale);
    close(atEnd.rotationDeg, entranceStart.rotationDeg);
    close(atEnd.offsetRefX, entranceStart.dx);
    close(atEnd.offsetRefY, entranceStart.dy);
    // Before the exit starts, the text is fully in place.
    const before = evaluateTextAnimation(o, end - 0.6);
    close(before.alpha, 1);
    close(before.scale, 1);
  }
});

test('entrance timing: inside its window only, at least 50 ms divisor (as the original fade)', () => {
  assert.equal(phaseProgress(0, 0.4), 0);
  close(phaseProgress(0.2, 0.4), 0.5);
  assert.equal(phaseProgress(0.4, 0.4), 1);
  close(phaseProgress(0.02, 0.03), 0.4); // 0.02 / 0.05
  assert.equal(phaseProgress(0.03, 0.03), 1);
  assert.equal(phaseProgress(5, 0), 1);
});

test('explicit entrance/exit override only their own part of the original animation', () => {
  const o = text({ animation: 'fade', animationIn: { type: 'zoom' } });
  const r = resolveTextAnimation(o);
  assert.deepEqual(r.entrance, { type: 'zoom', duration: TEXT_MOTION_DEFAULT_DURATION.zoom });
  assert.equal(r.exit.type, 'fade', 'exit still from the original fade');
  assert.equal(resolveTextAnimation(text({ animation: 'fade', animationOut: { type: 'none' } })).exit.type, 'none');
  assert.equal(resolveTextAnimation(text({ animationIn: { type: 'slide_left', duration: 0.9 } })).entrance.duration, 0.9);
  assert.equal(
    resolveTextAnimation(text({ animationIn: { type: 'typewriter' } })).entrance.duration,
    typewriterDuration('Domain Expansion', 3)
  );
});

test('entrance and exit longer than the text are shortened in proportion and never overlap', () => {
  const r = resolveTextAnimation(
    text({ duration: 1, animationIn: { type: 'bounce', duration: 1.5 }, animationOut: { type: 'fade', duration: 0.5 } })
  );
  close(r.entrance.duration, 0.75);
  close(r.exit.duration, 0.25);
  close(r.entrance.duration + r.exit.duration, 1);
  const bad = resolveTextAnimation(text({ animationIn: { type: 'zoom', duration: Number.NaN } }));
  assert.equal(bad.entrance.duration, TEXT_MOTION_DEFAULT_DURATION.zoom, 'broken duration falls back to default');
  assert.equal(resolveTextAnimation(text({ animationIn: { type: 'zoom', duration: -3 } })).entrance.duration, 0);
});

test('typewriter reveals on the way in and removes letters on the way out', () => {
  const o = text({ text: 'ABCDEFGHIJ', duration: 4, animationIn: { type: 'typewriter', duration: 1 }, animationOut: { type: 'typewriter', duration: 1 } });
  assert.equal(evaluateTextAnimation(o, 2).visibleChars, 1);
  assert.equal(evaluateTextAnimation(o, 2.5).visibleChars, 5);
  assert.equal(evaluateTextAnimation(o, 4).visibleChars, 10);
  assert.equal(evaluateTextAnimation(o, 5.5).visibleChars, 5);
  assert.equal(evaluateTextAnimation(o, 6).visibleChars, 1);
  assert.equal(evaluateTextAnimation(text(), 3).visibleChars, null, 'no typewriter: whole text');
});

// ---- Keyframes -----------------------------------------------------------------------------------

const kf = (time: number, over: Partial<TextKeyframe> = {}): TextKeyframe => ({
  id: `k${time}`,
  time,
  positionX: 0,
  positionY: 0,
  scale: 100,
  rotation: 0,
  opacity: 100,
  ...over,
});

test('no keyframes: nothing changes', () => {
  const s = evaluateTextKeyframes(undefined, 1);
  assert.deepEqual(s, { positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100, hasKeyframes: false });
  assert.equal(evaluateTextKeyframes([], 1).hasKeyframes, false);
});

test('keyframes hold before the first and after the last; single keyframe holds everywhere', () => {
  const list = [kf(1, { positionX: 10 }), kf(2, { positionX: 30 })];
  assert.equal(evaluateTextKeyframes(list, 0).positionX, 10);
  assert.equal(evaluateTextKeyframes(list, 5).positionX, 30);
  assert.equal(evaluateTextKeyframes([kf(1, { rotation: 45 })], 0).rotation, 45);
  assert.equal(evaluateTextKeyframes([kf(1, { rotation: 45 })], 9).rotation, 45);
});

test('keyframes follow exactly the same rules and easing as clip keyframes', () => {
  const easings: Array<KeyframeEasing | undefined> = [undefined, 'linear', 'ease_in', 'ease_out', 'ease_in_out'];
  for (const easing of easings) {
    const list = [
      kf(0, { positionX: -20, positionY: 5, scale: 60, rotation: -30, opacity: 10 }),
      kf(1.5, { positionX: 40, positionY: -15, scale: 180, rotation: 90, opacity: 100, ...(easing ? { easing } : {}) }),
      kf(3, { positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 50 }),
    ];
    const clip = { keyframes: list } as unknown as VideoClip;
    for (let t = 0; t <= 3.2; t += 0.137) {
      const a = evaluateTextKeyframes(list, t);
      const b = evaluateClipKeyframes(clip, t);
      for (const f of ['positionX', 'positionY', 'scale', 'rotation', 'opacity'] as const) close(a[f], b[f], 1e-12);
    }
  }
});

test('keyframes in any order; easing values match the shared easing curve', () => {
  const list = [kf(2, { scale: 200, easing: 'ease_in' }), kf(0, { scale: 100 })];
  close(evaluateTextKeyframes(list, 1).scale, 100 + 100 * applyKeyframeEasing(0.5, 'ease_in'));
  close(applyKeyframeEasing(0.5, 'linear'), 0.5);
  close(applyKeyframeEasing(0.5, 'ease_in'), 0.25);
  close(applyKeyframeEasing(0.5, 'ease_out'), 0.75);
  close(applyKeyframeEasing(0.25, 'ease_in_out'), 0.125);
  close(applyKeyframeEasing(2, 'ease_out'), 1);
});

test('damaged saved keyframe values are kept in range instead of breaking the frame', () => {
  const bad = sanitizeTextKeyframe({
    id: 'x',
    time: -4,
    positionX: 500,
    positionY: Number.NaN,
    scale: 0,
    rotation: 720,
    opacity: Infinity,
    easing: 'wobble' as KeyframeEasing,
  });
  assert.deepEqual(bad, { id: 'x', time: 0, positionX: 100, positionY: 0, scale: 20, rotation: 180, opacity: 100 });
  const s = evaluateTextAnimation(text({ keyframes: [bad] }), 3);
  assert.ok([s.alpha, s.scale, s.rotationDeg, s.offsetPctX, s.offsetPctY].every(Number.isFinite));
});

test('keyframes combine with entrance motion: opacity and size multiply, rotation adds', () => {
  const o = text({
    animationIn: { type: 'rotate', duration: 1 },
    keyframes: [kf(0, { opacity: 50, scale: 200, rotation: 10, positionX: 25 })],
  });
  const s = evaluateTextAnimation(o, 2); // very start: rotate entrance at its beginning
  close(s.alpha, 0); // entrance alpha 0 × 0.5
  close(s.scale, 0.6 * 2);
  close(s.rotationDeg, -90 + 10);
  close(s.offsetPctX, 25);
  const later = evaluateTextAnimation(o, 3.5);
  close(later.alpha, 0.5);
  close(later.scale, 2);
  close(later.rotationDeg, 10);
});

// ---- Drawing -------------------------------------------------------------------------------------

test('drawing applies keyframe position, rotation and size for every style', () => {
  for (const style of ['subtitle', 'neon', 'manga', 'killfeed'] as const) {
    const o = text({ stylePreset: style, xPercent: 50, yPercent: 50, keyframes: [kf(0, { positionX: 10, positionY: -20, rotation: 90, scale: 150, opacity: 40 })] });
    const { ctx, log } = createRecordingContext();
    drawTextOverlay(ctx, o, 3, 1000, 500, [], []);
    assert.ok(log.includes('translate(600,150)'), `${style}: position 50% + 10% of 1000, 50% − 20% of 500`);
    assert.ok(log.includes(`rotate(${Math.round((Math.PI / 2) * 1e6) / 1e6})`), `${style}: rotated 90°`);
    assert.ok(log.includes('scale(1.5,1.5)'));
    assert.ok(log.includes('globalAlpha=0.4'));
    assert.ok(log.indexOf('translate(600,150)') < log.findIndex((l) => l.startsWith('rotate(')));
  }
});

test('no rotate instruction when nothing rotates (keeps old drawings identical)', () => {
  const { ctx, log } = createRecordingContext();
  drawTextOverlay(ctx, text({ animationIn: { type: 'slide_right' } }), 2.1, 1280, 720, [], []);
  assert.ok(!log.some((l) => l.startsWith('rotate(')));
  const t = log.find((l) => l.startsWith('translate('))!;
  const x = Number(t.slice(10).split(',')[0]);
  assert.ok(x < 640, 'slide_right starts left of its resting place');
});

test('new fields survive saving and loading a project (JSON round trip)', () => {
  const o = text({
    animationIn: { type: 'bounce', duration: 0.7 },
    animationOut: { type: 'zoom' },
    loopAnimation: 'glow_pulse',
    keyframes: [kf(0.5, { rotation: 12, easing: 'ease_in_out' })],
  });
  const back = JSON.parse(JSON.stringify(o)) as TextOverlay;
  assert.deepEqual(back, o);
  assert.deepEqual(evaluateTextAnimation(back, 3.1), evaluateTextAnimation(o, 3.1));
});
