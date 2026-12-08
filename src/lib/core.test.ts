import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeZoomAroundPoint,
  screenToPage,
  pageToScreen,
  resizeBoxFromHandle,
  hitTestBoxAndHandles,
  normalizeCropRect,
  recognizeShapeFromStroke,
} from './geometry';
import {
  canHitElementWithTool,
  createPointerMachine,
  transitionOnPointerDown,
  transitionOnPointerRelease,
} from './pointerMachine';
import { createHistory, pushHistory, undoHistory, redoHistory } from './history';
import {
  CURRENT_SCHEMA_VERSION,
  validateProjectName,
  validateBackupPayload,
} from './projectValidation';
import { searchEverything } from './searchIndex';
import {
  applyRubberBand,
  clampPanOffset,
  clampRelativeZoom,
  computeFitScale,
  computePanBounds,
  computePdfRenderScale,
  isPageWithinVirtualWindow,
  MAX_PDF_RENDER_SCALE,
  PAN_ZOOM_MAX,
  PAN_ZOOM_MIN,
  stepInertiaAndBounce,
  toggleDoubleTapZoom,
  zoomAroundViewportPoint,
} from './panZoom';
import {
  computeClosestPageIndexForScrollOffset,
  computeLivePageWindow,
  computeScreenVisiblePageIndices,
  isFastScrollVelocity,
  orderWindowByPriority,
  resolveEffectivePageRenderZoom,
} from './livePageWindow';
import { FONT_CHIPS } from './constants';
import {
  classifyCameraError,
  computeDownscaledDimensions,
  reorderScanDrafts,
  SCAN_MAX_LONG_SIDE,
} from './scanner';
import {
  buildImageFilterCss,
  computePdfTextSpanBox,
  extractImageBoxesFromOperatorList,
  findNearestSpanIndex,
  PDF_OPS_REF,
  resizeAreaRectFromCorner,
  selectTextSpansInRange,
} from './pdfSelect';
import {
  computeContrastScrimOpacity,
  computeCoverGlowBackground,
  DEFAULT_WALLPAPER,
  hexLuminance,
  normalizeAppSettings,
  normalizeWallpaperConfig,
  resolveIsDark,
  shouldDegradeBlurForFps,
  WALLPAPER_PRESETS,
} from './themeWallpaper';
import {
  classifyPageTurnGesture,
  computeCurlLighting,
  detectEdgeZone,
  getDisplaySpreadSlots,
  getSpreadPageIndices,
  getStepTargetPageIndex,
  getTurnDeltaForSide,
  getVisibleWindowIndices,
  isSpreadLayout,
  resolveFileReadingMode,
  shouldCompleteTurn,
  stepSpring,
} from './pageTurn';
import {
  computeCountdownDays,
  createHomeWidget,
  deleteHomeWidget,
  getWidgetGridSpanClass,
  reorderHomeWidgets,
  resizeHomeWidget,
  WIDGET_CATALOG,
} from './widgets';
import {
  computeBottomSheetMetrics,
  computeShortcutTargetState,
  DELETE_UNDO_TIMEOUT_MS,
  formatDeleteConfirmMessage,
  hasExceededMoveThreshold,
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_MOVE_THRESHOLD_PX,
} from './gestures';
import type { AppSettings, Project, StudyFile, StudyPage } from '../types/models';

test('coordinate round-trip and pinch zoom centering preserve focal point', () => {
  const initial = { zoom: 1, panX: 40, panY: 60 };
  const focalX = 320;
  const focalY = 260;
  const pageBefore = screenToPage(focalX, focalY, initial);
  const zoomed = computeZoomAroundPoint(initial, 2.5, focalX, focalY);
  const screenAfter = pageToScreen(pageBefore.x, pageBefore.y, zoomed);
  assert.ok(Math.abs(screenAfter.x - focalX) < 1e-6);
  assert.ok(Math.abs(screenAfter.y - focalY) < 1e-6);
});

test('image corner resize preserves aspect ratio when locked and stretches when unlocked', () => {
  const box = { x: 100, y: 100, w: 200, h: 100, rotation: 0 };
  const cornerLocked = resizeBoxFromHandle(box, 'se', 100, 20, 24, true);
  assert.ok(Math.abs(cornerLocked.w / cornerLocked.h - 2) < 1e-4);

  const cornerUnlocked = resizeBoxFromHandle(box, 'se', 100, 80, 24, false);
  assert.equal(Math.round(cornerUnlocked.w), 300);
  assert.equal(Math.round(cornerUnlocked.h), 180);

  const rotatedBox = { x: 100, y: 100, w: 200, h: 100, rotation: 90 };
  const rotSide = resizeBoxFromHandle(rotatedBox, 'e', 0, 40);
  assert.ok(rotSide.w > 235);
});

test('hitTestBoxAndHandles enforces constant screen touch target at any zoom', () => {
  const box = { x: 100, y: 100, w: 120, h: 80, rotation: 0 };
  const hit = hitTestBoxAndHandles({ x: 90, y: 90 }, box, 0.5, 22);
  assert.equal(hit, 'nw');
});

test('normalizeCropRect clamps bounds cleanly', () => {
  const c = normalizeCropRect({ x: -0.2, y: 0.1, w: 1.5, h: 0.5 });
  assert.equal(c.x, 0);
  assert.equal(c.y, 0.1);
  assert.ok(c.w <= 1);
  assert.equal(c.h, 0.5);
});

test('recognizeShapeFromStroke detects straight line and circle', () => {
  const linePts = Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: i * 5, pressure: 0.5, t: i }));
  const line = recognizeShapeFromStroke(linePts, '#A78BFA', 2, 1);
  assert.equal(line?.shapeKind, 'line');

  const circlePts = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 23) * Math.PI * 2;
    return { x: 200 + Math.cos(a) * 60, y: 200 + Math.sin(a) * 60, pressure: 0.5, t: i };
  });
  const circle = recognizeShapeFromStroke(circlePts, '#A78BFA', 2, 1);
  assert.equal(circle?.shapeKind, 'ellipse');
});

test('pointer state machine routes pen vs finger and resets cleanly', () => {
  let m = createPointerMachine();
  const dragStart = transitionOnPointerDown(m, 1, {
    tool: 'pen',
    pointerType: 'mouse',
    fingerDraws: false,
    spacePressed: false,
    hitTargetKind: 'element_body',
    barrelEraser: false,
  });
  assert.equal(dragStart.action, 'dragging');
  m = transitionOnPointerRelease(dragStart.next, 1);
  assert.equal(m.state, 'idle');

  const penStart = transitionOnPointerDown(m, 2, {
    tool: 'pen',
    pointerType: 'pen',
    fingerDraws: false,
    spacePressed: false,
    hitTargetKind: 'none',
    barrelEraser: false,
  });
  assert.equal(penStart.action, 'drawing');

  const fingerPan = transitionOnPointerDown(createPointerMachine(), 3, {
    tool: 'smartPen',
    pointerType: 'touch',
    fingerDraws: false,
    spacePressed: false,
    hitTargetKind: 'none',
    barrelEraser: false,
  });
  assert.equal(fingerPan.action, 'panning');

  const fingerDraw = transitionOnPointerDown(createPointerMachine(), 4, {
    tool: 'pen',
    pointerType: 'touch',
    fingerDraws: true,
    spacePressed: false,
    hitTargetKind: 'none',
    barrelEraser: false,
  });
  assert.equal(fingerDraw.action, 'drawing');
});

