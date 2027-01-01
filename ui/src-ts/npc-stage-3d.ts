// SPDX-License-Identifier: Apache-2.0
// Dynamically imported full-body 3D WebGL stage for frameless Colympus NPCs.
// Kept strictly out of up-front JS bundles via dynamic import() in
// npc-stage.client.ts. Held IK props live in the modular npc-props.ts registry.
import {
  ACESFilmicToneMapping,
  type AnimationAction,
  type AnimationClip,
  AnimationMixer,
  Box3,
  CanvasTexture,
  DirectionalLight,
  Group,
  HemisphereLight,
  LoopOnce,
  LoopRepeat,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  SkinnedMesh,
  SRGBColorSpace,
  TextureLoader,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { CHARACTER_NPC_DEFAULTS } from "@colorado-startups/character-kit/game/character-npc";
import {
  createBattleVfxRig,
  resolveBattleVfxId,
  type BattleVfxRig,
} from "./battle-vfx.ts";
import {
  createNpcPropRig,
  isNpcPropId,
  type NpcBones,
  type NpcPropRig,
} from "./npc-props.ts";
import type { NpcMovementMode, NpcMovementsMap } from "./types.ts";

export type { NpcMovementMode, NpcMovementsMap };

export interface NpcStage3DController {
  setPointer(nx: number, ny: number): void;
  celebrate(): void;
  setMovement(mode: NpcMovementMode): void;
  getMovement(): NpcMovementMode;
  getAvailableMovements(): readonly NpcMovementMode[];
  setVisible(visible: boolean): void;
  dispose(): void;
}

const MOVEMENT_MODES: readonly NpcMovementMode[] = ["greeting", "dance", "battle"];
const MOVEMENT_PREFIX_RES: Readonly<Record<NpcMovementMode, RegExp>> = {
  greeting: /^greeting(?:_|\b)/i,
  dance: /^dance(?:_|\b)/i,
  battle: /^battle(?:_|\b)/i,
};

function isNpcMovementMode(value: unknown): value is NpcMovementMode {
  return value === "greeting" || value === "dance" || value === "battle";
}

function parseMovementsDataset(raw: string | undefined): NpcMovementsMap | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as NpcMovementsMap;
  } catch {
    return undefined;
  }
}

export function partitionMovementClips(
  clips: readonly AnimationClip[],
  movementMap?: NpcMovementsMap,
): Record<NpcMovementMode, AnimationClip[]> {
  const validClips =
    clips.length > 1
      ? clips.filter((c) => Number.isFinite(c.duration) && c.duration > 0)
      : [...clips];
  const groups: Record<NpcMovementMode, AnimationClip[]> = {
    greeting: [],
    dance: [],
    battle: [],
  };
  if (validClips.length === 0) return groups;

  if (movementMap) {
    const byName = new Map<string, AnimationClip>();
    for (const clip of validClips) {
      if (clip.name && !byName.has(clip.name)) byName.set(clip.name, clip);
    }
    for (const mode of MOVEMENT_MODES) {
      const ref = movementMap[mode];
      if (!ref) continue;
      const names = Array.isArray(ref) ? ref : [ref];
      for (const name of names) {
        if (typeof name !== "string") continue;
        const matched = byName.get(name);
        if (matched && !groups[mode].includes(matched)) {
          groups[mode].push(matched);
        }
      }
    }
  }

  for (const clip of validClips) {
    const alreadyMapped =
      groups.greeting.includes(clip) ||
      groups.dance.includes(clip) ||
      groups.battle.includes(clip);
    if (alreadyMapped) continue;
    const name = clip.name || "";
    if (MOVEMENT_PREFIX_RES.greeting.test(name)) {
      groups.greeting.push(clip);
    } else if (MOVEMENT_PREFIX_RES.dance.test(name)) {
      groups.dance.push(clip);
    } else if (MOVEMENT_PREFIX_RES.battle.test(name)) {
      groups.battle.push(clip);
    }
  }

  if (
    groups.greeting.length === 0 &&
    groups.dance.length === 0 &&
    groups.battle.length === 0
  ) {
    groups.greeting.push(...validClips);
  }
  return groups;
}

