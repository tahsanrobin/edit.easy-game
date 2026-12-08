import {
  createMediaRecorderWithFallbacks,
  extractRecorderErrorMessage,
  selectRecorderFormatForProfile,
  type RecorderLike,
} from './deviceCompatibility';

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

interface FakeStream {
  getVideoTracks: () => string[];
  getAudioTracks: () => string[];
}

function makeFakeStream(videoCount: number, audioCount: number): FakeStream {
  return {
    getVideoTracks: () => Array.from({ length: videoCount }, (_, i) => `v${i}`),
    getAudioTracks: () => Array.from({ length: audioCount }, (_, i) => `a${i}`),
  };
}

function testResolutionAndFpsAwareMimeSelection() {
  // 1080p @ 60 FPS on Android with WebM codecs only: prefers h264/vp8 ahead of heavy vp9
  const android1080p60 = selectRecorderFormatForProfile('1080p', 60, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isAndroid: true,
    isMobile: true,
    deviceMemoryGb: 4,
    isTypeSupported: (mime) => mime.startsWith('video/webm'),
  });
  assertEqual(android1080p60.supported, true, '1080p60 stays enabled on Android');
  assertEqual(android1080p60.mimeType, 'video/webm;codecs=h264,opus', 'prefers h264 opus on mobile 1080p60');
  assertEqual(android1080p60.reliabilityLevel, 'demanding', '1080p60 marked demanding even when isTypeSupported=true');
  assert(
    android1080p60.warning && android1080p60.warning.includes('1080p @ 60 FPS'),
    'warns honestly that isTypeSupported does not guarantee 1080p60'
  );

  // When all MP4 profiles report supported, 1080p60 chooses High L4.2 instead of Level 3.0 avc1.42E01E
  const desktopAllMp4_1080p60 = selectRecorderFormatForProfile('1080p', 60, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isAndroid: false,
    isMobile: false,
    isTypeSupported: () => true,
  });
  assertEqual(
    desktopAllMp4_1080p60.mimeType,
    'video/mp4;codecs=avc1.64002a,mp4a.40.2',
    '1080p60 picks High L4.2 MP4 first'
  );
  assertEqual(
    desktopAllMp4_1080p60.reliabilityLevel,
    'demanding',
    'desktop 1080p60 still does not assume guaranteed hardware support'
  );
  assert(
    Boolean(desktopAllMp4_1080p60.warning),
    'desktop 1080p60 shows capability advisory warning'
  );

  // Standard 720p @ 30 FPS has standard reliability
  const desktop720p30 = selectRecorderFormatForProfile('720p', 30, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isAndroid: false,
    isMobile: false,
    isTypeSupported: (m) => m === 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  });
  assertEqual(desktop720p30.supported, true, '720p30 supported');
  assertEqual(desktop720p30.reliabilityLevel, 'standard', '720p30 standard reliability');
  assertEqual(desktop720p30.warning, null, '720p30 no warning needed');
}

function testUnsupportedFormatsAndNoExplicitCodecs() {
  const noRecorder = selectRecorderFormatForProfile('1080p', 60, {
    hasMediaRecorder: false,
    hasCaptureStream: true,
    isTypeSupported: () => true,
  });
  assertEqual(noRecorder.supported, false, 'unsupported without MediaRecorder');
  assertEqual(noRecorder.reliabilityLevel, 'unsupported', 'reliabilityLevel unsupported');
  assert(Boolean(noRecorder.warning), 'helpful warning shown without MediaRecorder');

  const noCapture = selectRecorderFormatForProfile('720p', 30, {
    hasMediaRecorder: true,
    hasCaptureStream: false,
    isTypeSupported: () => true,
  });
  assertEqual(noCapture.supported, false, 'unsupported without captureStream');
  assertEqual(noCapture.reliabilityLevel, 'unsupported', 'reliabilityLevel unsupported');

  const noExplicitCodec = selectRecorderFormatForProfile('480p', 30, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isTypeSupported: () => {
      throw new Error('isTypeSupported threw');
    },
  });
  assertEqual(noExplicitCodec.supported, true, 'falls back to browser default if isTypeSupported throws');
  assertEqual(noExplicitCodec.mimeType, '', 'mimeType empty for browser default');
  assertEqual(noExplicitCodec.candidates.length, 0, 'candidates empty');
  assert(Boolean(noExplicitCodec.warning), 'warning notes browser default fallback');
}