test('undo/redo history stack works deterministically', () => {
  let h = createHistory(['a']);
  h = pushHistory(h, ['a', 'b']);
  h = pushHistory(h, ['a', 'b', 'c']);
  assert.deepEqual(h.present, ['a', 'b', 'c']);
  h = undoHistory(h);
  assert.deepEqual(h.present, ['a', 'b']);
  h = redoHistory(h);
  assert.deepEqual(h.present, ['a', 'b', 'c']);
});

test('validateProjectName enforces required, unique, and 40 char limit', () => {
  const existing = [{ id: 'p1', name: 'Pharmacology' }];
  assert.equal(validateProjectName('   ', existing).valid, false);
  assert.equal(validateProjectName('  pharmacology ', existing).valid, false);
  assert.equal(validateProjectName('A'.repeat(41), existing).valid, false);
  const ok = validateProjectName('  Pathophysiology  ', existing);
  assert.equal(ok.valid, true);
  assert.equal(ok.trimmed, 'Pathophysiology');
});

test('select/edit can interact with locked elements without switching tools', () => {
  assert.equal(canHitElementWithTool('pen', true), false);
  assert.equal(canHitElementWithTool('smartPen', true), false);
  assert.equal(canHitElementWithTool('eraser', true), false);
  assert.equal(canHitElementWithTool('hand', true), false);
  assert.equal(canHitElementWithTool('edit', true), true);
  assert.equal(canHitElementWithTool('select', true), true);
  assert.equal(canHitElementWithTool('text', false), true);
  assert.equal(canHitElementWithTool('text', true), false);

  const editStart = transitionOnPointerDown(createPointerMachine(), 10, {
    tool: 'edit',
    pointerType: 'touch',
    fingerDraws: false,
    spacePressed: false,
    hitTargetKind: 'none',
    barrelEraser: false,
  });
  assert.equal(editStart.action, 'editingIdle');

  const selectStart = transitionOnPointerDown(createPointerMachine(), 11, {
    tool: 'select',
    pointerType: 'mouse',
    fingerDraws: false,
    spacePressed: false,
    hitTargetKind: 'none',
    barrelEraser: false,
  });
  assert.equal(selectStart.action, 'selectMarquee');
});

test('searchEverything matches projects, topics, files, and page text/OCR with page index', () => {
  const now = 1_700_000_000_000;
  const projects: Project[] = [
    { id: 'p1', name: 'Pharmacology', color: 'lavender', icon: 'medkit', archived: false, order: 0, createdAt: now, updatedAt: now },
  ];
  const topics = [{ id: 't1', projectId: 'p1', name: 'Beta blockers', order: 0, createdAt: now }];
  const files: StudyFile[] = [
    {
      id: 'f1',
      projectId: 'p1',
      topicId: 't1',
      title: 'Lecture 4 — Cardiac drugs',
      kind: 'notebook',
      archived: false,
      pageIds: ['pg1', 'pg2'],
      template: 'lined',
      paperColor: 'white',
      sizeId: 'letter',
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    },
  ];
  const pages: StudyPage[] = [
    {
      id: 'pg1',
      fileId: 'f1',
      order: 0,
      width: 816,
      height: 1056,
      template: 'lined',
      paperColor: 'white',
      sizeId: 'letter',
      elements: [],
      pdfAnnotations: [],
      updatedAt: now,
    },
    {
      id: 'pg2',
      fileId: 'f1',
      order: 1,
      width: 816,
      height: 1056,
      template: 'lined',
      paperColor: 'white',
      sizeId: 'letter',
      elements: [
        {
          id: 'txt1',
          type: 'text',
          x: 50,
          y: 50,
          w: 200,
          h: 60,
          rotation: 0,
          text: 'Metoprolol reduces heart rate via beta-1 blockade',
          fontChip: 'sans',
          fontSize: 18,
          bold: false,
          italic: false,
          underline: false,
          align: 'left',
          color: '#111827',
          bgColor: 'transparent',
          preset: 'body',
          zIndex: 1,
          locked: false,
        },
      ],
      pdfAnnotations: [],
      ocrText: 'SA node pacemaker conduction',
      updatedAt: now,
    },
  ];

  const hits = searchEverything('Metoprolol', projects, topics, files, pages);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].fileId, 'f1');
  assert.equal(hits[0].pageIndex, 1);

  const ocrHits = searchEverything('pacemaker', projects, topics, files, pages);
  assert.equal(ocrHits.length, 1);
  assert.equal(ocrHits[0].pageIndex, 1);
});

