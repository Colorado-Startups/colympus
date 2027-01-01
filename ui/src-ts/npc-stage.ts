// SPDX-License-Identifier: Apache-2.0
// Lightweight entry controller for the in-app 3D animated character roster stage
// and Guild Hall quest parchment <dialog>. Deliberately avoids any static import
// of `three` or `./npc-stage-3d.ts` so the up-front bundle stays lean and offline
// reduced-motion/low-GPU clients never download the Three.js chunk or GLBs.
import {
  CHARACTER_NPC_DEFAULTS,
  CHARACTER_NPC_SCHEMA_ID,
} from '@colorado-startups/character-kit/game/character-npc';
import type { NpcStage3DController } from './npc-stage-3d.ts';
import type { QuestProgressSnapshot } from './quests.ts';
import type { NpcMovementMode, UiCharacter } from './types.ts';

const MOVEMENT_BUTTONS: ReadonlyArray<{ mode: NpcMovementMode; label: string }> = [
  { mode: 'greeting', label: 'Greet' },
  { mode: 'dance', label: 'Dance' },
  { mode: 'battle', label: 'Battle' },
];

export type StageRenderMode = '3d' | 'reduced-motion' | 'low-gpu' | 'no-webgl';

export interface StageCapabilityResult {
  readonly eligible: boolean;
  readonly mode: StageRenderMode;
  readonly reason: string | null;
}

export interface StageMediaQuery {
  matches: boolean;
  addEventListener?: (type: 'change', listener: (event: { matches: boolean }) => void) => void;
  removeEventListener?: (type: 'change', listener: (event: { matches: boolean }) => void) => void;
}

export interface StageNavigatorInfo {
  readonly deviceMemory?: number;
  readonly hardwareConcurrency?: number;
  readonly connection?: {
    readonly saveData?: boolean;
  };
}

export interface StageWebGLProbe {
  readonly supported: boolean;
  readonly maxTextureSize?: number;
  readonly renderer?: string;
}

export interface HeroStageDeps {
  matchMedia: (query: string) => StageMediaQuery;
  navigatorInfo: () => StageNavigatorInfo;
  probeWebGL: () => StageWebGLProbe;
  loadStage3D: () => Promise<{
    mountNpcStage3D: (
      container: HTMLElement,
      canvas: HTMLCanvasElement,
      modelUrl: string,
    ) => Promise<NpcStage3DController>;
  }>;
  createObserver?: (
    callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void,
    options: IntersectionObserverInit,
  ) => {
    observe(target: Element): void;
    unobserve(target: Element): void;
    disconnect(): void;
  };
}

export interface HeroStageController {
  render(character: UiCharacter, unlocked: boolean, questSnapshot: QuestProgressSnapshot): void;
  setMovement(mode: NpcMovementMode): void;
  celebrate(): void;
  dispose(): void;
}

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|basic render driver/i;
const SVG_NS = 'http://www.w3.org/2000/svg';
const CELEBRATE_MS = 600;
const QUEST_DIALOG_ID = 'npcQuestDialog';
const QUEST_DIALOG_TITLE_ID = 'npcQuestDialogTitle';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function defaultMatchMedia(query: string): StageMediaQuery {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(query);
  }
  return { matches: false };
}

function defaultNavigatorInfo(): StageNavigatorInfo {
  if (typeof navigator === 'undefined') return {};
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean };
  };
  return {
    deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined,
    connection: nav.connection ? { saveData: Boolean(nav.connection.saveData) } : undefined,
  };
}

function defaultProbeWebGL(): StageWebGLProbe {
  if (typeof document === 'undefined') return { supported: false };
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') || canvas.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return { supported: false };
    let maxTextureSize: number | undefined;
    let renderer: string | undefined;
    try {
      const rawMax = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if (typeof rawMax === 'number' && Number.isFinite(rawMax)) {
        maxTextureSize = rawMax;
      }
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        const rawRenderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        if (typeof rawRenderer === 'string') {
          renderer = rawRenderer;
        }
      }
    } catch {
      // Parameter queries are best-effort; keep WebGL support true if context opened.
    } finally {
      try {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // Ignore cleanup errors on probe context.
      }
    }
    return { supported: true, maxTextureSize, renderer };
  } catch {
    return { supported: false };
  }
}

function defaultLoadStage3D() {
  return import('./npc-stage-3d.ts');
}

