/**
 * Pitch-preserving time stretch (WSOLA: waveform-similarity overlap-add).
 *
 * Live playback changes clip speed with HTMLMediaElement.playbackRate, which keeps the pitch.
 * The offline export mixer must match that, so sped-up or slowed audio is stretched here
 * instead of being resampled (which would raise or lower the pitch).
 *
 * Length: the output always has exactly `outputLength` samples, the clip's length on the
 * timeline, so timing errors never build up along a clip or carry into the next one.
 *
 * Timing accuracy inside a speed-changed clip (measured 9 Dec 2026, 1 kHz beeps, onset detection;
 * 1× clips are copied sample-exact and have no error):
 *   1.5× : sharp sounds land about +9 to +10 ms late
 *   2×   : about +7 to +10 ms late
 *   0.5× : about -22 to -27 ms (early)
 * The cause is the 40 ms analysis frames, which spread a sudden sound over a frame. These errors
 * are below the ~45 ms of early audio that viewers usually notice, but they are larger than
 * TOLERANCE_SEC below: that value only limits the alignment search, not overall accuracy.
 * Kept as is (owner decision, Option A) because the pitch must match the live preview.
 */

const FRAME_SEC = 0.04; // analysis frame (40 ms)
// How far a frame may move to line up with the previous one. This bounds the alignment search
// only; see the accuracy table above for how far sounds actually move.
const TOLERANCE_SEC = 0.006;
const DECIMATE = 4; // similarity search runs on every 4th sample, which is fast enough for long clips

function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/**
 * Stretch planar audio by `speed` (2 = twice as fast, 0.5 = half speed) to exactly
 * `outputLength` samples per channel. All channels use the same alignment, so the stereo image
 * is kept. Input is read from `startSample` onwards.
 */
export function timeStretchPlanar(
  input: Float32Array[],
  speed: number,
  outputLength: number,
  sampleRate: number,
  startSample = 0
): Float32Array<ArrayBuffer>[] {
  const channels = input.length;
  const out = Array.from({ length: channels }, () => new Float32Array(outputLength));
  if (outputLength <= 0 || channels === 0) return out;

  const inLen = input[0].length;
  const read = (ch: number, i: number) => (i >= 0 && i < inLen ? input[ch][i] : 0);

  if (Math.abs(speed - 1) < 1e-6) {
    for (let ch = 0; ch < channels; ch++) {
      for (let i = 0; i < outputLength; i++) out[ch][i] = read(ch, startSample + i);
    }
    return out;
  }

  let frame = Math.round(FRAME_SEC * sampleRate);
  if (frame % 2) frame++;
  const hop = frame / 2; // synthesis hop: 50% overlap of periodic Hann windows sums to 1
  const window = hann(frame);
  const tolerance = Math.round(TOLERANCE_SEC * sampleRate);
  const corrLen = Math.floor(hop / DECIMATE);

  // Mono mix used only to find the best alignment.
  const mono = (i: number) => {
    let s = 0;
    for (let ch = 0; ch < channels; ch++) s += read(ch, i);
    return s / channels;
  };

  let prevIn = startSample;
  for (let k = 0; ; k++) {
    const outPos = k * hop;
    if (outPos >= outputLength) break;
    const ideal = Math.round(startSample + k * hop * speed);
    let inPos = ideal;

    if (k > 0) {
      // Find the shift whose start best continues the previous frame's natural continuation.
      const natural = prevIn + hop;
      let best = -Infinity;
      let bestDelta = 0;
      for (let delta = -tolerance; delta <= tolerance; delta += DECIMATE) {
        let corr = 0;
        let energy = 1e-9;
        for (let j = 0; j < corrLen; j++) {
          const a = mono(natural + j * DECIMATE);
          const b = mono(ideal + delta + j * DECIMATE);
          corr += a * b;
          energy += b * b;
        }
        const score = corr / Math.sqrt(energy);
        if (score > best) {
          best = score;
          bestDelta = delta;
        }
      }
      inPos = ideal + bestDelta;
    }

    for (let j = 0; j < frame; j++) {
      const o = outPos + j;
      if (o >= outputLength) break;
      // The first frame keeps full level at the very start instead of fading in from silence.
      const w = k === 0 && j < hop ? 1 : window[j];
      for (let ch = 0; ch < channels; ch++) out[ch][o] += read(ch, inPos + j) * w;
    }
    prevIn = inPos;
  }
  return out;
}