export function computeClipFloorOffsetY(
  clip: AnimationClip | undefined,
  hipsRestY: number,
): number {
  if (!clip || !Number.isFinite(hipsRestY) || hipsRestY <= 0) return 0;
  const tracks = clip.tracks ?? [];
  const hipsTrack = tracks.find((t) => /hips.*\.position$/i.test(t.name || ""));
  if (!hipsTrack || !hipsTrack.values || hipsTrack.values.length < 3) return 0;
  let maxY = -Infinity;
  for (let i = 1; i < hipsTrack.values.length; i += 3) {
    const y = hipsTrack.values[i]!;
    if (Number.isFinite(y) && y > maxY) maxY = y;
  }
  if (!Number.isFinite(maxY)) return 0;
  const drop = hipsRestY - maxY;
  // Only rebase clips whose entire vertical range sits well below standing hip height
  // (e.g., inverted breakdance exports whose origin is shifted down).
  return drop > hipsRestY * 0.25 ? drop : 0;
}

function applyClipFloorOffset(
  clip: AnimationClip,
  hipsRestY: number,
): AnimationClip {
  const offset = computeClipFloorOffsetY(clip, hipsRestY);
  if (offset === 0) return clip;
  const cloned = clip.clone();
  for (const track of cloned.tracks) {
    if (!/hips.*\.position$/i.test(track.name || "")) continue;
    const values = track.values;
    for (let i = 1; i < values.length; i += 3) {
      values[i] = values[i]! + offset;
    }
  }
  return cloned;
}

export function needsLoopCrossfade(clip: AnimationClip | undefined): boolean {
  if (!clip || !Number.isFinite(clip.duration) || clip.duration <= 0.6) return false;
  const tracks = clip.tracks ?? [];
  for (const track of tracks) {
    const name = track.name || "";
    const values = track.values;
    if (!values) continue;
    if (/\.quaternion$/i.test(name) && values.length >= 8) {
      const end = values.length - 4;
      const dot = Math.min(
        1,
        Math.abs(
          values[0]! * values[end]! +
            values[1]! * values[end + 1]! +
            values[2]! * values[end + 2]! +
            values[3]! * values[end + 3]!,
        ),
      );
      const deg = (2 * Math.acos(dot) * 180) / Math.PI;
      if (deg > 12) return true;
    } else if (/hips.*\.position$/i.test(name) && values.length >= 6) {
      const end = values.length - 3;
      const dist = Math.hypot(
        values[end]! - values[0]!,
        values[end + 1]! - values[1]!,
        values[end + 2]! - values[2]!,
      );
      if (dist > 0.04) return true;
    }
  }
  return false;
}

const MAX_PIXEL_RATIO = 2;
const TARGET_HEIGHT = 1.9;
const CAMERA_FOV = 32;
const MAX_YAW_OFFSET = 0.28;
const MAX_PITCH_OFFSET = 0.06;
const CELEBRATE_DURATION = 0.55;
const CLIP_CROSSFADE_SEC = 0.35;
const MIN_PLAYLIST_CLIP_SEC = 2.0;
const MAX_ROOT_DRIFT_X = 0.14;
const MAX_ROOT_DRIFT_Z = 0.1;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function createContactShadowTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 256;
  const texCanvas = document.createElement("canvas");
  texCanvas.width = size;
  texCanvas.height = size;
  const ctx = texCanvas.getContext("2d");
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, size * 0.04, half, half, half);
  grad.addColorStop(0, "rgba(0, 25, 112, 0.34)");
  grad.addColorStop(0.42, "rgba(0, 25, 112, 0.16)");
  grad.addColorStop(0.75, "rgba(0, 25, 112, 0.05)");
  grad.addColorStop(1, "rgba(0, 25, 112, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new CanvasTexture(texCanvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function disposeMaterial(material: { dispose(): void }): void {
  for (const value of Object.values(material)) {
    const tex = value as { isTexture?: boolean; dispose?: () => void } | null | undefined;
    if (tex?.isTexture && typeof tex.dispose === "function") {
      tex.dispose();
    }
  }
  material.dispose();
}

function releaseRenderer(renderer: WebGLRenderer): void {
  renderer.dispose();
  try {
    renderer.getContext()?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    // Ignore context loss errors on torn-down canvases or headless environments.
  }
}

function disposeObject(root: Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as {
      geometry?: { dispose(): void };
      material?: { dispose(): void } | Array<{ dispose(): void }>;
      skeleton?: { dispose(): void };
    };
    mesh.skeleton?.dispose?.();
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) {
      for (const m of mesh.material) disposeMaterial(m);
    } else if (mesh.material) {
      disposeMaterial(mesh.material);
    }
  });
}

