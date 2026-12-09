/**
 * Where the frame-accurate export engine writes the finished video file.
 *
 * Primary: the browser's private file storage (Origin Private File System, "OPFS"). The muxer
 * streams bytes to a temporary file on disk, so a long 1080p export never has to fit in RAM.
 *
 * Fallback: a memory buffer with a hard size cap, used only when OPFS cannot be used. It is
 * never unlimited and never silent: the caller gets a notice to show, exports that would not
 * fit are refused before they start, and a file that grows past the cap stops with a clear error.
 *
 * Safety rules:
 *  - Space is checked before export starts, keeping a reserve free so saved projects and media
 *    (localStorage / IndexedDB share the same browser quota) can still be saved.
 *  - Running out of space mid-export stops the export and deletes the partial file.
 *  - Cancelling (AbortSignal or abort()) deletes the partial file.
 *  - Only files inside this module's own folder, with its own name pattern, are ever deleted.
 *
 * Writes take a byte position, because MP4/WebM muxers go back and patch headers.
 * Nothing here depends on a specific muxer library.
 */

export const EXPORT_DIR_NAME = 'edit-easygame-exports';
const EXPORT_FILE_PATTERN = /^export-\d+-[a-z0-9]+\.(mp4|webm)$/;

/** Extra room on top of the bitrate estimate (variable bitrate can overshoot) plus headers. */
export const ESTIMATE_SAFETY_FACTOR = 1.25;
export const ESTIMATE_OVERHEAD_BYTES = 2 * 1024 * 1024;

/** Free space always left untouched for saved projects and media: max(100 MiB, 5% of quota). */
export const MIN_RESERVE_BYTES = 100 * 1024 * 1024;
export const RESERVE_QUOTA_FRACTION = 0.05;

/** Hard cap for the in-memory fallback. */
export const MEMORY_FALLBACK_MAX_BYTES = 200 * 1024 * 1024;

/** Leftover export files older than this, not in use by this page, are deleted. */
export const STALE_EXPORT_AGE_MS = 6 * 60 * 60 * 1000;

const MiB = 1024 * 1024;
const formatMiB = (bytes: number) => `${Math.ceil(bytes / MiB)} MB`;

// ---------------------------------------------------------------------------------------------
// Minimal shapes of the browser APIs used, so tests can supply fakes.

export interface WritableLike {
  write(params: { type: 'write'; position: number; data: Uint8Array<ArrayBuffer> }): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface FileHandleLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<File>;
  createWritable?(options?: { keepExistingData?: boolean }): Promise<WritableLike>;
}

export interface DirectoryLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
  values?(): AsyncIterable<FileHandleLike | DirectoryLike>;
}

export interface ExportStorageEnv {
  /** Root of the private file system; undefined when the browser has none. */
  getRootDirectory?: () => Promise<DirectoryLike>;
  /** navigator.storage.estimate; undefined when unavailable. */
  estimate?: () => Promise<{ quota?: number; usage?: number }>;
  now?: () => number;
  randomId?: () => string;
}

export function browserExportStorageEnv(): ExportStorageEnv {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  return {
    getRootDirectory:
      storage && typeof storage.getDirectory === 'function'
        ? async () => (await storage.getDirectory()) as unknown as DirectoryLike
        : undefined,
    estimate: storage && typeof storage.estimate === 'function' ? () => storage.estimate() : undefined,
  };
}

// ---------------------------------------------------------------------------------------------

export type ExportStorageErrorCode = 'quota-exceeded' | 'memory-limit' | 'write-failed';

export class ExportStorageError extends Error {
  constructor(
    readonly code: ExportStorageErrorCode,
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = 'ExportStorageError';
  }
}

function abortError() {
  return new DOMException('Export cancelled', 'AbortError');
}

function isQuotaError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

/** Expected file size for a bitrate and duration, with safety margin. */
export function estimateExportBytes(opts: { durationSec: number; videoBitrate: number; audioBitrate?: number }): number {
  const bitsPerSec = Math.max(0, opts.videoBitrate) + Math.max(0, opts.audioBitrate ?? 0);
  const raw = (bitsPerSec / 8) * Math.max(0, opts.durationSec);
  return Math.ceil(raw * ESTIMATE_SAFETY_FACTOR) + ESTIMATE_OVERHEAD_BYTES;
}

export function reserveBytesFor(quota: number): number {
  return Math.max(MIN_RESERVE_BYTES, Math.round(quota * RESERVE_QUOTA_FRACTION));
}

// ---------------------------------------------------------------------------------------------