test('validateBackupPayload rejects malformed JSON, strips examDate, and preserves settings', () => {
  assert.equal(validateBackupPayload(null).ok, false);
  const valid = validateBackupPayload({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: 123,
    projects: [{ id: 'p1', name: 'Pharm', examDate: '2026-12-10' }],
    topics: [],
    files: [],
    pages: [],
    settings: {
      themeMode: 'light',
      wallpaper: { kind: 'preset', presetId: 'sage-botanical', dim: 20, blur: 4, autoContrast: true },
      widgets: [],
    },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal('examDate' in valid.data.projects[0], false);
    assert.equal(valid.data.settings?.themeMode, 'light');
  }
});

test('panZoom keeps focal point stationary during pinch-zoom, clamps 100%-400%, caps PDF scale at 3x, and bounds virtual window', () => {
  const fitScale = computeFitScale(390, 816, 32);
  const start = { zoom: 1.0, tx: 16, ty: -40 };
  const focalX = 240;
  const focalY = 310;
  const oldCss = fitScale * start.zoom;
  const stageBeforeX = (focalX - start.tx) / oldCss;
  const stageBeforeY = (focalY - start.ty) / oldCss;

  const zoomed = zoomAroundViewportPoint(start, 3.2, focalX, focalY, fitScale, 0, 0);
  const newCss = fitScale * zoomed.zoom;
  const viewAfterX = stageBeforeX * newCss + zoomed.tx;
  const viewAfterY = stageBeforeY * newCss + zoomed.ty;
  assert.ok(Math.abs(viewAfterX - focalX) < 1e-6);
  assert.ok(Math.abs(viewAfterY - focalY) < 1e-6);

  assert.equal(clampRelativeZoom(0.4), PAN_ZOOM_MIN);
  assert.equal(clampRelativeZoom(8.5), PAN_ZOOM_MAX);
  assert.equal(toggleDoubleTapZoom(1.0), 2.5);
  assert.equal(toggleDoubleTapZoom(2.5), 1.0);
});

test('panZoom allows free XY panning when zoomed and settles inertia back into bounds', () => {
  const bounds = computePanBounds(390, 760, 848, 2200, 1.5, 16);
  assert.ok(bounds.maxTx === 16);
  assert.ok(bounds.minTx < -800);
  assert.ok(bounds.maxTy === 0);
  assert.ok(bounds.minTy < -2000);

  const clamped = clampPanOffset(300, 200, bounds);
  assert.equal(clamped.tx, bounds.maxTx);
  assert.equal(clamped.ty, bounds.maxTy);

  const resisted = applyRubberBand(bounds.maxTx + 100, bounds.minTx, bounds.maxTx, 72);
  assert.ok(resisted > bounds.maxTx && resisted < bounds.maxTx + 72);

  let st = { tx: bounds.maxTx + 40, ty: -200, vx: 0, vy: -0.5 };
  let settled = false;
  for (let i = 0; i < 120; i++) {
    const step = stepInertiaAndBounce(st, 16, bounds);
    st = step.next;
    if (step.settled) {
      settled = true;
      break;
    }
  }
  assert.equal(settled, true);
  assert.ok(Math.abs(st.tx - bounds.maxTx) < 1);
  assert.ok(st.ty >= bounds.minTy && st.ty <= bounds.maxTy);
});

test('FONT_CHIPS includes at least 6 distinct fonts including Bold Display and Comic', () => {
  assert.ok(FONT_CHIPS.length >= 6);
  const labels = FONT_CHIPS.map((f) => f.label);
  for (const required of ['Sans', 'Serif', 'Mono', 'Handwriting', 'Bold Display', 'Comic']) {
    assert.ok(labels.includes(required), `Missing font: ${required}`);
  }
});

test('computeDownscaledDimensions caps long side at 1600px while preserving aspect ratio', () => {
  const portrait = computeDownscaledDimensions(3000, 4000, SCAN_MAX_LONG_SIDE);
  assert.equal(portrait.height, 1600);
  assert.equal(portrait.width, 1200);

  const landscape = computeDownscaledDimensions(3200, 1600, SCAN_MAX_LONG_SIDE);
  assert.equal(landscape.width, 1600);
  assert.equal(landscape.height, 800);

  const small = computeDownscaledDimensions(800, 1000, SCAN_MAX_LONG_SIDE);
  assert.deepEqual(small, { width: 800, height: 1000 });
});

test('classifyCameraError maps permission denied, no camera, and camera busy cleanly', () => {
  const denied = classifyCameraError({ name: 'NotAllowedError', message: 'Permission denied' });
  assert.equal(denied.code, 'permission-denied');
  assert.ok(denied.message.toLowerCase().includes('retry'));

  const notFound = classifyCameraError({ name: 'NotFoundError', message: 'Requested device not found' });
  assert.equal(notFound.code, 'not-found');

  const busy = classifyCameraError({ name: 'NotReadableError', message: 'Could not start video source' });
  assert.equal(busy.code, 'camera-busy');
});

test('reorderScanDrafts moves pages accurately without mutating source array', () => {
  const orig = ['p1', 'p2', 'p3', 'p4'];
  const movedRight = reorderScanDrafts(orig, 0, 2);
  assert.deepEqual(movedRight, ['p2', 'p3', 'p1', 'p4']);
  assert.deepEqual(orig, ['p1', 'p2', 'p3', 'p4']);

  const movedLeft = reorderScanDrafts(orig, 3, 1);
  assert.deepEqual(movedLeft, ['p1', 'p4', 'p2', 'p3']);

  const outOfBounds = reorderScanDrafts(orig, 0, -1);
  assert.deepEqual(outOfBounds, orig);
});

test('pdfSelect helpers compute embedded image boxes, area resize, and text selection cleanly', () => {

  const ops = {
    save: PDF_OPS_REF.SAVE,
    restore: PDF_OPS_REF.RESTORE,
    transform: PDF_OPS_REF.TRANSFORM,
    paintImageXObject: PDF_OPS_REF.PAINT_IMAGE_XOBJECT,
    paintInlineImageXObject: PDF_OPS_REF.PAINT_INLINE_IMAGE_XOBJECT,
    paintImageMaskXObject: PDF_OPS_REF.PAINT_IMAGE_MASK_XOBJECT,
  };
  const boxes = extractImageBoxesFromOperatorList(
    [ops.save, ops.transform, ops.paintImageXObject, ops.restore],
    [null, [200, 0, 0, 150, 100, 120], ['img1'], null],
    [1, 0, 0, 1, 0, 0],
    816,
    1056,
    ops
  );
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes[0], { x: 100, y: 120, w: 200, h: 150 });

  const resized = resizeAreaRectFromCorner({ x: 50, y: 60, w: 120, h: 90 }, 'se', 40, 30, 816, 1056);
  assert.deepEqual(resized, { x: 50, y: 60, w: 160, h: 120 });

  const sel = selectTextSpansInRange(
    [
      { str: 'Left', x: 10, y: 20, w: 30, h: 14 },
      { str: 'atrium', x: 44, y: 20, w: 40, h: 14 },
      { str: 'ventricle', x: 10, y: 46, w: 60, h: 14 },
    ],
    0,
    2
  );
  assert.equal(sel.text, 'Left atrium ventricle');
  assert.equal(sel.rects.length, 2);

  assert.equal(buildImageFilterCss(100, 100), 'none');
  assert.equal(buildImageFilterCss(125, 115), 'brightness(125%) contrast(115%)');
});


test('extractImageBoxesFromOperatorList locates embedded images and skips tiny or full-page boxes', () => {
  const ops = {
    save: PDF_OPS_REF.SAVE,
    restore: PDF_OPS_REF.RESTORE,
    transform: PDF_OPS_REF.TRANSFORM,
    paintImageXObject: PDF_OPS_REF.PAINT_IMAGE_XOBJECT,
    paintInlineImageXObject: PDF_OPS_REF.PAINT_INLINE_IMAGE_XOBJECT,
    paintImageMaskXObject: PDF_OPS_REF.PAINT_IMAGE_MASK_XOBJECT,
  };
  // Standard PDF viewport transform mapping [0..612, 0..792] -> Y-flipped [0..612, 0..792]
  const vpTransform = [1, 0, 0, -1, 0, 792];
  const fnArray = [
    ops.save,
    ops.transform,
    ops.paintImageXObject, // Embedded photo 200x150 at PDF (100, 400)
    ops.restore,
    ops.save,
    ops.transform,
    ops.paintImageMaskXObject, // Tiny 4x4 artifact -> ignored
    ops.restore,
    ops.save,
    ops.transform,
    ops.paintInlineImageXObject, // Full-page background -> ignored
    ops.restore,
  ];
  const argsArray = [
    [],
    [200, 0, 0, 150, 100, 400],
    ['Im0'],
    [],
    [],
    [4, 0, 0, 4, 20, 20],
    ['Mask1'],
    [],
    [],
    [612, 0, 0, 792, 0, 0],
    [{}],
    [],
  ];

  const boxes = extractImageBoxesFromOperatorList(fnArray, argsArray, vpTransform, 612, 792, ops);
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes[0], { x: 100, y: 242, w: 200, h: 150 });
});

test('selectTextSpansInRange merges same-line spans and findNearestSpanIndex locates closest text', () => {
  const spans = [
    { x: 40, y: 100, w: 50, h: 16, str: 'Cardiac' },
    { x: 96, y: 101, w: 60, h: 16, str: 'output' },
    { x: 40, y: 130, w: 80, h: 16, str: 'equals' },
  ];
  const idx = findNearestSpanIndex(spans, { x: 98, y: 108 });
  assert.equal(idx, 1);

  const selection = selectTextSpansInRange(spans, 0, 2);
  assert.equal(selection.text, 'Cardiac output equals');
  assert.equal(selection.rects.length, 2);
  assert.ok(selection.rects[0].w >= 116);
});

