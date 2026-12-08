import test from 'node:test';
import assert from 'node:assert/strict';
import { duplicateProjectRecord } from './App';
import type { Project } from './types/editor';

test('duplicateProjectRecord deep-clones nestedSequences, remaps all internal IDs, and leaves original untouched', () => {
  const original: Project = {
    id: 'proj_orig',
    title: 'Original AMV',
    updatedAt: 1000,
    aspectRatio: '9:16',
    coverImage: 'cover.jpg',
    category: 'custom',
    lockedTracks: ['V1'],
    extraTracks: ['V4'],
    videoClips: [
      {
        id: 'clip_seq_ref',
        name: 'Combo Nest',
        sourceType: 'sequence',
        nestedSequenceId: 'seq_orig_1',
        groupId: 'grp_shared',
        thumbnailUrl: 'thumb.jpg',
        originalDuration: 4,
        trimStart: 0,
        trimEnd: 4,
        speed: 1,
        filter: 'none',
        filterIntensity: 100,
        transitionIn: 'none',
        transitionDuration: 0.35,
        volume: 100,
        animeFx: {
          speedlines: 20,
          auraGlow: 10,
          chromaticSplit: 0,
          sakuraPetals: 0,
          impactFlash: 0,
          halftone: 0,
        },
        keyframes: [
          { id: 'kf_top_1', time: 0, positionX: 0, positionY: 0, scale: 100, rotation: 0, opacity: 100 },
        ],
      },
    ],
    vfxLayers: [],
    textOverlays: [],
    audioClips: [
      {
        id: 'aud_top_1',
        name: 'Top Beat',
        sourceType: 'file',
        groupId: 'grp_shared',
        startTime: 0,
        duration: 4,
        volume: 90,
        waveformPeaks: [0.2, 0.8, 0.5],
      },
    ],
    motionTracks: [],
    stickerOverlays: [],
    nestedSequences: [
      {
        id: 'seq_orig_1',
        name: 'Nested Sequence 1',
        duration: 4,
        thumbnailUrl: 'seq_thumb.jpg',
        videoClips: [
          {
            id: 'inner_clip_1',
            name: 'Inner Clip',
            sourceType: 'video',
            thumbnailUrl: 'inner.jpg',
            originalDuration: 4,
            trimStart: 0,
            trimEnd: 4,
            speed: 1,
            filter: 'none',
            filterIntensity: 100,
            transitionIn: 'none',
            transitionDuration: 0.35,
            volume: 100,
            chromaKey: {
              enabled: true,
              keyColor: '#00b140',
              similarity: 40,
              smoothness: 10,
              edgeFeather: 2,
              spillSuppression: 30,
            },
            mask: {
              shape: 'circle',
              centerX: 50,
              centerY: 50,
              width: 60,
              height: 60,
              rotation: 0,
              cornerRadius: 0,
              feather: 10,
              opacity: 100,
              invert: false,
            },
            animeFx: {
              speedlines: 50,
              auraGlow: 0,
              chromaticSplit: 0,
              sakuraPetals: 0,
              impactFlash: 0,
              halftone: 0,
            },
          },
        ],
        vfxLayers: [
          {
            id: 'inner_vfx_1',
            type: 'glow',
            name: 'Aura',
            enabled: true,
            startTime: 0,
            duration: 2,
            intensity: 80,
            opacity: 100,
            size: 100,
            positionX: 50,
            positionY: 50,
            speed: 1,
            motionTrackAttachment: { trackId: 'inner_trk_1', offsetX: 5, offsetY: -5 },
          },
        ],
        textOverlays: [
          {
            id: 'inner_txt_1',
            text: 'SLASH',
            startTime: 0.5,
            duration: 2,
            stylePreset: 'neon',
            color: '#fff',
            fontSize: 36,
            positionY: 'center',
            motionTrackAttachment: { trackId: 'inner_trk_1', offsetX: 0, offsetY: -10 },
          },
        ],
        audioClips: [
          {
            id: 'inner_aud_1',
            name: 'Inner SFX',
            sourceType: 'builtin',
            builtinTrackId: 'sfx_slash',
            startTime: 0.5,
            duration: 1,
            volume: 100,
          },
        ],
        motionTracks: [
          {
            id: 'inner_trk_1',
            clipId: 'inner_clip_1',
            name: 'Target 1',
            algorithm: 'ncc',
            region: { centerX: 0.5, centerY: 0.5, patchRadiusNorm: 0.08, searchRadiusNorm: 0.2 },
            sampleFps: 15,
            confidenceThreshold: 0.55,
            anchorTime: 0,
            points: [{ time: 0, x: 0.5, y: 0.5, confidence: 1, manual: true }],
            status: 'completed',
            createdAt: 100,
            updatedAt: 200,
          },
        ],
        stickerOverlays: [
          {
            id: 'inner_stk_1',
            presetId: 'target_reticle',
            name: 'Reticle',
            startTime: 0,
            duration: 3,
            xPercent: 50,
            yPercent: 50,
            scale: 100,
            rotation: 0,
            opacity: 100,
            motionTrackAttachment: { trackId: 'inner_trk_1', offsetX: 2, offsetY: 3 },
          },
        ],
      },
    ],
  };

  const copy = duplicateProjectRecord(original, 222222);

  assert.notEqual(copy.id, original.id);
  assert.equal(copy.title, 'Original AMV Copy');
  assert.ok(copy.nestedSequences && copy.nestedSequences.length === 1);

  const origSeq = original.nestedSequences![0];
  const dupSeq = copy.nestedSequences![0];

  // Sequence ID itself must be unique and parent sequence reference must be remapped
  assert.notEqual(dupSeq.id, origSeq.id);
  assert.equal(copy.videoClips[0].nestedSequenceId, dupSeq.id);
  assert.equal(original.videoClips[0].nestedSequenceId, 'seq_orig_1');

  // All inner item IDs must be unique
  assert.notEqual(dupSeq.videoClips[0].id, origSeq.videoClips[0].id);
  assert.notEqual(dupSeq.vfxLayers![0].id, origSeq.vfxLayers![0].id);
  assert.notEqual(dupSeq.textOverlays[0].id, origSeq.textOverlays[0].id);
  assert.notEqual(dupSeq.audioClips[0].id, origSeq.audioClips[0].id);
  assert.notEqual(dupSeq.motionTracks![0].id, origSeq.motionTracks![0].id);
  assert.notEqual(dupSeq.stickerOverlays![0].id, origSeq.stickerOverlays![0].id);

  // Internal motion track & attachment references inside nested sequence must stay aligned
  const dupTrack = dupSeq.motionTracks![0];
  assert.equal(dupTrack.clipId, dupSeq.videoClips[0].id);
  assert.equal(dupSeq.vfxLayers![0].motionTrackAttachment?.trackId, dupTrack.id);
  assert.equal(dupSeq.textOverlays[0].motionTrackAttachment?.trackId, dupTrack.id);
  assert.equal(dupSeq.stickerOverlays![0].motionTrackAttachment?.trackId, dupTrack.id);

  // Mutating the duplicate must NEVER affect the original project
  dupSeq.name = 'Mutated';
  dupSeq.videoClips[0].chromaKey!.similarity = 99;
  dupSeq.videoClips[0].mask!.feather = 77;
  dupSeq.motionTracks![0].points[0].x = 0.99;
  copy.lockedTracks!.push('A1');
  copy.audioClips[0].waveformPeaks!.push(0.99);

  assert.equal(origSeq.name, 'Nested Sequence 1');
  assert.equal(origSeq.videoClips[0].chromaKey!.similarity, 40);
  assert.equal(origSeq.videoClips[0].mask!.feather, 10);
  assert.equal(origSeq.motionTracks![0].points[0].x, 0.5);
  assert.deepEqual(original.lockedTracks, ['V1']);
  assert.deepEqual(original.audioClips[0].waveformPeaks, [0.2, 0.8, 0.5]);
});
