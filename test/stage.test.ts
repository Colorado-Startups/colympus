// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertStrictCspHtml, validateGlbBuffer } from '@colorado-startups/character-kit/game';
import {
  CHARACTER_NPC_CATALOG,
  CHARACTER_NPC_SCHEMA_ID,
  CHARACTER_NPC_SCHEMA_VERSION,
  CHARACTERS,
  NPC_PROP_IDS,
  ROSTER_MANIFEST,
  validateCharacterNpc,
} from '../roster/index.ts';
import type { QuestProgressSnapshot } from '../ui/src-ts/quests.ts';
import {
  createHeroStageController,
  detectStageCapability,
  type StageMediaQuery,
} from '../ui/src-ts/npc-stage.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_GLB_BYTES = 1_500_000;
const MAX_GLB_TRIANGLES = 25_000;

const EXPECTED_PROPS: Record<string, string> = {
  assistwen: 'ledger',
  calendriel: 'astrolabe',
  gameia: 'prism',
  guildalf: 'staff',
  leaderbeard: 'spyglass',
  legallas: 'scales',
  linken: 'ocarina',
  perkules: 'coin',
  knowstor: 'scroll',
  webseidon: 'trident',
  magelin: 'prism_lens',
  vidionys: 'zoetrope',
  foloki: 'tuning_fork',
  songstrider: 'cittern',
  vocalrie: 'speaking_horn',
};

const EMPTY_QUEST_SNAPSHOT: QuestProgressSnapshot = {
  endowedXp: 850,
  earnedXp: 0,
  totalXp: 850,
  level: 2,
  xpPerLevel: 500,
  completedCount: 0,
  totalQuests: 32,
  completed: {},
};

class FakeNode {
  tagName: string;
  id = '';
  className = '';
  type = '';
  src = '';
  alt = '';
  width = 0;
  height = 0;
  textContent = '';
  hidden = false;
  open = false;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeNode[] = [];
  listeners = new Map<string, Array<(ev?: unknown) => unknown>>();
  focused = 0;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeNode[]): void {
    this.children = [...nodes];
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
    if (name === 'open') this.open = false;
  }

  showModal(): void {
    this.open = true;
    this.attributes.open = '';
  }

  close(): void {
    this.open = false;
    delete this.attributes.open;
  }

  focus(): void {
    this.focused += 1;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 400, height: 300 };
  }

  addEventListener(event: string, fn: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
  }

  removeEventListener(event: string, fn: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(event);
    if (!list) return;
    this.listeners.set(
      event,
      list.filter((entry) => entry !== fn),
    );
  }

  dispatch(event: string, ev?: unknown): void {
    const eventObj =
      ev && typeof ev === 'object'
        ? { currentTarget: this, target: this, preventDefault: () => {}, ...ev }
        : { currentTarget: this, target: this, preventDefault: () => {} };
    for (const fn of [...(this.listeners.get(event) ?? [])]) {
      fn(eventObj);
    }
  }

  findAll(predicate: (el: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }

  findOne(predicate: (el: FakeNode) => boolean): FakeNode | undefined {
    return this.findAll(predicate)[0];
  }
}

function withFakeDocument<T>(fn: () => T): T {
  const prevDoc = globalThis.document;
  const fakeDoc = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
}