test('resizeAreaRectFromCorner clamps to page bounds and builds filter css', () => {
  const resized = resizeAreaRectFromCorner(
    { x: 100, y: 100, w: 120, h: 80 },
    'nw',
    -200,
    -20,
    500,
    700
  );
  assert.equal(resized.x, 0);
  assert.equal(resized.y, 80);
  assert.equal(resized.w, 220);
  assert.equal(resized.h, 100);

  assert.equal(buildImageFilterCss(100, 100), 'none');
  assert.equal(buildImageFilterCss(120, 90), 'brightness(120%) contrast(90%)');
});

test('computePdfTextSpanBox computes accurate screen boxes for upright and rotated PDF text', () => {
  const upright = computePdfTextSpanBox([29.33, 0, 0, -29.33, 64, 82.67], 337, 22, 4 / 3, 28);
  assert.ok(Math.abs(upright.x - 64) < 1);
  assert.ok(upright.y >= 50 && upright.y <= 62);
  assert.ok(upright.w > 400);

  const rotated180 = computePdfTextSpanBox([-29.33, 0, 0, 29.33, 752, 973.33], 337, 22, 4 / 3, 28);
  assert.ok(rotated180.x < 400);
  assert.ok(rotated180.x + rotated180.w <= 753);
  assert.ok(rotated180.y >= 965);
});

test('pdf render scale respects devicePixelRatio * zoom capped at 3x and virtual window stays +/-2 pages', () => {
  assert.equal(PAN_ZOOM_MAX, 4.0);
  assert.equal(MAX_PDF_RENDER_SCALE, 3.0);
  assert.equal(computePdfRenderScale(1, 1.5), 1.5);
  assert.equal(computePdfRenderScale(2, 1.25), 2.5);
  assert.equal(computePdfRenderScale(3, 4.0), 3.0);

  assert.equal(isPageWithinVirtualWindow(5, 7, 2), true);
  assert.equal(isPageWithinVirtualWindow(4, 7, 2), false);
  assert.equal(isPageWithinVirtualWindow(9, 7, 2), true);
  assert.equal(isPageWithinVirtualWindow(10, 7, 2), false);
});

test('themeWallpaper resolves system/light/dark modes, scrim contrast, and FPS blur downgrade', () => {
  assert.equal(resolveIsDark('system', true), true);
  assert.equal(resolveIsDark('system', false), false);
  assert.equal(resolveIsDark('light', true), false);
  assert.equal(resolveIsDark('dark', false), true);
  assert.ok(WALLPAPER_PRESETS.length === 4);
  assert.ok(hexLuminance('#FFFFFF') > 0.95);
  assert.ok(hexLuminance('#000000') < 0.01);

  const glowDark = computeCoverGlowBackground('#D97706', true);
  assert.ok(glowDark.includes('217, 119, 6'));

  const scrim = computeContrastScrimOpacity({ ...DEFAULT_WALLPAPER, kind: 'preset', dim: 10, autoContrast: true }, true, true);
  assert.ok(scrim >= 0.5);

  assert.equal(shouldDegradeBlurForFps(28), true);
  assert.equal(shouldDegradeBlurForFps(58), false);
});

test('widgets catalog includes the supported addable widgets and supports widget operations', () => {
  assert.deepEqual(
    WIDGET_CATALOG.map((widget) => widget.kind),
    ['clock', 'date', 'sticky', 'countdown', 'todo', 'timer']
  );
  const w1 = createHomeWidget('clock', 0);
  const w2 = createHomeWidget('countdown', 1, { targetDate: '2026-12-25', title: 'Finals' });
  const w3 = createHomeWidget('todo', 2);

  let list = [w1, w2, w3];
  list = resizeHomeWidget(list, w1.id, 'large');
  assert.equal(list[0].size, 'large');
  assert.ok(getWidgetGridSpanClass('large').includes('col-span-2'));

  list = reorderHomeWidgets(list, 0, 2);
  assert.equal(list[2].id, w1.id);
  assert.deepEqual(list.map((w) => w.order), [0, 1, 2]);

  const cd = computeCountdownDays('2026-12-25', new Date('2026-12-20T09:00:00').getTime());
  assert.equal(cd.days, 5);
  assert.equal(cd.label, '5d left');

  list = deleteHomeWidget(list, w2.id);
  assert.equal(list.length, 2);
});

test('normalizeWallpaperConfig and normalizeAppSettings fill missing or undefined controlled fields', () => {
  const defaults: AppSettings = {
    id: 'app',
    schemaVersion: 2,
    themeMode: 'system',
    wallpaper: { ...DEFAULT_WALLPAPER },
    widgets: [],
    miniBarDismissedFileId: null,
    fingerDrawsDefault: false,
    shapeSnapEnabled: true,
    lastColor: '#D97706',
    lastPenWidth: 3,
  };

  const wp = normalizeWallpaperConfig({ kind: 'solid', solidHex: '#0F1114' });
  assert.equal(wp.dim, DEFAULT_WALLPAPER.dim);
  assert.equal(wp.blur, 0);
  assert.equal(wp.autoContrast, true);

  const normalized = normalizeAppSettings(
    {
      id: 'app',
      wallpaper: { kind: 'preset', presetId: 'sage-botanical', dim: Number.NaN } as unknown as AppSettings['wallpaper'],
      fingerDrawsDefault: true,
      shapeSnapEnabled: undefined,
      lastPenWidth: Number.NaN,
    },
    defaults
  );
  assert.equal(normalized.wallpaper.dim, DEFAULT_WALLPAPER.dim);
  assert.equal(normalized.wallpaper.blur, 0);
  assert.equal(normalized.wallpaper.autoContrast, true);
  assert.equal(normalized.fingerDrawsDefault, false);
  assert.equal(normalized.shapeSnapEnabled, true);
  assert.equal(normalized.lastPenWidth, 3);
  assert.equal(normalized.lastColor, '#D97706');
  assert.deepEqual(normalized.widgets, []);
});

test('long-press gesture thresholds, delete message, shortcut resolution, and keyboard-aware sheet metrics', () => {
  assert.equal(LONG_PRESS_DELAY_MS, 500);
  assert.equal(LONG_PRESS_MOVE_THRESHOLD_PX, 8);
  assert.equal(DELETE_UNDO_TIMEOUT_MS, 6000);

  assert.equal(hasExceededMoveThreshold(100, 100, 104, 105), false);
  assert.equal(hasExceededMoveThreshold(100, 100, 112, 100), true);
  assert.equal(hasExceededMoveThreshold(100, 100, 106, 106), true);

  assert.equal(
    formatDeleteConfirmMessage('Anatomy'),
    'Delete "Anatomy"? This also deletes everything inside it and cannot be undone.'
  );

  const sampleFiles: StudyFile[] = [
    {
      id: 'f1',
      projectId: 'p1',
      topicId: null,
      title: 'Notes A',
      kind: 'notebook',
      archived: false,
      pageIds: ['pg1'],
      template: 'lined',
      paperColor: 'white',
      sizeId: 'letter',
      lastOpenedAt: 100,
      createdAt: 100,
      updatedAt: 100,
    },
  ];
  assert.equal(computeShortcutTargetState('', sampleFiles).status, 'latest');
  assert.equal(computeShortcutTargetState('f1', sampleFiles).status, 'linked');
  assert.equal(computeShortcutTargetState('deleted-id', sampleFiles).status, 'missing');
  assert.equal(computeShortcutTargetState('deleted-id', sampleFiles).file, null);

  const closedKb = computeBottomSheetMetrics(844, 844, 0, 0.85);
  assert.equal(closedKb.keyboardOffsetPx, 0);
  assert.equal(closedKb.maxHeightPx, Math.floor(844 * 0.85));

  const openKb = computeBottomSheetMetrics(480, 844, 0, 0.85);
  assert.equal(openKb.keyboardOffsetPx, 364);
  assert.equal(openKb.maxHeightPx, 464);
});

