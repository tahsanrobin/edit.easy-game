/**
 * Delivers a finished export file to the user.
 *
 * - Normal browser (local dev server, deployed site): the existing <a href download> link does
 *   the download; nothing here changes that.
 * - Claude artifact panel: the page runs in a sandboxed frame where <a download> is blocked
 *   ("File downloads aren't available for this artifact"). There the file is handed to the
 *   platform's `downloads` capability, which asks the viewer to confirm and then saves it.
 *
 * The file itself (MP4/WebM, already verified) is passed unchanged.
 */

export type DeliveryEnvironment = 'claude-artifact' | 'browser';

/** The part of the Claude artifact runtime used here (`window.claude`). */
export interface ClaudeRuntimeLike {
  use(name: string): Promise<unknown>;
}

/** The `downloads` capability (see the artifact runtime's type definitions). */
export interface ArtifactDownloadsApi {
  save(request: { filename: string; data: Blob }): Promise<{ status: 'saved' | 'delivered' }>;
}

export function getClaudeRuntime(win: unknown = globalThis): ClaudeRuntimeLike | null {
  const claude = (win as { claude?: { use?: unknown } } | null)?.claude;
  return claude && typeof claude.use === 'function' ? (claude as ClaudeRuntimeLike) : null;
}

export function detectDeliveryEnvironment(win: unknown = globalThis): DeliveryEnvironment {
  return getClaudeRuntime(win) ? 'claude-artifact' : 'browser';
}

/** How long to wait for the platform to hand over the capability before treating it as absent. */
export const ARTIFACT_DOWNLOADS_TIMEOUT_MS = 15_000;

/**
 * Resolves the panel's downloads API, or null when this view cannot save files (capability
 * not granted, not served, or no answer in time).
 */
export async function resolveArtifactDownloads(
  runtime: ClaudeRuntimeLike,
  timeoutMs: number = ARTIFACT_DOWNLOADS_TIMEOUT_MS
): Promise<ArtifactDownloadsApi | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const api = await Promise.race([
      runtime.use('downloads'),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    const save = (api as { save?: unknown } | null)?.save;
    return typeof save === 'function' ? (api as ArtifactDownloadsApi) : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE =
  'File downloads are not available in this Claude preview. To download the video, open the app on your computer (npm run dev, then http://localhost:3000) or on your deployed site.';

export interface SaveOutcome {
  kind: 'saved' | 'declined' | 'retry' | 'unavailable' | 'error';
  message: string;
}

/** Hands the file to the panel's save prompt and turns every result into a clear message. */
export async function saveWithArtifactDownloads(
  api: ArtifactDownloadsApi,
  file: Blob,
  filename: string
): Promise<SaveOutcome> {
  try {
    await api.save({ filename, data: file });
    return { kind: 'saved', message: `Saved ${filename}.` };
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    switch (code) {
      case 'declined':
        return { kind: 'declined', message: 'Download cancelled. Tap Download to try again.' };
      case 'rate_limited':
        return { kind: 'retry', message: 'A save prompt is already open. Finish it, or try again in a moment.' };
      case 'too_large':
        return {
          kind: 'error',
          message: 'This video is too large to save from here. Export at a lower resolution, or open the app on your computer to download it.',
        };
      case 'host_unavailable':
        return {
          kind: 'unavailable',
          message: 'This Claude app cannot save files. Open this page in a web browser or on a computer to download the video.',
        };
      case 'rejected_extension':
      case 'extension_not_enabled':
        return { kind: 'unavailable', message: 'This file type cannot be saved in this Claude preview.' };
      case 'bad_request':
      case 'transform_error':
        return { kind: 'error', message: 'The video could not be handed over for saving. Please export again.' };
      default:
        return { kind: 'unavailable', message: ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE };
    }
  }
}