function parseFiniteAttr(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function findBone(root: Object3D, pattern: RegExp): Object3D | null {
  let found: Object3D | null = null;
  root.traverse((obj) => {
    if (found) return;
    if (pattern.test(obj.name || "")) {
      found = obj;
    }
  });
  return found;
}

function findHipsBone(root: Object3D): Object3D | null {
  return findBone(root, /hips$|mixamorig:?hips/i);
}

function findFirstSkinnedMesh(root: Object3D): SkinnedMesh | null {
  let found: SkinnedMesh | null = null;
  root.traverse((obj) => {
    if (!found && obj instanceof SkinnedMesh) {
      found = obj;
    }
  });
  return found;
}

function extractNpcBones(root: Object3D): NpcBones {
  return {
    hips: findHipsBone(root),
    spine: findBone(root, /mixamorig:?spine$/i),
    spine1: findBone(root, /mixamorig:?spine1$/i),
    spine2: findBone(root, /mixamorig:?spine2$/i),
    neck: findBone(root, /mixamorig:?neck$/i),
    head: findBone(root, /mixamorig:?head$/i),
    leftShoulder: findBone(root, /mixamorig:?leftshoulder$/i),
    leftArm: findBone(root, /mixamorig:?leftarm$/i),
    leftForeArm: findBone(root, /mixamorig:?leftforearm$/i),
    leftHand: findBone(root, /mixamorig:?lefthand$/i),
    leftHandTip: findBone(root, /mixamorig:?lefthandmiddle4$/i),
    rightShoulder: findBone(root, /mixamorig:?rightshoulder$/i),
    rightArm: findBone(root, /mixamorig:?rightarm$/i),
    rightForeArm: findBone(root, /mixamorig:?rightforearm$/i),
    rightHand: findBone(root, /mixamorig:?righthand$/i),
    rightHandTip: findBone(root, /mixamorig:?righthandmiddle4$/i),
    leftUpLeg: findBone(root, /mixamorig:?leftupleg$/i),
    leftLeg: findBone(root, /mixamorig:?leftleg$/i),
    leftFoot: findBone(root, /mixamorig:?leftfoot$/i),
    leftToeBase: findBone(root, /mixamorig:?lefttoebase$/i),
    rightUpLeg: findBone(root, /mixamorig:?rightupleg$/i),
    rightLeg: findBone(root, /mixamorig:?rightleg$/i),
    rightFoot: findBone(root, /mixamorig:?rightfoot$/i),
    rightToeBase: findBone(root, /mixamorig:?righttoebase$/i),
  };
}

export async function mountNpcStage3D(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  modelUrl: string,
): Promise<NpcStage3DController> {
  const width = Math.max(1, Math.round(canvas.clientWidth || container.clientWidth || 360));
  const height = Math.max(1, Math.round(canvas.clientHeight || container.clientHeight || 420));

  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new Scene();
  const baseYaw = parseFiniteAttr(container.dataset.npcYaw, CHARACTER_NPC_DEFAULTS.baseYaw);
  const cameraY = parseFiniteAttr(container.dataset.npcCameraY, CHARACTER_NPC_DEFAULTS.cameraY);
  const cameraZ = parseFiniteAttr(container.dataset.npcCameraZ, CHARACTER_NPC_DEFAULTS.cameraZ);
  const lookY = parseFiniteAttr(container.dataset.npcLookY, 0.96);

  const camera = new PerspectiveCamera(CAMERA_FOV, width / height, 0.1, 25);
  camera.position.set(0, cameraY, cameraZ);
  camera.lookAt(0, lookY, 0);

  // Sunlit Colorado lighting rig matching the light-mode website ground.
  const hemi = new HemisphereLight(0xf0f7ff, 0xf8eed4, 1.45);
  scene.add(hemi);

  const keyLight = new DirectionalLight(0xfff9ea, 1.9);
  keyLight.position.set(2.2, 3.6, 3.4);
  scene.add(keyLight);

  const rimLight = new DirectionalLight(0xffd100, 0.9);
  rimLight.position.set(-2.6, 2.4, -2.0);
  scene.add(rimLight);

  const fillLight = new DirectionalLight(0xd9e8fc, 0.65);
  fillLight.position.set(-2.0, 1.4, 2.2);
  scene.add(fillLight);

  const pivot = new Group();
  pivot.rotation.y = baseYaw;
  scene.add(pivot);

  // Soft grounded contact shadow tinted Colorado navy (#001970).
  const shadowTexture = createContactShadowTexture();
  const shadowGeo = new PlaneGeometry(1.15, 1.15);
  const shadowMat = new MeshBasicMaterial({
    map: shadowTexture ?? undefined,
    transparent: true,
    opacity: shadowTexture ? 0.82 : 0,
    depthWrite: false,
  });
  const shadowMesh = new Mesh(shadowGeo, shadowMat);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.004;
  scene.add(shadowMesh);

  let disposed = false;
  let contextLost = false;
  let visible = true;
  let docVisible = typeof document === "undefined" ? true : !document.hidden;
  let rafId = 0;
  let lastMs = performance.now();
  let elapsed = 0;
  let targetYaw = baseYaw;
  let targetPitch = 0;
  let celebrateTimer = 0;
  let mixer: AnimationMixer | null = null;
  let movementGroups: Record<NpcMovementMode, AnimationClip[]> = {
    greeting: [],
    dance: [],
    battle: [],
  };
  const actionCache = new Map<
    NpcMovementMode,
    { actions: AnimationAction[]; durations: number[] }
  >();
  let availableMovements: NpcMovementMode[] = [];
  let activeMovement: NpcMovementMode = isNpcMovementMode(container.dataset.npcMovement)
    ? container.dataset.npcMovement
    : "greeting";
  let playlistActions: AnimationAction[] = [];
  let playlistDurations: number[] = [];
  let activeClipIndex = 0;
  let activeClipElapsed = 0;
  let modelRoot: Group | null = null;
  let hipsBone: Object3D | null = null;
  let hipsRestX = 0;
  let hipsRestY = 0;
  let hipsRestZ = 0;
  let hipsRestCaptured = false;
  let propRig: NpcPropRig | null = null;
  let battleVfx: BattleVfxRig | null = null;

  const propAttr = container.dataset.npcProp;
  const propId = isNpcPropId(propAttr) ? propAttr : null;
  const slugAttr =
    container.closest?.("[data-character-npc]")?.getAttribute("data-character-npc") ??
    container.dataset.characterNpc;
  const battleVfxId = resolveBattleVfxId(slugAttr, propAttr);

  const loader = new GLTFLoader();
  // Use HTMLImageElement-backed TextureLoader instead of ImageBitmapLoader so
  // embedded GLB textures decode via img-src blob: without fetch(blob:) against
  // connect-src 'self'.
  loader.register((parser) => {
    const textureLoader = new TextureLoader(parser.options.manager);
    // Override parser.textureLoader so built-in extensions (EXT_texture_webp)
    // decode via img-src blob: instead of ImageBitmapLoader fetch(blob:)
    // against connect-src 'self'.
    (parser as unknown as { textureLoader: TextureLoader }).textureLoader = textureLoader;
    return {
      name: "cs-csp-texture",
      loadTexture(textureIndex: number) {
        const textureDef = parser.json.textures?.[textureIndex];
        const source =
          textureDef?.source ??
          (textureDef?.extensions?.EXT_texture_webp as { source?: number } | undefined)?.source;
        if (source === undefined) return null;
        return parser.loadTextureImage(textureIndex, source, textureLoader);
      },
    };
  });

  let gltf;
  try {
    gltf = await loader.loadAsync(modelUrl);
  } catch (err) {
    shadowGeo.dispose();
    disposeMaterial(shadowMat);
    releaseRenderer(renderer);
    throw err;
  }

  if (disposed) {
    disposeObject(gltf.scene);
    shadowGeo.dispose();
    disposeMaterial(shadowMat);
    releaseRenderer(renderer);
    return {
      setPointer: () => undefined,
      celebrate: () => undefined,
      setMovement: () => undefined,
      getMovement: () => activeMovement,
      getAvailableMovements: () => [],
      setVisible: () => undefined,
      dispose: () => undefined,
    };
  }

  modelRoot = gltf.scene;
  const movementMap = parseMovementsDataset(container.dataset.npcMovements);
  movementGroups = partitionMovementClips(gltf.animations, movementMap);
  availableMovements = MOVEMENT_MODES.filter((mode) => movementGroups[mode].length > 0);
  const hasEmbeddedAnimation = availableMovements.length > 0;
  const skinnedMesh = findFirstSkinnedMesh(modelRoot);
  if (!hasEmbeddedAnimation && propId && skinnedMesh?.skeleton) {
    // Reset cleanly to the symmetrical bind skeleton before procedural IK fallback.
    skinnedMesh.skeleton.pose();
  }

  modelRoot.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(modelRoot);
  const size = new Vector3();
  const center = new Vector3();
  bounds.getSize(size);
  bounds.getCenter(center);

  const scale = size.y > 0.001 ? TARGET_HEIGHT / size.y : 1;
  modelRoot.scale.setScalar(scale);
  modelRoot.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  pivot.add(modelRoot);
  modelRoot.updateMatrixWorld(true);

  const bones = extractNpcBones(modelRoot);
  hipsBone = bones.hips;

  // Capture clean bind-pose local quaternions & hip position for procedural IK loops.
  const bindQuats = new Map<Object3D, Quaternion>();
  for (const b of Object.values(bones)) {
    if (b) bindQuats.set(b, b.quaternion.clone());
  }
  const bindHipsPos = bones.hips ? bones.hips.position.clone() : new Vector3();

  const buildActionsForMode = (mode: NpcMovementMode) => {
    const cached = actionCache.get(mode);
    if (cached) return cached;
    const rawClips = movementGroups[mode];
    const sourceClips =
      rawClips.length === 1 &&
      needsLoopCrossfade(rawClips[0]) &&
      typeof rawClips[0]?.clone === "function"
        ? [rawClips[0]!, rawClips[0]!.clone()]
        : rawClips;
    const durations: number[] = [];
    const actions = sourceClips.map((rawClip) => {
      const clip = applyClipFloorOffset(rawClip, hipsRestY);
      const act = mixer!.clipAction(clip);
      if (sourceClips.length === 1) {
        act.setLoop(LoopRepeat, Infinity);
        act.clampWhenFinished = false;
        durations.push(clip.duration > 0 ? clip.duration : 0);
      } else {
        const rawDur = clip.duration;
        const reps = rawDur > 0 && rawDur < 1.2 ? Math.ceil(MIN_PLAYLIST_CLIP_SEC / rawDur) : 1;
        if (reps > 1) {
          act.setLoop(LoopRepeat, reps);
        } else {
          act.setLoop(LoopOnce, 1);
        }
        act.clampWhenFinished = true;
        durations.push(rawDur * reps);
      }
      return act;
    });
    const entry = { actions, durations };
    actionCache.set(mode, entry);
    return entry;
  };

  if (hasEmbeddedAnimation) {
    // Play real motion-captured animation clip(s) grouped by movement mode
    // (greeting default, dance playlist with crossfades, battle clip).
    mixer = new AnimationMixer(modelRoot);
    if (hipsBone) {
      hipsRestX = hipsBone.position.x;
      hipsRestY = hipsBone.position.y;
      hipsRestZ = hipsBone.position.z;
      hipsRestCaptured = true;
    }
    const initialMode = availableMovements.includes(activeMovement)
      ? activeMovement
      : availableMovements[0]!;
    activeMovement = initialMode;
    container.dataset.npcMovement = activeMovement;
    const entry = buildActionsForMode(activeMovement);
    playlistActions = entry.actions;
    playlistDurations = entry.durations;
    activeClipIndex = 0;
    activeClipElapsed = 0;
    playlistActions[0]!.reset().play();
    mixer.update(0);
    modelRoot.updateMatrixWorld(true);
    const posedBounds = new Box3().setFromObject(modelRoot);
    const posedCenter = new Vector3();
    posedBounds.getCenter(posedCenter);
    modelRoot.position.x -= posedCenter.x;
    modelRoot.position.z -= posedCenter.z;
    modelRoot.position.y -= posedBounds.min.y;
  } else if (propId) {
    const candidate = createNpcPropRig(propId);
    if (candidate.attach(bones, scale, scene, pivot)) {
      propRig = candidate;
    } else {
      candidate.dispose();
    }
  }

  if (battleVfxId) {
    battleVfx = createBattleVfxRig(battleVfxId, {
      scene,
      pivot,
      bones,
      scale,
    });
    battleVfx.setActive(Boolean(mixer) && activeMovement === "battle");
  }

  let maxDriftX = MAX_ROOT_DRIFT_X / (scale > 0.001 ? scale : 1);
  let maxDriftZ = MAX_ROOT_DRIFT_Z / (scale > 0.001 ? scale : 1);
  const syncDriftLimits = () => {
    const isMultiClipGroup = movementGroups[activeMovement].length > 1;
    const driftScale = isMultiClipGroup || activeMovement !== "greeting" ? 0.3 : 1;
    maxDriftX = (MAX_ROOT_DRIFT_X * driftScale) / (scale > 0.001 ? scale : 1);
    maxDriftZ = (MAX_ROOT_DRIFT_Z * driftScale) / (scale > 0.001 ? scale : 1);
  };
  syncDriftLimits();

  let lastAspect = 0;
  let lastWideMode = false;
  const syncMovementCamera = (force = false) => {
    const isMultiClipGroup = movementGroups[activeMovement].length > 1;
    const wide = activeMovement === "dance" || activeMovement === "battle" || isMultiClipGroup;
    const aspect = camera.aspect || width / height || 1;
    if (!force && aspect === lastAspect && wide === lastWideMode) return;
    lastAspect = aspect;
    lastWideMode = wide;
    if (wide) {
      const narrowBoost = aspect < 0.85 ? Math.min(1.22, 0.85 / aspect) : 1;
      camera.position.z = cameraZ * 1.08 * narrowBoost;
    } else {
      camera.position.z = cameraZ;
    }
    camera.lookAt(0, lookY, 0);
  };
  syncMovementCamera(true);

  const resize = () => {
    const w = Math.max(1, Math.round(canvas.clientWidth || container.clientWidth || width));
    const h = Math.max(1, Math.round(canvas.clientHeight || container.clientHeight || height));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    syncMovementCamera(true);
    if (!disposed && !contextLost && !rafId) {
      renderer.render(scene, camera);
    }
  };

  const renderFrame = (nowMs: number) => {
    if (disposed || contextLost || !visible || !docVisible) {
      rafId = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0, (nowMs - lastMs) / 1000));
    lastMs = nowMs;
    elapsed += dt;

    let hopY = 0;
    let celebrateEnergy = 0;
    let celebrateScale = 1;
    if (celebrateTimer > 0) {
      celebrateTimer = Math.max(0, celebrateTimer - dt);
      const p = 1 - celebrateTimer / CELEBRATE_DURATION;
      celebrateEnergy = Math.sin(p * Math.PI);
      hopY += celebrateEnergy * 0.14;
      celebrateScale = 1 + celebrateEnergy * 0.04;
    }

    const lerp = Math.min(1, dt * 7.5);
    pivot.rotation.y += (targetYaw - pivot.rotation.y) * lerp;
    pivot.rotation.x += (targetPitch - pivot.rotation.x) * lerp;
    pivot.position.y = hopY;
    pivot.scale.setScalar(celebrateScale);

    if (mixer) {
      mixer.update(dt);
      if (playlistActions.length > 1) {
        activeClipElapsed += dt;
        const totalDur = playlistDurations[activeClipIndex] ?? 0;
        if (totalDur > 0) {
          const fade = Math.min(CLIP_CROSSFADE_SEC, Math.max(0.08, totalDur * 0.15));
          if (activeClipElapsed >= totalDur - fade) {
            const cur = playlistActions[activeClipIndex]!;
            const nextIndex = (activeClipIndex + 1) % playlistActions.length;
            const next = playlistActions[nextIndex]!;
            next.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
              cur.crossFadeTo(next, fade, false);
              activeClipIndex = nextIndex;
              activeClipElapsed = 0;
            }
        }
      }
      if (hipsBone && hipsRestCaptured) {
        // Clamp horizontal root drift so the dancer stays centered in the card
        // while leaving vertical Y motion free for natural bounces and hops.
        hipsBone.position.x = clamp(hipsBone.position.x, hipsRestX - maxDriftX, hipsRestX + maxDriftX);
        hipsBone.position.z = clamp(hipsBone.position.z, hipsRestZ - maxDriftZ, hipsRestZ + maxDriftZ);
      }
    } else if (propRig && modelRoot) {
      propRig.update({
        t: elapsed,
        celebrateEnergy,
        scale,
        bones,
        bindQuats,
        bindHipsPos,
        pivot,
        modelRoot,
        scene,
      });
    } else {
      pivot.position.y += Math.sin(elapsed * 2.4) * 0.018;
      pivot.rotation.z = Math.sin(elapsed * 1.4) * 0.018;
    }

    if (battleVfx && modelRoot) {
      pivot.updateMatrixWorld(true);
      battleVfx.update(dt, elapsed);
    }

    const shadowScale = Math.max(0.76, 1 - hopY * 0.9) + Math.sin(elapsed * 3.1) * 0.025;
    shadowMesh.scale.setScalar(shadowScale);
    shadowMat.opacity = (shadowTexture ? 0.82 : 0) * Math.max(0.55, 1 - hopY * 1.8);

    syncMovementCamera();
    renderer.render(scene, camera);
    rafId = window.requestAnimationFrame(renderFrame);
  };

  const startLoop = () => {
    if (disposed || contextLost || !visible || !docVisible || rafId) return;
    lastMs = performance.now();
    rafId = window.requestAnimationFrame(renderFrame);
  };

  const stopLoop = () => {
    if (!rafId) return;
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  };

  const onVisibilityChange = () => {
    docVisible = !document.hidden;
    if (docVisible) startLoop();
    else stopLoop();
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    if (disposed) return;
    contextLost = true;
    stopLoop();
    delete container.dataset.npc3dReady;
    container.dataset.npc3dError = "true";
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  canvas.addEventListener("webglcontextlost", onContextLost);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
  }

  if (propRig && modelRoot) {
    propRig.update({
      t: 0,
      celebrateEnergy: 0,
      scale,
      bones,
      bindQuats,
      bindHipsPos,
      pivot,
      modelRoot,
      scene,
    });
  }
  renderer.render(scene, camera);
  delete container.dataset.npc3dError;
  container.dataset.npc3dReady = "true";
  startLoop();

  return {
    setPointer(nx: number, ny: number) {
      const cx = Math.max(-1, Math.min(1, nx));
      const cy = Math.max(-1, Math.min(1, ny));
      targetYaw = baseYaw + cx * MAX_YAW_OFFSET;
      targetPitch = cy * MAX_PITCH_OFFSET;
    },
    celebrate() {
      celebrateTimer = CELEBRATE_DURATION;
    },
    setMovement(mode: NpcMovementMode) {
      if (!mixer || !isNpcMovementMode(mode) || mode === activeMovement) return;
      if (movementGroups[mode].length === 0) return;
      const prevAction = playlistActions[activeClipIndex];
      const nextEntry = buildActionsForMode(mode);
      const nextAction = nextEntry.actions[0]!;
      const prevDur = playlistDurations[activeClipIndex] ?? 0;
      const fade =
        prevDur > 0 ? Math.min(CLIP_CROSSFADE_SEC, Math.max(0.08, prevDur * 0.25)) : CLIP_CROSSFADE_SEC;
      nextAction.reset().setEffectiveTimeScale(1).setEffectiveWeight(1).play();
      if (prevAction && prevAction !== nextAction) {
        prevAction.crossFadeTo(nextAction, fade, false);
      }
      activeMovement = mode;
      container.dataset.npcMovement = mode;
      playlistActions = nextEntry.actions;
      playlistDurations = nextEntry.durations;
      activeClipIndex = 0;
      activeClipElapsed = 0;
      syncDriftLimits();
      syncMovementCamera(true);
      battleVfx?.setActive(mode === "battle");
    },
    getMovement() {
      return activeMovement;
    },
    getAvailableMovements() {
      return [...availableMovements];
    },
    setVisible(nextVisible: boolean) {
      visible = nextVisible;
      if (visible) startLoop();
      else stopLoop();
    },
    dispose() {
      disposed = true;
      stopLoop();
      resizeObserver?.disconnect();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      canvas.removeEventListener("webglcontextlost", onContextLost);
      if (mixer) {
        mixer.stopAllAction();
        mixer = null;
        actionCache.clear();
        playlistActions = [];
        playlistDurations = [];
        activeClipIndex = 0;
        activeClipElapsed = 0;
      }
      if (battleVfx) {
        battleVfx.dispose();
        battleVfx = null;
      }
      if (propRig) {
        propRig.dispose();
        propRig = null;
      }
      if (modelRoot) {
        disposeObject(modelRoot);
        modelRoot = null;
      }
      shadowGeo.dispose();
      disposeMaterial(shadowMat);
      releaseRenderer(renderer);
    },
  };
}