export function detectStageCapability(deps: Partial<HeroStageDeps> = {}): StageCapabilityResult {
  const mm = deps.matchMedia ?? defaultMatchMedia;
  const nav = (deps.navigatorInfo ?? defaultNavigatorInfo)();
  const probeWebGL = deps.probeWebGL ?? defaultProbeWebGL;

  if (mm('(prefers-reduced-motion: reduce)').matches) {
    return { eligible: false, mode: 'reduced-motion', reason: 'Reduced motion enabled' };
  }

  if (mm('(prefers-reduced-data: reduce)').matches || nav.connection?.saveData === true) {
    return { eligible: false, mode: 'low-gpu', reason: 'Data saver active' };
  }

  if (nav.deviceMemory !== undefined && nav.deviceMemory <= 2) {
    return { eligible: false, mode: 'low-gpu', reason: 'Constrained hardware' };
  }

  if (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2) {
    return { eligible: false, mode: 'low-gpu', reason: 'Constrained hardware' };
  }

  const probe = probeWebGL();
  if (!probe.supported) {
    return { eligible: false, mode: 'no-webgl', reason: 'WebGL unavailable' };
  }

  if (probe.maxTextureSize !== undefined && probe.maxTextureSize < 2048) {
    return { eligible: false, mode: 'low-gpu', reason: 'Low max texture size' };
  }

  if (
    probe.renderer &&
    SOFTWARE_RENDERER_RE.test(probe.renderer) &&
    nav.hardwareConcurrency !== undefined &&
    nav.hardwareConcurrency <= 4
  ) {
    return { eligible: false, mode: 'low-gpu', reason: 'Software WebGL on constrained CPU' };
  }

  return { eligible: true, mode: '3d', reason: null };
}

function modeLabelFor(mode: StageRenderMode | 'poster'): string {
  switch (mode) {
    case '3d':
      return 'Live 3D';
    case 'reduced-motion':
      return 'Static Poster (Reduced Motion)';
    case 'low-gpu':
      return 'Static Poster (Low-GPU)';
    case 'no-webgl':
      return 'Static Poster (No WebGL)';
    default:
      return 'Static Poster';
  }
}

function createQuestMarkSvg(slug: string): SVGElement | HTMLElement {
  if (typeof document.createElementNS !== 'function') {
    const fallback = document.createElement('span');
    fallback.textContent = '!';
    return fallback;
  }
  const gradId = `npc-mark-grad-${slug}`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '34');
  svg.setAttribute('height', '48');
  svg.setAttribute('viewBox', '0 0 44 64');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('focusable', 'false');

  const defs = document.createElementNS(SVG_NS, 'defs');
  const grad = document.createElementNS(SVG_NS, 'linearGradient');
  grad.setAttribute('id', gradId);
  grad.setAttribute('x1', '22');
  grad.setAttribute('y1', '2');
  grad.setAttribute('x2', '22');
  grad.setAttribute('y2', '62');
  grad.setAttribute('gradientUnits', 'userSpaceOnUse');

  const stops: Array<[string, string]> = [
    ['0%', '#FFF4B8'],
    ['48%', '#FFD100'],
    ['100%', '#D99B00'],
  ];
  for (const [offset, color] of stops) {
    const stop = document.createElementNS(SVG_NS, 'stop');
    stop.setAttribute('offset', offset);
    stop.setAttribute('stop-color', color);
    grad.appendChild(stop);
  }
  defs.appendChild(grad);
  svg.appendChild(defs);

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M11 6.5C11 4.2 12.9 2.5 15.2 2.5H28.8C31.1 2.5 33 4.2 33 6.5L28.6 39.2C28.3 41.4 26.4 43 24.2 43H19.8C17.6 43 15.7 41.4 15.4 39.2L11 6.5Z',
  );
  path.setAttribute('fill', `url(#${gradId})`);
  path.setAttribute('stroke', '#001970');
  path.setAttribute('stroke-width', '3');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);

  const dot = document.createElementNS(SVG_NS, 'circle');
  dot.setAttribute('cx', '22');
  dot.setAttribute('cy', '54');
  dot.setAttribute('r', '6.5');
  dot.setAttribute('fill', `url(#${gradId})`);
  dot.setAttribute('stroke', '#001970');
  dot.setAttribute('stroke-width', '3');
  svg.appendChild(dot);

  return svg;
}