export interface ExportOutputWriter {
  readonly mode: 'opfs' | 'memory';
  readonly fileName: string;
  /** Size of the file so far (end of the furthest byte written). */
  readonly size: number;
  /** Write bytes at `position` (default: the current end). Writes run strictly in call order. */
  write(data: Uint8Array, position?: number): Promise<void>;
  /** Close the file and return it. OPFS files stay on disk, not in RAM. */
  finish(): Promise<Blob>;
  /** Stop and delete everything written. Safe to call more than once. */
  abort(): Promise<void>;
  /** Delete the finished file once it is no longer needed (download done, modal closed). */
  release(): Promise<void>;
}

export interface OpenExportStorageOptions {
  container: 'mp4' | 'webm';
  estimatedBytes: number;
  signal?: AbortSignal;
  /** Default true. When false, no memory fallback is offered at all. */
  allowMemoryFallback?: boolean;
  memoryLimitBytes?: number;
  env?: ExportStorageEnv;
}

export type OpenExportStorageResult =
  | { ok: true; writer: ExportOutputWriter; notice: string | null }
  | { ok: false; reason: 'insufficient-space' | 'too-large-for-memory' | 'cancelled'; message: string };

/** File names currently in use by this page, so cleanup never removes them. */
const activeFileNames = new Set<string>();

/** Abstract ordered writer: serialises writes, handles abort/cancel bookkeeping. */
abstract class BaseWriter implements ExportOutputWriter {
  abstract readonly mode: 'opfs' | 'memory';
  size = 0;
  protected queue: Promise<void> = Promise.resolve();
  protected state: 'open' | 'finished' | 'aborted' | 'released' = 'open';
  private readonly onAbort = () => {
    void this.abort();
  };

  constructor(
    readonly fileName: string,
    protected readonly signal?: AbortSignal
  ) {
    signal?.addEventListener('abort', this.onAbort, { once: true });
  }

  protected abstract writeAt(data: Uint8Array<ArrayBuffer>, position: number): Promise<void>;
  protected abstract close(): Promise<Blob>;
  protected abstract discard(): Promise<void>;

  write(data: Uint8Array, position?: number): Promise<void> {
    const run = async () => {
      if (this.signal?.aborted) throw abortError();
      if (this.state !== 'open') throw this.state === 'aborted' ? abortError() : new Error('Export file already closed');
      const pos = position ?? this.size;
      if (!Number.isInteger(pos) || pos < 0) throw new RangeError(`Invalid write position ${pos}`);
      // Copy: the muxer may reuse its buffer after the call returns.
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      try {
        await this.writeAt(copy, pos);
      } catch (err) {
        // abort() may have run while this write was awaiting (cancel), so re-read the state.
        if (this.isAborted() || this.signal?.aborted) throw abortError();
        await this.abort();
        if (err instanceof ExportStorageError) throw err;
        if (isQuotaError(err)) {
          throw new ExportStorageError(
            'quota-exceeded',
            'The device ran out of storage space during export. The partial file was deleted. Free up space or export a shorter or lower-quality video.',
            err
          );
        }
        throw new ExportStorageError('write-failed', 'Writing the export file failed. The partial file was deleted.', err);
      }
      this.size = Math.max(this.size, pos + copy.byteLength);
    };
    const next = this.queue.then(run);
    this.queue = next.catch(() => {});
    return next;
  }

  async finish(): Promise<Blob> {
    await this.queue;
    if (this.signal?.aborted || this.state === 'aborted') throw abortError();
    if (this.state !== 'open') throw new Error('Export file already closed');
    this.state = 'finished';
    this.detachSignal();
    try {
      return await this.close();
    } catch (err) {
      this.state = 'open';
      await this.abort();
      throw new ExportStorageError(
        isQuotaError(err) ? 'quota-exceeded' : 'write-failed',
        'Saving the finished export file failed. The partial file was deleted.',
        err
      );
    }
  }

  async abort(): Promise<void> {
    if (this.state === 'aborted' || this.state === 'released') return;
    this.state = 'aborted';
    this.detachSignal();
    try {
      await this.discard();
    } finally {
      activeFileNames.delete(this.fileName);
    }
  }

  async release(): Promise<void> {
    if (this.state === 'open') {
      await this.abort();
      return;
    }
    if (this.state !== 'finished') return;
    this.state = 'released';
    try {
      await this.discard();
    } finally {
      activeFileNames.delete(this.fileName);
    }
  }

  private isAborted(): boolean {
    return this.state === 'aborted';
  }

  private detachSignal() {
    this.signal?.removeEventListener('abort', this.onAbort);
  }
}

class OpfsWriter extends BaseWriter {
  readonly mode = 'opfs' as const;
  private writableClosed = false;

