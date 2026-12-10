import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesToBase64,
  safeNativeFileName,
  saveFileNatively,
  type NativeFileApi,
  type NativeShareApi,
} from './nativeSave.ts';

function fakeFs(opts: { failAppendAt?: number; error?: string } = {}) {
  const writes: string[] = [];
  const deleted: string[] = [];
  let appends = 0;
  const api: NativeFileApi = {
    async writeFile({ path, data }) {
      writes.push(data);
      return { uri: `file:///cache/${path}` };
    },
    async appendFile({ data }) {
      appends++;
      if (opts.failAppendAt === appends) throw new Error(opts.error ?? 'io error');
      writes.push(data);
    },
    async deleteFile({ path }) {
      deleted.push(path);
    },
  };
  return { api, writes, deleted };
}

const okShare = (): NativeShareApi & { calls: unknown[] } => {
  const calls: unknown[] = [];
  return { calls, async share(o) { calls.push(o); return {}; } };
};

test('writes in pieces that join back into exactly the original bytes', async () => {
  const bytes = new Uint8Array(10_000).map((_, i) => (i * 37) % 256);
  const fs = fakeFs();
  const share = okShare();
  const progress: number[] = [];
  const out = await saveFileNatively(new Blob([bytes]), 'clip.mp4', fs.api, share, 3000, (p) => progress.push(p));
  assert.equal(out.kind, 'shared');
  assert.equal(fs.writes.length, 4); // 3000 + 3000 + 3000 + 1000
  const joined = Buffer.concat(fs.writes.map((b) => Buffer.from(b, 'base64')));
  assert.deepEqual(new Uint8Array(joined), bytes);
  assert.equal(progress.at(-1), 1);
  assert.deepEqual((share.calls[0] as { files: string[] }).files, ['file:///cache/exports/clip.mp4']);
});

test('a failed write deletes the partial file and explains a full phone', async () => {
  const fs = fakeFs({ failAppendAt: 1, error: 'ENOSPC: no space left' });
  const out = await saveFileNatively(new Blob([new Uint8Array(7000)]), 'big.mp4', fs.api, okShare(), 3000);
  assert.equal(out.kind, 'error');
  assert.match(out.message, /free space/i);
  assert.deepEqual(fs.deleted, ['exports/big.mp4']);
});

test('closing the share sheet is reported as cancelled, not as an error', async () => {
  const fs = fakeFs();
  const out = await saveFileNatively(new Blob([new Uint8Array(10)]), 'a.mp4', fs.api, {
    async share() { throw new Error('Share canceled'); },
  });
  assert.equal(out.kind, 'cancelled');
});

test('empty file is refused', async () => {
  const out = await saveFileNatively(new Blob([]), 'a.mp4', fakeFs().api, okShare());
  assert.equal(out.kind, 'error');
});

test('helpers: base64 and safe file names', () => {
  assert.equal(bytesToBase64(new Uint8Array([104, 105])), 'aGk=');
  assert.equal(safeNativeFileName('My Clip: 720p!.mp4'), 'My_Clip_720p_.mp4');
  assert.equal(safeNativeFileName('***'), 'edit_easygame_export.mp4');
});
