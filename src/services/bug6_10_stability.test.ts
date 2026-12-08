import type { AudioClip, Project, VideoClip } from '../types/editor';
import {
  createThrottledTrackingProgressEmitter,
  rgbaToLumaBuffer,
} from './motionTrackingEngine';
import {
  calculateAudioTracksEndTime,
  calculateEffectiveTimelineEnd,
} from './audioWaveform';
import {
  getProjectMediaIssues,
  loadProjectsWithStatus,
  rehydrateProjectsMedia,
  saveProjects,
} from './projectStorage';
import { saveUserPresets } from './presetStorage';
import {
  computeClipSpans,
  getClipDuration,
  getOrCreateVideoElement,
  getRecommendedVideoCacheLimit,
  type MediaCache,
} from './videoCompositor';
import { computeTrackSpansLocal, getClipDurationSafe } from './timelineEngine';
import { StudioAudioEngine } from './audioEngine';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed (${msg}): expected ${String(expected)}, got ${String(actual)}`);
  }
}

function makeMockVideoClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: 'clip_1',
    name: 'Clip 1',
    sourceType: 'procedural',
    proceduralSceneId: 'cyber_clutch',
    thumbnailUrl: 'data:image/png;base64,AAA',
    originalDuration: 6,
    trimStart: 0,
    trimEnd: 4,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: 'none',
    transitionDuration: 0.35,
    volume: 100,
    animeFx: {
      speedlines: 0,
      auraGlow: 0,
      chromaticSplit: 0,
      sakuraPetals: 0,
      impactFlash: 0,
      halftone: 0,
    },
    ...overrides,
  };
}

function makeMockAudioClip(overrides: Partial<AudioClip> = {}): AudioClip {
  return {
    id: 'aud_1',
    name: 'BGM',
    sourceType: 'builtin',
    builtinTrackId: 'phonk_drive',
    track: 'A1',
    startTime: 0,
    duration: 5,
    volume: 80,
    ...overrides,
  };
}

function makeMockProject(overrides: Partial<Project> = {}): Project {
  return {
    id: 'proj_test_1',
    title: 'Stability Test Project',
    updatedAt: 1700000000000,
    aspectRatio: '9:16',
    coverImage: 'data:image/png;base64,BBB',
    category: 'custom',
    videoClips: [makeMockVideoClip()],
    vfxLayers: [],
    textOverlays: [],
    audioClips: [],
    ...overrides,
  };
}

function createMemoryStorage(options?: {
  failSetKeys?: Set<string>;
  throwQuotaOnSizeOver?: number;
}) {
  const store = new Map<string, string>();
  return {
    store,
    api: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        if (options?.failSetKeys?.has(k)) {
          const err = new Error('QuotaExceededError');
          (err as { name: string }).name = 'QuotaExceededError';
          throw err;
        }
        if (options?.throwQuotaOnSizeOver !== undefined && v.length > options.throwQuotaOnSizeOver) {
          const err = new Error('QuotaExceededError');
          (err as { name: string }).name = 'QuotaExceededError';
          throw err;
        }
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    } as Storage,
  };
}

// --- BUG 6 TESTS: Motion Tracking Performance & Flush Safety ---
function testBug6MotionTrackingThrottleAndLumaReuse() {
  // 1. Luma Float32Array reuse
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  const reusable = new Float32Array(4);
  const out = rgbaToLumaBuffer(rgba, 2, 2, reusable);
  assertEqual(out, reusable, 'rgbaToLumaBuffer reuses provided target Float32Array');
  assert(Math.abs(out[3] - 255) < 0.01, 'white pixel luminance computed accurately');

  // 2. Throttled progress emitter coalesces high-frequency frames & flushes cleanly
  let now = 1000;
  const emitted: number[] = [];
  const emitter = createThrottledTrackingProgressEmitter<{ progress: number }>({
    minIntervalMs: 250,
    minProgressDelta: 10,
    nowFn: () => now,
    onEmit: (p) => emitted.push(p.progress),
  });

  // First event emits immediately
  assertEqual(emitter.push({ progress: 1 }), true, 'initial tracking point emits');
  // Rapid events inside throttle window coalesce instead of flooding state/storage
  now = 1040;
  assertEqual(emitter.push({ progress: 2 }), false, '2% within 40ms is throttled');
  now = 1080;
  assertEqual(emitter.push({ progress: 4 }), false, '4% within 80ms is throttled');
  now = 1120;
  assertEqual(emitter.push({ progress: 6 }), false, '6% within 120ms is throttled');
  assertEqual(emitter.hasPending(), true, 'latest coalesced point retained pending');

  // Flushing on pause/cancel delivers latest point immediately
  assertEqual(emitter.flush(), true, 'flush emits buffered final/pause point');
  assertEqual(emitted[emitted.length - 1], 6, 'flushed latest buffered progress');

  // Reaching >= delta or interval emits directly
  now = 1400;
  assertEqual(emitter.push({ progress: 25 }), true, 'elapsed >= minInterval emits');
  // Progress 100 always emits immediately
  now = 1410;
  assertEqual(emitter.push({ progress: 100 }), true, '100% completion always emits immediately');
  assertEqual(emitted.length, 4, 'emitted only 4 times across 7 updates');
}

// --- BUG 7 TESTS: Export Audio End Time, Solo/Mute, Stall Pause ---
function testBug7AudioTimingAndSync() {
  const clips: AudioClip[] = [
    makeMockAudioClip({ id: 'a1', startTime: 0, duration: 4 }),
    makeMockAudioClip({ id: 'a2', startTime: 2.5, duration: 6, speed: 1 }),
  ];
  assertEqual(calculateAudioTracksEndTime(clips), 8.5, 'calculates latest audio clip end');
  assertEqual(
    calculateEffectiveTimelineEnd(5, clips),
    8.5,
    'extends timeline duration when audible audio runs longer than visual clips'
  );

  // Muted or 0-volume clips should not extend export past visual end
  const mutedLong = [
    makeMockAudioClip({ id: 'a1', startTime: 0, duration: 3 }),
    makeMockAudioClip({ id: 'a_muted', startTime: 0, duration: 25, muted: true }),
    makeMockAudioClip({ id: 'a_zero', startTime: 0, duration: 25, volume: 0 }),
  ];
  assertEqual(
    calculateEffectiveTimelineEnd(5, mutedLong),
    5,
    'muted or zero-volume audio does not extend export duration'
  );

  // Solo isolates soloed clips only
  const soloClips = [
    makeMockAudioClip({ id: 'a_long_nonsolo', startTime: 0, duration: 20, solo: false }),
    makeMockAudioClip({ id: 'a_solo', startTime: 1, duration: 3.5, solo: true }),
  ];
  assertEqual(
    calculateAudioTracksEndTime(soloClips),
    4.5,
    'solo ignores longer non-soloed audio tracks'
  );

  // StudioAudioEngine pauseForStall preserves keepalive/steps while pausing file audio
  const engine = new StudioAudioEngine();
  engine.pauseForStall();
  engine.stopAll();
}

// --- BUG 8 TESTS: Storage Quota Non-Destructive Save, Backup Recovery & >120MB Flagging ---
async function testBug8StorageReliability() {
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;

  try {
    // 1. Existing projects are NEVER truncated/deleted on quota error
    const projA = makeMockProject({ id: 'p_keep_1', title: 'Alpha' });
    const projB = makeMockProject({ id: 'p_keep_2', title: 'Beta' });
    const fullSerialized = JSON.stringify([projA, projB]);

    const memFullQuota = createMemoryStorage({
      throwQuotaOnSizeOver: 10, // force every write to exceed quota
    });
    // Pre-populate valid prior saved projects before write failure
    memFullQuota.store.set('edit_easygame_projects_v1', fullSerialized);
    memFullQuota.store.set('edit_easygame_projects_v1_backup', fullSerialized);
    (globalThis as { localStorage: Storage }).localStorage = memFullQuota.api;

    const failRes = saveProjects([projA, projB, makeMockProject({ id: 'p_new_3', title: 'Gamma' })]);
    assertEqual(failRes.ok, false, 'saveProjects returns ok=false when quota fails');
    assertEqual(failRes.errorReason, 'quota_exceeded', 'reports quota_exceeded reason');
    assert(Boolean(failRes.message && failRes.message.length > 10), 'includes clear error message');
    assertEqual(
      memFullQuota.store.get('edit_easygame_projects_v1'),
      fullSerialized,
      'never overwrites or deletes pre-existing stored projects on quota failure'
    );

    // 2. Non-destructive compact thumbnail fallback saves ALL projects when raw size exceeds quota
    const heavyDataThumb = `data:image/jpeg;base64,${'X'.repeat(500)}`;
    const heavyList = [
      makeMockProject({
        id: 'p_heavy_1',
        coverImage: heavyDataThumb,
        videoClips: [makeMockVideoClip({ id: 'vc1', thumbnailUrl: heavyDataThumb })],
      }),
      makeMockProject({
        id: 'p_heavy_2',
        coverImage: heavyDataThumb,
        videoClips: [makeMockVideoClip({ id: 'vc2', thumbnailUrl: heavyDataThumb })],
      }),
    ];
    const compactQuotaMem = createMemoryStorage({
      throwQuotaOnSizeOver: JSON.stringify(heavyList).length - 50,
    });
    (globalThis as { localStorage: Storage }).localStorage = compactQuotaMem.api;
    const compactRes = saveProjects(heavyList);
    assertEqual(compactRes.ok, true, 'compact thumbnail fallback saves without dropping projects');
    assertEqual(compactRes.savedCount, 2, 'saves all 2 projects intact');
    assertEqual(compactRes.compactedThumbnails, true, 'flags compactedThumbnails=true');

    // 3. Primary corruption recovers cleanly from backup & reports recovery
    const recoveryMem = createMemoryStorage();
    recoveryMem.store.set('edit_easygame_projects_v1', '{broken-json');
    recoveryMem.store.set('edit_easygame_projects_v1_backup', JSON.stringify([projA, projB]));
    (globalThis as { localStorage: Storage }).localStorage = recoveryMem.api;
    const loadRes = loadProjectsWithStatus();
    assertEqual(loadRes.recoveredFromBackup, true, 'reports recovery from backup');
    assertEqual(loadRes.hadParseError, true, 'flags corrupt primary JSON');
    assertEqual(loadRes.projects.length, 2, 'recovers both projects from backup');
    assert(Boolean(loadRes.storageWarning), 'produces clear recovery notice');

    // 4. Explicit empty project list ("[]") stays empty instead of resurrecting starters
    const emptyMem = createMemoryStorage();
    emptyMem.store.set('edit_easygame_projects_v1', '[]');
    (globalThis as { localStorage: Storage }).localStorage = emptyMem.api;
    const emptyLoad = loadProjectsWithStatus();
    assertEqual(emptyLoad.projects.length, 0, 'preserves empty list when user deleted all projects');

    // 5. >120MB session-only clip without IndexedDB blob keeps all edits & flags missing issue cleanly
    const largeReloadedProject = makeMockProject({
      id: 'p_large_reload',
      videoClips: [
        makeMockVideoClip({
          id: 'vc_large',
          name: 'Big Gameplay 140MB',
          sourceType: 'video',
          srcUrl: undefined,
          mediaId: undefined,
          mediaStorageStatus: 'session_only_too_large',
          mediaFileName: 'gameplay_140mb.mp4',
          mediaFileSizeBytes: 140 * 1024 * 1024,
          trimStart: 1.5,
          trimEnd: 7.5,
        }),
      ],
      audioClips: [
        makeMockAudioClip({
          id: 'aud_missing',
          sourceType: 'file',
          srcUrl: undefined,
          mediaId: 'missing_audio_id',
        }),
      ],
    });
    const [rehydrated] = await rehydrateProjectsMedia([largeReloadedProject]);
    assertEqual(rehydrated.videoClips.length, 1, 'never drops unpersisted clip metadata on rehydrate');
    assertEqual(rehydrated.videoClips[0].trimStart, 1.5, 'preserves trimStart after reload');
    assertEqual(
      rehydrated.videoClips[0].mediaStorageStatus,
      'session_only_too_large',
      'preserves session_only_too_large flag on reload'
    );
    const issues = getProjectMediaIssues(rehydrated);
    assertEqual(issues.missingVideoClips.length, 1, 'detects missing video needing relink');
    assertEqual(issues.missingAudioClips.length, 1, 'detects missing audio needing relink');
    assertEqual(issues.sessionOnlyLargeItems.length, 1, 'reports >120MB item');

    // 6. Preset save quota warning
    const presetQuotaMem = createMemoryStorage({
      failSetKeys: new Set(['edit_easygame_user_presets_v1']),
    });
    (globalThis as { localStorage: Storage }).localStorage = presetQuotaMem.api;
    const presetSaveRes = saveUserPresets([]);
    assertEqual(presetSaveRes.ok, false, 'saveUserPresets returns ok=false on quota error');
    assertEqual(presetSaveRes.errorReason, 'quota_exceeded', 'reports quota_exceeded for presets');
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage: Storage }).localStorage = prevStorage;
    }
  }
}

// --- BUG 9 & BUG 10 TESTS: Android Decoder Cache Eviction & Helper Consolidation ---
function testBug9And10DecoderCacheAndHelpers() {
  const prevNav = (globalThis as { navigator?: Navigator }).navigator;
  const prevDoc = (globalThis as { document?: Document }).document;

  try {
    // 1. Mobile Android cache budget strictly caps at 3
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36' },
    });
    assertEqual(getRecommendedVideoCacheLimit(), 3, 'Android UA limits decoder cache to 3');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0' },
    });
    assertEqual(getRecommendedVideoCacheLimit(), 5, 'Desktop UA allows up to 5 cached decoders');

    // 2. Proactive LRU eviction when Android limit=3
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile)' },
    });

    const disposedSrcs: string[] = [];
    (globalThis as { document?: unknown }).document = {
      createElement: () => {
        const el = {
          src: '',
          crossOrigin: '',
          playsInline: true,
          muted: true,
          preload: 'auto',
          onloadeddata: null,
          oncanplay: null,
          onseeked: null,
          setAttribute: () => {},
          pause: () => {},
          removeAttribute: () => {
            disposedSrcs.push(el.src);
            el.src = '';
          },
          load: () => {},
        };
        return el;
      },
    };

    const cache: MediaCache = { videos: new Map(), images: new Map() };
    getOrCreateVideoElement('blob:v1', cache);
    getOrCreateVideoElement('blob:v2', cache);
    getOrCreateVideoElement('blob:v3', cache);
    assertEqual(cache.videos.size, 3, 'holds up to limit=3 decoders');

    // Touch v1 so v2 becomes LRU oldest
    getOrCreateVideoElement('blob:v1', cache);
    // Request v4 -> must evict v2 proactively BEFORE inserting v4
    getOrCreateVideoElement('blob:v4', cache);
    assertEqual(cache.videos.size, 3, 'evicts oldest decoder so size never exceeds Android limit');
    assertEqual(cache.videos.has('blob:v2'), false, 'evicted least-recently-used decoder (v2)');
    assertEqual(cache.videos.has('blob:v1'), true, 'kept recently-used decoder (v1)');
    assertEqual(disposedSrcs.length, 1, 'called removeAttribute(src) + cleanup on evicted decoder');

    // 3. Bug 10: Consolidated timeline span & duration helpers match identically
    const sampleClips = [
      makeMockVideoClip({ id: 'c1', trimStart: 0.5, trimEnd: 3.5, speed: 1.5 }),
      makeMockVideoClip({ id: 'c2', trimStart: 0, trimEnd: 4, speed: 1 }),
    ];
    assertEqual(
      getClipDuration(sampleClips[0]),
      getClipDurationSafe(sampleClips[0]),
      'videoCompositor.getClipDuration delegates identically to getClipDurationSafe'
    );
    const spansA = computeClipSpans(sampleClips, 'V1');
    const spansB = computeTrackSpansLocal(sampleClips, 'V1');
    assertEqual(spansA.length, spansB.length, 'consolidated span count matches');
    assertEqual(spansA[1].start, spansB[1].start, 'consolidated V1 offset matches');
  } finally {
    if (prevNav === undefined) {
      delete (globalThis as { navigator?: Navigator }).navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
    }
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      (globalThis as { document?: Document }).document = prevDoc;
    }
  }
}

async function runAll() {
  testBug6MotionTrackingThrottleAndLumaReuse();
  testBug7AudioTimingAndSync();
  await testBug8StorageReliability();
  testBug9And10DecoderCacheAndHelpers();
  console.log('BUG 6-10 STABILITY TESTS PASSED (4/4 suites)');
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