  constructor(
    fileName: string,
    private readonly dir: DirectoryLike,
    private readonly handle: FileHandleLike,
    private readonly writable: WritableLike,
    signal?: AbortSignal
  ) {
    super(fileName, signal);
  }

  protected writeAt(data: Uint8Array<ArrayBuffer>, position: number) {
    return this.writable.write({ type: 'write', position, data });
  }

  protected async close() {
    await this.writable.close();
    this.writableClosed = true;
    return this.handle.getFile();
  }

  protected async discard() {
    if (!this.writableClosed) {
      this.writableClosed = true;
      try {
        await this.writable.abort?.();
      } catch {
        // Stream already errored or closed
      }
    }
    try {
      await this.dir.removeEntry(this.fileName);
    } catch {
      // Already gone
    }
  }
}

/** Page size for the memory fallback. Pages are never copied while the file grows. */
export const MEMORY_PAGE_BYTES = 4 * 1024 * 1024;

/**
 * Capped in-memory file. Bytes live in fixed pages, so growing never copies earlier data and
 * the pages together never exceed the limit. finish() hands the pages to a Blob (one copy, made
 * by the browser) and drops them, so peak memory is at most about twice the limit, briefly.
 */
class MemoryWriter extends BaseWriter {
  readonly mode = 'memory' as const;
  private pages: Uint8Array<ArrayBuffer>[] = [];

  constructor(
    fileName: string,
    private readonly limitBytes: number,
    private readonly mimeType: string,
    signal?: AbortSignal
  ) {
    super(fileName, signal);
  }

  /** Page `index`, created on first use; the last page is cut so the total stays within the limit. */
  private page(index: number): Uint8Array<ArrayBuffer> {
    let p = this.pages[index];
    if (!p) {
      p = new Uint8Array(Math.min(MEMORY_PAGE_BYTES, this.limitBytes - index * MEMORY_PAGE_BYTES));
      this.pages[index] = p;
    }
    return p;
  }

  protected async writeAt(data: Uint8Array<ArrayBuffer>, position: number) {
    const end = position + data.byteLength;
    if (end > this.limitBytes) {
      throw new ExportStorageError(
        'memory-limit',
        `The export grew past the ${formatMiB(this.limitBytes)} memory limit for browsers without file storage. The partial file was deleted. Export a shorter or lower-quality video.`
      );
    }
    let done = 0;
    while (done < data.byteLength) {
      const at = position + done;
      const index = Math.floor(at / MEMORY_PAGE_BYTES);
      const within = at - index * MEMORY_PAGE_BYTES;
      const page = this.page(index);
      const n = Math.min(page.byteLength - within, data.byteLength - done);
      page.set(data.subarray(done, done + n), within);
      done += n;
    }
  }

  protected async close() {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let index = 0; index * MEMORY_PAGE_BYTES < this.size; index++) {
      const len = Math.min(MEMORY_PAGE_BYTES, this.size - index * MEMORY_PAGE_BYTES);
      parts.push(this.page(index).subarray(0, len)); // a never-written gap becomes zeros
    }
    const blob = new Blob(parts, { type: this.mimeType });
    this.pages = [];
    return blob;
  }

  protected async discard() {
    this.pages = [];
  }
}

// ---------------------------------------------------------------------------------------------

/**
 * Delete leftover export files from earlier sessions (crash, closed tab). Only touches files in
 * the export folder whose names match the export pattern, are not in use by this page, and were
 * last changed more than `olderThanMs` ago. Returns the names deleted. Never throws.
 */
export async function cleanupStaleExportFiles(
  env: ExportStorageEnv = browserExportStorageEnv(),
  olderThanMs = STALE_EXPORT_AGE_MS
): Promise<string[]> {
  const removed: string[] = [];
  try {
    if (!env.getRootDirectory) return removed;
    const root = await env.getRootDirectory();
    let dir: DirectoryLike;
    try {
      dir = await root.getDirectoryHandle(EXPORT_DIR_NAME, { create: false });
    } catch {
      return removed; // no export folder yet
    }
    if (typeof dir.values !== 'function') return removed;
    const now = (env.now ?? Date.now)();
    const candidates: FileHandleLike[] = [];
    for await (const entry of dir.values()) {
      if (entry.kind === 'file' && EXPORT_FILE_PATTERN.test(entry.name) && !activeFileNames.has(entry.name)) {
        candidates.push(entry);
      }
    }
    for (const entry of candidates) {
      try {
        const file = await entry.getFile();
        if (now - file.lastModified < olderThanMs) continue;
        await dir.removeEntry(entry.name);
        removed.push(entry.name);
      } catch {
        // Locked by another tab or already removed
      }
    }
  } catch {
    // Storage unavailable: nothing to clean
  }
  return removed;
}

