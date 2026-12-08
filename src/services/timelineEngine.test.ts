import type { Project, VideoClip } from '../types/editor';
import {
  assignGroupToItems,
  collectGroupMembers,
  collectSnapTargets,
  collectTimelineCutPoints,
  computeMagneticClipDragSnap,
  computeMagneticSnap,
  createNestedSequenceFromItems,
  deleteAudioClipWithRipple,
  deleteVideoClipWithRipple,
  findAdjacentCutPoint,
  finishGestureUndoSnapshot,
  getVisibleOptionalTracks,
  hasLockedMemberInGroup,
  isBlobUrlReferencedInProjects,
  isTrackLocked,
  moveGroupedItemsByDelta,
  resolveProjectTimeline,
  shiftDownstreamUnlockedTracks,
  stepRedoHistory,
  stepUndoHistory,
  toggleTrackLock,
  ungroupItems,
  unnestSequenceClip,
} from './timelineEngine';
import { computeClipSpans, getTotalTimelineDuration } from './videoCompositor';

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}

function assertClose(actual: number, expected: number, message: string, eps = 0.02): void {
  if (Math.abs(actual - expected) > eps) {
    throw new Error(`${message} (expected ~${expected}, got ${actual})`);
  }
}

function makeClip(overrides: Partial<VideoClip> & { id: string }): VideoClip {
  return {
    name: overrides.id,
    sourceType: 'procedural',
    proceduralSceneId: 'cyber_clutch',
    thumbnailUrl: 'thumb.png',
    originalDuration: 10,
    trimStart: 0,
    trimEnd: 4,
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

function makeSampleProject(): Project {
  return {
    id: 'proj_test_stage_d',
    title: 'Stage D Test',
    updatedAt: 1000,
    aspectRatio: '9:16',
    coverImage: 'cover.png',
    category: 'custom',
    videoClips: [
      makeClip({ id: 'v1_a', track: 'V1', trimStart: 0, trimEnd: 4 }),
      makeClip({ id: 'v1_b', track: 'V1', trimStart: 0, trimEnd: 5 }),
      makeClip({ id: 'v2_pip', track: 'V2', startTime: 2, trimStart: 0, trimEnd: 3 }),
      makeClip({ id: 'v4_pip', track: 'V4', startTime: 4, trimStart: 0, trimEnd: 6 }),
    ],
    vfxLayers: [
      {
        id: 'fx_1',
        type: 'glow',
        name: 'Glow',
        track: 'FX2',
        enabled: true,
        startTime: 4,
        duration: 2.5,
        intensity: 80,
        opacity: 90,
        size: 100,
        positionX: 50,
        positionY: 50,
        speed: 1,
      },
    ],
    textOverlays: [
      {
        id: 'txt_1',
        text: 'COMBO',
        track: 'T2',
        startTime: 4,
        duration: 2,
        stylePreset: 'neon',
        color: '#ffffff',
        fontSize: 36,
        positionY: 'bottom',
      },
    ],
    audioClips: [
      {
        id: 'aud_1',
        name: 'Phonk',
        sourceType: 'builtin',
        track: 'A1',
        builtinTrackId: 'phonk_drive',
        startTime: 4,
        duration: 4,
        volume: 80,
      },
      {
        id: 'aud_3',
        name: 'Voiceover',
        sourceType: 'builtin',
        track: 'A3',
        builtinTrackId: 'sfx_whoosh',
        startTime: 6,
        duration: 2,
        volume: 90,
      },
    ],
  };
}

async function runTests() {
  // 1. Backward compatibility & practical extra tracks (V4, FX2, T2, A3)
  const legacyProject: Project = {
    id: 'legacy_1',
    title: 'Legacy',
    updatedAt: 500,
    aspectRatio: '16:9',
    coverImage: 'cover.png',
    category: 'custom',
    videoClips: [makeClip({ id: 'leg_v1', trimStart: 0, trimEnd: 5 })],
    textOverlays: [],
    audioClips: [],
  };
  const legacyVis = getVisibleOptionalTracks(legacyProject);
  assert(!legacyVis.showV4 && !legacyVis.showFX2 && !legacyVis.showT2 && !legacyVis.showA3, 'legacy project keeps optional tracks collapsed');

  const proj = makeSampleProject();
  const vis = getVisibleOptionalTracks(proj);
  assert(vis.showV4 && vis.showFX2 && vis.showT2 && vis.showA3, 'active V4/FX2/T2/A3 tracks auto-reveal');
  assertClose(getTotalTimelineDuration(proj.videoClips, proj.vfxLayers), 10, 'total duration includes V4 overlay ending at 10s');
  assert(computeClipSpans(proj.videoClips, 'V4').length === 1, 'V4 span computed cleanly');

  // 2. Track locking & unlocking
  let locks = toggleTrackLock([], 'V1');
  assert(isTrackLocked(locks, 'V1'), 'V1 should be locked');
  locks = toggleTrackLock(locks, 'T2');
  assert(isTrackLocked(locks, 'V1') && isTrackLocked(locks, 'T2'), 'V1 and T2 locked');
  locks = toggleTrackLock(locks, 'V1');
  assert(!isTrackLocked(locks, 'V1') && isTrackLocked(locks, 'T2'), 'V1 unlocked while T2 stays locked');

  // 3. Clip grouping & ungrouping (plus locked track protection during group move)
  let grouped = assignGroupToItems(
    { ...proj, lockedTracks: ['T2'] },
    [
      { kind: 'video', id: 'v2_pip' },
      { kind: 'vfx', id: 'fx_1' },
      { kind: 'text', id: 'txt_1' },
      { kind: 'audio', id: 'aud_1' },
    ],
    'grp_combo'
  );
  assert(collectGroupMembers(grouped, 'grp_combo').length === 4, '4 members assigned to group');
  assert(hasLockedMemberInGroup(grouped, 'grp_combo') === 'T2', 'detects locked T2 member in group');

  const movedGroup = moveGroupedItemsByDelta(grouped, 'grp_combo', 1.5, 20);
  assertClose(movedGroup.videoClips.find((c) => c.id === 'v2_pip')!.startTime!, 3.5, 'V2 moved +1.5s');
  assertClose(movedGroup.vfxLayers![0].startTime, 5.5, 'FX2 moved +1.5s');
  assertClose(movedGroup.audioClips.find((a) => a.id === 'aud_1')!.startTime, 5.5, 'A1 moved +1.5s');
  assertClose(movedGroup.textOverlays[0].startTime, 4.0, 'locked T2 did NOT move during group drag');

  const ungrouped = ungroupItems(movedGroup, 'grp_combo');
  assert(collectGroupMembers(ungrouped, 'grp_combo').length === 0, 'all clips ungrouped cleanly');

  // 4. Magnetic snapping
  const snapTargets = collectSnapTargets(proj, {
    excludeIds: new Set(['v2_pip']),
    playheadTime: 6.25,
  });
  const snapHit = computeMagneticSnap(3.92, snapTargets, 48, true, 10);
  assertClose(snapHit.snappedTime, 4, 'snaps cursor 3.92s to V1 cut at 4.0s');
  assert(snapHit.snapGuideTime === 4, 'reports snap guide time');

  const snapOff = computeMagneticSnap(3.92, snapTargets, 48, false, 10);
  assertClose(snapOff.snappedTime, 3.92, 'snap disabled preserves exact raw time');
  assert(snapOff.snapGuideTime === null, 'snap disabled returns null guide');

  const dragEndSnap = computeMagneticClipDragSnap(1.06, 3.0, snapTargets, 48, true, 10);
  assertClose(dragEndSnap.snappedStart, 1.0, 'snaps dragged clip end (4.06s) to 4.0s cut');

  // 5. Ripple editing (delete V1 clip shifts unlocked downstream tracks, skips locked T2)
  const lockedProj: Project = { ...proj, lockedTracks: ['T2'] };
  const afterRippleDel = deleteVideoClipWithRipple(lockedProj, 'v1_a', true).nextProject;
  assert(afterRippleDel.videoClips.every((c) => c.id !== 'v1_a'), 'v1_a removed');
  assertClose(afterRippleDel.videoClips.find((c) => c.id === 'v4_pip')!.startTime!, 0, 'V4 rippled back by -4s to 0s');
  assertClose(afterRippleDel.vfxLayers![0].startTime, 0, 'FX2 rippled back by -4s to 0s');
  assertClose(afterRippleDel.audioClips.find((a) => a.id === 'aud_1')!.startTime, 0, 'A1 rippled back by -4s');
  assertClose(afterRippleDel.textOverlays[0].startTime, 4, 'locked T2 unaffected by ripple delete');

  const afterTrimShift = shiftDownstreamUnlockedTracks(proj, 4, 2.0);
  assertClose(afterTrimShift.vfxLayers![0].startTime, 6.0, 'downstream FX shifted +2s on V1 ripple trim');
  assertClose(afterTrimShift.videoClips.find((c) => c.id === 'v2_pip')!.startTime!, 2.0, 'upstream V2 clip unchanged');

  const audRipple = deleteAudioClipWithRipple(
    {
      ...proj,
      audioClips: [
        { id: 'a_first', name: '1', sourceType: 'builtin', track: 'A3', startTime: 0, duration: 2, volume: 80 },
        { id: 'a_second', name: '2', sourceType: 'builtin', track: 'A3', startTime: 2.5, duration: 3, volume: 80 },
      ],
    },
    'a_first',
    true
  );
  assertClose(audRipple.nextProject.audioClips[0].startTime, 0.5, 'ripple audio delete shifts downstream A3 clip');

  // 6. Lightweight Nested / Compound Sequence architecture
  const nestedRes = createNestedSequenceFromItems(
    proj,
    [
      { kind: 'video', id: 'v1_a' },
      { kind: 'video', id: 'v2_pip' },
      { kind: 'vfx', id: 'fx_1' },
      { kind: 'text', id: 'txt_1' },
      { kind: 'audio', id: 'aud_1' },
    ],
    'Opening Sequence'
  );
  assert(nestedRes !== null, 'created nested sequence');
  const nestedProj = nestedRes!.nextProject;
  assert(
    nestedProj.videoClips.some((c) => c.id === nestedRes!.sequenceClipId && c.sourceType === 'sequence'),
    'sequence clip placed on timeline'
  );
  assert((nestedProj.nestedSequences?.length ?? 0) === 1, 'sequence definition stored on project');

  // Verify double-nesting is blocked safely
  const doubleNest = createNestedSequenceFromItems(
    nestedProj,
    [{ kind: 'video', id: nestedRes!.sequenceClipId }],
    'Double Nest'
  );
  assert(doubleNest === null, 'blocks recursive nesting cleanly for Android memory safety');

  // Verify flat resolution compiles nested clips back to renderable streams
  const flattened = resolveProjectTimeline(nestedProj);
  assert(flattened.videoClips.every((c) => c.sourceType !== 'sequence'), 'resolved timeline has no raw sequence stubs');
  assert(flattened.vfxLayers.length === 1 && flattened.textOverlays.length === 1, 'resolved timeline preserves nested FX & text');
  assert(flattened.audioClips.some((a) => a.id.includes('aud_1')), 'resolved timeline includes nested audio');

  // Verify Unnest / Break Apart restores original clips cleanly
  const unnested = unnestSequenceClip(nestedProj, nestedRes!.sequenceClipId);
  assert(unnested !== null, 'unnest succeeds');
  assert((unnested!.nextProject.nestedSequences?.length ?? 0) === 0, 'unused sequence cleaned up');
  assert(unnested!.nextProject.videoClips.some((c) => c.id === 'v1_a'), 'original V1 clip restored');
  assert(unnested!.nextProject.audioClips.some((a) => a.id === 'aud_1'), 'original A1 audio restored');

  // 7. Cut navigation
  const cuts = collectTimelineCutPoints(proj);
  assert(findAdjacentCutPoint(cuts, 0.5, 'next') === 2, 'next cut from 0.5s jumps to 2s');
  assert(findAdjacentCutPoint(cuts, 5.5, 'prev') === 5, 'prev cut from 5.5s jumps to 5s');
  assert(findAdjacentCutPoint(cuts, 4.5, 'prev') === 4, 'prev cut from 4.5s jumps to 4s');

  // 8. Undo/Redo gesture recording & blob URL preservation
  const beforeDrag: Project = {
    ...proj,
    videoClips: [
      { ...proj.videoClips[0], srcUrl: 'blob:clip_media_1' },
      ...proj.videoClips.slice(1),
    ],
  };
  const midDrag: Project = {
    ...beforeDrag,
    videoClips: [
      { ...beforeDrag.videoClips[0], trimEnd: 1.75 },
      ...beforeDrag.videoClips.slice(1),
    ],
  };
  const afterDrag: Project = {
    ...beforeDrag,
    videoClips: [
      { ...beforeDrag.videoClips[0], trimEnd: 1.5 },
      ...beforeDrag.videoClips.slice(1),
    ],
  };
  assert(midDrag.videoClips[0].trimEnd === 1.75, 'intermediate drag updates current project');

  // No-op pointer tap must not record spurious undo entry
  const noOp = finishGestureUndoSnapshot(beforeDrag, beforeDrag, [], [afterDrag]);
  assert(noOp.recorded === false && noOp.undoStack.length === 0, 'no-op gesture skips undo');

  // Completed trim/drag gesture records exactly 1 pre-gesture snapshot and clears redo
  const recordedDrag = finishGestureUndoSnapshot(beforeDrag, afterDrag, [], [midDrag]);
  assert(recordedDrag.recorded === true, 'drag/trim gesture records undo entry');
  assert(recordedDrag.undoStack.length === 1 && recordedDrag.undoStack[0] === beforeDrag, 'stores pre-drag snapshot');
  assert(recordedDrag.redoStack.length === 0, 'clears redo stack after gesture');

  // Undo & Redo step cleanly across deleted clip while keeping blob URL referenced
  const afterDelete = deleteVideoClipWithRipple(afterDrag, 'v1_a', false).nextProject;
  const undoAfterDel = stepUndoHistory(afterDelete, [afterDrag], []);
  assert(
    undoAfterDel.nextProject?.videoClips.some((c) => c.id === 'v1_a' && c.srcUrl === 'blob:clip_media_1') === true,
    'undo restores deleted clip with original blob URL'
  );
  assert(
    isBlobUrlReferencedInProjects('blob:clip_media_1', [afterDelete, afterDrag]) === true,
    'blob URL stays referenced when present in undo history'
  );
  const redoAfterDel = stepRedoHistory(
    undoAfterDel.nextProject!,
    undoAfterDel.undoStack,
    undoAfterDel.redoStack
  );
  assert(redoAfterDel.nextProject?.videoClips.some((c) => c.id === 'v1_a') === false, 'redo reapplies deletion cleanly');

  console.log('timelineEngine.test.ts: ALL 8 TEST SUITES PASSED');
}

runTests().catch((err) => {
  console.error(err);
  throw err;
});