test('pageOperations inserts, duplicates, deletes, reorders, and parses page ranges deterministically', async () => {
  const {
    buildInsertedPage,
    insertPagesAt,
    duplicatePageAt,
    removePageAt,
    movePageBetween,
    parsePageRangeSelection,
  } = await import('./pageOperations');

  const p1 = buildInsertedPage({ id: 'pg-1', fileId: 'f1', template: 'blank', width: 816, height: 1056 });
  const p2 = buildInsertedPage({ id: 'pg-2', fileId: 'f1', template: 'lined', width: 816, height: 1056 });
  const pMid = buildInsertedPage({ id: 'pg-mid', fileId: 'f1', template: 'grid', refPage: p1 });

  const afterInsert = insertPagesAt([p1, p2], 1, [pMid]);
  assert.deepEqual(afterInsert.map((p) => p.id), ['pg-1', 'pg-mid', 'pg-2']);
  assert.deepEqual(afterInsert.map((p) => p.order), [0, 1, 2]);
  assert.equal(afterInsert[1].width, 816);

  const afterDup = duplicatePageAt(afterInsert, 0, 'pg-1-copy', 'cp1');
  assert.deepEqual(afterDup.map((p) => p.id), ['pg-1', 'pg-1-copy', 'pg-mid', 'pg-2']);

  const afterMove = movePageBetween(afterDup, 3, 1);
  assert.deepEqual(afterMove.map((p) => p.id), ['pg-1', 'pg-2', 'pg-1-copy', 'pg-mid']);

  const afterRemove = removePageAt(afterMove, 2);
  assert.deepEqual(afterRemove.map((p) => p.id), ['pg-1', 'pg-2', 'pg-mid']);
  assert.equal(removePageAt([p1], 0).length, 1);

  assert.deepEqual(parsePageRangeSelection('1, 3-5, 2', 6), [1, 2, 3, 4, 5]);
});

test('ooxmlExport detects capabilities and mutates DOCX & PPTX ZIP archives while preserving themes/styles', async () => {
  const JSZipMod = await import('jszip');
  const JSZip = JSZipMod.default;
  const {
    applyDocxEditsToArchive,
    applyPptxEditsToArchive,
    getExportCapability,
  } = await import('./ooxmlExport');

  const legacyXlsxFile: StudyFile = {
    id: 'f-xls',
    projectId: null,
    topicId: null,
    title: 'Grades',
    kind: 'pdf',
    archived: false,
    pageIds: ['pg1'],
    originalFormat: 'xlsx',
    originalFileName: 'Grades.xlsx',
    template: 'blank',
    paperColor: 'white',
    sizeId: 'letter',
    lastOpenedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  const capXls = getExportCapability(legacyXlsxFile);
  assert.equal(capXls.isLegacyOrSpreadsheet, true);
  assert.equal(capXls.defaultChoice, 'pdf');
  assert.ok(capXls.warningMessage && capXls.warningMessage.includes('.xlsx'));

  // Test DOCX middle-page insertion preserving existing styles.xml and body paragraphs
  const docxZip = new JSZip();
  docxZip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  docxZip.file('word/styles.xml', '<w:styles><w:style w:styleId="CustomHeading"/></w:styles>');
  docxZip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
  docxZip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Section One</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>Section Two</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
  );

  const docPages: StudyPage[] = [
    {
      id: 'dp1', fileId: 'fd', order: 0, width: 816, height: 1056, template: 'blank', paperColor: 'white', sizeId: 'letter',
      sourceSectionIndex: 0, elements: [], pdfAnnotations: [], updatedAt: 1,
    },
    {
      id: 'dp-ins', fileId: 'fd', order: 1, width: 816, height: 1056, template: 'lined', paperColor: 'white', sizeId: 'letter',
      elements: [], pdfAnnotations: [], updatedAt: 1,
    },
    {
      id: 'dp2', fileId: 'fd', order: 2, width: 816, height: 1056, template: 'blank', paperColor: 'white', sizeId: 'letter',
      sourceSectionIndex: 1, elements: [], pdfAnnotations: [], updatedAt: 1,
    },
  ];
  const docxAssets = new Map([
    ['dp-ins', { textNotes: [{ text: 'Inserted Word Study Note', x: 40, y: 40, w: 300, h: 80 }], fullPagePngBytes: new Uint8Array([137, 80, 78, 71]) }],
  ]);

  await applyDocxEditsToArchive(docxZip, { pages: docPages, assetsByPageId: docxAssets });
  const mutatedDocXml = await docxZip.file('word/document.xml')!.async('string');
  const untouchedStyles = await docxZip.file('word/styles.xml')!.async('string');
  assert.ok(untouchedStyles.includes('CustomHeading'));
  assert.ok(mutatedDocXml.includes('Section One'));
  assert.ok(mutatedDocXml.includes('Inserted Word Study Note'));
  assert.ok(mutatedDocXml.includes('Section Two'));
  assert.ok(mutatedDocXml.indexOf('Section One') < mutatedDocXml.indexOf('Inserted Word Study Note'));
  assert.ok(mutatedDocXml.indexOf('Inserted Word Study Note') < mutatedDocXml.indexOf('Section Two'));
  assert.ok((await docxZip.file('[Content_Types].xml')!.async('string')).includes('Extension="png"'));

  // Test PPTX slide insertion in middle preserving deck theme & slide order
  const pptxZip = new JSZip();
  pptxZip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  pptxZip.file('ppt/theme/theme1.xml', '<a:theme name="MidnightDeck"/>');
  pptxZip.file(
    'ppt/presentation.xml',
    '<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>'
  );
  pptxZip.file(
    'ppt/_rels/presentation.xml.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/></Relationships>'
  );
  pptxZip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Orig Slide 1</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  pptxZip.file('ppt/slides/slide2.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Orig Slide 2</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>');
  pptxZip.file('ppt/slides/_rels/slide1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>');

  const pptPages: StudyPage[] = [
    { id: 'sp1', fileId: 'fp', order: 0, width: 792, height: 445, template: 'blank', paperColor: 'white', sizeId: 'letter', sourceSlideNumber: 1, elements: [], pdfAnnotations: [], updatedAt: 1 },
    { id: 'sp-ins', fileId: 'fp', order: 1, width: 792, height: 445, template: 'blank', paperColor: 'white', sizeId: 'letter', elements: [], pdfAnnotations: [], updatedAt: 1 },
    { id: 'sp2', fileId: 'fp', order: 2, width: 792, height: 445, template: 'blank', paperColor: 'white', sizeId: 'letter', sourceSlideNumber: 2, elements: [], pdfAnnotations: [], updatedAt: 1 },
  ];
  const pptAssets = new Map([
    ['sp-ins', { textNotes: [{ text: 'Inserted Middle Slide', x: 50, y: 50, w: 300, h: 60 }] }],
  ]);

  await applyPptxEditsToArchive(pptxZip, { pages: pptPages, assetsByPageId: pptAssets });
  const outPresXml = await pptxZip.file('ppt/presentation.xml')!.async('string');
  const sldIds = Array.from(outPresXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)).map((m) => m[1]);
  assert.equal(sldIds.length, 3);
  // Slide 1 (rId1) -> Inserted slide (rId3) -> Slide 2 (rId2)
  assert.deepEqual(sldIds, ['rId1', 'rId3', 'rId2']);
  const insertedSlideXml = await pptxZip.file('ppt/slides/slide3.xml')!.async('string');
  assert.ok(insertedSlideXml.includes('Inserted Middle Slide'));
  assert.ok((await pptxZip.file('ppt/theme/theme1.xml')!.async('string')).includes('MidnightDeck'));
});

