import {
  createExportLoopPacer,
  createExportSessionCleanup,
  createRecorderFinalizationSession,
  type ExportSessionResources,
  type FinalizationRecorderLike,
} from './ExportModal';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`Assertion failed (${message}): expected ${String(expected)}, got ${String(actual)}`);
  }
}

function testSuccessCleanup() {
  const canceledRafs: number[] = [];
  const clearedTimers: number[] = [];
  let stopCalls = 0;
  let trackStops = 0;
  let wakeReleases = 0;
  let audioCleanups = 0;
  let cancelSettles = 0;

  const canvas = { width: 1920, height: 1080 };
  const chunks: BlobPart[] = [new Blob(['chunk1']), new Blob(['chunk2'])];
  const recorder = {
    state: 'inactive',
    stop: () => {
      stopCalls += 1;
    },
    ondataavailable: () => {},
    onerror: () => {},
    onstop: () => {},
  };

  const resources: ExportSessionResources = {
    rafId: null,
    timeoutId: 42,
    recorder,
    streams: [
      {
        getTracks: () => [
          {
            stop: () => {
              trackStops += 1;
            },
          },
          {
            stop: () => {
              trackStops += 1;
            },
          },
        ],
      },
    ],
    canvas,
    chunks,
    wakeLock: {
      release: async () => {
        wakeReleases += 1;
      },
    },
    onAudioCleanup: () => {
      audioCleanups += 1;
    },
    onCancelSettle: () => {
      cancelSettles += 1;
    },
  };

  const session = createExportSessionCleanup(resources, {
    cancelAnimationFrameFn: (id) => canceledRafs.push(id),
    clearTimeoutFn: (id) => clearedTimers.push(id),
  });

  const firstRun = session.cleanup();
  assertEqual(firstRun, true, 'first cleanup should return true');
  assertEqual(session.isCleanedUp, true, 'isCleanedUp should be true');
  assertEqual(canceledRafs.length, 0, 'null rafId should not cancel');
  assertEqual(clearedTimers.length, 1, 'timeoutId should be cleared');
  assertEqual(clearedTimers[0], 42, 'correct timeoutId cleared');
  assertEqual(stopCalls, 0, 'inactive recorder should not call stop()');
  assertEqual(recorder.ondataavailable, null, 'ondataavailable detached');
  assertEqual(recorder.onerror, null, 'onerror detached');
  assertEqual(recorder.onstop, null, 'onstop detached');
  assertEqual(trackStops, 2, 'all stream tracks stopped');
  assertEqual(chunks.length, 0, 'chunks array cleared');
  assertEqual(canvas.width, 0, 'canvas width zeroed');
  assertEqual(canvas.height, 0, 'canvas height zeroed');
  assertEqual(wakeReleases, 1, 'wakeLock released');
  assertEqual(audioCleanups, 1, 'audio cleaned up');
  assertEqual(cancelSettles, 1, 'settle callback invoked once');
  assertEqual(resources.canvas, null, 'canvas reference cleared');
  assertEqual(resources.chunks, null, 'chunks reference cleared');
  assertEqual(resources.recorder, null, 'recorder reference cleared');
}

