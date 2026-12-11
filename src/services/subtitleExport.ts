/**
 * Subtitle export (Stage 4 part 3): turns the project's texts into an .srt (or .vtt) file that
 * YouTube, TikTok, CapCut-style editors and video players can read. The opposite of
 * subtitleParser.ts, and files written here import back unchanged.
 */
import type { TextOverlay, TextTrackId } from '../types/editor';
import type { ParsedSubtitleCue } from './subtitleParser';

export type SubtitleTrackChoice = TextTrackId | 'all';

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** HH:MM:SS,mmm (SRT) or HH:MM:SS.mmm (VTT), rounded to the millisecond. */
export function formatSubtitleTimestamp(seconds: number, separator: ',' | '.' = ','): string {
  const totalMs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}${separator}${pad(ms, 3)}`;
}

/**
 * Texts as subtitle cues, in time order. Empty texts are skipped; blank lines inside a text are
 * removed (a blank line ends a cue in SRT). With timelineEnd, cues are cut at the video's end.
 */
export function textOverlaysToCues(
  overlays: TextOverlay[],
  options: { track?: SubtitleTrackChoice; timelineEnd?: number } = {}
): ParsedSubtitleCue[] {
  const track = options.track ?? 'all';
  const end = options.timelineEnd;
  return overlays
    .filter((o) => track === 'all' || (o.track ?? 'T1') === track)
    .map((o) => {
      const text = o.text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join('\n');
      const startTime = Math.max(0, o.startTime);
      let endTime = startTime + Math.max(0, o.duration);
      if (end !== undefined && Number.isFinite(end)) endTime = Math.min(endTime, end);
      return { startTime, endTime, text, trackOrder: (o.track ?? 'T1') === 'T1' ? 0 : 1 };
    })
    .filter((c) => c.text.length > 0 && c.endTime - c.startTime >= 0.001)
    .sort((a, b) => a.startTime - b.startTime || a.trackOrder - b.trackOrder || a.endTime - b.endTime)
    .map(({ startTime, endTime, text }) => ({ startTime, endTime, text }));
}

/** SubRip (.srt): numbered cues, CRLF line endings for the widest player support. */
export function buildSrt(cues: ParsedSubtitleCue[]): string {
  return cues
    .map(
      (c, i) =>
        `${i + 1}\r\n${formatSubtitleTimestamp(c.startTime, ',')} --> ${formatSubtitleTimestamp(c.endTime, ',')}\r\n${c.text.replace(/\n/g, '\r\n')}\r\n`
    )
    .join('\r\n');
}

/** WebVTT (.vtt). */
export function buildVtt(cues: ParsedSubtitleCue[]): string {
  const body = cues
    .map((c) => `${formatSubtitleTimestamp(c.startTime, '.')} --> ${formatSubtitleTimestamp(c.endTime, '.')}\n${c.text}\n`)
    .join('\n');
  return `WEBVTT\n\n${body}`;
}

/** A file name from the project name, safe on phones and computers. */
export function subtitleFileName(projectName: string, ext: 'srt' | 'vtt'): string {
  const base = projectName
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return `${base || 'edit_easygame'}_captions.${ext}`;
}
