import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectProjectMediaRefs,
  getUnusedProjectMediaCleanup,
} from './App';
import type { AudioClip, Project, VideoClip } from './types/editor';

function makeVideoClip(overrides: Partial<VideoClip> = {}): VideoClip {
  return {
    id: overrides.id ?? 'clip_1',
    name: overrides.name ?? 'Clip',
    sourceType: overrides.sourceType ?? 'video',
    thumbnailUrl: overrides.thumbnailUrl ?? '/src/assets/images/template_cyber_clutch_1796581057173.jpg',
    originalDuration: 5,
    trimStart: 0,
    trimEnd: 5,
    speed: 1,
    filter: 'none',
    filterIntensity: 100,
    transitionIn: 'none',
    transitionDuration: 0.35,
    volume: 100,
    animeFx: {
      speedlines: 0,
      auraGlow: 0,
      chromaticSplit: 0,
      sakuraPetals: 0,
      impactFlash: 0,
      halftone: 0,
    },
    ...overrides,
  };
}

function makeAudioClip(overrides: Partial<AudioClip> = {}): AudioClip {
  return {
    id: overrides.id ?? 'aud_1',
    name: overrides.name ?? 'Audio',
    sourceType: overrides.sourceType ?? 'file',
    startTime: 0,
    duration: 4,
    volume: 100,
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: overrides.id ?? 'proj_1',
    title: overrides.title ?? 'Project',
    updatedAt: 1,
    aspectRatio: '9:16',
    coverImage: overrides.coverImage ?? '/src/assets/images/template_cyber_clutch_1796581057173.jpg',
    category: 'custom',
    videoClips: [],
    vfxLayers: [],
    textOverlays: [],
    audioClips: [],
    ...overrides,
  };
}

test('cleans up unused video, audio, and thumbnail media inside deleted nestedSequences', () => {
  const deletedProject = makeProject({
    id: 'proj_deleted',
    coverImage: 'blob:cover_only',
    videoClips: [
      makeVideoClip({
        id: 'seq_ref',
        sourceType: 'sequence',
        nestedSequenceId: 'seq_1',
      }),
    ],
    nestedSequences: [
      {
        id: 'seq_1',
        name: 'Combo Sequence',
        duration: 5,
        thumbnailUrl: 'blob:seq_thumb_unused',
        videoClips: [
          makeVideoClip({
            id: 'nest_v1',
            mediaId: 'media_nest_video',
            srcUrl: 'blob:nest_video_url',
            thumbnailUrl: 'blob:nest_video_thumb',
          }),
        ],
        textOverlays: [],
        audioClips: [
          makeAudioClip({
            id: 'nest_a1',
            mediaId: 'media_nest_audio',
            srcUrl: 'blob:nest_audio_url',
          }),
        ],
      },
    ],
  });

  const otherProject = makeProject({ id: 'proj_other' });

  const cleanup = getUnusedProjectMediaCleanup(deletedProject, [otherProject]);
  assert.deepEqual(cleanup.mediaIdsToDelete.sort(), [
    'media_nest_audio',
    'media_nest_video',
  ]);
  assert.deepEqual(cleanup.blobUrlsToRevoke.sort(), [
    'blob:cover_only',
    'blob:nest_audio_url',
    'blob:nest_video_thumb',
    'blob:nest_video_url',
    'blob:seq_thumb_unused',
  ]);
});