function testCancelMidRecordingCleanup() {
  const canceledRafs: number[] = [];
  const clearedTimers: number[] = [];
  let stopCalls = 0;
  let trackStops = 0;
  let audioCleanups = 0;
  let cancelSettles = 0;

  const canvas = { width: 1080, height: 1920 };
  const chunks: BlobPart[] = [new Blob(['partial-1']), new Blob(['partial-2'])];
  const recorder = {
    state: 'recording',
    stop: () => {
      stopCalls += 1;
      recorder.state = 'inactive';
    },
    ondataavailable: () => {},
    onerror: () => {},
    onstop: () => {},
  };

  const resources: ExportSessionResources = {
    rafId: 101,
    timeoutId: 202,
    recorder,
    streams: [
      {
        getTracks: () => [
          {
            stop: () => {
              trackStops += 1;
            },
          },
        ],
      },
      {
        getTracks: () => [
          {
            stop: () => {
              trackStops += 1;
            },
          },
        ],
      },
    ],
    canvas,
    chunks,
    onAudioCleanup: () => {
      audioCleanups += 1;
    },
    onCancelSettle: () => {
      cancelSettles += 1;
    },
  };

  const session = createExportSessionCleanup(resources, {
    cancelAnimationFrameFn: (id) => canceledRafs.push(id),
    clearTimeoutFn: (id) => clearedTimers.push(id),
  });

  const ran = session.cleanup();
  assertEqual(ran, true, 'cancel cleanup should return true');
  assertEqual(canceledRafs[0], 101, 'active rAF canceled');
  assertEqual(clearedTimers[0], 202, 'active timeout cleared');
  assertEqual(stopCalls, 1, 'recording recorder stopped');
  assertEqual(recorder.ondataavailable, null, 'ondataavailable detached before stop');
  assertEqual(recorder.onerror, null, 'onerror detached before stop');
  assertEqual(recorder.onstop, null, 'onstop detached before stop');
  assertEqual(trackStops, 2, 'video and audio stream tracks stopped');
  assertEqual(chunks.length, 0, 'partial chunks discarded');
  assertEqual(canvas.width, 0, 'canvas width zeroed on cancel');
  assertEqual(canvas.height, 0, 'canvas height zeroed on cancel');
  assertEqual(audioCleanups, 1, 'audio cleaned up on cancel');
  assertEqual(cancelSettles, 1, 'pending promise settled on cancel');
}

function testErrorResilientCleanup() {
  let track2Stopped = false;
  let audioCleanups = 0;
  let cancelSettles = 0;

  const canvas = { width: 1920, height: 1080 };
  const chunks: BlobPart[] = [new Blob(['partial-err'])];

  const resources: ExportSessionResources = {
    rafId: 7,
    timeoutId: 8,
    recorder: {
      state: 'recording',
      stop: () => {
        throw new Error('recorder stop failed');
      },
      ondataavailable: () => {},
      onerror: () => {},
      onstop: () => {},
    },
    streams: [
      {
        getTracks: () => [
          {
            stop: () => {
              throw new Error('track 1 failed');
            },
          },
          {
            stop: () => {
              track2Stopped = true;
            },
          },
        ],
      },
    ],
    canvas,
    chunks,
    wakeLock: {
      release: () => Promise.reject(new Error('wakeLock release failed')),
    },
    onAudioCleanup: () => {
      audioCleanups += 1;
      throw new Error('audio cleanup failed');
    },
    onCancelSettle: () => {
      cancelSettles += 1;
    },
  };

  const session = createExportSessionCleanup(resources, {
    cancelAnimationFrameFn: () => {
      throw new Error('raf cancel failed');
    },
    clearTimeoutFn: () => {
      throw new Error('timer clear failed');
    },
  });

  const ran = session.cleanup();
  assertEqual(ran, true, 'error-resilient cleanup still returns true');
  assertEqual(track2Stopped, true, 'subsequent track still stopped after track 1 threw');
  assertEqual(chunks.length, 0, 'chunks cleared despite errors');
  assertEqual(canvas.width, 0, 'canvas width zeroed despite errors');
  assertEqual(canvas.height, 0, 'canvas height zeroed despite errors');
  assertEqual(audioCleanups, 1, 'audio cleanup attempted');
  assertEqual(cancelSettles, 1, 'cancel settle still ran after audio cleanup threw');
}