async function withFakeDocumentAsync<T>(fn: () => Promise<T>): Promise<T> {
  const prevDoc = globalThis.document;
  const fakeDoc = {
    createElement: (tag: string) => new FakeNode(tag),
    createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  try {
    return await fn();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
}

test('all 15 bundled GLBs exist in ui/models and ui/dist/models, stay <= 1.5 MB, and pass glTF validation', () => {
  assert.equal(CHARACTERS.length, 15);
  const propSet = new Set<string>(NPC_PROP_IDS);

  for (const character of CHARACTERS) {
    assert.equal(character.stage.model, `./models/${character.slug}.glb`);
    assert.equal(character.stage.poster, `./avatars/${character.slug}-512.png`);
    assert.equal(character.stage.prop, EXPECTED_PROPS[character.slug]);
    assert.equal(propSet.has(character.stage.prop), true);

    for (const base of ['ui', join('ui', 'dist')]) {
      const glbPath = join(ROOT, base, 'models', `${character.slug}.glb`);
      assert.equal(existsSync(glbPath), true, `Missing ${glbPath}`);
      const buf = readFileSync(glbPath);
      assert.ok(buf.byteLength <= MAX_GLB_BYTES, `${glbPath} exceeds ${MAX_GLB_BYTES} bytes (${buf.byteLength})`);
      const summary = validateGlbBuffer(buf, {
        maxBytes: MAX_GLB_BYTES,
        maxTriangles: MAX_GLB_TRIANGLES,
      });
      assert.equal(summary.ok, true, `Invalid GLB ${glbPath}: ${summary.errors.join('; ')}`);
      const jsonLen = buf.readUInt32LE(12);
      const doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as {
        buffers?: unknown[];
        animations?: Array<{ name?: string }>;
        extensionsRequired?: string[];
      };
      assert.equal(doc.buffers?.length, 1, `${glbPath} must remain single-buffer`);
      assert.ok((doc.animations?.length ?? 0) >= 3, `${glbPath} missing 3-movement mocap animations`);
      assert.equal(
        doc.extensionsRequired?.includes('EXT_meshopt_compression') ?? false,
        false,
        `${glbPath} must not require EXT_meshopt_compression under strict CSP`,
      );
      assert.equal(
        doc.extensionsRequired?.includes('KHR_mesh_quantization') ?? false,
        false,
        `${glbPath} must not require KHR_mesh_quantization`,
      );
      const clipNames = new Set((doc.animations ?? []).map((a) => a.name ?? ''));
      const moves = character.stage.movements;
      assert.ok(moves, `${character.slug} missing stage.movements in roster/characters.json`);
      assert.equal(character.stage.defaultMovement, 'greeting', `${character.slug} defaultMovement must be greeting`);
      for (const mode of ['greeting', 'dance', 'battle'] as const) {
        const ref: string | readonly string[] | undefined = moves[mode];
        assert.ok(ref, `${character.slug} missing stage.movements.${mode}`);
        const expectedNames: readonly string[] = Array.isArray(ref) ? ref : [ref];
        for (const clipName of expectedNames) {
          assert.equal(clipNames.has(clipName), true, `${glbPath} missing clip "${clipName}" for ${mode}`);
        }
      }
    }
  }
});

test('build splits Three.js into a lazy chunk and keeps index.html strictly CSP-compliant with zero CDN URLs', () => {
  const indexHtml = readFileSync(join(ROOT, 'ui', 'dist', 'index.html'), 'utf8');
  assertStrictCspHtml(indexHtml);
  assert.equal(/https?:\/\/(?:unpkg|cdn\.|jsdelivr|cdnjs)/i.test(indexHtml), false);

  const mainJs = readFileSync(join(ROOT, 'ui', 'dist', 'main.js'), 'utf8');
  assert.equal(mainJs.includes('WebGLRenderer'), false, 'main.js must not statically bundle WebGLRenderer');
  assert.equal(mainJs.includes('GLTFLoader'), false, 'main.js must not statically bundle GLTFLoader');

  const chunksDir = join(ROOT, 'ui', 'dist', 'chunks');
  assert.equal(existsSync(chunksDir), true, 'Expected lazy chunks directory in ui/dist/chunks');
  const chunkFiles = readdirSync(chunksDir).filter((f) => f.endsWith('.js'));
  assert.ok(chunkFiles.length >= 1, 'Expected at least one lazy Three.js JS chunk');
  const combinedChunks = chunkFiles.map((f) => readFileSync(join(chunksDir, f), 'utf8')).join('\n');
  assert.equal(combinedChunks.includes('WebGLRenderer'), true);
  assert.equal(combinedChunks.includes('GLTFLoader'), true);
});

test('detectStageCapability classifies 3d, reduced-motion, low-gpu, and no-webgl cleanly', () => {
  const mmOff = (): StageMediaQuery => ({ matches: false });
  const mmReduceMotion = (q: string): StageMediaQuery => ({
    matches: q === '(prefers-reduced-motion: reduce)',
  });
  const mmReduceData = (q: string): StageMediaQuery => ({
    matches: q === '(prefers-reduced-data: reduce)',
  });

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192, renderer: 'Apple M4' }),
    }).mode,
    '3d',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmReduceMotion,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
    }).mode,
    'reduced-motion',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmReduceData,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ connection: { saveData: true }, deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 2, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 2 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 1024 }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 4 }),
      probeWebGL: () => ({ supported: true, maxTextureSize: 4096, renderer: 'Google SwiftShader' }),
    }).mode,
    'low-gpu',
  );

  assert.equal(
    detectStageCapability({
      matchMedia: mmOff,
      navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
      probeWebGL: () => ({ supported: false }),
    }).mode,
    'no-webgl',
  );
});

