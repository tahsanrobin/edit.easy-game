import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPORT_DIR_NAME,
  ExportStorageError,
  MIN_RESERVE_BYTES,
  cleanupStaleExportFiles,
  estimateExportBytes,
  openExportStorage,
  reserveBytesFor,
  type DirectoryLike,
  type ExportStorageEnv,
  type FileHandleLike,
  type WritableLike,
} from './exportStorage.ts';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

// ---- Fake private file system. Like Chrome, writes go to a swap copy until close(). ----

interface FakeFile {
  data: Uint8Array;
  lastModified: number;
}

interface FakeFsOptions {
  /** Throw QuotaExceededError once this many bytes would be stored in total. */
  quotaBytes?: number;
  noCreateWritable?: boolean;
  now?: number;
}

function createFakeFs(opts: FakeFsOptions = {}) {
  const dirs = new Map<string, Map<string, FakeFile>>();
  const now = opts.now ?? 1_000_000;

  function fileHandle(dirName: string, name: string): FileHandleLike {
    const files = dirs.get(dirName)!;
    const handle: FileHandleLike = {
      kind: 'file',
      name,
      async getFile() {
        const f = files.get(name);
        if (!f) throw new DOMException('gone', 'NotFoundError');
        return new File([f.data.slice()], name, { lastModified: f.lastModified });
      },
    };
    if (!opts.noCreateWritable) {
      handle.createWritable = async () => {
        let swap = new Uint8Array(0);
        let done = false;
        const writable: WritableLike = {
          async write({ position, data }) {
            if (done) throw new TypeError('closed');
            const end = position + data.byteLength;
            if (opts.quotaBytes !== undefined && end > opts.quotaBytes) {
              throw new DOMException('quota', 'QuotaExceededError');
            }
            if (end > swap.byteLength) {
              const grown = new Uint8Array(end);
              grown.set(swap);
              swap = grown;
            }
            swap.set(data, position);
          },
          async close() {
            done = true;
            if (!files.has(name)) throw new DOMException('gone', 'NotFoundError');
            files.set(name, { data: swap, lastModified: now });
          },
          async abort() {
            done = true;
            swap = new Uint8Array(0);
          },
        };
        return writable;
      };
    }
    return handle;
  }

  function dirHandle(dirName: string): DirectoryLike {
    if (!dirs.has(dirName)) dirs.set(dirName, new Map());
    const files = dirs.get(dirName)!;
    const self: DirectoryLike = {
      kind: 'directory',
      name: dirName,
      async getDirectoryHandle(name, o) {
        if (!dirs.has(name) && !o?.create) throw new DOMException('missing', 'NotFoundError');
        return dirHandle(name);
      },
      async getFileHandle(name, o) {
        if (!files.has(name)) {
          if (!o?.create) throw new DOMException('missing', 'NotFoundError');
          files.set(name, { data: new Uint8Array(0), lastModified: now });
        }
        return fileHandle(dirName, name);
      },
      async removeEntry(name) {
        if (!files.delete(name)) throw new DOMException('missing', 'NotFoundError');
      },
      async *values() {
        for (const name of [...files.keys()]) yield fileHandle(dirName, name);
      },
    };
    return self;
  }

  return {
    root: dirHandle(''),
    exportFiles: () => [...(dirs.get(EXPORT_DIR_NAME)?.keys() ?? [])],
    put(dirName: string, name: string, lastModified: number) {
      if (!dirs.has(dirName)) dirs.set(dirName, new Map());
      dirs.get(dirName)!.set(name, { data: new Uint8Array([1]), lastModified });
    },
    dirFiles: (dirName: string) => [...(dirs.get(dirName)?.keys() ?? [])],
  };
}