test('colorUtils safely parses hex/rgb/rgba and rejects transparent or invalid colors without turning black', async () => {
  const { parseCssColor, isTransparentColor, colorToPdfRgb } = await import('./colorUtils');

  assert.equal(isTransparentColor('transparent'), true);
  assert.equal(isTransparentColor('none'), true);
  assert.equal(isTransparentColor('#00000000'), true);
  assert.equal(isTransparentColor('rgba(0, 0, 0, 0)'), true);
  assert.equal(isTransparentColor(''), true);
  assert.equal(parseCssColor('not-a-color'), null);

  const hex3 = parseCssColor('#f90');
  assert.ok(hex3 && hex3.r255 === 255 && hex3.g255 === 153 && hex3.b255 === 0);

  const rgba = parseCssColor('rgba(251, 191, 36, 0.5)');
  assert.ok(rgba && rgba.r255 === 251 && rgba.g255 === 191 && rgba.b255 === 36 && Math.abs(rgba.a - 0.5) < 0.01);

  const fallback = colorToPdfRgb('transparent', '#FACC15');
  assert.equal(fallback.valid, false);
  assert.ok(fallback.r > 0.9 && fallback.g > 0.7);
});

test('exportVerification catches 24x24+ solid black patches while ignoring thin text strokes and dark backgrounds', async () => {
  const { detectAnomalousBlackBlocks, countPdfEmbeddedImages, verifyExportedBlob } = await import('./exportVerification');
  const { PDFDocument } = await import('pdf-lib');
  const JSZipMod = await import('jszip');
  const JSZip = JSZipMod.default;

  const w = 120;
  const h = 120;
  const whiteCanvas = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    whiteCanvas[i * 4] = 255;
    whiteCanvas[i * 4 + 1] = 255;
    whiteCanvas[i * 4 + 2] = 255;
    whiteCanvas[i * 4 + 3] = 255;
  }

  // Draw thin 2px dark line across canvas — must NOT be flagged
  for (let x = 10; x < 100; x++) {
    for (let y = 20; y < 22; y++) {
      const p = (y * w + x) * 4;
      whiteCanvas[p] = 0;
      whiteCanvas[p + 1] = 0;
      whiteCanvas[p + 2] = 0;
    }
  }
  assert.equal(detectAnomalousBlackBlocks(whiteCanvas, w, h).hasBlackAnomaly, false);

  // Draw a 32x32 solid opaque black patch over text/paper — MUST be flagged
  for (let y = 40; y < 72; y++) {
    for (let x = 40; x < 72; x++) {
      const p = (y * w + x) * 4;
      whiteCanvas[p] = 0;
      whiteCanvas[p + 1] = 0;
      whiteCanvas[p + 2] = 0;
      whiteCanvas[p + 3] = 255;
    }
  }
  const flagged = detectAnomalousBlackBlocks(whiteCanvas, w, h);
  assert.equal(flagged.hasBlackAnomaly, true);
  assert.ok(flagged.maxBlackRunPx >= 24);
  assert.equal(detectAnomalousBlackBlocks(whiteCanvas, w, h, { isDarkBackground: true }).hasBlackAnomaly, false);

  // PDF embedded image XObject counter
  const pngBytes = Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83,
    222, 0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0,
    0, 3, 1, 1, 0, 24, 221, 141, 176, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const pdf = await PDFDocument.create();
  const img = await pdf.embedPng(pngBytes);
  const pg = pdf.addPage([400, 400]);
  pg.drawImage(img, { x: 40, y: 40, width: 100, height: 100 });
  const pdfBytes = await pdf.save();
  assert.equal(await countPdfEmbeddedImages(pdfBytes.buffer as ArrayBuffer), 1);

  // OOXML verification on PPTX media
  const zip = new JSZip();
  zip.file('ppt/media/image1.png', pngBytes);
  zip.file('ppt/media/image2.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const res = await verifyExportedBlob({ blob: zipBlob, format: 'pptx', sourceImageCount: 2 });
  assert.equal(res.ok, true);
  assert.equal(res.exportedImageCount, 2);
});

