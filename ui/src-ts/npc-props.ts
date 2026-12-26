// SPDX-License-Identifier: Apache-2.0
// Modular IK prop registry for frameless full-body 3D Colympus NPCs.
// Loaded lazily via dynamic import() from npc-stage-3d.ts; never import
// this module from up-front client scripts.
import {
  BoxGeometry,
  CanvasTexture,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
} from "three";

export const NPC_PROP_IDS = [
  "ocarina",
  "ledger",
  "astrolabe",
  "staff",
  "spyglass",
  "scroll",
  "trident",
  "prism",
  "scales",
  "coin",
  "prism_lens",
  "zoetrope",
  "tuning_fork",
  "cittern",
  "speaking_horn",
] as const;

export type NpcPropId = (typeof NPC_PROP_IDS)[number];

export function isNpcPropId(value: string | undefined): value is NpcPropId {
  return value !== undefined && (NPC_PROP_IDS as readonly string[]).includes(value);
}

export interface NpcBones {
  hips: Object3D | null;
  spine: Object3D | null;
  spine1: Object3D | null;
  spine2: Object3D | null;
  neck: Object3D | null;
  head: Object3D | null;
  leftShoulder: Object3D | null;
  leftArm: Object3D | null;
  leftForeArm: Object3D | null;
  leftHand: Object3D | null;
  leftHandTip: Object3D | null;
  rightShoulder: Object3D | null;
  rightArm: Object3D | null;
  rightForeArm: Object3D | null;
  rightHand: Object3D | null;
  rightHandTip: Object3D | null;
  leftUpLeg: Object3D | null;
  leftLeg: Object3D | null;
  leftFoot: Object3D | null;
  leftToeBase: Object3D | null;
  rightUpLeg: Object3D | null;
  rightLeg: Object3D | null;
  rightFoot: Object3D | null;
  rightToeBase: Object3D | null;
}

export interface NpcPropUpdateContext {
  t: number;
  celebrateEnergy: number;
  scale: number;
  bones: NpcBones;
  bindQuats: ReadonlyMap<Object3D, Quaternion>;
  bindHipsPos: Vector3;
  pivot: Object3D;
  modelRoot: Object3D;
  scene: Scene;
}

export interface NpcPropRig {
  id: NpcPropId;
  attach(bones: NpcBones, scale: number, scene: Scene, pivot: Object3D): boolean;
  update(ctx: NpcPropUpdateContext): void;
  dispose(): void;
}

// Brand v5 palette constants.
const COLOR_NAVY = 0x001970;
const COLOR_COBALT = 0x1648c4;
const COLOR_GOLD = 0xffd100;
const COLOR_LINK_BLUE = 0x0568a4;
const COLOR_TEAL = 0x067272;
const COLOR_PARCHMENT = 0xfaf3dd;
const COLOR_WALNUT = 0x3b2a1e;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

// Reusable scratch math objects for per-frame world-space bone deltas & 2-bone IK.
const _qWorld = new Quaternion();
const _qNewWorld = new Quaternion();
const _qParentWorld = new Quaternion();
const _qDelta = new Quaternion();
const _qIdentity = new Quaternion();
const _qBlended = new Quaternion();
const _qPivotEuler = new Quaternion();
const _eulerTmp = new Euler(0, 0, 0, "YXZ");

const _ikA = new Vector3();
const _ikB = new Vector3();
const _ikC = new Vector3();
const _ikT = new Vector3();
const _ikDir = new Vector3();
const _ikPoleVec = new Vector3();
const _ikBendDir = new Vector3();
const _ikBDesired = new Vector3();
const _ikCur = new Vector3();
const _ikTargetDir = new Vector3();
const _ikTipPos = new Vector3();
const _ikEndPos = new Vector3();
const _down = new Vector3(0, -1, 0);
const _xAxis = new Vector3(1, 0, 0);

const _pivotQuat = new Quaternion();
const _pivotQuatInv = new Quaternion();
const _pivotRight = new Vector3();
const _pivotUp = new Vector3();
const _pivotForward = new Vector3();
const _spine2World = new Vector3();
const _leftTarget = new Vector3();
const _rightTarget = new Vector3();
const _centerAim = new Vector3();
const _leftPole = new Vector3();
const _rightPole = new Vector3();
const _propWorld = new Vector3();

export function applyWorldDeltaToBone(bone: Object3D, qWorldDelta: Quaternion): void {
  bone.getWorldQuaternion(_qWorld);
  _qNewWorld.copy(qWorldDelta).multiply(_qWorld);
  if (bone.parent) {
    bone.parent.getWorldQuaternion(_qParentWorld);
    bone.quaternion.copy(_qParentWorld.invert().multiply(_qNewWorld));
  } else {
    bone.quaternion.copy(_qNewWorld);
  }
  bone.updateMatrixWorld(true);
}

/** Rotate a bone relative to the character pivot's frame (+X left, +Y up, +Z forward). */
export function addPivotRotation(
  bone: Object3D | null | undefined,
  pivotWorldQuat: Quaternion,
  pivotWorldQuatInv: Quaternion,
  rx: number,
  ry: number,
  rz: number,
): void {
  if (!bone) return;
  _eulerTmp.set(rx, ry, rz, "YXZ");
  _qPivotEuler.setFromEuler(_eulerTmp);
  _qDelta.copy(pivotWorldQuat).multiply(_qPivotEuler).multiply(pivotWorldQuatInv);
  applyWorldDeltaToBone(bone, _qDelta);
}

/**
 * Coordinate-frame-independent world-space 2-bone analytic IK solver.
 * Aligns upper -> lower -> end so `end` lands on `targetWorld` with elbow
 * bending cleanly toward `poleWorld`, then softly cups `handTip` toward `handAimWorld`.
 */
export function solveTwoBoneIK(
  upper: Object3D,
  lower: Object3D,
  end: Object3D,
  targetWorld: Vector3,
  poleWorld: Vector3,
  handTip?: Object3D | null,
  handAimWorld?: Vector3 | null,
  aimBlend = 0.52,
): void {
  upper.parent?.updateWorldMatrix(true, false);
  upper.updateWorldMatrix(true, true);

  upper.getWorldPosition(_ikA);
  lower.getWorldPosition(_ikB);
  end.getWorldPosition(_ikC);

  const l1 = _ikA.distanceTo(_ikB);
  const l2 = _ikB.distanceTo(_ikC);
  if (l1 < 1e-4 || l2 < 1e-4) return;

  _ikT.subVectors(targetWorld, _ikA);
  const minDist = Math.abs(l1 - l2) + 0.002;
  const maxDist = l1 + l2 - 0.002;
  const d = clamp(_ikT.length(), minDist, maxDist);
  if (_ikT.lengthSq() < 1e-10) return;
  _ikDir.copy(_ikT).normalize();

  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  _ikPoleVec.subVectors(poleWorld, _ikA);
  _ikBendDir.copy(_ikPoleVec).addScaledVector(_ikDir, -_ikPoleVec.dot(_ikDir));
  if (_ikBendDir.lengthSq() < 1e-6) {
    _ikBendDir.copy(_down).addScaledVector(_ikDir, -_ikDir.dot(_down));
  }
  if (_ikBendDir.lengthSq() < 1e-6) {
    _ikBendDir.copy(_xAxis).addScaledVector(_ikDir, -_ikDir.dot(_xAxis));
  }
  _ikBendDir.normalize();

  _ikBDesired.copy(_ikA).addScaledVector(_ikDir, l1 * cosA).addScaledVector(_ikBendDir, l1 * sinA);

  _ikCur.subVectors(_ikB, _ikA);
  _ikTargetDir.subVectors(_ikBDesired, _ikA);
  if (_ikCur.lengthSq() > 1e-8 && _ikTargetDir.lengthSq() > 1e-8) {
    _ikCur.normalize();
    _ikTargetDir.normalize();
    _qDelta.setFromUnitVectors(_ikCur, _ikTargetDir);
    applyWorldDeltaToBone(upper, _qDelta);
  }

  lower.getWorldPosition(_ikB);
  end.getWorldPosition(_ikC);
  _ikCur.subVectors(_ikC, _ikB);
  _ikTargetDir.subVectors(targetWorld, _ikB);
  if (_ikCur.lengthSq() > 1e-8 && _ikTargetDir.lengthSq() > 1e-8) {
    _ikCur.normalize();
    _ikTargetDir.normalize();
    _qDelta.setFromUnitVectors(_ikCur, _ikTargetDir);
    applyWorldDeltaToBone(lower, _qDelta);
  }

  if (handTip && handAimWorld && aimBlend > 0) {
    end.getWorldPosition(_ikEndPos);
    handTip.getWorldPosition(_ikTipPos);
    _ikCur.subVectors(_ikTipPos, _ikEndPos);
    _ikTargetDir.subVectors(handAimWorld, _ikEndPos);
    if (_ikCur.lengthSq() > 1e-6 && _ikTargetDir.lengthSq() > 1e-6) {
      _ikCur.normalize();
      _ikTargetDir.normalize();
      _qDelta.setFromUnitVectors(_ikCur, _ikTargetDir);
      _qBlended.copy(_qIdentity).slerp(_qDelta, aimBlend);
      applyWorldDeltaToBone(end, _qBlended);
    }
  }
}

