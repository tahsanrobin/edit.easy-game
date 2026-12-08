import { isExportDestinationLive, StudioAudioEngine } from './audioEngine';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed (${message}): expected ${String(expected)}, got ${String(actual)}`
    );
  }
}

function testIsExportDestinationLive() {
  assertEqual(isExportDestinationLive(null), false, 'null destination is not live');
  assertEqual(
    isExportDestinationLive({ stream: { getAudioTracks: () => [] } }),
    false,
    'empty audio track list is not live'
  );
  assertEqual(
    isExportDestinationLive({ stream: { getAudioTracks: () => [{ readyState: 'ended' }] } }),
    false,
    'ended audio track is not live'
  );
  assertEqual(
    isExportDestinationLive({ stream: { getAudioTracks: () => [{ readyState: 'live' }] } }),
    true,
    'live audio track returns true'
  );
}

function testConsecutiveExportsRecreateStoppedAudioTracks() {
  let destinationCreateCount = 0;
  const disconnectedTargets: unknown[] = [];
  const connectedTargets: unknown[] = [];

  const mockMasterGain = {
    gain: { value: 1, setTargetAtTime: () => {} },
    connect: () => {},
  };
  const mockLimiter = {
    threshold: { value: -3 },
    knee: { value: 12 },
    ratio: { value: 6 },
    attack: { value: 0.003 },
    release: { value: 0.15 },
    connect: (target: unknown) => {
      connectedTargets.push(target);
    },
    disconnect: (target: unknown) => {
      disconnectedTargets.push(target);
    },
  };

  class MockAudioContext {
    state = 'running';
    currentTime = 0;
    resume = async () => {};
    createGain() {
      return mockMasterGain;
    }
    createDynamicsCompressor() {
      return mockLimiter;
    }
    createMediaStreamDestination() {
      destinationCreateCount += 1;
      const track = {
        readyState: 'live' as 'live' | 'ended',
        stop() {
          track.readyState = 'ended';
        },
      };
      return {
        id: destinationCreateCount,
        stream: {
          getAudioTracks: () => [track],
          getTracks: () => [track],
        },
      };
    }
  }

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { AudioContext: MockAudioContext };

  try {
    const engine = new StudioAudioEngine();

    // Export 1: creates first destination with a live audio track
    const stream1 = engine.createExportStream() as unknown as {
      getAudioTracks: () => Array<{ readyState: string; stop: () => void }>;
    };
    assert(Boolean(stream1), 'first export stream created');
    assertEqual(destinationCreateCount, 1, 'destination created once for export 1');
    assertEqual(stream1.getAudioTracks()[0].readyState, 'live', 'export 1 track is live');

    // Calling again while still live reuses active destination
    const stream1Same = engine.createExportStream();
    assertEqual(stream1Same, stream1 as unknown as MediaStream, 'reuses live destination within session');
    assertEqual(destinationCreateCount, 1, 'no extra destination created while track is live');

    // Simulate Export 1 cleanup stopping all tracks on stream1
    stream1.getAudioTracks().forEach((t) => t.stop());
    assertEqual(stream1.getAudioTracks()[0].readyState, 'ended', 'cleanup ended export 1 track');

    // Export 2 / Try Again / 1080p60 consecutive export: MUST recreate fresh live track!
    const stream2 = engine.createExportStream() as unknown as {
      getAudioTracks: () => Array<{ readyState: string; stop: () => void }>;
    };
    assert(Boolean(stream2), 'second export stream created');
    assert(stream2 !== stream1, 'returns a fresh MediaStream after prior track ended');
    assertEqual(destinationCreateCount, 2, 'recreated MediaStreamAudioDestinationNode');
    assertEqual(stream2.getAudioTracks()[0].readyState, 'live', 'export 2 / retry track is live');
    assertEqual(disconnectedTargets.length, 1, 'disconnected ended destination node');
    assertEqual(connectedTargets.length, 3, 'connected ctx.destination + dest 1 + fresh dest 2');

    // Export 3 after disposeAll() also creates fresh live track
    engine.disposeAll();
    const stream3 = engine.createExportStream() as unknown as {
      getAudioTracks: () => Array<{ readyState: string }>;
    };
    assertEqual(destinationCreateCount, 3, 'creates fresh destination after disposeAll');
    assertEqual(stream3.getAudioTracks()[0].readyState, 'live', 'export 3 track is live');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
}

testIsExportDestinationLive();
testConsecutiveExportsRecreateStoppedAudioTracks();

console.log('AUDIO EXPORT TRACK RETENTION TESTS PASSED (2/2 suites)');