let idCounter = 0;
function envFor(fs: ReturnType<typeof createFakeFs> | null, est?: { quota?: number; usage?: number } | 'fail', now = 1_000_000): ExportStorageEnv {
  return {
    getRootDirectory: fs ? async () => fs.root : undefined,
    estimate:
      est === undefined
        ? undefined
        : async () => {
            if (est === 'fail') throw new Error('no estimate');
            return est;
          },
    now: () => now,
    randomId: () => `id${++idCounter}`,
  };
}

const bytes = (...v: number[]) => new Uint8Array(v);
const plenty = { quota: 10 * GiB, usage: 0 };

// ---------------------------------------------------------------------------------------------

test('size estimate covers bitrate × duration with safety margin', () => {
  // 12 Mbit/s video + 192 kbit/s audio for 60 s = 91.44 MB raw
  const est = estimateExportBytes({ durationSec: 60, videoBitrate: 12_000_000, audioBitrate: 192_000 });
  const raw = ((12_000_000 + 192_000) / 8) * 60;
  assert.ok(est >= raw * 1.25, 'includes 25% margin');
  assert.ok(est <= raw * 1.25 + 3 * MiB, 'margin is bounded');
  assert.equal(estimateExportBytes({ durationSec: 0, videoBitrate: 5_000_000 }), 2 * MiB);
});

test('reserve keeps at least 100 MiB or 5% of quota free for saved projects', () => {
  assert.equal(reserveBytesFor(1 * GiB), MIN_RESERVE_BYTES);
  assert.equal(reserveBytesFor(10 * GiB), Math.round(10 * GiB * 0.05));
});

test('OPFS: positional writes (header patching) produce the exact file on disk', async () => {
  const fs = createFakeFs();
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: 10 * MiB, env: envFor(fs, plenty) });
  assert.ok(res.ok);
  assert.equal(res.writer.mode, 'opfs');
  assert.equal(res.notice, null);
  assert.match(res.writer.fileName, /^export-\d+-[a-z0-9]+\.mp4$/);

  await res.writer.write(bytes(0, 0, 0, 0)); // placeholder header
  await res.writer.write(bytes(5, 6, 7)); // appended at end
  const patch = new Uint8Array([9, 9]);
  await res.writer.write(patch, 1); // muxer goes back to patch the header
  patch.fill(0); // muxer reusing its buffer must not change what was written
  assert.equal(res.writer.size, 7);

  const blob = await res.writer.finish();
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0, 9, 9, 0, 5, 6, 7]);
  assert.deepEqual(fs.exportFiles(), [res.writer.fileName]);

  await res.writer.release();
  assert.deepEqual(fs.exportFiles(), [], 'release deletes the finished file');
});

test('writes stay in call order even when not awaited one by one', async () => {
  const fs = createFakeFs();
  const res = await openExportStorage({ container: 'webm', estimatedBytes: MiB, env: envFor(fs, plenty) });
  assert.ok(res.ok);
  await Promise.all([res.writer.write(bytes(1, 1, 1)), res.writer.write(bytes(2), 1), res.writer.write(bytes(3))]);
  const blob = await res.writer.finish();
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [1, 2, 1, 3]);
});

test('refuses to start when the export plus the reserve does not fit, and creates no file', async () => {
  const fs = createFakeFs();
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 500 * MiB,
    env: envFor(fs, { quota: 1 * GiB, usage: 450 * MiB }), // 574 MiB free, needs 500 + 100 reserve
  });
  assert.equal(res.ok, false);
  assert.ok(!res.ok && res.reason === 'insufficient-space');
  assert.ok(!res.ok && /500 MB/.test(res.message) && /100 MB/.test(res.message));
  assert.deepEqual(fs.exportFiles(), []);
});

test('starts when the export fits with the reserve left free', async () => {
  const fs = createFakeFs();
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 400 * MiB,
    env: envFor(fs, { quota: 1 * GiB, usage: 450 * MiB }),
  });
  assert.ok(res.ok);
  await res.writer.abort();
});

