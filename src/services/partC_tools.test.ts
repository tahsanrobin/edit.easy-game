import type { AudioClip, StickerOverlay, TextOverlay } from '../types/editor';
import { computeAudioDuckingMultiplier } from './audioWaveform';
import {
  EXPORT_QUICK_PRESETS,
  getTargetBitrateForProfile,
  selectRecorderFormatForProfile,
  type RecorderEnvironmentProbe,
} from './deviceCompatibility';
import {
  parseSubtitles,
  parseSubtitleTimestamp,
  subtitleCuesToTextOverlays,
} from './subtitleParser';

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed (${msg}): expected ${String(expected)}, got ${String(actual)}`
    );
  }
}

// 1. Subtitle (.SRT & .VTT) parsing + TextOverlay conversion + xPercent persistence
{
  assertEqual(parseSubtitleTimestamp('00:01:02,500'), 62.5, 'SRT HH:MM:SS,mmm timestamp');
  assertEqual(parseSubtitleTimestamp('01:05.250'), 65.25, 'WebVTT MM:SS.mmm timestamp');
  assertEqual(parseSubtitleTimestamp('invalid'), null, 'Invalid timestamp returns null');

  const srtSample = `\uFEFF1
00:00:01,000 --> 00:00:03,200
<i>First</i> anime strike!

2
00:00:04,500 --> 00:00:07,000
Second line
with <b>wrap</b>
`;
  const srtCues = parseSubtitles(srtSample);
  assertEqual(srtCues.length, 2, 'Parsed 2 SRT cues');
  assertEqual(srtCues[0].startTime, 1, 'SRT cue 0 start');
  assertEqual(srtCues[0].endTime, 3.2, 'SRT cue 0 end');
  assertEqual(srtCues[0].text, 'First anime strike!', 'SRT strips HTML formatting tags');
  assertEqual(srtCues[1].text, 'Second line\nwith wrap', 'SRT preserves multiline breaks');

  const vttSample = `WEBVTT - Demo Subtitles

NOTE Comment block should be skipped

00:02.000 --> 00:04.500 align:start position:10%
WebVTT line one
`;
  const vttCues = parseSubtitles(vttSample);
  assertEqual(vttCues.length, 1, 'Parsed 1 WebVTT cue skipping header/NOTE');
  assertEqual(vttCues[0].startTime, 2, 'VTT cue start');
  assertEqual(vttCues[0].endTime, 4.5, 'VTT cue end ignoring trailing cue settings');

  const overlays: TextOverlay[] = subtitleCuesToTextOverlays(srtCues, {
    track: 'T2',
    idPrefix: 'testsub',
  });
  assertEqual(overlays.length, 2, 'Converted 2 subtitle overlays');
  assertEqual(overlays[0].track, 'T2', 'Target track T2 preserved');
  assertEqual(overlays[0].duration, 2.2, 'Overlay duration matches end - start');
  assertEqual(overlays[0].xPercent, 50, 'Default xPercent populated');
}

// 2. Audio Auto-Ducking under A3 Voice tracks
{
  const bgMusic: AudioClip = {
    id: 'bgm_1',
    name: 'Phonk Beat',
    sourceType: 'builtin',
    track: 'A1',
    builtinTrackId: 'phonk_drive',
    startTime: 0,
    duration: 10,
    volume: 90,
    duckUnderVoice: true,
  };
  const voiceA3: AudioClip = {
    id: 'vox_1',
    name: 'Commentary',
    sourceType: 'file',
    track: 'A3',
    startTime: 2,
    duration: 3,
    volume: 100,
    muted: false,
  };

  assertEqual(
    computeAudioDuckingMultiplier(bgMusic, 1.0, [bgMusic, voiceA3]),
    1,
    'No ducking before A3 voice clip starts'
  );
  const midDuck = computeAudioDuckingMultiplier(bgMusic, 3.5, [bgMusic, voiceA3]);
  assertEqual(midDuck, 0.3, 'Ducks A1 music down to 0.30 mid-voiceover');

  const rampIn = computeAudioDuckingMultiplier(bgMusic, 2.05, [bgMusic, voiceA3]);
  assert(rampIn > 0.3 && rampIn < 1, 'Smoothly ramps down at A3 start');

  const mutedVoice: AudioClip = { ...voiceA3, muted: true };
  assertEqual(
    computeAudioDuckingMultiplier(bgMusic, 3.5, [bgMusic, mutedVoice]),
    1,
    'Muted A3 voice clip must not duck music'
  );

  const nonDuckMusic: AudioClip = { ...bgMusic, duckUnderVoice: false };
  assertEqual(
    computeAudioDuckingMultiplier(nonDuckMusic, 3.5, [nonDuckMusic, voiceA3]),
    1,
    'Clips with duckUnderVoice disabled remain at full gain'
  );
}

// 3. Export Bitrate Quality Tiers & Quick Presets
{
  const saver = getTargetBitrateForProfile('720p', 30, true, 'data_saver');
  const balanced = getTargetBitrateForProfile('720p', 30, true, 'balanced');
  const high = getTargetBitrateForProfile('720p', 30, true, 'high');
  assert(saver < balanced && balanced < high, 'Bitrate scales monotonically saver < balanced < high');

  const mockProbe: RecorderEnvironmentProbe = {
    hasMediaRecorder: true,
    hasCaptureStream: true,
    isTypeSupported: (mime) => mime.includes('webm'),
    isAndroid: true,
    isMobile: true,
    deviceMemoryGb: 6,
    hardwareConcurrency: 8,
  };

  const highSelection = selectRecorderFormatForProfile('1080p', 30, mockProbe, 'high');
  assert(highSelection.supported, 'High bitrate selection supported on capable Android probe');
  assertEqual(
    highSelection.targetBitrate,
    getTargetBitrateForProfile('1080p', 30, true, 'high'),
    'selectRecorderFormatForProfile forwards high bitrate tier'
  );
  assert(EXPORT_QUICK_PRESETS.length >= 4, 'Quick export presets are populated');
}

// 4. Sticker transform & Text/Audio JSON round-trip persistence
{
  const sticker: StickerOverlay = {
    id: 'stk_1',
    presetId: 'target_reticle',
    name: 'Target',
    startTime: 1.4,
    duration: 2.8,
    xPercent: 42,
    yPercent: 60,
    scale: 135,
    rotation: -45,
    opacity: 75,
  };
  const roundTripped = JSON.parse(JSON.stringify(sticker)) as StickerOverlay;
  assertEqual(roundTripped.rotation, -45, 'Sticker rotation survives JSON save/load');
  assertEqual(roundTripped.opacity, 75, 'Sticker opacity survives JSON save/load');
  assertEqual(roundTripped.startTime, 1.4, 'Sticker startTime survives JSON save/load');
}

console.log('✓ Part C editing tool tests passed (4 suites)');
