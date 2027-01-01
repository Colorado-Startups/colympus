// SPDX-License-Identifier: Apache-2.0
// Modular procedural Battle VFX registry for full-body 3D Colympus NPCs.
// Imported only by the dynamically loaded npc-stage-3d.ts stage module; never
// import from up-front client scripts.
import {
  CanvasTexture,
  DodecahedronGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  PlaneGeometry,
  PointLight,
  RingGeometry,
  type Scene,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from "three";

export type BattleVfxId = "mother_earth";

export interface BattleVfxContext {
  scene: Scene;
  pivot: Object3D;
  bones: {
    leftHand: Object3D | null;
    rightHand: Object3D | null;
    hips: Object3D | null;
  };
  scale: number;
}

export interface BattleVfxRig {
  readonly id: BattleVfxId;
  setActive(active: boolean): void;
  isActive(): boolean;
  update(dt: number, elapsed: number): void;
  dispose(): void;
}

export function resolveBattleVfxId(
  slug: string | null | undefined,
  prop: string | null | undefined,
): BattleVfxId | null {
  const normSlug = typeof slug === "string" ? slug.trim().toLowerCase() : "";
  const normProp = typeof prop === "string" ? prop.trim().toLowerCase() : "";
  if (normSlug === "gameia" || normProp === "prism") {
    return "mother_earth";
  }
  return null;
}

const RAMP_SEC = 0.35;
const SHOCKWAVE_PERIOD_SEC = 2.85;
const SHARD_COUNT = 8;
const MOTE_COUNT = 20;
const MOTE_MIN_Y = 0.12;
const MOTE_MAX_Y = 2.05;
const MOTE_SPAN_Y = MOTE_MAX_Y - MOTE_MIN_Y;

function createEarthRuneTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const cx = size * 0.5;
  const cy = size * 0.5;

  // Soft translucent emerald earth disc base for crisp contrast on light backdrops.
  const baseGrad = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.49);
  baseGrad.addColorStop(0, "rgba(16, 185, 129, 0.24)");
  baseGrad.addColorStop(0.55, "rgba(6, 95, 70, 0.26)");
  baseGrad.addColorStop(0.84, "rgba(217, 119, 6, 0.30)");
  baseGrad.addColorStop(1, "rgba(6, 95, 70, 0)");
  ctx.fillStyle = baseGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.49, 0, Math.PI * 2);
  ctx.fill();

  // Outer emerald and inner Aspen gold concentric rings.
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(6, 95, 70, 0.92)";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.44, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(217, 119, 6, 0.95)";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.37, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(16, 185, 129, 0.88)";
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.23, 0, Math.PI * 2);
  ctx.stroke();

  // Eight-pointed botanical/mountain compass rune radiating outward.
  const petals = 8;
  for (let i = 0; i < petals; i += 1) {
    const a = (i / petals) * Math.PI * 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);

    ctx.beginPath();
    ctx.moveTo(0, -size * 0.23);
    ctx.quadraticCurveTo(size * 0.055, -size * 0.31, 0, -size * 0.43);
    ctx.quadraticCurveTo(-size * 0.055, -size * 0.31, 0, -size * 0.23);
    ctx.fillStyle = i % 2 === 0 ? "rgba(16, 185, 129, 0.72)" : "rgba(245, 158, 11, 0.76)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(6, 95, 70, 0.85)";
    ctx.stroke();

    // Small diamond rune tick on outer ring.
    ctx.beginPath();
    ctx.moveTo(0, -size * 0.465);
    ctx.lineTo(size * 0.02, -size * 0.44);
    ctx.lineTo(0, -size * 0.415);
    ctx.lineTo(-size * 0.02, -size * 0.44);
    ctx.closePath();
    ctx.fillStyle = "rgba(245, 158, 11, 0.92)";
    ctx.fill();

    ctx.restore();
  }

  // Stylized mountain triangle chevron inside the inner circle.
  ctx.strokeStyle = "rgba(6, 95, 70, 0.85)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.14, cy + size * 0.07);
  ctx.lineTo(cx - size * 0.03, cy - size * 0.11);
  ctx.lineTo(cx + size * 0.04, cy + size * 0.02);
  ctx.lineTo(cx + size * 0.09, cy - size * 0.05);
  ctx.lineTo(cx + size * 0.15, cy + size * 0.07);
  ctx.stroke();

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function createHandHaloTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, size * 0.04, half, half, half);
  grad.addColorStop(0, "rgba(254, 243, 199, 0.95)");
  grad.addColorStop(0.24, "rgba(245, 158, 11, 0.82)");
  grad.addColorStop(0.52, "rgba(16, 185, 129, 0.65)");
  grad.addColorStop(0.78, "rgba(6, 95, 70, 0.28)");
  grad.addColorStop(1, "rgba(6, 95, 70, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function easeOutCubic(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return 1 - (1 - c) ** 3;
}