test('unknown quota still uses file storage, with a notice to show', async () => {
  for (const est of [undefined, 'fail' as const, { quota: 5 * GiB }]) {
    const fs = createFakeFs();
    const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env: envFor(fs, est) });
    assert.ok(res.ok);
    assert.equal(res.writer.mode, 'opfs');
    assert.match(res.notice ?? '', /could not be checked/);
    await res.writer.abort();
  }
});

test('running out of space mid-export stops with a clear error and deletes the partial file', async () => {
  const fs = createFakeFs({ quotaBytes: 6 });
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env: envFor(fs) });
  assert.ok(res.ok);
  await res.writer.write(bytes(1, 2, 3, 4));
  await assert.rejects(res.writer.write(bytes(5, 6, 7, 8)), (err: unknown) => {
    assert.ok(err instanceof ExportStorageError);
    assert.equal(err.code, 'quota-exceeded');
    return true;
  });
  assert.deepEqual(fs.exportFiles(), [], 'partial file removed');
  await assert.rejects(res.writer.write(bytes(1)), { name: 'AbortError' });
  await assert.rejects(res.writer.finish(), { name: 'AbortError' });
});

test('cancelling with the AbortSignal deletes the partial file and blocks further writes', async () => {
  const fs = createFakeFs();
  const controller = new AbortController();
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env: envFor(fs, plenty), signal: controller.signal });
  assert.ok(res.ok);
  await res.writer.write(bytes(1, 2, 3));
  assert.equal(fs.exportFiles().length, 1);
  controller.abort();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fs.exportFiles(), []);
  await assert.rejects(res.writer.write(bytes(4)), { name: 'AbortError' });
  await assert.rejects(res.writer.finish(), { name: 'AbortError' });
  await res.writer.abort(); // second abort is harmless
});

test('an already-cancelled signal opens nothing', async () => {
  const fs = createFakeFs();
  const controller = new AbortController();
  controller.abort();
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env: envFor(fs, plenty), signal: controller.signal });
  assert.ok(!res.ok && res.reason === 'cancelled');
  assert.deepEqual(fs.exportFiles(), []);
});

test('no file storage: capped memory fallback with a notice, never silent', async () => {
  const res = await openExportStorage({
    container: 'webm',
    estimatedBytes: 5 * MiB,
    memoryLimitBytes: 8 * MiB,
    env: envFor(null, plenty),
  });
  assert.ok(res.ok);
  assert.equal(res.writer.mode, 'memory');
  assert.match(res.notice ?? '', /held in memory, up to 8 MB/);
  await res.writer.write(bytes(1, 2, 3));
  await res.writer.write(bytes(7), 0);
  const blob = await res.writer.finish();
  assert.equal(blob.type, 'video/webm');
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [7, 2, 3]);
});

test('memory fallback refuses exports estimated above the cap before starting', async () => {
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 300 * MiB,
    env: envFor(null, plenty),
  });
  assert.ok(!res.ok && res.reason === 'too-large-for-memory');
  assert.ok(!res.ok && /200 MB/.test(res.message));
});

test('memory fallback stops with an error if the file grows past the cap', async () => {
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 4,
    memoryLimitBytes: 8,
    env: envFor(null, plenty),
  });
  assert.ok(res.ok);
  await res.writer.write(bytes(1, 2, 3, 4, 5, 6));
  await assert.rejects(res.writer.write(bytes(7, 8, 9)), (err: unknown) => {
    assert.ok(err instanceof ExportStorageError);
    assert.equal(err.code, 'memory-limit');
    return true;
  });
  await assert.rejects(res.writer.finish(), { name: 'AbortError' });
});

