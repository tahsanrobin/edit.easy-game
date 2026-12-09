import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE,
  detectDeliveryEnvironment,
  getClaudeRuntime,
  resolveArtifactDownloads,
  saveWithArtifactDownloads,
  type ArtifactDownloadsApi,
} from './downloadDelivery.ts';

const file = new Blob([new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])], { type: 'video/mp4' });

test('environment: Claude panel only when the runtime exposes use(); otherwise a normal browser', () => {
  assert.equal(detectDeliveryEnvironment({ claude: { use: async () => null } }), 'claude-artifact');
  assert.equal(detectDeliveryEnvironment({}), 'browser');
  assert.equal(detectDeliveryEnvironment({ claude: {} }), 'browser');
  assert.equal(detectDeliveryEnvironment({ claude: { use: 'x' } }), 'browser');
  assert.equal(detectDeliveryEnvironment(null), 'browser');
  assert.equal(getClaudeRuntime({}), null);
});

test('resolves the downloads API; null when not granted, broken, or no answer', async () => {
  const api = { save: async () => ({ status: 'saved' as const }) };
  const asked: string[] = [];
  assert.equal(await resolveArtifactDownloads({ use: async (n) => (asked.push(n), api) }), api);
  assert.deepEqual(asked, ['downloads']);
  assert.equal(await resolveArtifactDownloads({ use: async () => null }), null);
  assert.equal(await resolveArtifactDownloads({ use: async () => ({}) }), null);
  assert.equal(await resolveArtifactDownloads({ use: async () => { throw new Error('x'); } }), null);
  const never = { use: () => new Promise<unknown>(() => {}) };
  const t0 = Date.now();
  assert.equal(await resolveArtifactDownloads(never, 30), null);
  assert.ok(Date.now() - t0 < 1000, 'gives up after the timeout');
});

test('save passes the real file and name unchanged', async () => {
  let got: { filename: string; data: Blob } | null = null;
  const api: ArtifactDownloadsApi = {
    save: async (r) => {
      got = r;
      return { status: 'saved' };
    },
  };
  const out = await saveWithArtifactDownloads(api, file, 'my_edit_1080p.mp4');
  assert.deepEqual(out, { kind: 'saved', message: 'Saved my_edit_1080p.mp4.' });
  assert.equal(got!.filename, 'my_edit_1080p.mp4');
  assert.equal(got!.data, file, 'same Blob, not re-encoded or copied');
});

test('every refusal code becomes a clear message (never a silent failure)', async () => {
  const failWith = (code: string): ArtifactDownloadsApi => ({
    save: async () => {
      throw { code, message: code };
    },
  });
  const cases: Array<[string, string, RegExp]> = [
    ['declined', 'declined', /cancelled/],
    ['rate_limited', 'retry', /already open/],
    ['too_large', 'error', /too large/],
    ['host_unavailable', 'unavailable', /web browser or on a computer/],
    ['rejected_extension', 'unavailable', /file type/],
    ['extension_not_enabled', 'unavailable', /file type/],
    ['bad_request', 'error', /export again/],
    ['transform_error', 'error', /export again/],
    ['not_granted', 'unavailable', /not available in this Claude preview/],
    ['capability_disabled', 'unavailable', /not available/],
    ['capability_removed', 'unavailable', /not available/],
    ['unavailable', 'unavailable', /not available/],
    ['something_new', 'unavailable', /not available/],
  ];
  for (const [code, kind, msg] of cases) {
    const out = await saveWithArtifactDownloads(failWith(code), file, 'a.mp4');
    assert.equal(out.kind, kind, code);
    assert.match(out.message, msg, code);
  }
  const plain = await saveWithArtifactDownloads({ save: async () => { throw new Error('boom'); } }, file, 'a.mp4');
  assert.equal(plain.message, ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE);
});

test('the unavailable message tells the user how to download for real', () => {
  assert.match(ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE, /npm run dev/);
  assert.match(ARTIFACT_DOWNLOADS_UNAVAILABLE_MESSAGE, /localhost:3000/);
});