test('never deletes or revokes media still referenced inside another project nestedSequences', () => {
  const deletedProject = makeProject({
    id: 'proj_deleted',
    videoClips: [
      makeVideoClip({
        id: 'top_v1',
        mediaId: 'media_shared_nested',
        srcUrl: 'blob:shared_nested_video',
      }),
      makeVideoClip({
        id: 'top_v2',
        mediaId: 'media_unused',
        srcUrl: 'blob:unused_video',
      }),
    ],
    audioClips: [
      makeAudioClip({
        id: 'top_a1',
        mediaId: 'audio_shared_nested',
        srcUrl: 'blob:shared_nested_audio',
      }),
    ],
  });

  const remainingProjectWithNestedRef = makeProject({
    id: 'proj_remaining',
    videoClips: [],
    audioClips: [],
    nestedSequences: [
      {
        id: 'seq_keep',
        name: 'Kept Sequence',
        duration: 4,
        thumbnailUrl: 'blob:shared_seq_thumb',
        videoClips: [
          makeVideoClip({
            id: 'keep_v1',
            mediaId: 'media_shared_nested',
            srcUrl: 'blob:shared_nested_video',
          }),
        ],
        textOverlays: [],
        audioClips: [
          makeAudioClip({
            id: 'keep_a1',
            mediaId: 'audio_shared_nested',
            srcUrl: 'blob:shared_nested_audio',
          }),
        ],
      },
    ],
  });

  const cleanup = getUnusedProjectMediaCleanup(deletedProject, [
    remainingProjectWithNestedRef,
  ]);
  assert.deepEqual(cleanup.mediaIdsToDelete, ['media_unused']);
  assert.deepEqual(cleanup.blobUrlsToRevoke, ['blob:unused_video']);
});

test('preserves nested sequence media still used on top-level tracks of another project', () => {
  const deletedProject = makeProject({
    id: 'proj_deleted',
    nestedSequences: [
      {
        id: 'seq_del',
        name: 'Deleted Seq',
        duration: 3,
        thumbnailUrl: '/src/assets/images/template_amv_neon_1796581058016.jpg',
        videoClips: [
          makeVideoClip({
            id: 'nv_shared',
            mediaId: 'media_shared_top',
            srcUrl: 'blob:shared_top',
          }),
          makeVideoClip({
            id: 'nv_unique',
            mediaId: 'media_unique_nest',
            srcUrl: 'blob:unique_nest',
          }),
        ],
        textOverlays: [],
        audioClips: [],
      },
    ],
  });

  const remainingProjectWithTopRef = makeProject({
    id: 'proj_top',
    videoClips: [
      makeVideoClip({
        id: 'tv_1',
        mediaId: 'media_shared_top',
        srcUrl: 'blob:shared_top',
      }),
    ],
  });

  const cleanup = getUnusedProjectMediaCleanup(deletedProject, [
    remainingProjectWithTopRef,
  ]);
  assert.deepEqual(cleanup.mediaIdsToDelete, ['media_unique_nest']);
  assert.deepEqual(cleanup.blobUrlsToRevoke, ['blob:unique_nest']);
});

test('deduplicates repeated media references within a deleted project and ignores non-blob URLs', () => {
  const deletedProject = makeProject({
    id: 'proj_dup_refs',
    coverImage: 'data:image/jpeg;base64,abc',
    videoClips: [
      makeVideoClip({
        id: 'c1',
        mediaId: 'media_dup',
        srcUrl: 'blob:dup_url',
        thumbnailUrl: 'data:image/png;base64,xyz',
      }),
    ],
    nestedSequences: [
      {
        id: 'seq_a',
        name: 'Seq A',
        duration: 3,
        thumbnailUrl: 'https://example.com/thumb.jpg',
        videoClips: [
          makeVideoClip({
            id: 'c2',
            mediaId: 'media_dup',
            srcUrl: 'blob:dup_url',
          }),
        ],
        textOverlays: [],
        audioClips: [],
      },
    ],
  });

  const refs = collectProjectMediaRefs(deletedProject);
  assert.deepEqual(Array.from(refs.mediaIds), ['media_dup']);
  assert.deepEqual(Array.from(refs.blobUrls), ['blob:dup_url']);

  const cleanup = getUnusedProjectMediaCleanup(deletedProject, []);
  assert.deepEqual(cleanup.mediaIdsToDelete, ['media_dup']);
  assert.deepEqual(cleanup.blobUrlsToRevoke, ['blob:dup_url']);
});