function openDialog(dialog: HTMLDialogElement): void {
  dialog.hidden = false;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

function closeDialog(dialog: HTMLDialogElement): void {
  if (typeof dialog.close === 'function' && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
  dialog.hidden = true;
}

function fillQuestList(
  listEl: HTMLElement,
  character: UiCharacter,
  unlocked: boolean,
  questSnapshot: QuestProgressSnapshot,
): void {
  listEl.replaceChildren();
  for (const quest of character.sampleQuests) {
    const isCompleted = Object.hasOwn(questSnapshot.completed, quest.id);
    const li = document.createElement('li');
    li.className = isCompleted ? 'hero-quest-item is-complete' : 'hero-quest-item';

    const title = document.createElement('span');
    title.className = 'hero-quest-title';
    title.textContent = quest.title;
    li.appendChild(title);

    const meta = document.createElement('span');
    meta.className = 'hero-quest-meta';

    const xp = document.createElement('span');
    xp.className = 'status-chip';
    xp.textContent = `+${quest.xp} XP`;
    meta.appendChild(xp);

    const stateChip = document.createElement('span');
    stateChip.className = isCompleted ? 'status-chip unlocked' : 'status-chip';
    stateChip.textContent = isCompleted ? 'Completed' : unlocked ? 'Available' : 'Sample Preview';
    meta.appendChild(stateChip);

    li.appendChild(meta);
    listEl.appendChild(li);
  }
}

function findNextDeskQuest(character: UiCharacter, questSnapshot: QuestProgressSnapshot) {
  return character.sampleQuests.find(
    (q) => (q.trigger ?? 'desk_turn') === 'desk_turn' && !Object.hasOwn(questSnapshot.completed, q.id),
  );
}

function syncDialogQuestState(
  dialogGiver: HTMLElement | null,
  acceptBtn: HTMLButtonElement | null,
  character: UiCharacter,
  unlocked: boolean,
  questSnapshot: QuestProgressSnapshot,
): void {
  const nextDeskQuest = findNextDeskQuest(character, questSnapshot);
  const hasOpenHandoffQuest = character.sampleQuests.some(
    (q) => q.trigger === 'handoff_complete' && !Object.hasOwn(questSnapshot.completed, q.id),
  );
  const hasOpenRoomActQuest = character.sampleQuests.some(
    (q) => q.trigger === 'room_act' && !Object.hasOwn(questSnapshot.completed, q.id),
  );

  if (acceptBtn) {
    acceptBtn.hidden = !nextDeskQuest;
  }
  if (!dialogGiver) return;
  if (!unlocked) {
    dialogGiver.textContent = 'Sample Mode preview: explore 3D stage and sample replies offline.';
  } else if (nextDeskQuest) {
    dialogGiver.textContent = 'Desk Active: live turns and handoffs award XP.';
  } else if (hasOpenHandoffQuest) {
    dialogGiver.textContent = `Send and complete a live handoff to ${character.name} to finish the remaining quest.`;
  } else if (hasOpenRoomActQuest) {
    dialogGiver.textContent = `Complete the remaining Acts in the 4-Act Chambers Game panel below to earn live room-backed XP with ${character.name}.`;
  } else {
    dialogGiver.textContent = `All quests completed for ${character.name}.`;
  }
}

export function createHeroStageController(
  heroEl: HTMLElement,
  options: {
    onLoadQuest?: (prompt: string, character: UiCharacter) => void;
    deps?: Partial<HeroStageDeps>;
  } = {},
): HeroStageController {
  const deps: HeroStageDeps = {
    matchMedia: options.deps?.matchMedia ?? defaultMatchMedia,
    navigatorInfo: options.deps?.navigatorInfo ?? defaultNavigatorInfo,
    probeWebGL: options.deps?.probeWebGL ?? defaultProbeWebGL,
    loadStage3D: options.deps?.loadStage3D ?? defaultLoadStage3D,
    createObserver: options.deps?.createObserver,
  };

  const motionQuery = deps.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = motionQuery.matches;
  let disposed = false;
  let mountGeneration = 0;
  let bootingGen: number | null = null;
  let userPaused = false;
  let activeMovement: NpcMovementMode = 'greeting';
  let activeSlug: string | null = null;
  let celebrateTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: NpcStage3DController | null = null;
  let activeObserver: { disconnect(): void } | null = null;
  let activeStageEl: HTMLElement | null = null;
  let activeActorBtn: HTMLElement | null = null;
  let activePauseBtn: HTMLButtonElement | null = null;
  let activeMovesGroup: HTMLElement | null = null;
  let activeMoveButtons: HTMLButtonElement[] = [];
  let activeModePill: HTMLElement | null = null;
  let activeCanvasEl: HTMLCanvasElement | null = null;
  let activeQuestListEl: HTMLElement | null = null;
  let activeDialogQuestListEl: HTMLElement | null = null;
  let activeDialogGiverEl: HTMLElement | null = null;
  let activeAcceptBtn: HTMLButtonElement | null = null;
  let lastRendered: { character: UiCharacter; unlocked: boolean; questSnapshot: QuestProgressSnapshot } | null = null;
  let domCleanups: Array<() => void> = [];

  const clearCelebrateTimer = () => {
    if (celebrateTimer !== null) {
      clearTimeout(celebrateTimer);
      celebrateTimer = null;
    }
  };

  const disposeActive3D = () => {
    activeObserver?.disconnect();
    activeObserver = null;
    if (activeController) {
      activeController.dispose();
      activeController = null;
    }
    if (activeActorBtn) {
      delete activeActorBtn.dataset.npc3dReady;
    }
  };

  const teardownDom = () => {
    clearCelebrateTimer();
    disposeActive3D();
    for (const fn of domCleanups) fn();
    domCleanups = [];
    activeStageEl = null;
    activeActorBtn = null;
    activePauseBtn = null;
    activeMovesGroup = null;
    activeMoveButtons = [];
    activeModePill = null;
    activeCanvasEl = null;
    activeQuestListEl = null;
    activeDialogQuestListEl = null;
    activeDialogGiverEl = null;
    activeAcceptBtn = null;
  };

  const syncMoveButtons = (mode: NpcMovementMode) => {
    for (const btn of activeMoveButtons) {
      btn.setAttribute('aria-pressed', btn.dataset.npcMove === mode ? 'true' : 'false');
    }
    if (activeActorBtn) {
      activeActorBtn.dataset.npcMovement = mode;
    }
  };

  const applyFallbackVisual = (mode: StageRenderMode | 'poster') => {
    if (activeStageEl) {
      activeStageEl.dataset.npcRenderMode = mode;
    }
    if (activeModePill) {
      activeModePill.textContent = modeLabelFor(mode);
    }
    if (activePauseBtn) {
      activePauseBtn.hidden = true;
      activePauseBtn.setAttribute('aria-pressed', 'false');
      activePauseBtn.textContent = 'Pause motion';
    }
    if (activeMovesGroup) {
      activeMovesGroup.hidden = true;
    }
  };

  const boot3D = async (
    gen: number,
    character: UiCharacter,
    actorBtn: HTMLElement,
    canvas: HTMLCanvasElement,
    stageEl: HTMLElement,
    pauseBtn: HTMLButtonElement,
    modePill: HTMLElement,
  ) => {
    if (disposed || gen !== mountGeneration || reduceMotion || userPaused) return;
    if (activeController || bootingGen === gen) return;
    bootingGen = gen;
    try {
      const mod = await deps.loadStage3D();
      if (disposed || gen !== mountGeneration || reduceMotion || userPaused || activeController) return;
      const ctrl = await mod.mountNpcStage3D(actorBtn, canvas, character.stage.model);
      if (disposed || gen !== mountGeneration || reduceMotion || activeController) {
        ctrl.dispose();
        if (!activeController) delete actorBtn.dataset.npc3dReady;
        return;
      }
      activeController = ctrl;
      ctrl.setMovement?.(activeMovement);
      const resolvedMove = ctrl.getMovement?.() ?? activeMovement;
      activeMovement = resolvedMove;
      ctrl.setVisible(!userPaused);
      actorBtn.dataset.npc3dReady = 'true';
      stageEl.dataset.npcRenderMode = '3d';
      modePill.textContent = modeLabelFor('3d');
      pauseBtn.hidden = false;
      pauseBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
      pauseBtn.textContent = userPaused ? 'Resume motion' : 'Pause motion';
      if (activeMovesGroup && !reduceMotion) {
        activeMovesGroup.hidden = false;
        syncMoveButtons(resolvedMove);
      }
    } catch {
      if (disposed || gen !== mountGeneration) return;
      delete actorBtn.dataset.npc3dReady;
      actorBtn.dataset.npc3dError = 'true';
      applyFallbackVisual('poster');
    } finally {
      if (bootingGen === gen) bootingGen = null;
    }
  };

  const triggerCelebrate = () => {
    if (disposed || reduceMotion || userPaused || !activeActorBtn) return;
    activeActorBtn.dataset.npcCelebrate = 'true';
    activeController?.celebrate();
    clearCelebrateTimer();
    celebrateTimer = setTimeout(() => {
      if (activeActorBtn) {
        delete activeActorBtn.dataset.npcCelebrate;
      }
      celebrateTimer = null;
    }, CELEBRATE_MS);
  };

  const handleMotionChange = (event: { matches: boolean }) => {
    reduceMotion = event.matches;
    if (reduceMotion) {
      mountGeneration += 1;
      disposeActive3D();
      applyFallbackVisual('reduced-motion');
    } else if (lastRendered && !disposed) {
      render(lastRendered.character, lastRendered.unlocked, lastRendered.questSnapshot);
    }
  };
  motionQuery.addEventListener?.('change', handleMotionChange);

  const render = (
    character: UiCharacter,
    unlocked: boolean,
    questSnapshot: QuestProgressSnapshot,
  ) => {
    if (disposed) return;

    if (
      lastRendered &&
      lastRendered.character.slug === character.slug &&
      lastRendered.unlocked === unlocked &&
      activeQuestListEl &&
      activeDialogQuestListEl &&
      activeStageEl?.dataset.npcRenderMode !== 'reduced-motion'
    ) {
      lastRendered = { character, unlocked, questSnapshot };
      fillQuestList(activeQuestListEl, character, unlocked, questSnapshot);
      fillQuestList(activeDialogQuestListEl, character, unlocked, questSnapshot);
      syncDialogQuestState(activeDialogGiverEl, activeAcceptBtn, character, unlocked, questSnapshot);
      return;
    }

    if (activeSlug !== character.slug) {
      activeSlug = character.slug;
      activeMovement = character.stage.defaultMovement ?? 'greeting';
    }

    lastRendered = { character, unlocked, questSnapshot };
    mountGeneration += 1;
    const gen = mountGeneration;
    teardownDom();

    const capability = reduceMotion
      ? { eligible: false, mode: 'reduced-motion' as const, reason: 'Reduced motion enabled' }
      : detectStageCapability(deps);
    const initialMode: StageRenderMode | 'poster' = capability.eligible ? 'poster' : capability.mode;
    const unlockState = unlocked ? 'unlocked' : 'locked';

    heroEl.className = 'hero-card hero-card--stage';
    heroEl.dataset.characterSlug = character.slug;
    heroEl.dataset.unlockState = unlockState;

    // 1. Frameless 3D / Poster Stage column
    const stageEl = document.createElement('div');
    stageEl.className = 'npc-stage';
    stageEl.dataset.characterNpc = character.slug;
    stageEl.dataset.npcSchema = character.stage.npc?.schema ?? CHARACTER_NPC_SCHEMA_ID;
    stageEl.dataset.unlockState = unlockState;
    stageEl.dataset.npcRenderMode = initialMode;
    stageEl.setAttribute('role', 'group');
    stageEl.setAttribute('aria-label', `Interactive 3D scene of ${character.name}, ${character.title}`);

    const actorBtn = document.createElement('button');
    actorBtn.type = 'button';
    actorBtn.className = 'npc-stage__actor';
    actorBtn.setAttribute('aria-haspopup', 'dialog');
    actorBtn.setAttribute('aria-controls', QUEST_DIALOG_ID);
    actorBtn.dataset.npcOpen = 'true';
    actorBtn.dataset.npcModel = character.stage.model;
    actorBtn.dataset.npcProp = character.stage.prop;
    actorBtn.dataset.npcYaw = String(character.stage.baseYaw ?? CHARACTER_NPC_DEFAULTS.baseYaw);
    actorBtn.dataset.npcCameraY = String(character.stage.cameraY ?? CHARACTER_NPC_DEFAULTS.cameraY);
    actorBtn.dataset.npcCameraZ = String(character.stage.cameraZ ?? CHARACTER_NPC_DEFAULTS.cameraZ);
    actorBtn.dataset.npcLookY = String(character.stage.lookY ?? 0.96);
    actorBtn.dataset.npcMovement = activeMovement;
    if (character.stage.movements) {
      actorBtn.dataset.npcMovements = JSON.stringify(character.stage.movements);
    }

    const questMark = document.createElement('span');
    questMark.className = 'npc-stage__quest-mark';
    questMark.setAttribute('aria-hidden', 'true');
    questMark.appendChild(createQuestMarkSvg(character.slug) as unknown as Node);
    actorBtn.appendChild(questMark);

    const viewport = document.createElement('span');
    viewport.className = 'npc-stage__viewport';

    const canvas = document.createElement('canvas');
    canvas.className = 'npc-stage__canvas';
    canvas.setAttribute('aria-hidden', 'true');
    viewport.appendChild(canvas);

    const poster = document.createElement('img');
    poster.className = 'npc-stage__fallback';
    poster.src = character.stage.poster;
    poster.alt = '';
    poster.setAttribute('aria-hidden', 'true');
    poster.width = 180;
    poster.height = 180;
    viewport.appendChild(poster);
    actorBtn.appendChild(viewport);

    if (!unlocked) {
      const lockBadge = document.createElement('span');
      lockBadge.className = 'npc-stage__lock-badge';
      lockBadge.textContent = 'Sample Preview · Locked';
      actorBtn.appendChild(lockBadge);
    }

    const plate = document.createElement('span');
    plate.className = 'npc-stage__plate';
    const plateName = document.createElement('span');
    plateName.className = 'npc-stage__name';
    plateName.textContent = character.name;
    const plateHint = document.createElement('span');
    plateHint.className = 'npc-stage__hint';
    plateHint.textContent = unlocked ? 'Open Guild Quests' : 'Preview Quests (Sample Mode)';
    plate.appendChild(plateName);
    plate.appendChild(plateHint);
    actorBtn.appendChild(plate);

    stageEl.appendChild(actorBtn);

    const controls = document.createElement('div');
    controls.className = 'npc-stage__controls';

    let movesGroup: HTMLElement | null = null;
    const moveButtons: HTMLButtonElement[] = [];
    if (character.stage.movements) {
      movesGroup = document.createElement('div');
      movesGroup.className = 'npc-stage__moves';
      movesGroup.setAttribute('role', 'group');
      movesGroup.setAttribute('aria-label', `Choose movement for ${character.name}`);
      movesGroup.dataset.npcMoves = 'true';
      movesGroup.hidden = true;
      for (const item of MOVEMENT_BUTTONS) {
        if (!character.stage.movements[item.mode]) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-ghost npc-stage__move';
        btn.dataset.npcMove = item.mode;
        btn.setAttribute('aria-pressed', activeMovement === item.mode ? 'true' : 'false');
        btn.textContent = item.label;
        movesGroup.appendChild(btn);
        moveButtons.push(btn);
      }
      if (moveButtons.length > 0) {
        controls.appendChild(movesGroup);
      } else {
        movesGroup = null;
      }
    }

    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.className = 'btn btn-ghost npc-stage__pause';
    pauseBtn.dataset.npcPause = 'true';
    const showPausedResume = capability.eligible && userPaused;
    pauseBtn.setAttribute('aria-pressed', showPausedResume ? 'true' : 'false');
    pauseBtn.textContent = showPausedResume ? 'Resume motion' : 'Pause motion';
    pauseBtn.hidden = !showPausedResume;
    if (showPausedResume) {
      stageEl.dataset.npcPaused = 'true';
    }
    controls.appendChild(pauseBtn);

    const modePill = document.createElement('span');
    modePill.className = 'npc-stage__mode-pill';
    modePill.dataset.npcModeLabel = 'true';
    modePill.textContent = modeLabelFor(initialMode);
    controls.appendChild(modePill);

    stageEl.appendChild(controls);

    // 2. Hero Details & Quests column
    const detailsEl = document.createElement('div');
    detailsEl.className = 'hero-details';

    const headRow = document.createElement('div');
    headRow.className = 'hero-head-row';

    const title = document.createElement('h2');
    title.className = 'hero-title';
    title.textContent = `${character.name} · ${character.title}`;
    headRow.appendChild(title);

    const statusPill = document.createElement('span');
    statusPill.className = unlocked ? 'pill pill-shields' : 'pill pill-locked';
    statusPill.textContent = unlocked ? 'Desk Active' : 'Sample Mode · Locked';
    headRow.appendChild(statusPill);
    detailsEl.appendChild(headRow);

    const domain = document.createElement('p');
    domain.className = 'hero-domain';
    domain.textContent = `${character.role} · ${character.domain}`;
    detailsEl.appendChild(domain);

    const questList = document.createElement('ul');
    questList.className = 'hero-quests';
    fillQuestList(questList, character, unlocked, questSnapshot);
    detailsEl.appendChild(questList);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'hero-actions';

    const openScrollBtn = document.createElement('button');
    openScrollBtn.type = 'button';
    openScrollBtn.className = 'btn btn-secondary';
    openScrollBtn.dataset.npcOpen = 'true';
    openScrollBtn.setAttribute('aria-haspopup', 'dialog');
    openScrollBtn.setAttribute('aria-controls', QUEST_DIALOG_ID);
    openScrollBtn.textContent = 'Open Quest Scroll';
    actionsRow.appendChild(openScrollBtn);
    detailsEl.appendChild(actionsRow);

    const DEFAULT_DISCLOSURE = 'Hero Agent powered by AI (not a person). Can make mistakes; review and approve outbound actions.';
    const HUMAN_REVIEW_REMINDER = 'Can make mistakes; review and approve outbound actions.';
    const customDisclosure = character.stage.npc?.disclosure?.trim();
    const disclosureText = !customDisclosure
      ? DEFAULT_DISCLOSURE
      : /review\s+and\s+approve\s+outbound\s+actions/i.test(customDisclosure)
        ? customDisclosure
        : `${customDisclosure} ${HUMAN_REVIEW_REMINDER}`;
    const disclosure = document.createElement('p');
    disclosure.className = 'hero-disclosure';
    disclosure.textContent = disclosureText;
    detailsEl.appendChild(disclosure);

    // 3. Quest Parchment <dialog>
    const dialog = document.createElement('dialog') as HTMLDialogElement;
    dialog.id = QUEST_DIALOG_ID;
    dialog.className = 'npc-parchment';
    dialog.dataset.npcDialog = 'true';
    dialog.hidden = true;
    dialog.setAttribute('aria-labelledby', QUEST_DIALOG_TITLE_ID);

    const sheet = document.createElement('div');
    sheet.className = 'npc-parchment__sheet';

    const dialogHead = document.createElement('div');
    dialogHead.className = 'npc-parchment__head';

    const seal = document.createElement('div');
    seal.className = 'npc-parchment__seal';
    seal.setAttribute('aria-hidden', 'true');
    seal.textContent = '!';
    dialogHead.appendChild(seal);

    const dialogAvatar = document.createElement('img');
    dialogAvatar.className = 'npc-parchment__avatar';
    dialogAvatar.src = character.avatar;
    dialogAvatar.alt = `${character.name} portrait`;
    dialogAvatar.width = 64;
    dialogAvatar.height = 64;
    dialogHead.appendChild(dialogAvatar);

    const dialogMeta = document.createElement('div');
    dialogMeta.className = 'npc-parchment__meta';

    const badge = document.createElement('p');
    badge.className = 'npc-parchment__badge';
    badge.textContent = character.stage.questBadge ?? 'Guild Hall Quest';
    dialogMeta.appendChild(badge);

    const dialogTitle = document.createElement('h3');
    dialogTitle.id = QUEST_DIALOG_TITLE_ID;
    dialogTitle.className = 'npc-parchment__title';
    dialogTitle.textContent = `${character.name}: ${character.title}`;
    dialogMeta.appendChild(dialogTitle);

    const dialogGiver = document.createElement('p');
    dialogGiver.className = 'npc-parchment__giver';
    dialogGiver.textContent = unlocked
      ? 'Desk Active: live turns and handoffs award XP.'
      : 'Sample Mode preview: explore 3D stage and sample replies offline.';
    dialogMeta.appendChild(dialogGiver);
    dialogHead.appendChild(dialogMeta);
    sheet.appendChild(dialogHead);

    const dialogQuestList = document.createElement('ul');
    dialogQuestList.className = 'hero-quests npc-parchment__quests';
    fillQuestList(dialogQuestList, character, unlocked, questSnapshot);
    sheet.appendChild(dialogQuestList);

    const dialogDisclosure = document.createElement('p');
    dialogDisclosure.className = 'hero-disclosure';
    dialogDisclosure.textContent = disclosureText;
    sheet.appendChild(dialogDisclosure);

    const dialogActions = document.createElement('div');
    dialogActions.className = 'npc-parchment__actions';

    const acceptBtn = document.createElement('button');
    acceptBtn.type = 'button';
    acceptBtn.className = 'btn btn-primary';
    acceptBtn.dataset.npcAccept = 'true';
    acceptBtn.textContent = 'Load Quest in Desk';
    dialogActions.appendChild(acceptBtn);
    syncDialogQuestState(dialogGiver, acceptBtn, character, unlocked, questSnapshot);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-ghost';
    closeBtn.dataset.npcClose = 'true';
    closeBtn.textContent = 'Close';
    dialogActions.appendChild(closeBtn);
    sheet.appendChild(dialogActions);

    dialog.appendChild(sheet);

    // Mount into #activeHero (preserving MutationObserver childList notifications).
    heroEl.replaceChildren(stageEl, detailsEl, dialog);

    activeStageEl = stageEl;
    activeActorBtn = actorBtn;
    activePauseBtn = pauseBtn;
    activeMovesGroup = movesGroup;
    activeMoveButtons = moveButtons;
    activeModePill = modePill;
    activeCanvasEl = canvas;
    activeQuestListEl = questList;
    activeDialogQuestListEl = dialogQuestList;
    activeDialogGiverEl = dialogGiver;
    activeAcceptBtn = acceptBtn;

    // Bind interaction handlers.
    let lastTrigger: HTMLElement | null = null;
    const handleOpen = (event: Event) => {
      const candidate = event.currentTarget as HTMLElement | null;
      lastTrigger = candidate && typeof candidate.focus === 'function' ? candidate : null;
      triggerCelebrate();
      openDialog(dialog);
    };
    const handleClose = () => {
      closeDialog(dialog);
      lastTrigger?.focus?.();
    };
    const handleAccept = () => {
      const currentSnapshot = lastRendered?.questSnapshot ?? questSnapshot;
      const nextQuest = findNextDeskQuest(character, currentSnapshot);
      triggerCelebrate();
      closeDialog(dialog);
      if (nextQuest && options.onLoadQuest) {
        options.onLoadQuest(nextQuest.title, character);
      } else {
        lastTrigger?.focus?.();
      }
    };
    const handleDialogClick = (event: Event) => {
      if (event.target === dialog) handleClose();
    };
    const handleDialogCancel = (event: Event) => {
      event.preventDefault?.();
      handleClose();
    };
    const handleDialogKeydown = (event: Event) => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault?.();
        handleClose();
      }
    };
    const handleTogglePause = () => {
      if (reduceMotion) return;
      userPaused = !userPaused;
      pauseBtn.setAttribute('aria-pressed', userPaused ? 'true' : 'false');
      pauseBtn.textContent = userPaused ? 'Resume motion' : 'Pause motion';
      if (userPaused) {
        stageEl.dataset.npcPaused = 'true';
        activeController?.setVisible(false);
      } else {
        delete stageEl.dataset.npcPaused;
        if (activeController) {
          activeController.setVisible(true);
        } else if (capability.eligible && activeCanvasEl) {
          void boot3D(gen, character, actorBtn, activeCanvasEl, stageEl, pauseBtn, modePill);
        }
      }
    };
    const handlePointerMove = (event: Event) => {
      if (reduceMotion || userPaused || !activeController) return;
      const pe = event as PointerEvent;
      const rect = heroEl.getBoundingClientRect?.();
      if (!rect || !rect.width || !rect.height) return;
      const nx = clamp(((pe.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      const ny = clamp(((pe.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      activeController.setPointer(nx, ny);
    };
    const handlePointerLeave = () => {
      activeController?.setPointer(0, 0);
    };

    const selectMovement = (mode: NpcMovementMode) => {
      if (reduceMotion) return;
      activeMovement = mode;
      syncMoveButtons(mode);
      if (userPaused) {
        userPaused = false;
        pauseBtn.setAttribute('aria-pressed', 'false');
        pauseBtn.textContent = 'Pause motion';
        delete stageEl.dataset.npcPaused;
        activeController?.setVisible(true);
      }
      if (activeController) {
        activeController.setMovement?.(mode);
      } else if (capability.eligible && activeCanvasEl) {
        void boot3D(gen, character, actorBtn, activeCanvasEl, stageEl, pauseBtn, modePill);
      }
    };

    const moveClickHandlers: Array<{ btn: HTMLButtonElement; fn: () => void }> = [];
    for (const btn of moveButtons) {
      const mode = btn.dataset.npcMove as NpcMovementMode;
      const fn = () => selectMovement(mode);
      btn.addEventListener('click', fn);
      moveClickHandlers.push({ btn, fn });
    }

    actorBtn.addEventListener('click', handleOpen);
    openScrollBtn.addEventListener('click', handleOpen);
    closeBtn.addEventListener('click', handleClose);
    acceptBtn.addEventListener('click', handleAccept);
    pauseBtn.addEventListener('click', handleTogglePause);
    dialog.addEventListener('click', handleDialogClick);
    dialog.addEventListener('cancel', handleDialogCancel);
    dialog.addEventListener('keydown', handleDialogKeydown);
    heroEl.addEventListener('pointermove', handlePointerMove);
    heroEl.addEventListener('pointerleave', handlePointerLeave);

    domCleanups.push(() => {
      for (const { btn, fn } of moveClickHandlers) {
        btn.removeEventListener('click', fn);
      }
      actorBtn.removeEventListener('click', handleOpen);
      openScrollBtn.removeEventListener('click', handleOpen);
      closeBtn.removeEventListener('click', handleClose);
      acceptBtn.removeEventListener('click', handleAccept);
      pauseBtn.removeEventListener('click', handleTogglePause);
      dialog.removeEventListener('click', handleDialogClick);
      dialog.removeEventListener('cancel', handleDialogCancel);
      dialog.removeEventListener('keydown', handleDialogKeydown);
      heroEl.removeEventListener('pointermove', handlePointerMove);
      heroEl.removeEventListener('pointerleave', handlePointerLeave);
    });

    if (capability.eligible) {
      const observerFactory =
        deps.createObserver ??
        (typeof IntersectionObserver === 'function'
          ? (cb: IntersectionObserverCallback, opts: IntersectionObserverInit) =>
              new IntersectionObserver(cb, opts)
          : undefined);
      if (observerFactory) {
        const obs = observerFactory(
          (entries) => {
            if (disposed || gen !== mountGeneration || reduceMotion) return;
            for (const entry of entries) {
              if (entry.target !== stageEl) continue;
              if (entry.isIntersecting) {
                if (activeController) {
                  activeController.setVisible(!userPaused);
                } else if (!userPaused) {
                  void boot3D(gen, character, actorBtn, canvas, stageEl, pauseBtn, modePill);
                }
              } else {
                activeController?.setVisible(false);
              }
            }
          },
          { rootMargin: '120px 0px', threshold: 0.01 },
        );
        activeObserver = obs;
        obs.observe(stageEl);
      } else if (!userPaused) {
        void boot3D(gen, character, actorBtn, canvas, stageEl, pauseBtn, modePill);
      }
    }
  };

  const setMovement = (mode: NpcMovementMode) => {
    if (disposed || reduceMotion) return;
    if (!lastRendered?.character.stage.movements?.[mode]) {
      return;
    }
    activeMovement = mode;
    syncMoveButtons(mode);
    activeController?.setMovement?.(mode);
  };

  return {
    render,
    setMovement,
    celebrate: triggerCelebrate,
    dispose() {
      if (disposed) return;
      disposed = true;
      mountGeneration += 1;
      motionQuery.removeEventListener?.('change', handleMotionChange);
      teardownDom();
    },
  };
}
