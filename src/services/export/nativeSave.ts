/**
 * Saving an exported video inside the Android app (Capacitor WebView).
 *
 * In the APK a normal <a download> link does nothing useful, so the finished file is:
 *   1. written into the app's cache folder in small pieces (so a large video is never turned
 *      into one huge base64 string in memory), then
 *   2. handed to Android's share sheet, where the user picks where it goes
 *      (Files / Google Photos / Drive / a messaging app).
 *
 * The plugin calls are injected so the logic can be tested without a phone.
 */

/** Bytes per write. A multiple of 3 so every piece is clean base64 with no padding. */
export const NATIVE_SAVE_CHUNK_BYTES = 3 * 512 * 1024; // 1.5 MiB

export interface NativeFileApi {
  writeFile(opts: { path: string; data: string; directory: 'CACHE'; recursive?: boolean }): Promise<{ uri: string }>;
  appendFile(opts: { path: string; data: string; directory: 'CACHE' }): Promise<void>;
  deleteFile(opts: { path: string; directory: 'CACHE' }): Promise<void>;
}

export interface NativeShareApi {
  share(opts: { title?: string; dialogTitle?: string; files: string[] }): Promise<unknown>;
}

export interface NativeSaveOutcome {
  kind: 'shared' | 'cancelled' | 'error';
  message: string;
}

/** Base64 of a byte array, built in slices so very large inputs don't overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/** Keep only characters that are safe in an Android file name. */
export function safeNativeFileName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'edit_easygame_export.mp4';
}

function isShareCancel(err: unknown): boolean {
  const msg = String((err as { message?: unknown } | null)?.message ?? err ?? '').toLowerCase();
  return msg.includes('cancel');
}

export async function saveFileNatively(
  file: Blob,
  filename: string,
  fsApi: NativeFileApi,
  shareApi: NativeShareApi,
  chunkBytes: number = NATIVE_SAVE_CHUNK_BYTES,
  onProgress?: (fraction: number) => void,
  /** What the file is, for the messages (`video`, `subtitle file`). */
  noun = 'video'
): Promise<NativeSaveOutcome> {
  const path = `exports/${safeNativeFileName(filename)}`;
  let uri: string;
  try {
    if (file.size === 0) {
      return { kind: 'error', message: 'The exported file is empty. Please export again.' };
    }
    let offset = 0;
    let first = true;
    uri = '';
    while (offset < file.size) {
      const end = Math.min(file.size, offset + chunkBytes);
      const piece = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      const data = bytesToBase64(piece);
      if (first) {
        uri = (await fsApi.writeFile({ path, data, directory: 'CACHE', recursive: true })).uri;
        first = false;
      } else {
        await fsApi.appendFile({ path, data, directory: 'CACHE' });
      }
      offset = end;
      onProgress?.(offset / file.size);
    }
  } catch (err) {
    // Don't leave a half-written file behind.
    await fsApi.deleteFile({ path, directory: 'CACHE' }).catch(() => {});
    const msg = String((err as { message?: unknown } | null)?.message ?? err);
    return {
      kind: 'error',
      message: /space|full|ENOSPC/i.test(msg)
        ? `Not enough free space on the phone to save this ${noun}. Free some space and tap Save again.`
        : `The ${noun} could not be saved on this phone. Please try again.`,
    };
  }

  try {
    await shareApi.share({ title: filename, dialogTitle: `Save or share your ${noun}`, files: [uri] });
    return { kind: 'shared', message: `Choose where to save the ${noun} (Files, Photos, Drive…).` };
  } catch (err) {
    if (isShareCancel(err)) {
      return { kind: 'cancelled', message: 'Save cancelled. Tap Save / Share to choose again.' };
    }
    return { kind: 'error', message: 'Android could not open the save/share screen. Please try again.' };
  }
}