export function createGlyphTexture(
  glyph: string,
  fill = "#FFD100",
  stroke = "#001970",
  glow = "rgba(255, 209, 0, 0.72)",
): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 128;
  const texCanvas = document.createElement("canvas");
  texCanvas.width = size;
  texCanvas.height = size;
  const ctx = texCanvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  ctx.font = "800 84px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.shadowColor = glow;
  ctx.shadowBlur = 16;
  ctx.lineWidth = 10;
  ctx.strokeStyle = stroke;
  ctx.strokeText(glyph, size / 2, size / 2 + 4);
  ctx.fillStyle = fill;
  ctx.fillText(glyph, size / 2, size / 2 + 4);

  const texture = new CanvasTexture(texCanvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

interface FloatingParticle {
  sprite: Sprite;
  phase: number;
  speed: number;
  driftX: number;
  driftZ: number;
  swayFreq: number;
  swayAmp: number;
  baseScale: number;
}

interface ParticleConfig {
  phase: number;
  speed: number;
  driftX: number;
  driftZ: number;
  swayFreq: number;
  swayAmp: number;
  baseScale: number;
}

interface DisposableBag {
  geometries: Array<{ dispose(): void }>;
  materials: Array<{ dispose(): void }>;
  textures: Array<{ dispose(): void }>;
  particles: FloatingParticle[];
  trackGeo<T extends { dispose(): void }>(g: T): T;
  trackMat<T extends { dispose(): void }>(m: T): T;
  trackTex<T extends { dispose(): void }>(t: T): T;
  addParticles(
    glyphs: Array<{ glyph: string; fill?: string; stroke?: string; glow?: string }>,
    configs: ParticleConfig[],
    scene: Scene,
  ): void;
  disposeAll(group: Object3D): void;
}

function createDisposableBag(): DisposableBag {
  const geometries: Array<{ dispose(): void }> = [];
  const materials: Array<{ dispose(): void }> = [];
  const textures: Array<{ dispose(): void }> = [];
  const particles: FloatingParticle[] = [];

  return {
    geometries,
    materials,
    textures,
    particles,
    trackGeo<T extends { dispose(): void }>(g: T): T {
      geometries.push(g);
      return g;
    },
    trackMat<T extends { dispose(): void }>(m: T): T {
      materials.push(m);
      return m;
    },
    trackTex<T extends { dispose(): void }>(t: T): T {
      textures.push(t);
      return t;
    },
    addParticles(glyphs, configs, scene) {
      const builtTextures = glyphs.map((g) => {
        const tex = createGlyphTexture(g.glyph, g.fill, g.stroke, g.glow);
        if (tex) textures.push(tex);
        return tex;
      });
      for (let i = 0; i < configs.length; i += 1) {
        const tex = builtTextures[i % builtTextures.length];
        if (!tex) continue;
        const mat = new SpriteMaterial({
          map: tex,
          transparent: true,
          opacity: 0,
          depthWrite: false,
        });
        materials.push(mat);
        const cfg = configs[i]!;
        const sprite = new Sprite(mat);
        sprite.scale.setScalar(cfg.baseScale);
        scene.add(sprite);
        particles.push({ sprite, ...cfg });
      }
    },
    disposeAll(group: Object3D) {
      group.parent?.remove(group);
      for (const p of particles) {
        p.sprite.parent?.remove(p.sprite);
      }
      particles.length = 0;
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      for (const t of textures) t.dispose();
      geometries.length = 0;
      materials.length = 0;
      textures.length = 0;
    },
  };
}

function updateFloatingParticles(
  particles: FloatingParticle[],
  origin: Vector3,
  t: number,
  celebrateEnergy: number,
  yOffset = 0.08,
  yRise = 0.6,
  zOffset = 0.11,
  maxOpacity = 0.94,
): void {
  const burst = 1 + celebrateEnergy * 0.55;
  for (const n of particles) {
    const cycle = (t * n.speed + n.phase) % 1;
    const fadeIn = Math.min(1, cycle / 0.16);
    const fadeOut = 1 - Math.max(0, (cycle - 0.64) / 0.36);
    const swayX = Math.sin(t * n.swayFreq + n.phase * 6.283) * n.swayAmp;
    n.sprite.position.set(
      origin.x + n.driftX * cycle * burst + swayX,
      origin.y + yOffset + cycle * yRise * burst,
      origin.z + zOffset + n.driftZ * cycle,
    );
    const scalePulse = (0.65 + cycle * 0.55) * (1 + celebrateEnergy * 0.25);
    n.sprite.scale.setScalar(n.baseScale * scalePulse);
    (n.sprite.material as SpriteMaterial).opacity = fadeIn * fadeOut * maxOpacity;
  }
}

function resetAndReadPivot(ctx: NpcPropUpdateContext): void {
  for (const [bone, q] of ctx.bindQuats.entries()) {
    bone.quaternion.copy(q);
  }
  if (ctx.bones.hips) {
    ctx.bones.hips.position.copy(ctx.bindHipsPos);
  }
  ctx.pivot.updateMatrixWorld(true);
  ctx.pivot.getWorldQuaternion(_pivotQuat);
  _pivotQuatInv.copy(_pivotQuat).invert();
  _pivotRight.set(1, 0, 0).applyQuaternion(_pivotQuat).normalize();
  _pivotUp.set(0, 1, 0).applyQuaternion(_pivotQuat).normalize();
  _pivotForward.set(0, 0, 1).applyQuaternion(_pivotQuat).normalize();
}

function applyGroundedStance(
  bones: NpcBones,
  scale: number,
  bindHipsPos: Vector3,
  sway: number,
  phrase: number,
  beatDip: number,
  toeTap = 0,
): void {
  if (bones.hips) {
    bones.hips.position.x = bindHipsPos.x + (sway * 0.016) / scale;
    bones.hips.position.y = bindHipsPos.y - (beatDip * 0.012) / scale;
  }
  addPivotRotation(bones.hips, _pivotQuat, _pivotQuatInv, 0, phrase * 0.055, sway * 0.028);

  addPivotRotation(bones.leftUpLeg, _pivotQuat, _pivotQuatInv, -0.04 - beatDip * 0.03, 0.03, 0.045);
  addPivotRotation(bones.leftLeg, _pivotQuat, _pivotQuatInv, 0.06 + beatDip * 0.05, 0, 0);
  addPivotRotation(bones.leftFoot, _pivotQuat, _pivotQuatInv, -0.02 - beatDip * 0.02, 0, -0.045);

  addPivotRotation(bones.rightUpLeg, _pivotQuat, _pivotQuatInv, -0.04 - beatDip * 0.03, -0.03, -0.045);
  addPivotRotation(bones.rightLeg, _pivotQuat, _pivotQuatInv, 0.06 + beatDip * 0.05, 0, 0);
  addPivotRotation(bones.rightFoot, _pivotQuat, _pivotQuatInv, -0.02 - beatDip * 0.02 - toeTap * 0.05, 0, 0.045);
  if (toeTap !== 0) {
    addPivotRotation(bones.rightToeBase, _pivotQuat, _pivotQuatInv, toeTap * 0.12, 0, 0);
  }
}

function setElbowPoles(
  bones: NpcBones,
  fallbackOrigin: Vector3,
  leftOut: number,
  leftUp: number,
  leftFwd: number,
  rightOut = leftOut,
  rightUp = leftUp,
  rightFwd = leftFwd,
): void {
  if (bones.spine2) {
    bones.spine2.getWorldPosition(_spine2World);
  } else {
    _spine2World.copy(fallbackOrigin).addScaledVector(_pivotUp, -0.35);
  }
  _leftPole
    .copy(_spine2World)
    .addScaledVector(_pivotRight, leftOut)
    .addScaledVector(_pivotUp, leftUp)
    .addScaledVector(_pivotForward, leftFwd);
  _rightPole
    .copy(_spine2World)
    .addScaledVector(_pivotRight, -rightOut)
    .addScaledVector(_pivotUp, rightUp)
    .addScaledVector(_pivotForward, rightFwd);
}

function createPageLinesTexture(
  bgHex: string,
  lineHex: string,
  accentHex: string,
  grid = false,
): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const w = 256;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, w, h);

  if (grid) {
    ctx.strokeStyle = lineHex;
    ctx.lineWidth = 2;
    for (let x = 24; x < w; x += 28) {
      ctx.beginPath();
      ctx.moveTo(x, 20);
      ctx.lineTo(x, h - 20);
      ctx.stroke();
    }
    for (let y = 24; y < h; y += 28) {
      ctx.beginPath();
      ctx.moveTo(20, y);
      ctx.lineTo(w - 20, y);
      ctx.stroke();
    }
    // Blueprint nodes & compass accent.
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 4;
    ctx.strokeRect(36, 36, w - 72, h - 72);
    ctx.beginPath();
    ctx.arc(w * 0.62, h * 0.52, 34, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(w * 0.34, h * 0.42, 8, 0, Math.PI * 2);
    ctx.arc(w * 0.62, h * 0.52, 7, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = accentHex;
    ctx.fillRect(28, 32, 110, 12);
    ctx.fillStyle = lineHex;
    for (let y = 66; y < h - 32; y += 24) {
      const len = y % 48 === 0 ? 180 : 148;
      ctx.fillRect(28, y, len, 6);
    }
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// 1. Ocarina (Linken): exact preservation of /linken-app/ performance loop.
// ---------------------------------------------------------------------------
function createOcarinaRig(): NpcPropRig {
  const group = new Group();
  group.name = "ocarina-prop";
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "ocarina",
    attach(bones, scale, scene) {
      if (!bones.head || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const cobaltMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_COBALT, roughness: 0.22, metalness: 0.16 }));
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.24, metalness: 0.72 }));
      const holeMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.85, metalness: 0.05 }));

      const body = new Mesh(bag.trackGeo(new SphereGeometry(1, 24, 18)), cobaltMat);
      body.scale.set(0.095, 0.058, 0.052);
      group.add(body);

      const tail = new Mesh(bag.trackGeo(new ConeGeometry(0.042, 0.11, 18)), cobaltMat);
      tail.rotation.z = -Math.PI / 2 - 0.18;
      tail.position.set(0.112, -0.012, 0);
      group.add(tail);

      const mouth = new Mesh(bag.trackGeo(new CylinderGeometry(0.017, 0.024, 0.078, 16)), cobaltMat);
      mouth.rotation.x = Math.PI / 2 - 0.24;
      mouth.position.set(0, 0.02, -0.06);
      group.add(mouth);

      const band = new Mesh(bag.trackGeo(new TorusGeometry(0.053, 0.0065, 12, 28)), goldMat);
      band.rotation.y = Math.PI / 2;
      band.position.set(0.012, 0, 0);
      group.add(band);

      const lipRing = new Mesh(bag.trackGeo(new TorusGeometry(0.019, 0.004, 10, 20)), goldMat);
      lipRing.position.set(0, 0.018, -0.046);
      group.add(lipRing);

      const holeGeo = bag.trackGeo(new CylinderGeometry(0.0085, 0.0085, 0.006, 12));
      const holeOffsets: Array<[number, number, number]> = [
        [-0.045, 0.014, 0.045],
        [-0.018, 0.018, 0.05],
        [0.036, 0.016, 0.047],
        [0.062, 0.008, 0.039],
      ];
      for (const [hx, hy, hz] of holeOffsets) {
        const hole = new Mesh(holeGeo, holeMat);
        hole.rotation.x = Math.PI / 2 - 0.2;
        hole.position.set(hx, hy, hz);
        group.add(hole);
      }

      leftGrip.name = "ocarina-left-grip";
      leftGrip.position.set(0.118, -0.022, -0.012);
      group.add(leftGrip);

      rightGrip.name = "ocarina-right-grip";
      rightGrip.position.set(-0.118, -0.022, -0.012);
      group.add(rightGrip);

      centerAim.name = "ocarina-center-aim";
      centerAim.position.set(0, -0.018, 0.016);
      group.add(centerAim);

      group.scale.setScalar(1.18 / scale);
      group.position.set(0, -0.016, 0.1);
      group.rotation.set(0.16, 0, 0);
      bones.head.add(group);

      bag.addParticles(
        [{ glyph: "♪" }, { glyph: "♫" }],
        [
          { phase: 0.0, speed: 0.42, driftX: 0.14, driftZ: 0.04, swayFreq: 2.3, swayAmp: 0.04, baseScale: 0.14 },
          { phase: 0.22, speed: 0.39, driftX: -0.16, driftZ: 0.06, swayFreq: 2.7, swayAmp: 0.05, baseScale: 0.16 },
          { phase: 0.44, speed: 0.44, driftX: 0.2, driftZ: -0.03, swayFreq: 2.1, swayAmp: 0.035, baseScale: 0.125 },
          { phase: 0.66, speed: 0.37, driftX: -0.11, driftZ: 0.08, swayFreq: 2.9, swayAmp: 0.045, baseScale: 0.145 },
          { phase: 0.85, speed: 0.41, driftX: 0.09, driftZ: 0.09, swayFreq: 2.5, swayAmp: 0.04, baseScale: 0.13 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.9;
      const sway = Math.sin(t * w);
      const swayLag1 = Math.sin(t * w - 0.32);
      const swayLag2 = Math.sin(t * w - 0.64);
      const phrase = Math.sin(t * w * 0.5);
      const beat = Math.sin(t * w * 2.0);
      const beatDip = Math.pow(Math.sin(t * w), 2);
      const toeTap = Math.max(0, Math.sin(t * w * 2.0));

      if (bones.hips) {
        bones.hips.position.x = bindHipsPos.x + (sway * 0.024) / scale;
        bones.hips.position.y = bindHipsPos.y - (beatDip * 0.018) / scale;
      }
      addPivotRotation(bones.hips, _pivotQuat, _pivotQuatInv, 0, phrase * 0.075, sway * 0.042);

      addPivotRotation(bones.leftUpLeg, _pivotQuat, _pivotQuatInv, -0.06 - beatDip * 0.045, 0.03, 0.055);
      addPivotRotation(bones.leftLeg, _pivotQuat, _pivotQuatInv, 0.08 + beatDip * 0.075, 0, 0);
      addPivotRotation(bones.leftFoot, _pivotQuat, _pivotQuatInv, -0.02 - beatDip * 0.03, 0, -0.055);

      addPivotRotation(bones.rightUpLeg, _pivotQuat, _pivotQuatInv, -0.06 - beatDip * 0.045, -0.03, -0.055);
      addPivotRotation(bones.rightLeg, _pivotQuat, _pivotQuatInv, 0.08 + beatDip * 0.075, 0, 0);
      addPivotRotation(bones.rightFoot, _pivotQuat, _pivotQuatInv, -0.02 - beatDip * 0.03 - toeTap * 0.08, 0, 0.055);
      addPivotRotation(bones.rightToeBase, _pivotQuat, _pivotQuatInv, toeTap * 0.18, 0, 0);

      const breath = Math.sin(t * w * 0.5 + 0.8) * 0.024;
      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.05, -swayLag1 * 0.04);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.8, phrase * 0.05, -swayLag2 * 0.045);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.03 + breath, phrase * 0.055, -swayLag2 * 0.035);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.08, 0.09);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.08, -0.09);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.04 + beat * 0.02, phrase * 0.055, swayLag1 * 0.065);
      addPivotRotation(
        bones.head,
        _pivotQuat,
        _pivotQuatInv,
        0.065 + beat * 0.045 - celebrateEnergy * 0.08,
        phrase * 0.095,
        swayLag2 * 0.125,
      );

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);

      _leftTarget.addScaledVector(_pivotUp, Math.sin(t * w * 3.0) * 0.004);
      _rightTarget.addScaledVector(_pivotUp, Math.sin(t * w * 4.0 + 1.1) * 0.004);
      setElbowPoles(bones, _centerAim, 0.44, -0.1, 0.28);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy);
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Ledger (Assistwen): open golden-bound ledger + sweeping gold quill.
// ---------------------------------------------------------------------------
function createLedgerRig(): NpcPropRig {
  const group = new Group();
  group.name = "ledger-prop";
  const quill = new Group();
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "ledger",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const navyMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.46, metalness: 0.18 }));
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.24, metalness: 0.78 }));
      const pageTex = createPageLinesTexture("#FAF3DD", "#9AB0D4", "#0568A4", false);
      if (pageTex) bag.trackTex(pageTex);
      const pageMat = bag.trackMat(
        new MeshStandardMaterial({
          color: pageTex ? 0xffffff : COLOR_PARCHMENT,
          ...(pageTex ? { map: pageTex } : {}),
          roughness: 0.78,
          metalness: 0.02,
        }),
      );
      const featherMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_PARCHMENT, roughness: 0.42, metalness: 0.08, side: DoubleSide }));

      const book = new Group();
      book.rotation.x = 0.42;
      group.add(book);

      // Gold spine bar.
      const spineMesh = new Mesh(bag.trackGeo(new CylinderGeometry(0.018, 0.018, 0.24, 14)), goldMat);
      spineMesh.rotation.x = Math.PI / 2;
      spineMesh.position.set(0, -0.012, 0);
      book.add(spineMesh);

      // Left cover & page.
      const coverGeo = bag.trackGeo(new BoxGeometry(0.165, 0.016, 0.235));
      const pageGeo = bag.trackGeo(new BoxGeometry(0.15, 0.016, 0.215));
      const claspGeo = bag.trackGeo(new BoxGeometry(0.024, 0.022, 0.022));

      const leftWing = new Group();
      leftWing.rotation.z = 0.22;
      const leftCover = new Mesh(coverGeo, navyMat);
      leftCover.position.set(0.084, -0.008, 0);
      const leftPage = new Mesh(pageGeo, pageMat);
      leftPage.position.set(0.08, 0.008, 0);
      const leftClasp = new Mesh(claspGeo, goldMat);
      leftClasp.position.set(0.166, -0.004, 0);
      leftWing.add(leftCover, leftPage, leftClasp);
      book.add(leftWing);

      // Right cover & page.
      const rightWing = new Group();
      rightWing.rotation.z = -0.22;
      const rightCover = new Mesh(coverGeo, navyMat);
      rightCover.position.set(-0.084, -0.008, 0);
      const rightPage = new Mesh(pageGeo, pageMat);
      rightPage.position.set(-0.08, 0.008, 0);
      const rightClasp = new Mesh(claspGeo, goldMat);
      rightClasp.position.set(-0.166, -0.004, 0);
      rightWing.add(rightCover, rightPage, rightClasp);
      book.add(rightWing);

      // Slim gold quill poised above the right page.
      const shaft = new Mesh(bag.trackGeo(new CylinderGeometry(0.005, 0.002, 0.22, 10)), goldMat);
      shaft.position.set(0, 0.1, 0);
      const nib = new Mesh(bag.trackGeo(new ConeGeometry(0.008, 0.032, 10)), navyMat);
      nib.rotation.x = Math.PI;
      nib.position.set(0, -0.006, 0);
      const plume = new Mesh(bag.trackGeo(new PlaneGeometry(0.048, 0.12)), featherMat);
      plume.position.set(0.012, 0.175, 0);
      plume.rotation.z = -0.22;
      quill.add(shaft, nib, plume);
      quill.rotation.set(0.28, 0.2, -0.42);
      quill.position.set(-0.085, 0.045, 0.02);
      group.add(quill);

      leftGrip.name = "ledger-left-grip";
      leftGrip.position.set(0.155, -0.015, 0.02);
      group.add(leftGrip);

      rightGrip.name = "ledger-right-grip";
      rightGrip.position.set(-0.135, 0.075, 0.03);
      group.add(rightGrip);

      centerAim.name = "ledger-center-aim";
      centerAim.position.set(0, 0.015, 0.02);
      group.add(centerAim);

      group.scale.setScalar(1 / scale);
      group.position.set(0.04 / scale, -0.16 / scale, 0.3 / scale);
      group.rotation.set(0, 0.1, 0);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "✓", fill: "#FFD100", stroke: "#03791F", glow: "rgba(3, 121, 31, 0.45)" },
          { glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.65)" },
        ],
        [
          { phase: 0.0, speed: 0.34, driftX: 0.15, driftZ: 0.06, swayFreq: 1.9, swayAmp: 0.025, baseScale: 0.1 },
          { phase: 0.36, speed: 0.31, driftX: -0.1, driftZ: 0.08, swayFreq: 2.2, swayAmp: 0.028, baseScale: 0.095 },
          { phase: 0.7, speed: 0.36, driftX: 0.08, driftZ: 0.05, swayFreq: 1.7, swayAmp: 0.022, baseScale: 0.09 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.45;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.5;
      const breath = Math.sin(t * w * 0.5 + 0.6) * 0.018;

      applyGroundedStance(bones, scale, bindHipsPos, sway, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.04, -sway * 0.025);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.7, phrase * 0.04, -sway * 0.022);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.04 + breath, phrase * 0.05, -sway * 0.02);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.06, 0.05);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.08, -0.07);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.1 + Math.sin(t * w * 0.8) * 0.02, phrase * 0.05, 0);
      addPivotRotation(
        bones.head,
        _pivotQuat,
        _pivotQuatInv,
        0.14 + Math.sin(t * w * 0.8) * 0.03 - celebrateEnergy * 0.1,
        0.06 + phrase * 0.08,
        sway * 0.04,
      );

      // Gentle quill-writing sweep across the right page.
      const sweepX = Math.sin(t * 2.6) * 0.024;
      const sweepZ = Math.cos(t * 1.3) * 0.026;
      quill.position.set(-0.085 + sweepX, 0.045 + Math.abs(Math.sin(t * 2.6)) * 0.008, 0.02 + sweepZ);
      rightGrip.position.set(-0.132 + sweepX, 0.075, 0.03 + sweepZ);

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _centerAim, 0.36, -0.22, 0.12, 0.4, -0.18, 0.18);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.4);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.45);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.1, 0.5, 0.08, 0.9);
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Astrolabe (Calendriel): spinning concentric rings + glowing teal core.
// ---------------------------------------------------------------------------
function createAstrolabeRig(): NpcPropRig {
  const group = new Group();
  group.name = "astrolabe-prop";
  const ringMid = new Group();
  const ringInner = new Group();
  const coreMeshRef: { mesh: Mesh | null } = { mesh: null };
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "astrolabe",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.2, metalness: 0.85 }));
      const cobaltMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_COBALT, roughness: 0.25, metalness: 0.55 }));
      const tealCoreMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_TEAL,
          emissive: 0x0ea5a5,
          emissiveIntensity: 0.95,
          roughness: 0.18,
          metalness: 0.35,
        }),
      );

      // Outer golden meridian ring.
      const outer = new Mesh(bag.trackGeo(new TorusGeometry(0.145, 0.009, 12, 40)), goldMat);
      group.add(outer);

      // Crown loop finial.
      const finial = new Mesh(bag.trackGeo(new TorusGeometry(0.022, 0.0055, 10, 20)), goldMat);
      finial.position.set(0, 0.168, 0);
      group.add(finial);

      // Crossed ecliptic band inside.
      const mid = new Mesh(bag.trackGeo(new TorusGeometry(0.112, 0.007, 12, 36)), cobaltMat);
      mid.rotation.x = Math.PI / 3;
      ringMid.add(mid);
      const nodeGeo = bag.trackGeo(new SphereGeometry(0.011, 10, 10));
      const n1 = new Mesh(nodeGeo, goldMat);
      n1.position.set(0.112, 0, 0);
      const n2 = new Mesh(nodeGeo, goldMat);
      n2.position.set(-0.112, 0, 0);
      ringMid.add(n1, n2);
      group.add(ringMid);

      // Inner counter-rotating meridian.
      const inner = new Mesh(bag.trackGeo(new TorusGeometry(0.078, 0.0055, 10, 32)), goldMat);
      inner.rotation.y = Math.PI / 2;
      ringInner.add(inner);
      group.add(ringInner);

      // Glowing teal star core.
      const core = new Mesh(bag.trackGeo(new OctahedronGeometry(0.03, 0)), tealCoreMat);
      coreMeshRef.mesh = core;
      group.add(core);

      leftGrip.name = "astrolabe-left-grip";
      leftGrip.position.set(0.155, -0.04, 0.0);
      group.add(leftGrip);

      rightGrip.name = "astrolabe-right-grip";
      rightGrip.position.set(-0.155, -0.04, 0.0);
      group.add(rightGrip);

      centerAim.name = "astrolabe-center-aim";
      centerAim.position.set(0, 0, 0.02);
      group.add(centerAim);

      group.scale.setScalar(1 / scale);
      group.position.set(0, -0.14 / scale, 0.3 / scale);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.72)" },
          { glyph: "✧", fill: "#67E8F9", stroke: "#067272", glow: "rgba(6, 114, 114, 0.65)" },
        ],
        [
          { phase: 0.0, speed: 0.36, driftX: 0.16, driftZ: 0.05, swayFreq: 2.5, swayAmp: 0.035, baseScale: 0.095 },
          { phase: 0.28, speed: 0.32, driftX: -0.15, driftZ: 0.07, swayFreq: 2.2, swayAmp: 0.038, baseScale: 0.1 },
          { phase: 0.56, speed: 0.38, driftX: 0.08, driftZ: -0.04, swayFreq: 2.8, swayAmp: 0.03, baseScale: 0.085 },
          { phase: 0.82, speed: 0.34, driftX: -0.08, driftZ: 0.08, swayFreq: 2.4, swayAmp: 0.032, baseScale: 0.09 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.55;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.45;
      const breath = Math.sin(t * w * 0.5 + 0.4) * 0.02;

      applyGroundedStance(bones, scale, bindHipsPos, sway, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.045, -sway * 0.03);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.8, phrase * 0.045, -sway * 0.025);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.02 + breath, phrase * 0.05, -sway * 0.025);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.06, 0.06);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.06, -0.06);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.04, phrase * 0.05, sway * 0.04);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.05 - celebrateEnergy * 0.09, phrase * 0.08, sway * 0.06);

      const spinBoost = 1 + celebrateEnergy * 2.4;
      ringMid.rotation.y = t * 0.85 * spinBoost;
      ringMid.rotation.z = Math.sin(t * 0.7) * 0.25;
      ringInner.rotation.x = -t * 1.25 * spinBoost;
      ringInner.rotation.y = t * 0.5 * spinBoost;
      if (coreMeshRef.mesh) {
        coreMeshRef.mesh.rotation.y = t * 1.6 * spinBoost;
        coreMeshRef.mesh.rotation.x = t * 0.9;
        coreMeshRef.mesh.scale.setScalar(1 + Math.sin(t * 3.0) * 0.1 + celebrateEnergy * 0.28);
      }

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _centerAim, 0.42, -0.26, 0.18);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.45);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.45);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.06, 0.54, 0.1);
    },
    dispose() {
      coreMeshRef.mesh = null;
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Staff (Guildalf): grounded 1.72m wizard staff + glowing gold orb.
// ---------------------------------------------------------------------------
function createStaffRig(): NpcPropRig {
  const group = new Group();
  group.name = "staff-prop";
  const rightGrip = new Object3D();
  const orbRef: { mesh: Mesh | null } = { mesh: null };
  const crownAnchor = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "staff",
    attach(bones, _scale, scene, pivot) {
      if (!bones.rightArm || !bones.rightForeArm || !bones.rightHand || !bones.leftArm || !bones.leftForeArm || !bones.leftHand) {
        return false;
      }

      const shaftMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_WALNUT, roughness: 0.62, metalness: 0.12 }));
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.22, metalness: 0.82 }));
      const orbMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_GOLD,
          emissive: 0xffc400,
          emissiveIntensity: 1.05,
          roughness: 0.14,
          metalness: 0.25,
        }),
      );

      // Butt cap resting cleanly near the ground (y = 0.02).
      const butt = new Mesh(bag.trackGeo(new CylinderGeometry(0.024, 0.02, 0.07, 12)), goldMat);
      butt.position.set(0, 0.035, 0);
      group.add(butt);

      // Main wooden shaft.
      const shaft = new Mesh(bag.trackGeo(new CylinderGeometry(0.022, 0.025, 1.5, 14)), shaftMat);
      shaft.position.set(0, 0.82, 0);
      group.add(shaft);

      // Decorative gold collar rings.
      const ringGeo = bag.trackGeo(new TorusGeometry(0.027, 0.006, 10, 20));
      for (const ry of [0.98, 1.24, 1.52]) {
        const ring = new Mesh(ringGeo, goldMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(0, ry, 0);
        group.add(ring);
      }

      // Forked gold lantern cradle at crown.
      const cradleGeo = bag.trackGeo(new TorusGeometry(0.078, 0.011, 10, 24, Math.PI * 1.45));
      const cradle = new Mesh(cradleGeo, goldMat);
      cradle.position.set(0, 1.66, 0);
      cradle.rotation.z = Math.PI * 0.78;
      group.add(cradle);

      const prongGeo = bag.trackGeo(new ConeGeometry(0.014, 0.08, 10));
      const pL = new Mesh(prongGeo, goldMat);
      pL.position.set(0.068, 1.73, 0);
      pL.rotation.z = -0.35;
      const pR = new Mesh(prongGeo, goldMat);
      pR.position.set(-0.068, 1.73, 0);
      pR.rotation.z = 0.35;
      group.add(pL, pR);

      // Glowing aspen-gold crystal orb.
      const orb = new Mesh(bag.trackGeo(new OctahedronGeometry(0.056, 1)), orbMat);
      orb.position.set(0, 1.66, 0);
      orbRef.mesh = orb;
      group.add(orb);

      crownAnchor.position.set(0, 1.72, 0);
      group.add(crownAnchor);

      rightGrip.name = "staff-right-grip";
      rightGrip.position.set(0, 1.18, 0);
      group.add(rightGrip);

      group.position.set(-0.27, 0.01, 0.16);
      pivot.add(group);

      bag.addParticles(
        [{ glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.8)" }],
        [
          { phase: 0.0, speed: 0.38, driftX: 0.1, driftZ: 0.06, swayFreq: 2.4, swayAmp: 0.03, baseScale: 0.1 },
          { phase: 0.33, speed: 0.33, driftX: -0.11, driftZ: 0.04, swayFreq: 2.0, swayAmp: 0.035, baseScale: 0.11 },
          { phase: 0.66, speed: 0.4, driftX: 0.06, driftZ: -0.04, swayFreq: 2.6, swayAmp: 0.028, baseScale: 0.088 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, pivot, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.3;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.35;
      const breath = Math.sin(t * w * 0.5 + 0.5) * 0.018;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.7, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.035, -sway * 0.02);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.7, phrase * 0.04, -sway * 0.018);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.02 + breath, phrase * 0.045, -sway * 0.015);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.05, 0.04);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.06, -0.05);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.02, phrase * 0.04, sway * 0.025);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.02 - celebrateEnergy * 0.06, phrase * 0.08, sway * 0.04);

      // Subtle rhythmic staff tilt & celebration lift.
      group.position.set(-0.27, 0.01 + celebrateEnergy * 0.06, 0.16);
      group.rotation.z = -0.04 + Math.sin(t * w) * 0.022;
      group.rotation.x = 0.03 + celebrateEnergy * 0.05;
      if (orbRef.mesh) {
        orbRef.mesh.rotation.y = t * 1.4;
        orbRef.mesh.scale.setScalar(1 + Math.sin(t * 2.8) * 0.08 + celebrateEnergy * 0.25);
      }

      pivot.updateMatrixWorld(true);
      modelRoot.updateMatrixWorld(true);
      rightGrip.getWorldPosition(_rightTarget);

      // Warm welcoming gesture with the left arm in front of the chest.
      if (bones.spine2) {
        bones.spine2.getWorldPosition(_spine2World);
      } else {
        _spine2World.set(0, 1.25, 0).applyMatrix4(pivot.matrixWorld);
      }
      _leftTarget
        .copy(_spine2World)
        .addScaledVector(_pivotRight, 0.24)
        .addScaledVector(_pivotUp, 0.04 + Math.sin(t * w * 1.5) * 0.02 + celebrateEnergy * 0.08)
        .addScaledVector(_pivotForward, 0.26);
      _centerAim.copy(_rightTarget).addScaledVector(_pivotForward, 0.06);
      setElbowPoles(bones, _spine2World, 0.36, -0.24, 0.05, 0.42, -0.18, 0.08);

      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.35);
      }
      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.2);
      }

      crownAnchor.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.02, 0.42, 0.05);
    },
    dispose() {
      orbRef.mesh = null;
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Spyglass (Leaderbeard): telescoping brass/gold spyglass on head bone.
// ---------------------------------------------------------------------------
function createSpyglassRig(): NpcPropRig {
  const group = new Group();
  group.name = "spyglass-prop";
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const lensAnchor = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "spyglass",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.22, metalness: 0.85 }));
      const leatherMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.62, metalness: 0.14 }));
      const lensMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_LINK_BLUE,
          emissive: 0x0ea5e9,
          emissiveIntensity: 0.55,
          roughness: 0.08,
          metalness: 0.4,
        }),
      );

      // Eyepiece stage (nearest head at -Z).
      const stage1 = new Mesh(bag.trackGeo(new CylinderGeometry(0.024, 0.022, 0.12, 16)), goldMat);
      stage1.rotation.x = Math.PI / 2;
      stage1.position.set(0, 0, -0.02);
      group.add(stage1);

      // Mid navy leather wrap grip.
      const stage2 = new Mesh(bag.trackGeo(new CylinderGeometry(0.031, 0.027, 0.15, 16)), leatherMat);
      stage2.rotation.x = Math.PI / 2;
      stage2.position.set(0, 0, 0.09);
      group.add(stage2);

      // Forward polished brass barrel.
      const stage3 = new Mesh(bag.trackGeo(new CylinderGeometry(0.04, 0.034, 0.14, 18)), goldMat);
      stage3.rotation.x = Math.PI / 2;
      stage3.position.set(0, 0, 0.21);
      group.add(stage3);

      // Collar rings at each telescoping joint.
      const ring1 = new Mesh(bag.trackGeo(new TorusGeometry(0.027, 0.005, 10, 20)), goldMat);
      ring1.position.set(0, 0, 0.02);
      const ring2 = new Mesh(bag.trackGeo(new TorusGeometry(0.035, 0.0055, 10, 20)), goldMat);
      ring2.position.set(0, 0, 0.15);
      const rim = new Mesh(bag.trackGeo(new TorusGeometry(0.041, 0.0065, 10, 24)), goldMat);
      rim.position.set(0, 0, 0.28);
      group.add(ring1, ring2, rim);

      // Cobalt objective lens.
      const lens = new Mesh(bag.trackGeo(new CylinderGeometry(0.036, 0.036, 0.008, 20)), lensMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(0, 0, 0.282);
      group.add(lens);

      lensAnchor.position.set(0, 0.02, 0.295);
      group.add(lensAnchor);

      rightGrip.name = "spyglass-right-grip";
      rightGrip.position.set(0, -0.012, 0.09);
      group.add(rightGrip);

      centerAim.name = "spyglass-center-aim";
      centerAim.position.set(0, 0, 0.14);
      group.add(centerAim);

      // Held out in right hand at chest height in a clear 3/4 scouting profile
      // so Leaderbeard's face and braided beard stay fully unobstructed.
      group.scale.setScalar(1.08 / scale);
      group.position.set(-0.26 / scale, -0.06 / scale, 0.22 / scale);
      group.rotation.set(-0.52, -0.68, 0.18);
      bones.spine2.add(group);

      bag.addParticles(
        [{ glyph: "✦", fill: "#FFD100", stroke: "#0568A4", glow: "rgba(255, 209, 0, 0.7)" }],
        [
          { phase: 0.0, speed: 0.45, driftX: 0.09, driftZ: 0.12, swayFreq: 2.8, swayAmp: 0.02, baseScale: 0.09 },
          { phase: 0.5, speed: 0.4, driftX: -0.07, driftZ: 0.14, swayFreq: 2.4, swayAmp: 0.022, baseScale: 0.085 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.25;
      const sway = Math.sin(t * w);
      const scan = Math.sin(t * 0.65);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.35;
      const breath = Math.sin(t * w * 0.5 + 0.3) * 0.018;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.75, scan, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, scan * 0.08, -sway * 0.02);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.7, scan * 0.09, -sway * 0.018);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.01 + breath, scan * 0.1, -sway * 0.015);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.08, 0.06);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.08, -0.08);

      // Subtle scouting lift & horizon scan while keeping face clear.
      group.rotation.set(
        -0.52 + Math.sin(t * 0.9) * 0.06 - celebrateEnergy * 0.16,
        -0.68 + scan * 0.2,
        0.18,
      );

      // Horizon-watching head turn with face unobstructed.
      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, -0.02, scan * 0.08, 0);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, -0.03 - celebrateEnergy * 0.08, scan * 0.12, Math.sin(t * 0.65) * 0.03);

      modelRoot.updateMatrixWorld(true);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);

      if (bones.spine2) {
        bones.spine2.getWorldPosition(_spine2World);
      } else {
        _spine2World.copy(_centerAim).addScaledVector(_pivotUp, -0.2);
      }
      // Left hand rests confidently near hip/belt.
      _leftTarget
        .copy(_spine2World)
        .addScaledVector(_pivotRight, 0.28)
        .addScaledVector(_pivotUp, -0.18 + Math.sin(t * w) * 0.012)
        .addScaledVector(_pivotForward, 0.08);
      setElbowPoles(bones, _spine2World, 0.36, -0.22, -0.04, 0.44, -0.2, 0.12);

      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.4);
      }
      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.1);
      }

      lensAnchor.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.0, 0.28, 0.06, 0.85);
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Scroll (Resourzeus): unfurled sunlit blueprint scroll between rollers.
// ---------------------------------------------------------------------------
function createScrollRig(): NpcPropRig {
  const group = new Group();
  group.name = "scroll-prop";
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "scroll",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const navyMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.42, metalness: 0.24 }));
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.24, metalness: 0.8 }));
      const mapTex = createPageLinesTexture("#FAF3DD", "#93C5FD", "#0568A4", true);
      if (mapTex) bag.trackTex(mapTex);
      const sheetMat = bag.trackMat(
        new MeshStandardMaterial({
          color: mapTex ? 0xffffff : COLOR_PARCHMENT,
          ...(mapTex ? { map: mapTex } : {}),
          roughness: 0.72,
          metalness: 0.03,
          side: DoubleSide,
        }),
      );

      // Unfurled atlas parchment plane.
      const sheet = new Mesh(bag.trackGeo(new PlaneGeometry(0.32, 0.22)), sheetMat);
      sheet.rotation.x = -0.34;
      group.add(sheet);

      // Carved navy rollers with gold end caps.
      const rollerGeo = bag.trackGeo(new CylinderGeometry(0.02, 0.02, 0.26, 14));
      const capGeo = bag.trackGeo(new SphereGeometry(0.026, 12, 10));

      for (const side of [1, -1]) {
        const rollerGroup = new Group();
        rollerGroup.position.set(side * 0.168, 0, 0.008);
        rollerGroup.rotation.x = -0.34;
        const tube = new Mesh(rollerGeo, navyMat);
        const capTop = new Mesh(capGeo, goldMat);
        capTop.position.set(0, 0.135, 0);
        const capBot = new Mesh(capGeo, goldMat);
        capBot.position.set(0, -0.135, 0);
        rollerGroup.add(tube, capTop, capBot);
        group.add(rollerGroup);
      }

      leftGrip.name = "scroll-left-grip";
      leftGrip.position.set(0.185, -0.02, 0.015);
      group.add(leftGrip);

      rightGrip.name = "scroll-right-grip";
      rightGrip.position.set(-0.185, -0.02, 0.015);
      group.add(rightGrip);

      centerAim.name = "scroll-center-aim";
      centerAim.position.set(0, 0, 0.02);
      group.add(centerAim);

      group.scale.setScalar(1 / scale);
      group.position.set(0, -0.14 / scale, 0.3 / scale);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "◆", fill: "#0568A4", stroke: "#FAF3DD", glow: "rgba(5, 104, 164, 0.55)" },
          { glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.65)" },
        ],
        [
          { phase: 0.0, speed: 0.34, driftX: 0.14, driftZ: 0.05, swayFreq: 1.9, swayAmp: 0.025, baseScale: 0.09 },
          { phase: 0.35, speed: 0.31, driftX: -0.14, driftZ: 0.07, swayFreq: 2.1, swayAmp: 0.028, baseScale: 0.095 },
          { phase: 0.72, speed: 0.36, driftX: 0.04, driftZ: 0.06, swayFreq: 1.7, swayAmp: 0.02, baseScale: 0.088 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.38;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.4;
      const breath = Math.sin(t * w * 0.5 + 0.5) * 0.02;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.85, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.045, -sway * 0.025);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.7, phrase * 0.045, -sway * 0.02);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.03 + breath, phrase * 0.05, -sway * 0.02);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.05, 0.05);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.05, -0.05);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.06, phrase * 0.06, 0);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.08 - celebrateEnergy * 0.08, phrase * 0.09, sway * 0.035);

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _centerAim, 0.42, -0.2, 0.16);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.42);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.42);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.1, 0.5, 0.09, 0.88);
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Trident (Webseidon): regal 1.76m sea-teal shaft + forged-gold prongs.
// ---------------------------------------------------------------------------
function createTridentRig(): NpcPropRig {
  const group = new Group();
  group.name = "trident-prop";
  const rightGrip = new Object3D();
  const crownAnchor = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "trident",
    attach(bones, _scale, scene, pivot) {
      if (!bones.rightArm || !bones.rightForeArm || !bones.rightHand || !bones.leftArm || !bones.leftForeArm || !bones.leftHand) {
        return false;
      }

      const tealMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_TEAL, roughness: 0.28, metalness: 0.65 }));
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.2, metalness: 0.88 }));

      // Grounded butt cap.
      const butt = new Mesh(bag.trackGeo(new ConeGeometry(0.022, 0.075, 10)), goldMat);
      butt.rotation.x = Math.PI;
      butt.position.set(0, 0.04, 0);
      group.add(butt);

      // Sea-teal metallic shaft.
      const shaft = new Mesh(bag.trackGeo(new CylinderGeometry(0.02, 0.022, 1.46, 14)), tealMat);
      shaft.position.set(0, 0.8, 0);
      group.add(shaft);

      // Aspen-gold grip wraps.
      const ringGeo = bag.trackGeo(new TorusGeometry(0.025, 0.0055, 10, 20));
      for (const ry of [1.08, 1.18, 1.28, 1.5]) {
        const ring = new Mesh(ringGeo, goldMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.set(0, ry, 0);
        group.add(ring);
      }

      // Crossguard collar & curved bar.
      const cross = new Mesh(bag.trackGeo(new BoxGeometry(0.24, 0.032, 0.032)), goldMat);
      cross.position.set(0, 1.54, 0);
      group.add(cross);

      const centerProng = new Mesh(bag.trackGeo(new ConeGeometry(0.024, 0.27, 8)), goldMat);
      centerProng.position.set(0, 1.685, 0);
      group.add(centerProng);

      // Left & right forged-gold side prongs.
      const sideStemGeo = bag.trackGeo(new CylinderGeometry(0.014, 0.016, 0.14, 10));
      const sideTipGeo = bag.trackGeo(new ConeGeometry(0.018, 0.14, 8));
      for (const s of [1, -1]) {
        const stem = new Mesh(sideStemGeo, goldMat);
        stem.position.set(s * 0.105, 1.61, 0);
        const tip = new Mesh(sideTipGeo, goldMat);
        tip.position.set(s * 0.105, 1.74, 0);
        group.add(stem, tip);
      }

      crownAnchor.position.set(0, 1.72, 0);
      group.add(crownAnchor);

      rightGrip.name = "trident-right-grip";
      rightGrip.position.set(0, 1.18, 0);
      group.add(rightGrip);

      group.position.set(-0.27, 0.01, 0.15);
      pivot.add(group);

      bag.addParticles(
        [
          { glyph: "◈", fill: "#67E8F9", stroke: "#067272", glow: "rgba(6, 114, 114, 0.65)" },
          { glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.72)" },
        ],
        [
          { phase: 0.0, speed: 0.4, driftX: 0.12, driftZ: 0.05, swayFreq: 2.5, swayAmp: 0.03, baseScale: 0.095 },
          { phase: 0.34, speed: 0.35, driftX: -0.1, driftZ: 0.06, swayFreq: 2.1, swayAmp: 0.032, baseScale: 0.1 },
          { phase: 0.68, speed: 0.42, driftX: 0.06, driftZ: -0.04, swayFreq: 2.7, swayAmp: 0.025, baseScale: 0.088 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, pivot, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.4;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.4;
      const breath = Math.sin(t * w * 0.5 + 0.4) * 0.02;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.75, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.04, -sway * 0.02);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.7, phrase * 0.04, -sway * 0.018);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.015 + breath, phrase * 0.045, -sway * 0.015);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.04, 0.04);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.06, -0.06);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.01, phrase * 0.04, sway * 0.02);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.01 - celebrateEnergy * 0.07, phrase * 0.07, sway * 0.035);

      // Subtle regal lift on celebration.
      group.position.set(-0.27, 0.01 + celebrateEnergy * 0.09, 0.15);
      group.rotation.z = -0.03 + Math.sin(t * w) * 0.018;
      group.rotation.x = 0.02 + celebrateEnergy * 0.04;

      pivot.updateMatrixWorld(true);
      modelRoot.updateMatrixWorld(true);
      rightGrip.getWorldPosition(_rightTarget);

      if (bones.spine2) {
        bones.spine2.getWorldPosition(_spine2World);
      } else {
        _spine2World.set(0, 1.25, 0).applyMatrix4(pivot.matrixWorld);
      }
      // Poised sovereign stance with left hand near hip/belt level.
      _leftTarget
        .copy(_spine2World)
        .addScaledVector(_pivotRight, 0.28)
        .addScaledVector(_pivotUp, -0.18 + Math.sin(t * w) * 0.012)
        .addScaledVector(_pivotForward, 0.08);
      _centerAim.copy(_rightTarget).addScaledVector(_pivotForward, 0.06);
      setElbowPoles(bones, _spine2World, 0.36, -0.22, -0.05, 0.42, -0.18, 0.08);

      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.35);
      }
      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.12);
      }

      crownAnchor.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.02, 0.42, 0.05);
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 8. Prism (Gameia): levitating faceted crystal + orbital ring & 3 satellites.
// ---------------------------------------------------------------------------
function createPrismRig(): NpcPropRig {
  const group = new Group();
  group.name = "prism-prop";
  const coreGroup = new Group();
  const orbitRing = new Group();
  const satellites: Array<{ mesh: Mesh; phase: number; tilt: number }> = [];
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "prism",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const prismCoreMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_LINK_BLUE,
          emissive: 0x0ea5e9,
          emissiveIntensity: 0.65,
          roughness: 0.14,
          metalness: 0.45,
        }),
      );
      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.2, metalness: 0.84 }));
      const cobaltMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_COBALT, roughness: 0.22, metalness: 0.6 }));
      const tealMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_TEAL,
          emissive: 0x0ea5a5,
          emissiveIntensity: 0.72,
          roughness: 0.18,
          metalness: 0.42,
        }),
      );

      // Central faceted double-pyramid prism core.
      const coreMesh = new Mesh(bag.trackGeo(new OctahedronGeometry(0.068, 0)), prismCoreMat);
      coreMesh.scale.set(0.88, 1.38, 0.88);
      coreGroup.add(coreMesh);

      // Tilted golden equatorial collar around the core.
      const equator = new Mesh(bag.trackGeo(new TorusGeometry(0.088, 0.0055, 10, 32)), goldMat);
      equator.rotation.x = Math.PI / 2.4;
      coreGroup.add(equator);
      group.add(coreGroup);

      // Outer golden orbital ring.
      const ring = new Mesh(bag.trackGeo(new TorusGeometry(0.145, 0.006, 10, 40)), goldMat);
      ring.rotation.x = Math.PI / 2.6;
      orbitRing.add(ring);
      group.add(orbitRing);

      // Three orbiting prism satellites around the core.
      const satGeo = bag.trackGeo(new OctahedronGeometry(0.02, 0));
      const satSpecs: Array<{ mat: MeshStandardMaterial; phase: number; tilt: number }> = [
        { mat: goldMat, phase: 0, tilt: 0.24 },
        { mat: cobaltMat, phase: (Math.PI * 2) / 3, tilt: -0.22 },
        { mat: tealMat, phase: (Math.PI * 4) / 3, tilt: 0.18 },
      ];
      for (const spec of satSpecs) {
        const mesh = new Mesh(satGeo, spec.mat);
        group.add(mesh);
        satellites.push({ mesh, phase: spec.phase, tilt: spec.tilt });
      }

      leftGrip.name = "prism-left-grip";
      leftGrip.position.set(0.17, -0.05, 0.02);
      group.add(leftGrip);

      rightGrip.name = "prism-right-grip";
      rightGrip.position.set(-0.17, -0.05, 0.02);
      group.add(rightGrip);

      centerAim.name = "prism-center-aim";
      centerAim.position.set(0, 0.01, 0.02);
      group.add(centerAim);

      group.scale.setScalar(1 / scale);
      group.position.set(0, -0.11 / scale, 0.31 / scale);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "◆", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.68)" },
          { glyph: "✦", fill: "#67E8F9", stroke: "#067272", glow: "rgba(6, 114, 114, 0.62)" },
        ],
        [
          { phase: 0.0, speed: 0.38, driftX: 0.15, driftZ: 0.05, swayFreq: 2.3, swayAmp: 0.032, baseScale: 0.095 },
          { phase: 0.27, speed: 0.33, driftX: -0.14, driftZ: 0.07, swayFreq: 2.0, swayAmp: 0.034, baseScale: 0.09 },
          { phase: 0.54, speed: 0.4, driftX: 0.08, driftZ: -0.04, swayFreq: 2.6, swayAmp: 0.028, baseScale: 0.085 },
          { phase: 0.8, speed: 0.35, driftX: -0.07, driftZ: 0.08, swayFreq: 2.2, swayAmp: 0.03, baseScale: 0.092 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.5;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.42;
      const breath = Math.sin(t * w * 0.5 + 0.45) * 0.02;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.85, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.045, -sway * 0.025);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.75, phrase * 0.045, -sway * 0.022);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.02 + breath, phrase * 0.05, -sway * 0.018);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.05, 0.05);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.05, -0.05);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.02, phrase * 0.05, sway * 0.018);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.015 - celebrateEnergy * 0.08, phrase * 0.08, sway * 0.03);

      // Levitation and joyful spin surge on celebration.
      const spinSurge = celebrateEnergy * 2.4;
      group.position.set(0, (-0.11 + Math.sin(t * 2.1) * 0.014 + celebrateEnergy * 0.045) / scale, 0.31 / scale);
      coreGroup.rotation.y = t * 0.95 + spinSurge;
      coreGroup.rotation.z = Math.sin(t * 1.1) * 0.14;
      orbitRing.rotation.y = -t * 0.72 - spinSurge * 0.6;
      orbitRing.rotation.z = Math.cos(t * 0.85) * 0.22;

      const orbitRadius = 0.145;
      for (const sat of satellites) {
        const angle = t * 1.35 + sat.phase + spinSurge;
        sat.mesh.position.set(
          Math.cos(angle) * orbitRadius,
          Math.sin(angle * 1.2 + sat.phase) * 0.055 + Math.sin(angle) * orbitRadius * sat.tilt,
          Math.sin(angle) * orbitRadius,
        );
        sat.mesh.rotation.y = angle * 1.8;
        sat.mesh.rotation.x = angle * 0.9;
      }

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _centerAim, 0.4, -0.22, 0.12);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.44);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.44);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, -0.03, 0.24, 0.08, 0.88);
      for (const p of bag.particles) {
        const side = p.driftX >= 0 ? 1 : -1;
        p.sprite.position.x += side * 0.2;
      }
    },
    dispose() {
      satellites.length = 0;
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 9. Scales (Legallas): forged-gold balance scales with pivoting beam & level pans.
// ---------------------------------------------------------------------------
function createScalesRig(): NpcPropRig {
  const group = new Group();
  group.name = "scales-prop";
  const beamGroup = new Group();
  const leftPanGroup = new Group();
  const rightPanGroup = new Group();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "scales",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const goldMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.22, metalness: 0.84 }));
      const navyMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.36, metalness: 0.4 }));
      const cobaltMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_COBALT,
          emissive: 0x0568a4,
          emissiveIntensity: 0.45,
          roughness: 0.16,
          metalness: 0.48,
        }),
      );
      const chainMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_GOLD, roughness: 0.3, metalness: 0.72 }));

      // Vertical forged-gold handle shaft and decorative finials.
      const shaft = new Mesh(bag.trackGeo(new CylinderGeometry(0.011, 0.013, 0.29, 14)), goldMat);
      shaft.position.set(0, -0.02, 0);
      group.add(shaft);

      const pommel = new Mesh(bag.trackGeo(new SphereGeometry(0.02, 16, 12)), navyMat);
      pommel.position.set(0, -0.17, 0);
      group.add(pommel);

      const baseCollar = new Mesh(bag.trackGeo(new TorusGeometry(0.018, 0.005, 10, 20)), goldMat);
      baseCollar.rotation.x = Math.PI / 2;
      baseCollar.position.set(0, -0.145, 0);
      group.add(baseCollar);

      const midCollar = new Mesh(bag.trackGeo(new TorusGeometry(0.016, 0.0045, 10, 20)), navyMat);
      midCollar.rotation.x = Math.PI / 2;
      midCollar.position.set(0, 0.085, 0);
      group.add(midCollar);

      const finial = new Mesh(bag.trackGeo(new ConeGeometry(0.017, 0.052, 12)), goldMat);
      finial.position.set(0, 0.155, 0);
      group.add(finial);

      // Pivoting balance beam centered near the top of the pillar.
      beamGroup.position.set(0, 0.115, 0);
      const beam = new Mesh(bag.trackGeo(new BoxGeometry(0.29, 0.013, 0.014)), goldMat);
      beamGroup.add(beam);
      const hub = new Mesh(bag.trackGeo(new CylinderGeometry(0.02, 0.02, 0.02, 16)), navyMat);
      hub.rotation.x = Math.PI / 2;
      beamGroup.add(hub);

      const endCapGeo = bag.trackGeo(new SphereGeometry(0.012, 12, 10));
      const panDiskGeo = bag.trackGeo(new CylinderGeometry(0.056, 0.036, 0.015, 22));
      const panRimGeo = bag.trackGeo(new TorusGeometry(0.056, 0.004, 10, 26));
      const chainGeo = bag.trackGeo(new CylinderGeometry(0.0022, 0.0022, 0.135, 6));
      const crystalGeo = bag.trackGeo(new OctahedronGeometry(0.019, 0));

      const buildPan = (panGroup: Group, xOffset: number, sealMat: MeshStandardMaterial) => {
        panGroup.position.set(xOffset, 0, 0);
        const cap = new Mesh(endCapGeo, goldMat);
        panGroup.add(cap);

        const panY = -0.125;
        for (let i = 0; i < 3; i += 1) {
          const angle = (i * Math.PI * 2) / 3;
          const rimX = Math.cos(angle) * 0.048;
          const rimZ = Math.sin(angle) * 0.048;
          const rod = new Mesh(chainGeo, chainMat);
          rod.position.set(rimX * 0.5, panY * 0.5, rimZ * 0.5);
          rod.lookAt(new Vector3(rimX, panY, rimZ));
          rod.rotateX(Math.PI / 2);
          panGroup.add(rod);
        }

        const dish = new Mesh(panDiskGeo, goldMat);
        dish.position.set(0, panY, 0);
        const rim = new Mesh(panRimGeo, goldMat);
        rim.rotation.x = Math.PI / 2;
        rim.position.set(0, panY + 0.007, 0);
        const seal = new Mesh(crystalGeo, sealMat);
        seal.scale.set(0.9, 1.25, 0.9);
        seal.position.set(0, panY + 0.025, 0);
        panGroup.add(dish, rim, seal);
        beamGroup.add(panGroup);
      };

      buildPan(leftPanGroup, 0.14, cobaltMat);
      buildPan(rightPanGroup, -0.14, goldMat);
      group.add(beamGroup);

      rightGrip.name = "scales-right-grip";
      rightGrip.position.set(0, -0.105, 0);
      group.add(rightGrip);

      centerAim.name = "scales-center-aim";
      centerAim.position.set(0, 0.06, 0.01);
      group.add(centerAim);

      // Position to character's right (viewer's left) & forward so the scales silhouette stays completely clear of face & arms.
      group.scale.setScalar(1 / scale);
      group.position.set(-0.24 / scale, -0.02 / scale, 0.42 / scale);
      group.rotation.set(0, 0.14, 0);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "§", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.68)" },
          { glyph: "✦", fill: "#67E8F9", stroke: "#0568A4", glow: "rgba(5, 104, 164, 0.6)" },
        ],
        [
          { phase: 0.0, speed: 0.34, driftX: 0.15, driftZ: 0.04, swayFreq: 2.0, swayAmp: 0.028, baseScale: 0.095 },
          { phase: 0.28, speed: 0.3, driftX: -0.16, driftZ: 0.06, swayFreq: 1.8, swayAmp: 0.03, baseScale: 0.092 },
          { phase: 0.56, speed: 0.36, driftX: 0.12, driftZ: -0.04, swayFreq: 2.2, swayAmp: 0.026, baseScale: 0.088 },
          { phase: 0.82, speed: 0.32, driftX: -0.14, driftZ: 0.05, swayFreq: 2.1, swayAmp: 0.03, baseScale: 0.09 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.38;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.36;
      const breath = Math.sin(t * w * 0.5 + 0.35) * 0.018;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.65, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.038, -sway * 0.02);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.75, phrase * 0.038, -sway * 0.018);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.015 + breath, phrase * 0.042, -sway * 0.015);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.05, 0.05);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.06, -0.06);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.015, phrase * 0.04, sway * 0.016);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.01 - celebrateEnergy * 0.07, phrase * 0.065, sway * 0.026);

      // Gentle weighing oscillation with counter-rotated level pans.
      const tilt = Math.sin(t * 1.65) * 0.14 + celebrateEnergy * Math.sin(t * 10) * 0.16;
      beamGroup.rotation.z = tilt;
      leftPanGroup.rotation.z = -tilt;
      rightPanGroup.rotation.z = -tilt;
      group.position.set(-0.24 / scale, (-0.02 + Math.sin(t * 1.9) * 0.008 + celebrateEnergy * 0.035) / scale, 0.42 / scale);

      modelRoot.updateMatrixWorld(true);
      rightGrip.getWorldPosition(_rightTarget);
      if (bones.spine2) {
        bones.spine2.getWorldPosition(_spine2World);
      } else {
        _spine2World.copy(_rightTarget).addScaledVector(_pivotRight, 0.24);
      }
      // Poised left hand resting relaxed near the hip/belt so the scales stay 100% unobstructed.
      _leftTarget
        .copy(_spine2World)
        .addScaledVector(_pivotRight, 0.26)
        .addScaledVector(_pivotUp, -0.24 + Math.sin(t * w) * 0.01)
        .addScaledVector(_pivotForward, 0.08);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _spine2World, 0.38, -0.22, -0.04, 0.42, -0.18, 0.1);

      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.42);
      }
      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.12);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, 0.04, 0.28, 0.08, 0.86);
      for (const p of bag.particles) {
        const side = p.driftX >= 0 ? 1 : -1;
        p.sprite.position.x += side * 0.17;
      }
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// 10. Coin (Perkules): gleaming oversized Aspen-Gold founder medallion coin.
// ---------------------------------------------------------------------------
function createCoinRig(): NpcPropRig {
  const group = new Group();
  group.name = "coin-prop";
  const coinGroup = new Group();
  const haloRing = new Group();
  const leftGrip = new Object3D();
  const rightGrip = new Object3D();
  const centerAim = new Object3D();
  const bag = createDisposableBag();

  return {
    id: "coin",
    attach(bones, scale, scene) {
      if (!bones.spine2 || !bones.leftArm || !bones.leftForeArm || !bones.leftHand || !bones.rightArm || !bones.rightForeArm || !bones.rightHand) {
        return false;
      }

      const goldMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_GOLD,
          emissive: 0x9e7100,
          emissiveIntensity: 0.22,
          roughness: 0.2,
          metalness: 0.88,
        }),
      );
      const navyMat = bag.trackMat(new MeshStandardMaterial({ color: COLOR_NAVY, roughness: 0.34, metalness: 0.45 }));
      const cobaltMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_COBALT,
          emissive: 0x1648c4,
          emissiveIntensity: 0.28,
          roughness: 0.22,
          metalness: 0.55,
        }),
      );
      const haloMat = bag.trackMat(
        new MeshStandardMaterial({
          color: COLOR_TEAL,
          emissive: 0x0ea5a5,
          emissiveIntensity: 0.45,
          roughness: 0.2,
          metalness: 0.65,
        }),
      );

      // Beveled Aspen-Gold medallion disc.
      const disc = new Mesh(bag.trackGeo(new CylinderGeometry(0.115, 0.115, 0.022, 32)), goldMat);
      disc.rotation.x = Math.PI / 2;
      coinGroup.add(disc);

      // Milled outer rim ring.
      const rim = new Mesh(bag.trackGeo(new TorusGeometry(0.115, 0.011, 12, 36)), goldMat);
      coinGroup.add(rim);

      // Recessed navy center inlay (slightly proud so both faces show cleanly).
      const inlay = new Mesh(bag.trackGeo(new CylinderGeometry(0.086, 0.086, 0.024, 28)), navyMat);
      inlay.rotation.x = Math.PI / 2;
      coinGroup.add(inlay);

      // Inner cobalt accent ring on both faces.
      const innerRingGeo = bag.trackGeo(new TorusGeometry(0.072, 0.004, 8, 28));
      for (const sz of [1, -1]) {
        const innerRing = new Mesh(innerRingGeo, cobaltMat);
        innerRing.position.z = sz * 0.012;
        coinGroup.add(innerRing);
      }

      // Raised golden star/peak emblem on both faces.
      const emblemGeo = bag.trackGeo(new OctahedronGeometry(0.044, 0));
      for (const sz of [1, -1]) {
        const emblem = new Mesh(emblemGeo, goldMat);
        emblem.scale.set(0.95, 1.15, 0.28);
        emblem.position.z = sz * 0.015;
        coinGroup.add(emblem);
      }
      group.add(coinGroup);

      // Thin orbital halo framing the medallion.
      const halo = new Mesh(bag.trackGeo(new TorusGeometry(0.145, 0.0045, 10, 36)), haloMat);
      halo.rotation.x = Math.PI / 2.5;
      haloRing.add(halo);
      group.add(haloRing);

      leftGrip.name = "coin-left-grip";
      leftGrip.position.set(0.185, -0.055, -0.015);
      group.add(leftGrip);

      rightGrip.name = "coin-right-grip";
      rightGrip.position.set(-0.185, -0.055, -0.015);
      group.add(rightGrip);

      centerAim.name = "coin-center-aim";
      centerAim.position.set(0, 0.01, 0.02);
      group.add(centerAim);

      group.scale.setScalar(1 / scale);
      group.position.set(0, -0.14 / scale, 0.37 / scale);
      bones.spine2.add(group);

      bag.addParticles(
        [
          { glyph: "✦", fill: "#FFD100", stroke: "#001970", glow: "rgba(255, 209, 0, 0.72)" },
          { glyph: "◈", fill: "#67E8F9", stroke: "#067272", glow: "rgba(6, 114, 114, 0.62)" },
        ],
        [
          { phase: 0.0, speed: 0.36, driftX: 0.16, driftZ: 0.05, swayFreq: 2.3, swayAmp: 0.03, baseScale: 0.095 },
          { phase: 0.25, speed: 0.33, driftX: -0.15, driftZ: 0.07, swayFreq: 2.0, swayAmp: 0.032, baseScale: 0.09 },
          { phase: 0.52, speed: 0.39, driftX: 0.11, driftZ: -0.04, swayFreq: 2.5, swayAmp: 0.028, baseScale: 0.088 },
          { phase: 0.78, speed: 0.35, driftX: -0.12, driftZ: 0.06, swayFreq: 2.1, swayAmp: 0.03, baseScale: 0.092 },
        ],
        scene,
      );
      return true;
    },
    update(ctx) {
      const { t, celebrateEnergy, scale, bones, bindHipsPos, modelRoot } = ctx;
      resetAndReadPivot(ctx);

      const w = 1.52;
      const sway = Math.sin(t * w);
      const phrase = Math.sin(t * w * 0.5);
      const beatDip = Math.pow(Math.sin(t * w), 2) * 0.42;
      const breath = Math.sin(t * w * 0.5 + 0.4) * 0.02;

      applyGroundedStance(bones, scale, bindHipsPos, sway * 0.8, phrase, beatDip);

      addPivotRotation(bones.spine, _pivotQuat, _pivotQuatInv, breath, phrase * 0.045, -sway * 0.022);
      addPivotRotation(bones.spine1, _pivotQuat, _pivotQuatInv, breath * 0.75, phrase * 0.045, -sway * 0.02);
      addPivotRotation(bones.spine2, _pivotQuat, _pivotQuatInv, 0.018 + breath, phrase * 0.05, -sway * 0.018);

      addPivotRotation(bones.leftShoulder, _pivotQuat, _pivotQuatInv, 0, 0.05, 0.05);
      addPivotRotation(bones.rightShoulder, _pivotQuat, _pivotQuatInv, 0, -0.05, -0.05);

      addPivotRotation(bones.neck, _pivotQuat, _pivotQuatInv, 0.02, phrase * 0.045, sway * 0.018);
      addPivotRotation(bones.head, _pivotQuat, _pivotQuatInv, 0.012 - celebrateEnergy * 0.08, phrase * 0.075, sway * 0.028);

      // Continuous showcase spin + gentle hover + celebratory flip surge.
      coinGroup.rotation.y = t * 1.45 + celebrateEnergy * Math.PI * 2;
      coinGroup.position.y = Math.sin(t * 2.2) * 0.016 + celebrateEnergy * 0.11;
      haloRing.rotation.y = -t * 0.9;
      haloRing.rotation.z = Math.sin(t * 1.1) * 0.18;

      modelRoot.updateMatrixWorld(true);
      leftGrip.getWorldPosition(_leftTarget);
      rightGrip.getWorldPosition(_rightTarget);
      centerAim.getWorldPosition(_centerAim);
      setElbowPoles(bones, _centerAim, 0.42, -0.22, 0.1);

      if (bones.leftArm && bones.leftForeArm && bones.leftHand) {
        solveTwoBoneIK(bones.leftArm, bones.leftForeArm, bones.leftHand, _leftTarget, _leftPole, bones.leftHandTip, _centerAim, 0.44);
      }
      if (bones.rightArm && bones.rightForeArm && bones.rightHand) {
        solveTwoBoneIK(bones.rightArm, bones.rightForeArm, bones.rightHand, _rightTarget, _rightPole, bones.rightHandTip, _centerAim, 0.44);
      }

      group.getWorldPosition(_propWorld);
      updateFloatingParticles(bag.particles, _propWorld, t, celebrateEnergy, -0.03, 0.24, 0.08, 0.88);
      for (const p of bag.particles) {
        const side = p.driftX >= 0 ? 1 : -1;
        p.sprite.position.x += side * 0.18;
      }
    },
    dispose() {
      bag.disposeAll(group);
    },
  };
}