function testRepeatedCleanupIdempotency() {
  let stopCalls = 0;
  let trackStops = 0;
  let wakeReleases = 0;
  let audioCleanups = 0;
  let cancelSettles = 0;
  let rafCancels = 0;
  let timerClears = 0;

  const canvas = { width: 1920, height: 1080 };
  const chunks: BlobPart[] = [new Blob(['chunk'])];

  const resources: ExportSessionResources = {
    rafId: 55,
    timeoutId: 66,
    recorder: {
      state: 'recording',
      stop: () => {
        stopCalls += 1;
      },
      ondataavailable: () => {},
      onerror: () => {},
      onstop: () => {},
    },
    streams: [
      {
        getTracks: () => [
          {
            stop: () => {
              trackStops += 1;
            },
          },
        ],
      },
    ],
    canvas,
    chunks,
    wakeLock: {
      release: async () => {
        wakeReleases += 1;
      },
    },
    onAudioCleanup: () => {
      audioCleanups += 1;
    },
    onCancelSettle: () => {
      cancelSettles += 1;
    },
  };

  const session = createExportSessionCleanup(resources, {
    cancelAnimationFrameFn: () => {
      rafCancels += 1;
    },
    clearTimeoutFn: () => {
      timerClears += 1;
    },
  });

  assertEqual(session.cleanup(), true, '1st cleanup executes');
  assertEqual(session.cleanup(), false, '2nd cleanup is no-op');
  assertEqual(session.cleanup(), false, '3rd cleanup is no-op');
  assertEqual(rafCancels, 1, 'raf canceled once');
  assertEqual(timerClears, 1, 'timer cleared once');
  assertEqual(stopCalls, 1, 'recorder stopped once');
  assertEqual(trackStops, 1, 'stream track stopped once');
  assertEqual(wakeReleases, 1, 'wakeLock released once');
  assertEqual(audioCleanups, 1, 'audio cleanup called once');
  assertEqual(cancelSettles, 1, 'cancel settle called once');
}

function testPacerRegression() {
  const pacer30 = createExportLoopPacer(30, 1000, 200);
  assertEqual(pacer30.shouldRenderFrame(1016, false), false, '30fps skips 16ms rAF tick');
  assertEqual(pacer30.shouldRenderFrame(1034, false), true, '30fps renders at 34ms');
  assertEqual(pacer30.shouldRenderFrame(1050, false), false, '30fps skips 50ms intermediate tick');
  assertEqual(pacer30.shouldRenderFrame(1067, false), true, '30fps renders second frame at 67ms');

  const pacer60 = createExportLoopPacer(60, 1000, 200);
  assertEqual(pacer60.shouldRenderFrame(1008, false), false, '60fps skips 8ms tick');
  assertEqual(pacer60.shouldRenderFrame(1016, false), true, '60fps renders at ~16.6ms within jitter');

  assertEqual(pacer30.shouldUpdateUi(1050, 1, 9, false), false, 'UI throttled at 50ms');
  assertEqual(pacer30.shouldUpdateUi(1200, 5, 8, false), true, 'UI fires at 200ms (~5 Hz)');
  assertEqual(pacer30.shouldUpdateUi(1300, 10, 8, false), false, 'UI throttled 100ms after previous update');
  assertEqual(pacer30.shouldUpdateUi(1310, 99, 0, true), true, 'final frame forces UI update');
}

async function testFinalizationChunkOrderAndKeepaliveRetention() {
  let keepaliveStopped = false;
  const chunks: BlobPart[] = [];
  const recorder: FinalizationRecorderLike = {
    state: 'recording',
    mimeType: 'video/mp4',
    stop: () => {
      recorder.state = 'inactive';
      // Simulate chunk arriving right before stop, onstop firing, and a trailing
      // same-turn dataavailable chunk before microtask flush.
      (recorder.ondataavailable as unknown as (ev: { data: Blob }) => void)?.({
        data: new Blob(['head-']),
      });
      (recorder.onstop as unknown as () => void)?.();
      (recorder.ondataavailable as unknown as (ev: { data: Blob }) => void)?.({
        data: new Blob(['tail']),
      });
    },
    ondataavailable: null,
    onerror: null,
    onstop: null,
  };

  let timerSeq = 1;
  const scheduledTimers = new Map<number, { cb: () => void; ms: number }>();
  const finalizer = createRecorderFinalizationSession({
    recorder,
    chunks,
    blobType: 'video/mp4',
    renderWatchdogMs: 5000,
    finalizationTimeoutMs: 15000,
    isCleanedUp: () => false,
    formatError: () => 'err',
    onAfterStopSettled: () => {
      keepaliveStopped = true;
    },
    setTimeoutFn: (cb, ms) => {
      const id = timerSeq++;
      scheduledTimers.set(id, { cb, ms });
      return id;
    },
    clearTimeoutFn: (id) => {
      scheduledTimers.delete(id);
    },
  });

  // Render progress resets watchdog; post-stop timer (15000ms) is NOT armed yet
  assertEqual(
    Array.from(scheduledTimers.values()).some((t) => t.ms === 15000),
    false,
    'finalization timer must not start before recorder.stop()'
  );
  finalizer.notifyRenderProgress();
  assertEqual(keepaliveStopped, false, 'keepalive stays active during rendering');

  finalizer.beginFinalizing();
  assertEqual(
    Array.from(scheduledTimers.values()).some((t) => t.ms === 15000),
    true,
    'finalization timer starts only after beginFinalizing() / recorder.stop()'
  );
  assertEqual(keepaliveStopped, false, 'keepalive stays active until onstop completes');

  recorder.stop();
  const blob = await finalizer.promise;
  const text = await blob.text();
  assertEqual(text, 'head-tail', 'Blob must include all chunks including trailing chunk');
  assertEqual(keepaliveStopped, true, 'keepalive stopped after onstop and chunk assembly');
  assertEqual(scheduledTimers.size, 0, 'all timers cleared after settlement');
  assertEqual(chunks.length, 0, 'chunks array released after Blob creation');
}