test('createHeroStageController renders all 10 unlocked and locked states, disposes previous 3D stage, and handles dialog and pause', async () => {
  await withFakeDocumentAsync(async () => {
    const heroEl = new FakeNode('article');
    const loadedModels: string[] = [];
    const loadedPrompts: string[] = [];
    const disposedCount = { n: 0 };
    const visibilityLog: boolean[] = [];

    const controller = createHeroStageController(heroEl as unknown as HTMLElement, {
      onLoadQuest: (prompt) => loadedPrompts.push(prompt),
      deps: {
        matchMedia: () => ({ matches: false }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192, renderer: 'Apple M4' }),
        loadStage3D: async () => ({
          mountNpcStage3D: async (_container, _canvas, modelUrl) => {
            loadedModels.push(modelUrl);
            return {
              setPointer: () => undefined,
              celebrate: () => undefined,
              setMovement: () => undefined,
              getMovement: () => 'greeting' as const,
              getAvailableMovements: () => ['greeting', 'dance', 'battle'] as const,
              setVisible: (v: boolean) => visibilityLog.push(v),
              dispose: () => {
                disposedCount.n += 1;
              },
            };
          },
        }),
      },
    });

    let renders = 0;
    for (const unlocked of [true, false]) {
      for (const character of CHARACTERS) {
        controller.render(character, unlocked, EMPTY_QUEST_SNAPSHOT);
        await new Promise((r) => setTimeout(r, 0));
        renders += 1;

        assert.equal(heroEl.dataset.characterSlug, character.slug);
        assert.equal(heroEl.dataset.unlockState, unlocked ? 'unlocked' : 'locked');

        const stageEl = heroEl.findOne((el) => el.className === 'npc-stage');
        assert.ok(stageEl);
        assert.equal(stageEl.dataset.characterNpc, character.slug);
        assert.equal(stageEl.dataset.npcSchema, CHARACTER_NPC_SCHEMA_ID);
        assert.equal(stageEl.dataset.unlockState, unlocked ? 'unlocked' : 'locked');
        assert.equal(stageEl.dataset.npcRenderMode, '3d');
        assert.equal(stageEl.getAttribute('role'), 'group');
        assert.ok(stageEl.getAttribute('aria-label')?.includes(character.name));

        const actorBtn = heroEl.findOne((el) => el.className === 'npc-stage__actor');
        assert.ok(actorBtn);
        assert.equal(actorBtn.dataset.npcModel, character.stage.model);
        assert.equal(actorBtn.dataset.npcProp, character.stage.prop);
        assert.equal(actorBtn.dataset.npc3dReady, 'true');
        assert.equal(actorBtn.getAttribute('aria-haspopup'), 'dialog');
        assert.equal(actorBtn.getAttribute('aria-controls'), 'npcQuestDialog');

        const lockBadge = heroEl.findOne((el) => el.className === 'npc-stage__lock-badge');
        assert.equal(Boolean(lockBadge), !unlocked);

        const disclosures = heroEl.findAll((el) => el.className === 'hero-disclosure');
        assert.equal(disclosures.length, 2, `${character.slug} must render card and dialog disclosures`);
        for (const d of disclosures) {
          assert.ok(
            d.textContent.includes(character.stage.npc.disclosure),
            `${character.slug} disclosure missing stage.npc.disclosure`,
          );
          assert.ok(
            /review\s+and\s+approve\s+outbound\s+actions/i.test(d.textContent),
            `${character.slug} disclosure missing human-review reminder`,
          );
        }
      }
    }

    assert.equal(loadedModels.length, renders);
    assert.equal(disposedCount.n, renders - 1);

    // Pause / resume motion toggle
    const pauseBtn = heroEl.findOne((el) => el.dataset.npcPause === 'true');
    assert.ok(pauseBtn);
    assert.equal(pauseBtn.hidden, false);
    pauseBtn.dispatch('click');
    assert.equal(pauseBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(visibilityLog.at(-1), false);
    pauseBtn.dispatch('click');
    assert.equal(pauseBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(visibilityLog.at(-1), true);

    // Dialog open, Escape close, focus restore, and Load Quest in Desk
    const actorBtn = heroEl.findOne((el) => el.className === 'npc-stage__actor');
    const dialog = heroEl.findOne((el) => el.id === 'npcQuestDialog');
    const acceptBtn = heroEl.findOne((el) => el.dataset.npcAccept === 'true');
    assert.ok(actorBtn && dialog && acceptBtn);

    actorBtn.dispatch('click');
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.open, true);

    dialog.dispatch('keydown', { key: 'Escape' });
    assert.equal(dialog.hidden, true);
    assert.equal(dialog.open, false);
    assert.equal(actorBtn.focused, 1);

    actorBtn.dispatch('click');
    acceptBtn.dispatch('click');
    assert.equal(dialog.hidden, true);
    assert.equal(loadedPrompts.length, 1);
    assert.equal(loadedPrompts[0], CHARACTERS[CHARACTERS.length - 1]?.sampleQuests[0]?.title);

    controller.dispose();
    assert.equal(disposedCount.n, renders);
  });
});