test('memory fallback: writes across 4 MiB page edges and header patches come out exact', async () => {
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 9 * MiB,
    memoryLimitBytes: 10 * MiB,
    env: envFor(null, plenty),
  });
  assert.ok(res.ok && res.writer.mode === 'memory');
  const first = new Uint8Array(5 * MiB);
  for (let i = 0; i < first.length; i++) first[i] = i % 251;
  await res.writer.write(first); // spans page 0 and page 1
  await res.writer.write(bytes(1, 2, 3, 4, 5, 6), 4 * MiB - 3); // patch straddling the page edge
  await res.writer.write(bytes(8, 8), 9 * MiB); // leaves a never-written gap
  assert.equal(res.writer.size, 9 * MiB + 2);
  const out = new Uint8Array(await (await res.writer.finish()).arrayBuffer());
  assert.equal(out.length, 9 * MiB + 2);
  assert.equal(out[100], 100 % 251);
  assert.deepEqual([...out.subarray(4 * MiB - 3, 4 * MiB + 3)], [1, 2, 3, 4, 5, 6]);
  assert.equal(out[5 * MiB - 1], (5 * MiB - 1) % 251);
  assert.ok(out.subarray(5 * MiB, 9 * MiB).every((b) => b === 0), 'gap is zeros');
  assert.deepEqual([...out.subarray(9 * MiB)], [8, 8]);
});

test('memory fallback: exactly the limit is allowed, one byte more is not', async () => {
  const limit = 4 * MiB + 3;
  const res = await openExportStorage({ container: 'webm', estimatedBytes: 1, memoryLimitBytes: limit, env: envFor(null) });
  assert.ok(res.ok);
  await res.writer.write(new Uint8Array(limit));
  await assert.rejects(res.writer.write(bytes(1)), (err: unknown) => err instanceof ExportStorageError && err.code === 'memory-limit');
});

test('memory fallback is not blocked by a full disk (it uses no storage space)', async () => {
  const res = await openExportStorage({
    container: 'mp4',
    estimatedBytes: 50 * MiB,
    env: envFor(null, { quota: 1 * GiB, usage: 1 * GiB }),
  });
  assert.ok(res.ok);
  assert.equal(res.writer.mode, 'memory');
  await res.writer.abort();
});

test('memory fallback can be turned off entirely', async () => {
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: 1, allowMemoryFallback: false, env: envFor(null, plenty) });
  assert.ok(!res.ok && res.reason === 'too-large-for-memory');
});

test('file storage without streaming writes falls back to memory and leaves no empty file', async () => {
  const fs = createFakeFs({ noCreateWritable: true });
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env: envFor(fs, plenty) });
  assert.ok(res.ok);
  assert.equal(res.writer.mode, 'memory');
  assert.ok(res.notice);
  assert.deepEqual(fs.exportFiles(), []);
});

test('cleanup removes only old leftover export files, never other data or files in use', async () => {
  const now = 100 * 60 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  const fs = createFakeFs({ now });
  fs.put(EXPORT_DIR_NAME, 'export-1-old.mp4', now - 7 * hour); // stale leftover
  fs.put(EXPORT_DIR_NAME, 'export-2-recent.webm', now - 1 * hour); // maybe another tab's export
  fs.put(EXPORT_DIR_NAME, 'notes.txt', now - 100 * hour); // not ours by name
  fs.put('projects', 'export-3-old.mp4', now - 100 * hour); // other folder

  const env = envFor(fs, plenty, now);
  const res = await openExportStorage({ container: 'mp4', estimatedBytes: MiB, env });
  assert.ok(res.ok);
  const active = res.writer.fileName;

  assert.deepEqual(fs.exportFiles().sort(), ['export-2-recent.webm', active, 'notes.txt'].sort());
  assert.deepEqual(fs.dirFiles('projects'), ['export-3-old.mp4']);

  // Even far in the future, the file this page is writing is never cleaned up.
  const removed = await cleanupStaleExportFiles(envFor(fs, plenty, now + 100 * hour));
  assert.ok(!removed.includes(active));
  assert.ok(fs.exportFiles().includes(active));
  await res.writer.abort();
});

test('cleanup is harmless when storage is unavailable', async () => {
  assert.deepEqual(await cleanupStaleExportFiles(envFor(null)), []);
  assert.deepEqual(await cleanupStaleExportFiles(envFor(createFakeFs())), []);
});