test('ooxmlMedia resolves rels paths, decodes baseline TIFF, updates Content_Types, and strips sourceLabel', async () => {
  const {
    resolveOoxmlRelTarget,
    getRelsPathForPart,
    parseRelsXml,
    detectImageMimeFromBytes,
    decodeTiffToRgba,
    buildVectorGraphicFallbackSvg,
    ensureAllMediaContentTypes,
    stripSourceLabelsFromPage,
  } = await import('./ooxmlMedia');

  assert.equal(getRelsPathForPart('ppt/slides/slide1.xml'), 'ppt/slides/_rels/slide1.xml.rels');
  assert.equal(resolveOoxmlRelTarget('ppt/slides/slide1.xml', '../media/image1.png'), 'ppt/media/image1.png');

  const rels = parseRelsXml(
    '<Relationships><Relationship Id="rId1" Type="image" Target="../media/chart.png"/></Relationships>',
    'ppt/slides/slide1.xml'
  );
  assert.equal(rels.get('rId1')?.resolvedPath, 'ppt/media/chart.png');

  assert.equal(detectImageMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(detectImageMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])), 'image/jpeg');
  assert.equal(detectImageMimeFromBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), 'image/svg+xml');

  // Build synthetic little-endian 2x1 RGB uncompressed baseline TIFF
  const tiff = new Uint8Array(128);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49; // II
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true); // IFD at 8
  dv.setUint16(8, 7, true); // 7 entries
  const writeTag = (idx: number, tag: number, type: number, count: number, val: number) => {
    const p = 10 + idx * 12;
    dv.setUint16(p, tag, true);
    dv.setUint16(p + 2, type, true);
    dv.setUint32(p + 4, count, true);
    dv.setUint32(p + 8, val, true);
  };
  writeTag(0, 256, 4, 1, 2); // Width = 2
  writeTag(1, 257, 4, 1, 1); // Height = 1
  writeTag(2, 259, 3, 1, 1); // Compression = 1 (none)
  writeTag(3, 262, 3, 1, 2); // Photometric = 2 (RGB)
  writeTag(4, 273, 4, 1, 100); // StripOffsets = 100
  writeTag(5, 277, 3, 1, 3); // SamplesPerPixel = 3
  writeTag(6, 279, 4, 1, 6); // StripByteCounts = 6
  // Pixel 0 = red, Pixel 1 = blue
  tiff.set([220, 10, 20, 10, 40, 240], 100);
  const decodedTiff = decodeTiffToRgba(tiff);
  assert.ok(decodedTiff);
  assert.equal(decodedTiff.width, 2);
  assert.equal(decodedTiff.height, 1);
  assert.equal(decodedTiff.rgba[0], 220);
  assert.equal(decodedTiff.rgba[6], 240);

  const svg = buildVectorGraphicFallbackSvg('diagram1.emf', 'Embedded Diagram');
  assert.ok(svg.includes('<svg') && svg.includes('diagram1.emf'));

  const ct = ensureAllMediaContentTypes(
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
    ['ppt/media/a.png', 'ppt/media/b.jpeg', 'ppt/media/c.svg']
  );
  assert.ok(ct.includes('Extension="png"') && ct.includes('Extension="jpeg"') && ct.includes('Extension="svg"'));

  const dirtyPage: StudyPage = {
    id: 'pg-clean-test',
    fileId: 'f1',
    order: 0,
    width: 816,
    height: 1056,
    template: 'blank',
    paperColor: 'white',
    sizeId: 'letter',
    elements: [
      {
        id: 't1',
        type: 'text',
        x: 10,
        y: 10,
        w: 100,
        h: 40,
        rotation: 0,
        text: 'Hello',
        fontChip: 'sans',
        fontSize: 16,
        bold: false,
        italic: false,
        underline: false,
        align: 'left',
        color: '#111827',
        bgColor: 'transparent',
        preset: 'body',
        sourceLabel: 'From: Old Doc, page 2',
        zIndex: 1,
        locked: true,
      },
    ],
    pdfAnnotations: [],
    updatedAt: 1,
  };
  const cleaned = stripSourceLabelsFromPage(dirtyPage);
  assert.equal(cleaned.elements[0].type === 'text' ? cleaned.elements[0].sourceLabel : 'err', undefined);
});