test('reduced-motion (initial + runtime) and low-gpu modes keep static poster fallback without loading Three.js', async () => {
  await withFakeDocumentAsync(async () => {
    let loadCalls = 0;
    let motionListener: ((ev: { matches: boolean }) => void) | undefined;
    const disposed = { n: 0 };

    // Initial reduced motion -> never calls loadStage3D
    const rmHero = new FakeNode('article');
    const rmCtrl = createHeroStageController(rmHero as unknown as HTMLElement, {
      deps: {
        matchMedia: (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
        loadStage3D: async () => {
          loadCalls += 1;
          throw new Error('Must not load Three.js under reduced motion');
        },
      },
    });
    rmCtrl.render(CHARACTERS[0], true, EMPTY_QUEST_SNAPSHOT);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(loadCalls, 0);
    assert.equal(rmHero.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, 'reduced-motion');
    assert.equal(rmHero.findOne((el) => el.dataset.npcPause === 'true')?.hidden, true);
    rmCtrl.dispose();

    // Runtime switch to reduced motion -> disposes active 3D stage
    const liveHero = new FakeNode('article');
    const liveCtrl = createHeroStageController(liveHero as unknown as HTMLElement, {
      deps: {
        matchMedia: () => ({
          matches: false,
          addEventListener: (_t, fn) => {
            motionListener = fn;
          },
          removeEventListener: () => {
            motionListener = undefined;
          },
        }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
        loadStage3D: async () => ({
          mountNpcStage3D: async () => ({
            setPointer: () => undefined,
            celebrate: () => undefined,
            setMovement: () => undefined,
            getMovement: () => 'greeting' as const,
            getAvailableMovements: () => ['greeting', 'dance', 'battle'] as const,
            setVisible: () => undefined,
            dispose: () => {
              disposed.n += 1;
            },
          }),
        }),
      },
    });
    liveCtrl.render(CHARACTERS[6], true, EMPTY_QUEST_SNAPSHOT);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(liveHero.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, '3d');

    motionListener?.({ matches: true });
    assert.equal(disposed.n, 1);
    assert.equal(liveHero.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, 'reduced-motion');
    assert.equal(liveHero.findOne((el) => el.className === 'npc-stage__actor')?.dataset.npc3dReady, undefined);

    // Runtime switch back from reduced motion -> remounts live 3D instead of staying on poster
    motionListener?.({ matches: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(liveHero.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, '3d');
    assert.equal(liveHero.findOne((el) => el.className === 'npc-stage__actor')?.dataset.npc3dReady, 'true');
    liveCtrl.dispose();
    assert.equal(disposed.n, 2);

    // Mount error -> graceful static poster fallback
    const errHero = new FakeNode('article');
    const errCtrl = createHeroStageController(errHero as unknown as HTMLElement, {
      deps: {
        matchMedia: () => ({ matches: false }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
        loadStage3D: async () => {
          throw new Error('simulated WebGL failure');
        },
      },
    });
    errCtrl.render(CHARACTERS[2], false, EMPTY_QUEST_SNAPSHOT);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(errHero.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, 'poster');
    assert.equal(errHero.findOne((el) => el.className === 'npc-stage__actor')?.dataset.npc3dError, 'true');
    errCtrl.dispose();
  });
});

test('low-gpu fallback renders static poster without loading Three.js', () => {
  withFakeDocument(() => {
    let loadCalls = 0;
    const heroEl = new FakeNode('article');
    const ctrl = createHeroStageController(heroEl as unknown as HTMLElement, {
      deps: {
        matchMedia: () => ({ matches: false }),
        navigatorInfo: () => ({ deviceMemory: 2, hardwareConcurrency: 2 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 4096 }),
        loadStage3D: async () => {
          loadCalls += 1;
          throw new Error('Must not load Three.js on low-GPU hardware');
        },
      },
    });
    ctrl.render(CHARACTERS[5], false, EMPTY_QUEST_SNAPSHOT);
    assert.equal(loadCalls, 0);
    assert.equal(heroEl.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, 'low-gpu');
    assert.equal(heroEl.findOne((el) => el.dataset.npcModeLabel === 'true')?.textContent, 'Static Poster (Low-GPU)');
    ctrl.dispose();
  });
});

test('boot3D deduplicates concurrent mounts, preserves Resume on switch, and keeps handoff quests out of Desk', async () => {
  await withFakeDocumentAsync(async () => {
    let mountCalls = 0;
    const hooks: {
      observerCb: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | null;
      resolveLoad: (() => void) | null;
    } = { observerCb: null, resolveLoad: null };
    const loadedPrompts: string[] = [];
    const dialogStatesDuringLoad: boolean[] = [];

    const heroEl = new FakeNode('article');
    const ctrl = createHeroStageController(heroEl as unknown as HTMLElement, {
      onLoadQuest: (prompt) => {
        const dialog = heroEl.findOne((el) => el.id === 'npcQuestDialog');
        dialogStatesDuringLoad.push(Boolean(dialog?.open));
        loadedPrompts.push(prompt);
      },
      deps: {
        matchMedia: () => ({ matches: false }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192 }),
        createObserver: (cb) => {
          hooks.observerCb = cb;
          return {
            observe: () => undefined,
            unobserve: () => undefined,
            disconnect: () => undefined,
          };
        },
        loadStage3D: () =>
          new Promise((resolve) => {
            hooks.resolveLoad = () =>
              resolve({
                mountNpcStage3D: async () => {
                  mountCalls += 1;
                  return {
                    setPointer: () => undefined,
                    celebrate: () => undefined,
                    setMovement: () => undefined,
                    getMovement: () => 'greeting' as const,
                    getAvailableMovements: () => ['greeting', 'dance', 'battle'] as const,
                    setVisible: () => undefined,
                    dispose: () => undefined,
                  };
                },
              });
          }),
      },
    });

    const target = CHARACTERS[0];
    ctrl.render(target, true, EMPTY_QUEST_SNAPSHOT);
    const stageEl = heroEl.findOne((el) => el.className === 'npc-stage') as unknown as Element;
    assert.ok(hooks.observerCb && stageEl);
    hooks.observerCb([{ target: stageEl, isIntersecting: true }]);
    hooks.observerCb([{ target: stageEl, isIntersecting: true }]);
    hooks.resolveLoad?.();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mountCalls, 1, 'duplicate intersection triggers must not mount two WebGL renderers');

    // Loading a desk_turn quest closes the dialog BEFORE calling onLoadQuest and does not steal focus back
    const actorBtn = heroEl.findOne((el) => el.className === 'npc-stage__actor');
    const acceptBtn = heroEl.findOne((el) => el.dataset.npcAccept === 'true');
    assert.ok(actorBtn && acceptBtn);
    actorBtn.dispatch('click');
    acceptBtn.dispatch('click');
    assert.deepEqual(loadedPrompts, [target.sampleQuests[0]?.title]);
    assert.deepEqual(dialogStatesDuringLoad, [false]);
    assert.equal(actorBtn.focused, 0);

    // Update quest snapshot via fast path (first desk_turn quest completed) -> hides Desk accept button and explains handoff
    const firstQuest = target.sampleQuests[0];
    assert.ok(firstQuest);
    ctrl.render(target, true, {
      ...EMPTY_QUEST_SNAPSHOT,
      completedCount: 1,
      completed: {
        [firstQuest.id]: {
          questId: firstQuest.id,
          completedAt: '2026-12-23T00:00:00Z',
          evidence: `live-desk:${target.slug}:ollama_local:llama3.2`,
        },
      },
    });

    const dialogGiver = heroEl.findOne((el) => el.className === 'npc-parchment__giver');
    assert.equal(acceptBtn.hidden, true);
    assert.ok(dialogGiver?.textContent.includes('live handoff'));
    acceptBtn.dispatch('click');
    assert.equal(loadedPrompts.length, 1, 'handoff_complete quest must not be sent to Desk');

    // Pause on character A -> switch to character B -> Resume motion stays visible and mounts 3D on click
    const pauseBtnA = heroEl.findOne((el) => el.dataset.npcPause === 'true');
    assert.ok(pauseBtnA);
    pauseBtnA.dispatch('click');
    assert.equal(pauseBtnA.getAttribute('aria-pressed'), 'true');

    ctrl.render(CHARACTERS[1], true, EMPTY_QUEST_SNAPSHOT);
    const pauseBtnB = heroEl.findOne((el) => el.dataset.npcPause === 'true');
    assert.ok(pauseBtnB);
    assert.equal(pauseBtnB.hidden, false);
    assert.equal(pauseBtnB.getAttribute('aria-pressed'), 'true');
    assert.equal(pauseBtnB.textContent, 'Resume motion');
    pauseBtnB.dispatch('click');
    hooks.resolveLoad?.();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(mountCalls, 2);
    assert.equal(heroEl.findOne((el) => el.className === 'npc-stage')?.dataset.npcRenderMode, '3d');
    ctrl.dispose();
  });
});

test('roster/characters.json validates against @colorado-startups/character-kit/game/character-npc across all 15 characters', () => {
  assert.equal(existsSync(join(ROOT, 'roster', 'character-npc')), false, 'local roster/character-npc mirror must be retired');
  const kitGameDir = join(ROOT, 'node_modules', '@colorado-startups', 'character-kit', 'packages', 'game');
  const validatorSrc = readFileSync(join(kitGameDir, 'character-npc.mjs'), 'utf8');
  assert.equal(/\bfrom\s+["']three(?:\/|["'])/.test(validatorSrc), false);
  assert.equal(/\bfrom\s+["']node:/.test(validatorSrc), false);
  assert.equal(/\bimport\s*\(/.test(validatorSrc), false);
  assert.equal(/\brequire\s*\(/.test(validatorSrc), false);

  const schema = JSON.parse(readFileSync(join(kitGameDir, 'character-npc.schema.json'), 'utf8')) as {
    required: string[];
    properties: Record<string, { enum?: string[]; minimum?: number; maximum?: number }>;
  };
  const allowedKeys = new Set(Object.keys(schema.properties));
  const schemaProps = new Set(schema.properties.prop?.enum ?? []);

  assert.equal(ROSTER_MANIFEST.characterNpcSchema, CHARACTER_NPC_SCHEMA_ID);
  assert.equal(CHARACTER_NPC_CATALOG.slugs.length, 15);
  assert.equal(CHARACTER_NPC_SCHEMA_VERSION, 1);

  for (const character of CHARACTERS) {
    const npc = character.stage.npc;
    assert.ok(npc, `${character.slug} missing stage.npc`);
    const result = validateCharacterNpc(npc);
    assert.equal(result.ok, true, `${character.slug} stage.npc invalid: ${result.errors.join('; ')}`);

    for (const reqKey of schema.required) {
      assert.equal(Object.hasOwn(npc, reqKey), true, `${character.slug} stage.npc missing ${reqKey}`);
    }
    for (const key of Object.keys(npc)) {
      assert.equal(allowedKeys.has(key), true, `${character.slug} stage.npc has unexpected key ${key}`);
    }

    assert.equal(npc.schema, CHARACTER_NPC_SCHEMA_ID);
    assert.equal(npc.version, CHARACTER_NPC_SCHEMA_VERSION);
    assert.equal(npc.slug, character.slug);
    assert.equal(npc.modelUrl, character.stage.model);
    assert.equal(npc.posterSrc, character.stage.poster);
    assert.equal(npc.prop, character.stage.prop);
    assert.equal(schemaProps.has(npc.prop ?? ''), true);
    assert.equal(npc.baseYaw, character.stage.baseYaw ?? 0);
    assert.equal(npc.cameraY, character.stage.cameraY ?? 1.02);
    assert.equal(npc.cameraZ, character.stage.cameraZ ?? 3.85);
    assert.ok(npc.baseYaw >= (schema.properties.baseYaw?.minimum ?? -Infinity));
    assert.ok(npc.baseYaw <= (schema.properties.baseYaw?.maximum ?? Infinity));
    assert.ok(npc.cameraY >= (schema.properties.cameraY?.minimum ?? -Infinity));
    assert.ok(npc.cameraY <= (schema.properties.cameraY?.maximum ?? Infinity));
    assert.ok(npc.cameraZ >= (schema.properties.cameraZ?.minimum ?? -Infinity));
    assert.ok(npc.cameraZ <= (schema.properties.cameraZ?.maximum ?? Infinity));
  }

  // Fail-closed negative checks.
  const base = CHARACTERS[0].stage.npc;
  assert.equal(validateCharacterNpc({ ...base, extraKey: true }).ok, false);
  assert.equal(validateCharacterNpc({ ...base, modelUrl: '../secret.glb' }).ok, false);
  assert.equal(validateCharacterNpc({ ...base, prop: 'sword' }).ok, false);
  assert.equal(validateCharacterNpc({ ...base, cameraZ: 99 }).ok, false);
});

test('movement switcher sits outside actor button, syncs aria-pressed, unpauses, and resets per character', async () => {
  await withFakeDocumentAsync(async () => {
    const heroEl = new FakeNode('article');
    const moveCalls: string[] = [];
    const visCalls: boolean[] = [];

    const controller = createHeroStageController(heroEl as unknown as HTMLElement, {
      deps: {
        matchMedia: () => ({ matches: false }),
        navigatorInfo: () => ({ deviceMemory: 8, hardwareConcurrency: 8 }),
        probeWebGL: () => ({ supported: true, maxTextureSize: 8192, renderer: 'Apple M4' }),
        loadStage3D: async () => ({
          mountNpcStage3D: async () => ({
            setPointer: () => undefined,
            celebrate: () => undefined,
            setMovement: (mode) => { moveCalls.push(mode); },
            getMovement: () => 'greeting' as const,
            getAvailableMovements: () => ['greeting', 'dance', 'battle'] as const,
            setVisible: (v) => { visCalls.push(v); },
            dispose: () => undefined,
          }),
        }),
      },
    });

    const linken = CHARACTERS.find((c) => c.slug === 'linken');
    assert.ok(linken);
    controller.render(linken, true, EMPTY_QUEST_SNAPSHOT);
    await new Promise((r) => setTimeout(r, 0));

    const actorBtn = heroEl.findOne((el) => el.className === 'npc-stage__actor');
    const controls = heroEl.findOne((el) => el.className === 'npc-stage__controls');
    const movesGroup = controls?.findOne((el) => el.dataset.npcMoves === 'true');
    assert.ok(actorBtn && controls && movesGroup);
    assert.equal(actorBtn.findOne((el) => el.dataset.npcMoves === 'true'), undefined, 'moves must not nest inside actor button');
    assert.equal(movesGroup.getAttribute('role'), 'group');
    assert.equal(movesGroup.hidden, false);

    const danceBtn = movesGroup.findOne((el) => el.dataset.npcMove === 'dance');
    const battleBtn = movesGroup.findOne((el) => el.dataset.npcMove === 'battle');
    const greetBtn = movesGroup.findOne((el) => el.dataset.npcMove === 'greeting');
    assert.ok(greetBtn && danceBtn && battleBtn);
    assert.equal(greetBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(danceBtn.getAttribute('aria-pressed'), 'false');

    // Pause, then click Battle: must unpause and forward mode.
    const pauseBtn = controls.findOne((el) => el.dataset.npcPause === 'true');
    pauseBtn?.dispatch('click');
    assert.equal(visCalls.at(-1), false);
    battleBtn.dispatch('click');
    assert.equal(visCalls.at(-1), true);
    assert.equal(battleBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(greetBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(moveCalls.at(-1), 'battle');

    // Controller setMovement('dance') syncs UI and forwards.
    controller.setMovement('dance');
    assert.equal(danceBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(moveCalls.at(-1), 'dance');

    // Switching to another Hero Agent resets movement back to greeting default.
    const assistwen = CHARACTERS.find((c) => c.slug === 'assistwen');
    assert.ok(assistwen);
    controller.render(assistwen, true, EMPTY_QUEST_SNAPSHOT);
    await new Promise((r) => setTimeout(r, 0));
    const nextGreet = heroEl.findOne((el) => el.dataset.npcMove === 'greeting');
    const nextActor = heroEl.findOne((el) => el.className === 'npc-stage__actor');
    assert.equal(nextActor?.dataset.npcMovement, 'greeting');
    assert.equal(nextGreet?.getAttribute('aria-pressed'), 'true');
    assert.equal(moveCalls.at(-1), 'greeting');

    controller.dispose();
  });
});

test('partitionMovementClips groups greeting/dance/battle, honors movementMap, skips invalid clips, and falls back', async () => {
  const { partitionMovementClips } = await import('../ui/src-ts/npc-stage-3d.ts');
  const mk = (name: string, duration: number) => ({ name, duration }) as unknown as import('three').AnimationClip;
  const groups = partitionMovementClips([
    mk('Greeting_Energetic_Welcome', 3.0),
    mk('Dance_Step_Hip_Hop_Dance', 2.0),
    mk('Dance_Breakdance_1990', 0.5),
    mk('Broken_Zero', 0),
    mk('Battle_Double_Blade_Spin', 1.8),
  ]);
  assert.deepEqual(groups.greeting.map((c) => c.name), ['Greeting_Energetic_Welcome']);
  assert.deepEqual(groups.dance.map((c) => c.name), ['Dance_Step_Hip_Hop_Dance', 'Dance_Breakdance_1990']);
  assert.deepEqual(groups.battle.map((c) => c.name), ['Battle_Double_Blade_Spin']);

  const mapped = partitionMovementClips(
    [mk('IntroWave', 2.0), mk('Spin', 2.0), mk('Slash', 1.5)],
    { greeting: 'IntroWave', dance: 'Spin', battle: 'Slash' },
  );
  assert.deepEqual(mapped.greeting.map((c) => c.name), ['IntroWave']);
  assert.deepEqual(mapped.dance.map((c) => c.name), ['Spin']);
  assert.deepEqual(mapped.battle.map((c) => c.name), ['Slash']);

  const legacy = partitionMovementClips([mk('All_Night_Dance', 4.0)]);
  assert.deepEqual(legacy.greeting.map((c) => c.name), ['All_Night_Dance']);
  assert.equal(legacy.dance.length, 0);
  assert.equal(legacy.battle.length, 0);
});

test('computeClipFloorOffsetY rebases inverted breakdance clips without shifting upright dances', async () => {
  const { computeClipFloorOffsetY } = await import('../ui/src-ts/npc-stage-3d.ts');
  const mkClip = (ys: number[]) =>
    ({
      tracks: [
        {
          name: 'mixamorig:Hips.position',
          values: new Float32Array(ys.flatMap((y) => [0, y, 0])),
        },
      ],
    }) as unknown as import('three').AnimationClip;
  // Normal standing/dancing/flipping clips preserve full internal motion (offset 0).
  assert.equal(computeClipFloorOffsetY(mkClip([0.525, 0.526]), 0.5251), 0);
  assert.equal(computeClipFloorOffsetY(mkClip([0.222, 0.516]), 0.5251), 0);
  // Inverted breakdance clip completely below floor (maxY = -0.0713 vs rest 0.5251) rebases upward.
  const offset = computeClipFloorOffsetY(mkClip([-0.0813, -0.0713]), 0.5251);
  assert.ok(Math.abs(offset - (0.5251 - -0.0713)) < 1e-4, `unexpected floor offset: ${offset}`);
});

test('needsLoopCrossfade flags quaternion and hip position seams only on clips longer than 0.6s', async () => {
  const { needsLoopCrossfade } = await import('../ui/src-ts/npc-stage-3d.ts');
  const q30 = Math.sin((30 * Math.PI) / 360);
  const w30 = Math.cos((30 * Math.PI) / 360);
  const mk = (duration: number, tracks: Array<{ name: string; values: Float32Array }>) =>
    ({ duration, tracks }) as unknown as import('three').AnimationClip;

  assert.equal(needsLoopCrossfade(undefined), false);
  assert.equal(
    needsLoopCrossfade(
      mk(2.0, [
        { name: 'mixamorig:Hips.quaternion', values: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) },
        { name: 'mixamorig:Hips.position', values: new Float32Array([0, 0.5, 0, 0.01, 0.5, 0]) },
      ]),
    ),
    false,
  );
  assert.equal(
    needsLoopCrossfade(
      mk(2.0, [{ name: 'mixamorig:RightArm.quaternion', values: new Float32Array([0, 0, 0, 1, 0, q30, 0, w30]) }]),
    ),
    true,
  );
  assert.equal(
    needsLoopCrossfade(
      mk(2.0, [{ name: 'mixamorig:Hips.position', values: new Float32Array([0, 0.5, 0, 0.25, 0.5, 0]) }]),
    ),
    true,
  );
  assert.equal(
    needsLoopCrossfade(
      mk(0.5, [{ name: 'mixamorig:RightArm.quaternion', values: new Float32Array([0, 0, 0, 1, 0, q30, 0, w30]) }]),
    ),
    false,
  );
});

test('mother_earth battle VFX resolves for Gameia only, handles null hands, hides untextured halos, and disposes idempotently', async () => {
  const { Group, Scene } = await import('three');
  const { createBattleVfxRig, resolveBattleVfxId } = await import('../ui/src-ts/battle-vfx.ts');

  assert.equal(resolveBattleVfxId('gameia', undefined), 'mother_earth');
  assert.equal(resolveBattleVfxId(undefined, 'prism'), 'mother_earth');
  assert.equal(resolveBattleVfxId('magelin', 'prism_lens'), null);
  assert.equal(resolveBattleVfxId('linken', 'ocarina'), null);

  const scene = new Scene();
  const pivot = new Group();
  scene.add(pivot);

  const rig = createBattleVfxRig('mother_earth', {
    scene,
    pivot,
    bones: { leftHand: null, rightHand: null, hips: null },
    scale: 1,
  });

  const vfxRoot = scene.getObjectByName('mother_earth_battle_vfx');
  assert.ok(vfxRoot, 'vfxRoot should be mounted in scene');
  assert.equal(vfxRoot.visible, false);
  assert.equal(scene.children.length, 3);

  const sprites = vfxRoot.children.filter((child) => child.type === 'Sprite');
  assert.equal(sprites.length, 2);
  for (const sprite of sprites) {
    assert.equal(sprite.visible, false);
  }

  rig.setActive(true);
  rig.update(0.4, 0.4);
  assert.equal(vfxRoot.visible, true);

  rig.setActive(false);
  rig.update(0.5, 0.9);
  assert.equal(vfxRoot.visible, false);

  rig.dispose();
  rig.dispose();
  rig.setActive(true);
  assert.equal(rig.isActive(), false);
  rig.update(0.2, 1.1);
  assert.equal(scene.children.length, 1);
});