interface OrbitShard {
  mesh: Mesh;
  angleOffset: number;
  orbitRadius: number;
  orbitSpeed: number;
  baseY: number;
  bobAmp: number;
  bobSpeed: number;
  spinX: number;
  spinY: number;
  baseScale: number;
  scaleVec: [number, number, number];
}

interface RisingMote {
  mesh: Mesh;
  material: MeshBasicMaterial;
  angleOffset: number;
  radius: number;
  orbitSpeed: number;
  riseSpeed: number;
  phase: number;
  baseScale: number;
  spinSpeed: number;
}

interface HandOrb {
  core: Mesh;
  coreMat: MeshStandardMaterial;
  halo: Sprite;
  haloMat: SpriteMaterial;
  worldPos: Vector3;
}

function createMotherEarthVfxRig(ctx: BattleVfxContext): BattleVfxRig {
  const vfxRoot = new Group();
  vfxRoot.name = "mother_earth_battle_vfx";
  vfxRoot.visible = false;
  ctx.scene.add(vfxRoot);

  const uplight = new PointLight(0x34d399, 0, 3.8);
  uplight.position.set(0, 0.35, 0.4);
  ctx.scene.add(uplight);

  const disposables: Array<{ dispose(): void }> = [];

  // 1. Ground earth rune disc and expanding shockwave ring.
  const runeTex = createEarthRuneTexture();
  if (runeTex) disposables.push(runeTex);

  const runeGeo = new PlaneGeometry(1.75, 1.75);
  const runeMat = new MeshBasicMaterial({
    ...(runeTex ? { map: runeTex } : {}),
    color: runeTex ? 0xffffff : 0x059669,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: DoubleSide,
  });
  const runeMesh = new Mesh(runeGeo, runeMat);
  runeMesh.rotation.x = -Math.PI / 2;
  runeMesh.position.y = 0.015;
  vfxRoot.add(runeMesh);
  disposables.push(runeGeo, runeMat);

  const ringGeo = new RingGeometry(0.46, 0.56, 48);
  const ringMat = new MeshBasicMaterial({
    color: 0x059669,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: DoubleSide,
  });
  const ringMesh = new Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.02;
  vfxRoot.add(ringMesh);
  disposables.push(ringGeo, ringMat);

  const goldRingGeo = new RingGeometry(0.57, 0.62, 48);
  const goldRingMat = new MeshBasicMaterial({
    color: 0xd97706,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: DoubleSide,
  });
  const goldRingMesh = new Mesh(goldRingGeo, goldRingMat);
  goldRingMesh.rotation.x = -Math.PI / 2;
  goldRingMesh.position.y = 0.022;
  vfxRoot.add(goldRingMesh);
  disposables.push(goldRingGeo, goldRingMat);

  // 2. Eight levitating Colorado sandstone and emerald crystal shards.
  const sandstoneGeo = new DodecahedronGeometry(0.085, 0);
  const crystalGeo = new OctahedronGeometry(0.078, 0);
  const sandstoneMatA = new MeshStandardMaterial({
    color: 0xb45309,
    roughness: 0.86,
    metalness: 0.05,
  });
  const sandstoneMatB = new MeshStandardMaterial({
    color: 0x9a3412,
    roughness: 0.88,
    metalness: 0.04,
  });
  const crystalMat = new MeshStandardMaterial({
    color: 0x059669,
    emissive: 0x10b981,
    emissiveIntensity: 0.7,
    roughness: 0.24,
    metalness: 0.15,
  });
  disposables.push(sandstoneGeo, crystalGeo, sandstoneMatA, sandstoneMatB, crystalMat);

  const shards: OrbitShard[] = [];
  for (let i = 0; i < SHARD_COUNT; i += 1) {
    const isCrystal = i % 2 === 1;
    const mat = isCrystal ? crystalMat : i % 4 === 0 ? sandstoneMatA : sandstoneMatB;
    const geo = isCrystal ? crystalGeo : sandstoneGeo;
    const mesh = new Mesh(geo, mat);
    const frac = i / SHARD_COUNT;
    const orbitRadius = 0.58 + (i % 3) * 0.13 + (isCrystal ? 0.02 : 0);
    const baseY = 0.24 + frac * 1.25;
    const scaleVec: [number, number, number] = isCrystal
      ? [0.72, 1.48, 0.72]
      : [1.15, 0.78, 0.92];
    const baseScale = isCrystal ? 0.92 + (i % 3) * 0.12 : 0.82 + (i % 3) * 0.14;
    vfxRoot.add(mesh);
    shards.push({
      mesh,
      angleOffset: frac * Math.PI * 2,
      orbitRadius,
      orbitSpeed: isCrystal ? 0.82 : 0.58,
      baseY,
      bobAmp: 0.12 + (i % 3) * 0.04,
      bobSpeed: 1.5 + (i % 4) * 0.32,
      spinX: (i % 2 === 0 ? 1 : -1) * (0.7 + (i % 3) * 0.28),
      spinY: (i % 3 === 0 ? -1 : 1) * (0.9 + (i % 2) * 0.35),
      baseScale,
      scaleVec,
    });
  }

  // 3. Twenty rising botanical leaf and Aspen-gold energy motes.
  const moteGeo = new OctahedronGeometry(0.036, 0);
  disposables.push(moteGeo);
  const moteColors = [0x15803d, 0x22c55e, 0xf59e0b, 0x059669];
  const motes: RisingMote[] = [];
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      color: moteColors[i % moteColors.length]!,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new Mesh(moteGeo, mat);
    vfxRoot.add(mesh);
    disposables.push(mat);
    motes.push({
      mesh,
      material: mat,
      angleOffset: (i / MOTE_COUNT) * Math.PI * 2 + (i % 3) * 0.31,
      radius: 0.34 + ((i * 37) % 100) / 100 * 0.52,
      orbitSpeed: 0.55 + (i % 5) * 0.14,
      riseSpeed: 0.42 + (i % 4) * 0.11,
      phase: i / MOTE_COUNT,
      baseScale: 0.72 + (i % 4) * 0.18,
      spinSpeed: 2.2 + (i % 3) * 0.9,
    });
  }

  // 4. Hand-tracked emerald-gold earth energy orbs in scene space.
  const haloTex = createHandHaloTexture();
  if (haloTex) disposables.push(haloTex);
  const orbCoreGeo = new SphereGeometry(0.055, 16, 12);
  disposables.push(orbCoreGeo);

  const makeHandOrb = (): HandOrb => {
    const coreMat = new MeshStandardMaterial({
      color: 0x059669,
      emissive: 0x10b981,
      emissiveIntensity: 1.15,
      roughness: 0.2,
      metalness: 0.1,
      transparent: true,
      opacity: 0,
    });
    const core = new Mesh(orbCoreGeo, coreMat);
    const haloMat = new SpriteMaterial({
      ...(haloTex ? { map: haloTex } : {}),
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const halo = new Sprite(haloMat);
    halo.visible = Boolean(haloTex);
    halo.scale.set(0.32, 0.32, 1);
    vfxRoot.add(core);
    vfxRoot.add(halo);
    disposables.push(coreMat, haloMat);
    return {
      core,
      coreMat,
      halo,
      haloMat,
      worldPos: new Vector3(),
    };
  };

  const leftOrb = makeHandOrb();
  const rightOrb = makeHandOrb();
  const leftFallbackPos = new Vector3(-0.55, 1.15, 0.12);
  const rightFallbackPos = new Vector3(0.55, 1.15, 0.12);

  let active = false;
  let intensity = 0;
  let disposed = false;

  const readHandWorldPos = (bone: Object3D | null, fallback: Vector3, out: Vector3) => {
    if (bone && typeof bone.getWorldPosition === "function") {
      bone.getWorldPosition(out);
    } else {
      out.copy(fallback);
    }
  };

  const updateHandOrb = (
    orb: HandOrb,
    eased: number,
    spreadBoost: number,
    elapsed: number,
    phaseOffset: number,
  ) => {
    const pulse = 1 + Math.sin(elapsed * 5.2 + phaseOffset) * 0.16;
    const coreScale = Math.max(0.001, eased * pulse * (0.92 + spreadBoost * 0.35));
    orb.core.position.copy(orb.worldPos);
    orb.core.scale.set(coreScale, coreScale, coreScale);
    orb.coreMat.opacity = Math.min(1, eased * 0.92);
    orb.coreMat.emissiveIntensity = 0.8 + spreadBoost * 1.1 + Math.sin(elapsed * 6.0 + phaseOffset) * 0.25;

    const haloSize = Math.max(0.001, (0.3 + spreadBoost * 0.18) * pulse * eased);
    orb.halo.position.copy(orb.worldPos);
    orb.halo.scale.set(haloSize, haloSize, 1);
    orb.haloMat.opacity = Math.min(0.95, eased * (0.72 + spreadBoost * 0.22));
  };

  return {
    id: "mother_earth",
    setActive(nextActive: boolean) {
      if (disposed) return;
      active = Boolean(nextActive);
      if (active) {
        vfxRoot.visible = true;
      }
    },
    isActive() {
      return active;
    },
    update(dt: number, elapsed: number) {
      if (disposed) return;
      const step = Math.max(0, dt) / RAMP_SEC;
      if (active) {
        intensity = Math.min(1, intensity + step);
      } else {
        intensity = Math.max(0, intensity - step);
      }

      if (intensity <= 0.001 && !active) {
        vfxRoot.visible = false;
        uplight.intensity = 0;
        return;
      }

      vfxRoot.visible = true;
      const eased = easeOutCubic(intensity);

      // Subtle emerald-gold uplight on Gameia's coat and boots during Battle.
      uplight.intensity = (1.45 + Math.sin(elapsed * 3.4) * 0.2) * eased;

      // Ground rune slow rotation and gentle breathing.
      const runeBreath = 1 + Math.sin(elapsed * 2.2) * 0.045;
      runeMesh.rotation.z = elapsed * 0.28;
      runeMesh.scale.set(runeBreath * eased, runeBreath * eased, 1);
      runeMat.opacity = 0.86 * eased;

      // Expanding emerald + Aspen gold shockwave ring synced to cast energy.
      const wavePhase = (elapsed % SHOCKWAVE_PERIOD_SEC) / SHOCKWAVE_PERIOD_SEC;
      const waveRadius = 0.55 + easeOutCubic(wavePhase) * 1.42;
      const waveFade = (1 - wavePhase) ** 1.35;
      ringMesh.scale.set(waveRadius, waveRadius, 1);
      ringMat.opacity = 0.62 * waveFade * eased;

      const goldPhase = ((elapsed + SHOCKWAVE_PERIOD_SEC * 0.16) % SHOCKWAVE_PERIOD_SEC) / SHOCKWAVE_PERIOD_SEC;
      const goldRadius = 0.5 + easeOutCubic(goldPhase) * 1.35;
      const goldFade = (1 - goldPhase) ** 1.4;
      goldRingMesh.scale.set(goldRadius, goldRadius, 1);
      goldRingMat.opacity = 0.56 * goldFade * eased;

      // Levitating sandstone and emerald crystal vortex.
      for (const shard of shards) {
        const angle = shard.angleOffset + elapsed * shard.orbitSpeed;
        const radiusPulse = shard.orbitRadius + Math.sin(elapsed * 1.7 + shard.angleOffset) * 0.06;
        const y = shard.baseY + Math.sin(elapsed * shard.bobSpeed + shard.angleOffset) * shard.bobAmp;
        shard.mesh.position.set(
          Math.cos(angle) * radiusPulse,
          y,
          Math.sin(angle) * radiusPulse,
        );
        shard.mesh.rotation.x = elapsed * shard.spinX;
        shard.mesh.rotation.y = elapsed * shard.spinY;
        const s = shard.baseScale * eased;
        shard.mesh.scale.set(
          shard.scaleVec[0] * s,
          shard.scaleVec[1] * s,
          shard.scaleVec[2] * s,
        );
      }

      // Rising botanical leaf and Aspen-gold motes.
      for (const mote of motes) {
        const p = (mote.phase + elapsed * mote.riseSpeed / MOTE_SPAN_Y) % 1;
        const y = MOTE_MIN_Y + p * MOTE_SPAN_Y;
        const angle = mote.angleOffset + elapsed * mote.orbitSpeed + p * 2.1;
        const r = mote.radius * (0.86 + Math.sin(p * Math.PI) * 0.28);
        mote.mesh.position.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
        mote.mesh.rotation.y = elapsed * mote.spinSpeed;
        mote.mesh.rotation.z = elapsed * mote.spinSpeed * 0.7;
        const lifeAlpha = Math.sin(p * Math.PI);
        const s = mote.baseScale * (0.65 + lifeAlpha * 0.55) * eased;
        mote.mesh.scale.set(s * 0.7, s * 1.35, s * 0.55);
        mote.material.opacity = 0.88 * lifeAlpha * eased;
      }

      // Hand-tracked orbs flare stronger as Gameia sweeps her arms wide open.
      // Read each hand world position once per frame so bone matrices are not walked twice.
      readHandWorldPos(ctx.bones.leftHand, leftFallbackPos, leftOrb.worldPos);
      readHandWorldPos(ctx.bones.rightHand, rightFallbackPos, rightOrb.worldPos);

      let spreadBoost = 0.35;
      if (
        ctx.bones.leftHand &&
        ctx.bones.rightHand &&
        typeof ctx.bones.leftHand.getWorldPosition === "function" &&
        typeof ctx.bones.rightHand.getWorldPosition === "function"
      ) {
        const span = Math.hypot(
          rightOrb.worldPos.x - leftOrb.worldPos.x,
          rightOrb.worldPos.y - leftOrb.worldPos.y,
          rightOrb.worldPos.z - leftOrb.worldPos.z,
        );
        spreadBoost = Math.max(0, Math.min(1, (span - 0.55) / 0.85));
      }

      updateHandOrb(leftOrb, eased, spreadBoost, elapsed, 0);
      updateHandOrb(rightOrb, eased, spreadBoost, elapsed, Math.PI * 0.65);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      active = false;
      intensity = 0;
      vfxRoot.visible = false;
      uplight.intensity = 0;
      ctx.scene.remove(vfxRoot);
      ctx.scene.remove(uplight);
      (uplight as { dispose?: () => void }).dispose?.();
      for (const item of disposables) {
        item.dispose();
      }
      disposables.length = 0;
    },
  };
}

export function createBattleVfxRig(
  id: BattleVfxId,
  ctx: BattleVfxContext,
): BattleVfxRig {
  switch (id) {
    case "mother_earth":
      return createMotherEarthVfxRig(ctx);
  }
}
