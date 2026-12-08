import type { TextOverlay, TextTrackId } from '../types/editor';

export interface ParsedSubtitleCue {
  startTime: number;
  endTime: number;
  text: string;
}

/**
 * Parses an SRT or WebVTT timestamp token into seconds.
 * Supports:
 * - "HH:MM:SS,mmm" or "HH:MM:SS.mmm"
 * - "MM:SS,mmm" or "MM:SS.mmm"
 */
export function parseSubtitleTimestamp(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const match = cleaned.match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)$/);
  if (!match) return null;

  const hours = match[1] !== undefined ? Number(match[1]) : 0;
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(mins) ||
    !Number.isFinite(secs) ||
    mins >= 60 ||
    secs >= 60
  ) {
    return null;
  }

  return Number((hours * 3600 + mins * 60 + secs).toFixed(3));
}

function cleanCueText(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]+\}/g, '')
    .replace(/\r/g, '')
    .trim();
}

/**
 * Parses `.srt` or `.vtt` subtitle text into sanitized timeline cues.
 */
export function parseSubtitles(content: string): ParsedSubtitleCue[] {
  if (!content || !content.trim()) return [];
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawBlocks = normalized.split(/\n{2,}/);
  const cues: ParsedSubtitleCue[] = [];

  for (const rawBlock of rawBlocks) {
    const lines = rawBlock
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    // Skip WebVTT header / NOTE / STYLE / REGION blocks
    const firstUpper = lines[0].trim().toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx];
    const [rawStart, rawEndWithSettings] = timingLine.split('-->');
    if (!rawStart || !rawEndWithSettings) continue;

    // WebVTT cues can have trailing alignment/position tokens after end time
    const rawEnd = rawEndWithSettings.trim().split(/\s+/)[0] ?? '';
    const startSec = parseSubtitleTimestamp(rawStart);
    const endSec = parseSubtitleTimestamp(rawEnd);
    if (startSec === null || endSec === null) continue;

    const safeStart = Math.max(0, startSec);
    const safeEnd = Math.max(safeStart + 0.25, endSec);

    const textLines = lines.slice(timingLineIdx + 1);
    const text = cleanCueText(textLines);
    if (!text) continue;

    cues.push({
      startTime: Number(safeStart.toFixed(2)),
      endTime: Number(safeEnd.toFixed(2)),
      text,
    });
  }

  return cues.sort((a, b) => a.startTime - b.startTime);
}

/**
 * Converts parsed subtitle cues into timeline `TextOverlay` items on T1 or T2.
 */
export function subtitleCuesToTextOverlays(
  cues: ParsedSubtitleCue[],
  options?: {
    track?: TextTrackId;
    timeOffsetSec?: number;
    idPrefix?: string;
  }
): TextOverlay[] {
  const track: TextTrackId = options?.track ?? 'T1';
  const offset = Math.max(0, options?.timeOffsetSec ?? 0);
  const prefix = options?.idPrefix ?? `sub_${Date.now()}`;

  return cues.map((cue, idx) => ({
    id: `${prefix}_${idx}`,
    text: cue.text,
    track,
    startTime: Number((cue.startTime + offset).toFixed(2)),
    duration: Number(Math.max(0.4, cue.endTime - cue.startTime).toFixed(2)),
    stylePreset: 'subtitle',
    color: '#ffffff',
    fontSize: 34,
    positionY: 'bottom',
    yPercent: 84,
    xPercent: 50,
    textAlign: 'center',
    animation: 'fade',
  }));
}