function testFallbackBehaviorAndSyncErrors() {
  const profile = selectRecorderFormatForProfile('1080p', 60, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isAndroid: true,
    isMobile: true,
    isTypeSupported: (m) =>
      m === 'video/mp4;codecs=avc1.64002a,mp4a.40.2' || m === 'video/webm;codecs=vp8,opus',
  });

  // Case 1: Primary MP4 codec throws on start(), falls back to WebM VP8 + Opus
  const attempts1: string[] = [];
  const res1 = createMediaRecorderWithFallbacks<FakeStream, RecorderLike>({
    videoStream: makeFakeStream(1, 0),
    audioStream: makeFakeStream(0, 1),
    profile,
    resolution: '1080p',
    fps: 60,
    combineStreams: (vt, at) => ({
      getVideoTracks: () => vt as string[],
      getAudioTracks: () => at as string[],
    }),
    createRecorder: (_stream, options) => {
      const mime = options?.mimeType ?? 'default';
      attempts1.push(`${mime}:${options?.videoBitsPerSecond ?? 'auto'}`);
      if (mime.includes('mp4')) {
        throw new Error('NotSupportedError: Hardware encoder rejected avc1.64002a at 1080p60');
      }
      return {
        state: 'recording',
        mimeType: mime,
        start: () => {},
        stop: () => {},
        ondataavailable: null,
        onerror: null,
        onstop: null,
      };
    },
  });
  assertEqual(res1.usedMimeType, 'video/webm;codecs=vp8,opus', 'falls back to WebM VP8');
  assertEqual(res1.usedExt, 'webm', 'uses webm extension');
  assertEqual(res1.audioMuxed, true, 'audio still muxed');
  assert(Boolean(res1.note && res1.note.includes('WebM')), 'fallback note explains codec switch');
  assert(attempts1.length >= 3, 'tried bitrate and non-bitrate primary before secondary');

  // Case 2: Recorder emits immediate error / stays inactive on start(200) with audio muxing -> falls back to video-only
  const res2 = createMediaRecorderWithFallbacks<FakeStream, RecorderLike>({
    videoStream: makeFakeStream(1, 0),
    audioStream: makeFakeStream(0, 1),
    profile,
    resolution: '1080p',
    fps: 60,
    combineStreams: (vt, at) => ({
      getVideoTracks: () => vt as string[],
      getAudioTracks: () => at as string[],
    }),
    createRecorder: (stream, options) => {
      const hasAudio = stream.getAudioTracks().length > 0;
      const rec: RecorderLike = {
        state: 'inactive',
        mimeType: options?.mimeType ?? 'video/webm',
        start: () => {
          if (hasAudio) {
            rec.state = 'inactive';
            rec.onerror?.({ error: { name: 'EncodingError', message: 'Audio track mux rejected' } } as never);
          } else {
            rec.state = 'recording';
          }
        },
        stop: () => {
          rec.state = 'inactive';
        },
        ondataavailable: null,
        onerror: null,
        onstop: null,
      };
      return rec;
    },
  });
  assertEqual(res2.audioMuxed, false, 'falls back to video-only when audio muxing emits immediate error');
  assert(Boolean(res2.note && res2.note.includes('video stream only')), 'notes audio mux fallback');

  // Case 3: All recorder attempts fail -> throws clear user-friendly error message
  let threw = false;
  try {
    createMediaRecorderWithFallbacks<FakeStream, RecorderLike>({
      videoStream: makeFakeStream(1, 0),
      audioStream: makeFakeStream(0, 1),
      profile,
      resolution: '1080p',
      fps: 60,
      combineStreams: (vt, at) => ({
        getVideoTracks: () => vt as string[],
        getAudioTracks: () => at as string[],
      }),
      createRecorder: () => {
        throw new Error('OutOfMemory during MediaRecorder init');
      },
    });
  } catch (err) {
    threw = true;
    assert(err instanceof Error, 'throws Error instance');
    assert(
      err.message.includes('memory') && err.message.includes('720p @ 30 FPS'),
      'throws actionable OOM message suggesting 720p @ 30 FPS'
    );
  }
  assertEqual(threw, true, 'throws when all fallback attempts fail');
}