test('ooxmlExport preserves self-closing Relationships, multiple media Content_Types, and avoids double DOCX page breaks', async () => {
  const JSZipMod = await import('jszip');
  const JSZip = JSZipMod.default;
  const { applyDocxEditsToArchive, applyPptxEditsToArchive } = await import('./ooxmlExport');

  // DOCX with consecutive inserted pages and self-closing <Relationships .../>
  const docxZip = new JSZip();
  docxZip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  docxZip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
  docxZip.file('word/media/pic1.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  docxZip.file(
    'word/document.xml',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Start</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
  );

  const pages: StudyPage[] = [
    { id: 'd1', fileId: 'f', order: 0, width: 816, height: 1056, template: 'blank', paperColor: 'white', sizeId: 'letter', sourceSectionIndex: 0, elements: [], pdfAnnotations: [], updatedAt: 1 },
    { id: 'd2', fileId: 'f', order: 1, width: 816, height: 1056, template: 'blank', paperColor: 'white', sizeId: 'letter', elements: [], pdfAnnotations: [], updatedAt: 1 },
    { id: 'd3', fileId: 'f', order: 2, width: 816, height: 1056, template: 'blank', paperColor: 'white', sizeId: 'letter', elements: [], pdfAnnotations: [], updatedAt: 1 },
  ];
  const assets = new Map([
    ['d2', { textNotes: [{ text: 'Inserted A', x: 20, y: 20, w: 200, h: 40 }], fullPagePngBytes: new Uint8Array([137, 80, 78, 71]) }],
    ['d3', { textNotes: [{ text: 'Inserted B', x: 20, y: 20, w: 200, h: 40 }], fullPagePngBytes: new Uint8Array([137, 80, 78, 71]) }],
  ]);
  await applyDocxEditsToArchive(docxZip, { pages, assetsByPageId: assets });
  const relsOut = await docxZip.file('word/_rels/document.xml.rels')!.async('string');
  assert.ok(relsOut.includes('</Relationships>'));
  assert.ok(relsOut.includes('Target="media/sn_page_img_'));
  assert.ok(docxZip.file('word/media/pic1.jpg'));
  const docOut = await docxZip.file('word/document.xml')!.async('string');
  assert.ok(!docOut.includes('<w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p>'));

  // PPTX preserves svg/jpg/png media in [Content_Types].xml
  const pptxZip = new JSZip();
  pptxZip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  pptxZip.file('ppt/media/existing.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  pptxZip.file('ppt/media/diagram.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  pptxZip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>');
  pptxZip.file('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/></Relationships>');
  pptxZip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree/></p:cSld></p:sld>');
  pptxZip.file('ppt/slides/_rels/slide1.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');

  await applyPptxEditsToArchive(pptxZip, {
    pages: [{ id: 's1', fileId: 'fp', order: 0, width: 792, height: 445, template: 'blank', paperColor: 'white', sizeId: 'letter', sourceSlideNumber: 1, elements: [], pdfAnnotations: [], updatedAt: 1 }],
    assetsByPageId: new Map(),
  });
  const ctOut = await pptxZip.file('[Content_Types].xml')!.async('string');
  assert.ok(ctOut.includes('Extension="jpg"') && ctOut.includes('Extension="svg"'));
});

test('pageTurn reading mode defaults, spread geometry, and bounded visible window work cleanly', () => {
  assert.equal(resolveFileReadingMode({ kind: 'notebook' }), 'pageTurn');
  assert.equal(resolveFileReadingMode({ kind: 'notebook' }, { defaultNotebookReadingMode: 'scroll' }), 'scroll');
  assert.equal(resolveFileReadingMode({ kind: 'notebook' }, { defaultNotebookReadingMode: 'pageTurn' }), 'pageTurn');
  assert.equal(resolveFileReadingMode({ kind: 'pdf' }), 'scroll');
  assert.equal(resolveFileReadingMode({ kind: 'scan' }), 'scroll');
  assert.equal(resolveFileReadingMode({ kind: 'photo' }), 'scroll');
  assert.equal(resolveFileReadingMode({ kind: 'notebook', readingMode: 'scroll' }), 'scroll');
  assert.equal(resolveFileReadingMode({ kind: 'pdf', readingMode: 'pageTurn' }), 'pageTurn');

  assert.equal(isSpreadLayout(390, 844), false);
  assert.equal(isSpreadLayout(1280, 800), true);
  assert.equal(isSpreadLayout(800, 900), false);

  assert.deepEqual(getSpreadPageIndices(3, 10, true), [2, 3]);
  assert.deepEqual(getSpreadPageIndices(9, 10, true), [8, 9]);
  assert.deepEqual(getSpreadPageIndices(10, 11, true), [10]);
  assert.deepEqual(getSpreadPageIndices(3, 10, false), [3]);

  assert.deepEqual(getDisplaySpreadSlots([2, 3], 'ltr'), { leftIdx: 2, rightIdx: 3 });
  assert.deepEqual(getDisplaySpreadSlots([2, 3], 'rtl'), { leftIdx: 3, rightIdx: 2 });

  assert.deepEqual(getVisibleWindowIndices(5, 100, false), [3, 4, 5, 6, 7]);
  assert.deepEqual(getVisibleWindowIndices(4, 100, true), [2, 3, 4, 5, 6, 7]);
});

test('pageTurn turn direction, spring completion, lighting, and gesture arbitration prevent accidental turns', () => {
  assert.equal(getTurnDeltaForSide('right', 'ltr', false), 1);
  assert.equal(getTurnDeltaForSide('left', 'ltr', false), -1);
  assert.equal(getTurnDeltaForSide('left', 'rtl', false), 1);
  assert.equal(getTurnDeltaForSide('right', 'rtl', false), -1);

  assert.deepEqual(getStepTargetPageIndex(0, -1, 10, false), { nextIdx: 0, hitBoundary: true });
  assert.deepEqual(getStepTargetPageIndex(9, 1, 10, false), { nextIdx: 9, hitBoundary: true });
  assert.deepEqual(getStepTargetPageIndex(2, 1, 10, true), { nextIdx: 4, hitBoundary: false });

  assert.equal(shouldCompleteTurn(0.5, 0, -1), true);
  assert.equal(shouldCompleteTurn(0.2, 0, -1), false);
  assert.equal(shouldCompleteTurn(0.18, -0.55, -1), true);

  let v = 0.2;
  let vel = 0;
  let settled = false;
  for (let i = 0; i < 120; i++) {
    const s = stepSpring(v, 1, vel, 16);
    v = s.value;
    vel = s.velocity;
    if (s.settled) {
      settled = true;
      break;
    }
  }
  assert.equal(settled, true);
  assert.equal(v, 1);

  assert.equal(detectEdgeZone(10, 800), 'left');
  assert.equal(detectEdgeZone(785, 800), 'right');
  assert.equal(detectEdgeZone(400, 800), 'center');

  const midLight = computeCurlLighting(0.5);
  assert.ok(midLight.underShadowOpacity > 0.4);
  assert.ok(midLight.stickySwayDeg > 3);

  assert.equal(
    classifyPageTurnGesture({
      tool: 'pen',
      pointerType: 'touch',
      fingerDraws: true,
      zoom: 1,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: true,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'draw_or_edit'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'smartPen',
      pointerType: 'touch',
      fingerDraws: true,
      zoom: 1,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: true,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'draw_or_edit'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'pen',
      pointerType: 'pen',
      fingerDraws: false,
      zoom: 1,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: true,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'draw_or_edit'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'pen',
      pointerType: 'touch',
      fingerDraws: false,
      zoom: 1,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: true,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'page_turn_drag'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'hand',
      pointerType: 'touch',
      fingerDraws: false,
      zoom: 2.2,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: false,
      atRightPanLimit: false,
      swipeDx: -40,
    }),
    'pan_zoomed'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'hand',
      pointerType: 'touch',
      fingerDraws: false,
      zoom: 2.2,
      localX: 380,
      viewportWidth: 390,
      hitInteractiveItem: false,
      atLeftPanLimit: false,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'page_turn_drag'
  );
  assert.equal(
    classifyPageTurnGesture({
      tool: 'edit',
      pointerType: 'touch',
      fingerDraws: false,
      zoom: 1,
      localX: 200,
      viewportWidth: 390,
      hitInteractiveItem: true,
      atLeftPanLimit: true,
      atRightPanLimit: true,
      swipeDx: -40,
    }),
    'draw_or_edit'
  );

  const normalized = normalizeAppSettings(undefined, {
    id: 'app',
    schemaVersion: 2,
    themeMode: 'system',
    wallpaper: { ...DEFAULT_WALLPAPER },
    widgets: [],
    miniBarDismissedFileId: null,
    fingerDrawsDefault: false,
    shapeSnapEnabled: true,
    lastColor: '#D97706',
    lastPenWidth: 3,
  });
  assert.equal(normalized.defaultNotebookReadingMode, 'pageTurn');
  assert.equal(normalized.defaultDocumentReadingMode, 'scroll');
  assert.equal(normalized.pageTurnDirection, 'ltr');
  assert.equal(normalized.pageTurnSoundEnabled, false);
  assert.equal(normalized.pageTurnHapticsEnabled, true);
  assert.equal(normalized.performanceMode, false);
});

test('livePageWindow computes exact 5-page and spread+-2 windows, priority order, viewport zoom scope, and fast scroll gating', () => {
  // Exact 5 pages in middle of 300-page PDF (Scroll and single-page Turn)
  assert.deepEqual(
    computeLivePageWindow(150, 300, { readingMode: 'scroll', isSpread: false }),
    [148, 149, 150, 151, 152]
  );
  assert.deepEqual(
    computeLivePageWindow(0, 300, { readingMode: 'scroll', isSpread: false }),
    [0, 1, 2]
  );
  assert.deepEqual(
    computeLivePageWindow(299, 300, { readingMode: 'pageTurn', isSpread: false }),
    [297, 298, 299]
  );
  // Two-page spread: visible spread [10, 11] + 2 pages on each side = 6 pages
  assert.deepEqual(
    computeLivePageWindow(11, 300, { readingMode: 'pageTurn', isSpread: true }),
    [8, 9, 10, 11, 12, 13]
  );

  // Directional priority: active page first, next in travel direction second, backward next, outer last
  assert.deepEqual(orderWindowByPriority([148, 149, 150, 151, 152], 150, 1, false), [150, 151, 152, 149, 148]);
  assert.deepEqual(orderWindowByPriority([148, 149, 150, 151, 152], 150, -1, false), [150, 149, 148, 151, 152]);
  assert.deepEqual(orderWindowByPriority([8, 9, 10, 11, 12, 13], 10, 1, true), [10, 11, 12, 13, 9, 8]);

  // Screen viewport intersection for zoom scoping (only pages intersecting viewport render above 1x)
  const samplePages = Array.from({ length: 10 }, () => ({ height: 1000 }));
  // Zoom 2.5x positioned squarely inside page index 3 (top = 20 + 3 * 1024 = 3092)
  const visibleAtZoom = computeScreenVisiblePageIndices(samplePages, -3200 * 2.5, 2.5, 900, 20, 24);
  assert.deepEqual(visibleAtZoom, [3]);
  assert.equal(resolveEffectivePageRenderZoom(2.5, true), 2.5);
  assert.equal(resolveEffectivePageRenderZoom(2.5, false), 1.0);
  assert.equal(resolveEffectivePageRenderZoom(1.0, true), 1.0);

  // Active page resolution directly from scroll ty
  assert.equal(computeClosestPageIndexForScrollOffset(samplePages, -20, 1.0, 900, 20, 24), 0);
  assert.equal(computeClosestPageIndexForScrollOffset(samplePages, -(20 + 5 * 1024), 1.0, 900, 20, 24), 5);
  assert.equal(computeClosestPageIndexForScrollOffset(samplePages, -20000, 1.0, 900, 20, 24), 9);

  // Fast scroll detection pauses heavy renders during flicks and multi-page runs
  assert.equal(isFastScrollVelocity(0.2, 0), false);
  assert.equal(isFastScrollVelocity(1.5, 0), true);
  assert.equal(isFastScrollVelocity(0.55, 2), true);
});