function newFileName(container: 'mp4' | 'webm', env: ExportStorageEnv) {
  const now = (env.now ?? Date.now)();
  const id = (env.randomId ?? (() => Math.random().toString(36).slice(2, 10)))()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 12) || 'x';
  return `export-${now}-${id}.${container}`;
}

async function tryOpenOpfs(
  fileName: string,
  env: ExportStorageEnv,
  signal?: AbortSignal
): Promise<OpfsWriter | null> {
  if (!env.getRootDirectory) return null;
  let dir: DirectoryLike;
  let handle: FileHandleLike;
  try {
    const root = await env.getRootDirectory();
    dir = await root.getDirectoryHandle(EXPORT_DIR_NAME, { create: true });
    handle = await dir.getFileHandle(fileName, { create: true });
  } catch {
    return null;
  }
  if (typeof handle.createWritable !== 'function') {
    // e.g. browsers that only allow synchronous access from a worker
    await dir.removeEntry(fileName).catch(() => {});
    return null;
  }
  try {
    const writable = await handle.createWritable({ keepExistingData: false });
    return new OpfsWriter(fileName, dir, handle, writable, signal);
  } catch {
    await dir.removeEntry(fileName).catch(() => {});
    return null;
  }
}

/**
 * Check space and open the place the export file will be written. Call right before export
 * starts; show `notice` to the user when it is not null.
 */
export async function openExportStorage(options: OpenExportStorageOptions): Promise<OpenExportStorageResult> {
  const env = options.env ?? browserExportStorageEnv();
  const { signal, container } = options;
  const estimated = Math.max(0, Math.ceil(options.estimatedBytes));
  const cancelled = (): OpenExportStorageResult => ({ ok: false, reason: 'cancelled', message: 'Export cancelled.' });
  if (signal?.aborted) return cancelled();

  await cleanupStaleExportFiles(env);
  if (signal?.aborted) return cancelled();

  // 1. Private file storage (streams to disk), if this browser allows it.
  const fileName = newFileName(container, env);
  const opfs = await tryOpenOpfs(fileName, env, signal);
  if (opfs) {
    if (signal?.aborted) {
      await opfs.abort();
      return cancelled();
    }
    // 2. Disk space check (the quota is shared with saved projects and media). It applies only
    //    to the disk path: the memory fallback below does not use storage space.
    let estimate: { quota?: number; usage?: number } | null = null;
    if (env.estimate) {
      try {
        estimate = await env.estimate();
      } catch {
        estimate = null;
      }
    }
    if (signal?.aborted) {
      await opfs.abort();
      return cancelled();
    }
    let quotaNotice: string | null = null;
    if (estimate && typeof estimate.quota === 'number' && typeof estimate.usage === 'number') {
      const free = Math.max(0, estimate.quota - estimate.usage);
      const reserve = reserveBytesFor(estimate.quota);
      if (estimated + reserve > free) {
        await opfs.abort(); // removes the empty file just created
        return {
          ok: false,
          reason: 'insufficient-space',
          message: `Not enough free storage for this export. It needs about ${formatMiB(estimated)}, plus ${formatMiB(reserve)} kept free for your saved projects, but only ${formatMiB(free)} is free. Free up space, or choose a lower resolution, frame rate or quality.`,
        };
      }
    } else {
      quotaNotice = 'Free storage space could not be checked on this browser. If the device runs out of space, export will stop and the partial file will be deleted.';
    }
    activeFileNames.add(fileName);
    return { ok: true, writer: opfs, notice: quotaNotice };
  }
  if (signal?.aborted) return cancelled();

  // 3. Capped memory fallback, never silent and never unlimited.
  const limit = Math.max(0, options.memoryLimitBytes ?? MEMORY_FALLBACK_MAX_BYTES);
  const unavailable = 'This browser does not allow saving the export to file storage.';
  if (options.allowMemoryFallback === false) {
    return {
      ok: false,
      reason: 'too-large-for-memory',
      message: `${unavailable} Use a browser with file storage support, such as an up-to-date Chrome.`,
    };
  }
  if (estimated > limit) {
    return {
      ok: false,
      reason: 'too-large-for-memory',
      message: `${unavailable} Exports here are limited to ${formatMiB(limit)} in memory, and this one needs about ${formatMiB(estimated)}. Choose a lower resolution, frame rate or quality, or a shorter video.`,
    };
  }
  activeFileNames.add(fileName);
  return {
    ok: true,
    writer: new MemoryWriter(fileName, limit, container === 'mp4' ? 'video/mp4' : 'video/webm', signal),
    notice: `${unavailable} The export will be held in memory, up to ${formatMiB(limit)}.`,
  };
}