function testAsyncErrorFormatting() {
  const notSupp = extractRecorderErrorMessage(
    { error: { name: 'NotSupportedError', message: 'Codec profile 1080p60 rejected' } },
    '1080p',
    60
  );
  assert(
    notSupp.includes('1080p @ 60 FPS') && notSupp.includes('720p @ 30 FPS'),
    'NotSupportedError message includes profile and safer alternative'
  );

  const encErr = extractRecorderErrorMessage(
    { error: { name: 'EncodingError', message: 'Hardware encoder reset' } },
    '1080p',
    60
  );
  assert(
    encErr.includes('encoder failed') && encErr.includes('1080p @ 60 FPS'),
    'EncodingError formatted cleanly'
  );

  const generic1080p60 = extractRecorderErrorMessage({}, '1080p', 60);
  assert(
    generic1080p60.includes('1080p @ 60 FPS') && generic1080p60.includes('720p @ 30 FPS'),
    'empty error event on 1080p60 gives clear actionable guidance'
  );
}

function testCodecFallbackUsesFreshValidStreams() {
  const profile = selectRecorderFormatForProfile('1080p', 60, {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isAndroid: true,
    isMobile: true,
    isTypeSupported: (m) =>
      m === 'video/mp4;codecs=avc1.64002a,mp4a.40.2' || m === 'video/webm;codecs=vp8,opus',
  });

  const seenStreams: object[] = [];
  const res = createMediaRecorderWithFallbacks<FakeStream, RecorderLike>({
    videoStream: {
      getVideoTracks: () => [{ readyState: 'live' } as unknown as string],
      getAudioTracks: () => [],
    },
    audioStream: {
      getVideoTracks: () => [],
      getAudioTracks: () => [{ readyState: 'live' } as unknown as string],
    },
    profile,
    resolution: '1080p',
    fps: 60,
    combineStreams: (vt, at) => ({
      getVideoTracks: () => vt as string[],
      getAudioTracks: () => at as string[],
    }),
    createRecorder: (stream, options) => {
      seenStreams.push(stream);
      if (options?.mimeType?.includes('mp4')) {
        throw new Error('NotSupportedError: primary 1080p60 codec rejected');
      }
      return {
        state: 'recording',
        mimeType: options?.mimeType ?? 'video/webm',
        start: () => {},
        stop: () => {},
        ondataavailable: null,
        onerror: null,
        onstop: null,
      };
    },
  });

  assertEqual(res.usedMimeType, 'video/webm;codecs=vp8,opus', 'retry succeeds on secondary codec');
  assert(seenStreams.length >= 3, 'multiple attempts made across codec/bitrate retries');
  const uniqueStreams = new Set(seenStreams);
  assertEqual(uniqueStreams.size, seenStreams.length, 'every fallback retry receives a fresh stream instance');

  // If audio track is ended on arrival, falls back safely to video-only instead of muxing dead audio track
  const endedAudioFallback = createMediaRecorderWithFallbacks<FakeStream, RecorderLike>({
    videoStream: {
      getVideoTracks: () => [{ readyState: 'live' } as unknown as string],
      getAudioTracks: () => [],
    },
    audioStream: {
      getVideoTracks: () => [],
      getAudioTracks: () => [{ readyState: 'ended' } as unknown as string],
    },
    profile,
    resolution: '1080p',
    fps: 60,
    combineStreams: (vt, at) => ({
      getVideoTracks: () => vt as string[],
      getAudioTracks: () => at as string[],
    }),
    createRecorder: (stream, options) => {
      assertEqual(stream.getAudioTracks().length, 0, 'dead audio track must not be muxed');
      return {
        state: 'recording',
        mimeType: options?.mimeType ?? 'video/mp4',
        start: () => {},
        stop: () => {},
        ondataavailable: null,
        onerror: null,
        onstop: null,
      };
    },
  });
  assertEqual(endedAudioFallback.audioMuxed, false, 'ended audio track is excluded safely');
}

testResolutionAndFpsAwareMimeSelection();
testUnsupportedFormatsAndNoExplicitCodecs();
testFallbackBehaviorAndSyncErrors();
testAsyncErrorFormatting();
testCodecFallbackUsesFreshValidStreams();

console.log('STAGE 4 CODEC, ERROR & FALLBACK TESTS PASSED (5/5 suites)');