// ---------------------------------------------------------------------------
// Creative Hero Agent Studio Terrace props (Decision 36, reuse base rigs cleanly)
// ---------------------------------------------------------------------------
function createPrismLensRig(): NpcPropRig {
  const inner = createPrismRig();
  return { ...inner, id: "prism_lens" };
}

function createZoetropeRig(): NpcPropRig {
  const inner = createAstrolabeRig();
  return { ...inner, id: "zoetrope" };
}

function createTuningForkRig(): NpcPropRig {
  const inner = createTridentRig();
  return { ...inner, id: "tuning_fork" };
}

function createCitternRig(): NpcPropRig {
  const inner = createOcarinaRig();
  return { ...inner, id: "cittern" };
}

function createSpeakingHornRig(): NpcPropRig {
  const inner = createSpyglassRig();
  return { ...inner, id: "speaking_horn" };
}

export const NPC_PROP_REGISTRY: Readonly<Record<NpcPropId, () => NpcPropRig>> = {
  ocarina: createOcarinaRig,
  ledger: createLedgerRig,
  astrolabe: createAstrolabeRig,
  staff: createStaffRig,
  spyglass: createSpyglassRig,
  scroll: createScrollRig,
  trident: createTridentRig,
  prism: createPrismRig,
  scales: createScalesRig,
  coin: createCoinRig,
  prism_lens: createPrismLensRig,
  zoetrope: createZoetropeRig,
  tuning_fork: createTuningForkRig,
  cittern: createCitternRig,
  speaking_horn: createSpeakingHornRig,
};

export function createNpcPropRig(id: NpcPropId): NpcPropRig {
  return NPC_PROP_REGISTRY[id]();
}