async function testFinalizationTimeoutStartsOnlyAfterStopAndRenderWatchdog() {
  // Case 1: Render stall fires render watchdog when notifyRenderProgress stops
  let timerSeq = 1;
  const timers = new Map<number, { cb: () => void; ms: number }>();
  const recorder1: FinalizationRecorderLike = {
    state: 'recording',
    stop: () => {},
    ondataavailable: null,
    onerror: null,
    onstop: null,
  };
  const stalledRender = createRecorderFinalizationSession({
    recorder: recorder1,
    chunks: [],
    blobType: 'video/webm',
    renderWatchdogMs: 4000,
    finalizationTimeoutMs: 15000,
    isCleanedUp: () => false,
    formatError: () => 'err',
    setTimeoutFn: (cb, ms) => {
      const id = timerSeq++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
  });

  const renderTimerEntry = Array.from(timers.values()).find((t) => t.ms === 4000);
  assert(Boolean(renderTimerEntry), 'render watchdog armed initially');
  renderTimerEntry!.cb();

  let stallMsg = '';
  try {
    await stalledRender.promise;
  } catch (e) {
    stallMsg = e instanceof Error ? e.message : '';
  }
  assert(stallMsg.includes('rendering stalled'), 'render watchdog reports render stall');

  // Case 2: Post-stop finalization timeout fires only after beginFinalizing() if onstop hangs
  timers.clear();
  const recorder2: FinalizationRecorderLike = {
    state: 'recording',
    stop: () => {},
    ondataavailable: null,
    onerror: null,
    onstop: null,
  };
  const hungFinalizer = createRecorderFinalizationSession({
    recorder: recorder2,
    chunks: [new Blob(['partial'])],
    blobType: 'video/mp4',
    renderWatchdogMs: 4000,
    finalizationTimeoutMs: 15000,
    isCleanedUp: () => false,
    formatError: () => 'err',
    setTimeoutFn: (cb, ms) => {
      const id = timerSeq++;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
  });

  hungFinalizer.beginFinalizing();
  assertEqual(
    Array.from(timers.values()).some((t) => t.ms === 4000),
    false,
    'render watchdog cleared once finalizing begins'
  );
  const finTimer = Array.from(timers.values()).find((t) => t.ms === 15000);
  assert(Boolean(finTimer), 'post-stop finalization timer armed');
  finTimer!.cb();

  let timeoutMsg = '';
  try {
    await hungFinalizer.promise;
  } catch (e) {
    timeoutMsg = e instanceof Error ? e.message : '';
  }
  assert(timeoutMsg.includes('finalization timed out'), 'post-stop timer reports finalization timeout');
}

async function runAll() {
  testSuccessCleanup();
  testCancelMidRecordingCleanup();
  testErrorResilientCleanup();
  testRepeatedCleanupIdempotency();
  testPacerRegression();
  await testFinalizationChunkOrderAndKeepaliveRetention();
  await testFinalizationTimeoutStartsOnlyAfterStopAndRenderWatchdog();
  console.log('STAGE 3 + FINALIZATION REGRESSION TESTS PASSED (7/7 suites)');
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
