import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

import { getItem } from "@/config/items";
import { loc } from "@/i18n";
import type { GameSim } from "@/game/sim";
import { FLAME_SECONDS, TILE_ASTEROID, TILE_HULL, type GameEvent } from "@/game/types";
import { DEFAULT_MAP_ID, getMap } from "@/maps/registry";
import type { MapAtmosphere, MapDef } from "@/maps/types";

import { buildCharacter, type CharacterModel } from "./character-mesh";
import { buildItem, buildStarBomb, makeGlowTexture, makeLabel, makePopupLabel } from "./props";

interface PlayerView {
  readonly model: CharacterModel;
  readonly bubble: THREE.Mesh;
  readonly shield: THREE.Mesh;
  readonly label: THREE.Sprite;
  readonly ring: THREE.Mesh;
  outT: number;
}

interface Transient {
  readonly object: THREE.Object3D;
  age: number;
  readonly life: number;
  readonly update: (t: number, dt: number) => void;
}

const ASTEROID_VARIANTS = 4;

/**
 * Three.js view of a match. Owns the WebGL renderer, a bloom post-process
 * chain, the persistent space backdrop and the per-match arena objects.
 */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 1, 0.1, 400);
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly backdrop = new THREE.Group();
  private readonly hemi = new THREE.HemisphereLight();
  private readonly key = new THREE.DirectionalLight();
  private readonly rims = [new THREE.PointLight(), new THREE.PointLight()];
  private themeId = "";
  private arena = new THREE.Group();
  private readonly glowTex = makeGlowTexture();
  private readonly asteroidGeos: THREE.BufferGeometry[] = [];
  private asteroids = new Map<number, THREE.Mesh>();
  private players = new Map<string, PlayerView>();
  private stars = new Map<number, THREE.Group>();
  private items = new Map<number, THREE.Group>();
  private transients: Transient[] = [];
  private shake = 0;
  private time = 0;
  private cameraTarget = new THREE.Vector3();
  private cameraHome = new THREE.Vector3();
  private sim: GameSim | undefined;
  private readonly resizeObserver: ResizeObserver;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x03030c);
    this.scene.fog = new THREE.FogExp2(0x05041a, 0.008);
    this.scene.add(this.backdrop, this.arena);
    this.buildLights();

    for (let i = 0; i < ASTEROID_VARIANTS; i++) {
      this.asteroidGeos.push(makeAsteroidGeometry(i * 97 + 13));
    }

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.75, 0.4, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.applyTheme(getMap(DEFAULT_MAP_ID));

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.frameCamera(15, 13);
    this.resizeObserver.observe(container);
    this.resize();
  }

  /** Build arena objects for a new match. */
  loadMatch(sim: GameSim, map: MapDef): void {
    this.clearArena();
    this.sim = sim;
    this.applyTheme(map);
    this.buildFloor(sim, map);
    this.buildBlocks(sim, map);
    for (const p of sim.players) {
      const model = buildCharacter(p.characterId);
      const bubble = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 28, 20),
        new THREE.MeshPhysicalMaterial({
          color: 0x9ff3ff,
          emissive: 0x2a8cff,
          emissiveIntensity: 0.5,
          transparent: true,
          opacity: 0.35,
          roughness: 0.05,
          clearcoat: 1,
          depthWrite: false,
        }),
      );
      bubble.position.y = 0.42;
      bubble.visible = false;
      const shield = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.55, 1),
        new THREE.MeshBasicMaterial({ color: 0x6ea8ff, wireframe: true, transparent: true, opacity: 0.6 }),
      );
      shield.position.y = 0.42;
      shield.visible = false;
      const label = makeLabel(p.name, p.color);
      label.position.y = 1.25;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.3, 0.38, 32),
        new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.8, side: THREE.DoubleSide }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      model.root.add(bubble, shield, label, ring);
      model.root.position.set(p.x, 0, p.y);
      this.arena.add(model.root);
      this.players.set(p.id, { model, bubble, shield, label, ring, outT: 0 });
    }
    this.frameCamera(sim.width, sim.height);
  }

  /** React to discrete simulation events with effects. */
  handleEvents(events: readonly GameEvent[]): void {
    const sim = this.sim;
    if (!sim) {
      return;
    }
    for (const e of events) {
      switch (e.type) {
        case "star-exploded": {
          const owner = sim.getPlayer(e.ownerId);
          this.spawnExplosion(e.cells, owner?.color ?? 0xffffff);
          this.shake = Math.min(0.35, this.shake + 0.12 + e.cells.length * 0.005);
          break;
        }
        case "asteroid-destroyed": {
          const mesh = this.asteroids.get(sim.idx(e.x, e.y));
          if (mesh) {
            this.arena.remove(mesh);
            this.asteroids.delete(sim.idx(e.x, e.y));
            this.spawnDebris(e.x, e.y, mesh.material as THREE.Material);
          }
          break;
        }
        case "player-out": {
          const p = sim.getPlayer(e.playerId);
          if (p) {
            this.spawnSparks(p.x, 0.5, p.y, 0x9ff3ff, 60, 4);
          }
          break;
        }
        case "shield-broken": {
          const p = sim.getPlayer(e.playerId);
          if (p) {
            this.spawnSparks(p.x, 0.5, p.y, 0x6ea8ff, 40, 3);
          }
          break;
        }
        case "item-granted": {
          const item = loc(getItem(e.itemId));
          this.spawnEffectPopup(e.playerId, item.icon, item.effect, item.color);
          break;
        }
        case "player-freed": {
          const p = sim.getPlayer(e.playerId);
          if (p) {
            this.spawnSparks(p.x, 0.5, p.y, 0x7df9ff, 30, 2.5);
          }
          break;
        }
        case "item-removed":
          if (e.picked) {
            const mesh = this.items.get(e.itemId);
            if (mesh) {
              this.spawnSparks(mesh.position.x, 0.4, mesh.position.z, 0xffffff, 18, 2);
            }
          }
          break;
        default:
          break;
      }
    }
  }

  /** Sync meshes to simulation state and render one frame. */
  render(dt: number): void {
    this.time += dt;
    const sim = this.sim;
    if (sim) {
      this.syncPlayers(sim, dt);
      this.syncStars(sim);
      this.syncItems(sim);
      for (const mesh of this.asteroids.values()) {
        mesh.rotation.y += dt * 0.15;
      }
    }
    this.updateTransients(dt);
    this.backdrop.rotation.y += dt * 0.004;

    this.shake = Math.max(0, this.shake - dt * 1.2);
    const s = this.shake * this.shake;
    this.camera.position.set(
      this.cameraHome.x + (Math.random() - 0.5) * s,
      this.cameraHome.y + (Math.random() - 0.5) * s,
      this.cameraHome.z + (Math.random() - 0.5) * s,
    );
    this.camera.lookAt(this.cameraTarget);
    this.composer.render(dt);
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.clearArena();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.sim) {
      this.frameCamera(this.sim.width, this.sim.height);
    }
  }

  private frameCamera(width: number, height: number): void {
    const cx = (width - 1) / 2;
    const cz = (height - 1) / 2;
    this.cameraTarget.set(cx, 0, cz + 0.6);
    // Fit the whole arena: distance grows when the viewport is narrow.
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const fitH = (height + 2) / 2 / Math.tan(vFov / 2);
    const fitW = (width + 2) / 2 / Math.tan(vFov / 2) / this.camera.aspect;
    const dist = Math.max(fitH, fitW) * 1.02;
    const tilt = THREE.MathUtils.degToRad(58);
    this.cameraHome.set(cx, Math.sin(tilt) * dist, cz + 0.6 + Math.cos(tilt) * dist);
  }

  private buildLights(): void {
    this.key.position.set(-6, 14, 8);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    const cam = this.key.shadow.camera;
    cam.left = -12;
    cam.right = 12;
    cam.top = 12;
    cam.bottom = -12;
    this.key.target.position.set(7, 0, 6);
    this.rims[0].position.set(16, 6, -4);
    this.rims[1].position.set(-3, 6, 16);
    for (const rim of this.rims) {
      rim.distance = 30;
    }
    this.scene.add(this.hemi, this.key, this.key.target, ...this.rims);
  }

  /** Switch sky, lights, bloom and backdrop to a map's atmosphere (no-op if unchanged). */
  applyTheme(map: MapDef): void {
    if (this.themeId === map.id) {
      return;
    }
    this.themeId = map.id;
    const atmo = map.theme.atmosphere;
    this.scene.background = new THREE.Color(atmo.skyTop);
    this.scene.fog = new THREE.FogExp2(atmo.fog, atmo.fogDensity);
    this.hemi.color.set(atmo.hemiSky);
    this.hemi.groundColor.set(atmo.hemiGround);
    this.hemi.intensity = atmo.hemiIntensity;
    this.key.color.set(atmo.keyColor);
    this.key.intensity = atmo.keyIntensity;
    this.rims.forEach((rim, i) => {
      rim.color.set(atmo.rimColors[i]);
      rim.intensity = atmo.rimIntensity;
    });
    this.bloom.strength = atmo.bloomStrength;
    this.bloom.threshold = atmo.bloomThreshold;
    disposeObject(this.backdrop);
    this.backdrop.clear();
    this.buildBackdrop(map.theme.nebula, atmo);
  }

  private buildBackdrop(nebula: readonly number[], atmo: MapAtmosphere): void {
    // Gradient sky dome: zenith color fading to the horizon color.
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(260, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          top: { value: new THREE.Color(atmo.skyTop) },
          bottom: { value: new THREE.Color(atmo.skyBottom) },
        },
        vertexShader: `
          varying float vHeight;
          void main() {
            vHeight = normalize(position).y;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          uniform vec3 top;
          uniform vec3 bottom;
          varying float vHeight;
          void main() {
            float t = smoothstep(-1.0, -0.2, vHeight);
            gl_FragColor = vec4(mix(bottom, top, t), 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.backdrop.add(sky);

    const count = 2500;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const r = 90 + Math.random() * 90;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      color.setHSL(0.55 + Math.random() * 0.2, 0.6, 0.7 + Math.random() * 0.3);
      color.toArray(colors, i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        size: 1.4,
        map: this.glowTex,
        vertexColors: true,
        sizeAttenuation: true,
        transparent: true,
        opacity: atmo.starOpacity,
        depthWrite: false,
        fog: false,
      }),
    );
    this.backdrop.add(points);

    nebula.forEach((c, i) => {
      for (let k = 0; k < 3; k++) {
        const sprite = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.glowTex,
            color: c,
            transparent: true,
            opacity: atmo.nebulaOpacity,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
          }),
        );
        const a = (i / nebula.length) * Math.PI * 2 + k * 0.7;
        sprite.position.set(7 + Math.cos(a) * 45, -25 - k * 6, 6 + Math.sin(a) * 45);
        const size = 50 + k * 18;
        sprite.scale.set(size, size, 1);
        this.backdrop.add(sprite);
      }
    });

    if (atmo.sun !== undefined) {
      // Blazing star behind the arena: a hot core plus layered halos.
      // Top-right corner, mirroring the planet: the steep camera sees little sky.
      for (const [size, opacity] of [
        [24, 1],
        [60, 0.45],
        [110, 0.12],
      ] as const) {
        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.glowTex,
            color: atmo.sun,
            transparent: true,
            opacity,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
          }),
        );
        halo.position.set(46, -34, -46);
        halo.scale.set(size, size, 1);
        this.backdrop.add(halo);
      }
    }

    // A distant ringed planet for depth.
    const planet = new THREE.Mesh(
      new THREE.SphereGeometry(9, 40, 30),
      new THREE.MeshStandardMaterial({ color: atmo.planet.color, emissive: atmo.planet.emissive, roughness: 0.9 }),
    );
    planet.position.set(-30, -30, -45);
    const rings = new THREE.Mesh(
      new THREE.RingGeometry(12, 17, 64),
      new THREE.MeshBasicMaterial({ color: atmo.planet.ring, transparent: true, opacity: 0.35, side: THREE.DoubleSide }),
    );
    rings.rotation.x = Math.PI / 2.4;
    planet.add(rings);
    this.backdrop.add(planet);
  }

  private buildFloor(sim: GameSim, map: MapDef): void {
    const px = 64;
    const canvas = document.createElement("canvas");
    canvas.width = sim.width * px;
    canvas.height = sim.height * px;
    const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
    const hex = (c: number): string => `#${c.toString(16).padStart(6, "0")}`;
    for (let y = 0; y < sim.height; y++) {
      for (let x = 0; x < sim.width; x++) {
        ctx.fillStyle = hex((x + y) % 2 === 0 ? map.theme.floorA : map.theme.floorB);
        ctx.fillRect(x * px, y * px, px, px);
        ctx.strokeStyle = `${hex(map.theme.gridLine)}55`;
        ctx.lineWidth = 2;
        ctx.strokeRect(x * px + 3, y * px + 3, px - 6, px - 6);
        ctx.fillStyle = `${hex(map.theme.gridLine)}88`;
        ctx.fillRect(x * px + px / 2 - 2, y * px + px / 2 - 2, 4, 4);
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(sim.width, 0.3, sim.height),
      [
        ...Array.from({ length: 2 }, () => new THREE.MeshStandardMaterial({ color: 0x0b0c22 })),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7, metalness: 0.2 }),
        ...Array.from({ length: 3 }, () => new THREE.MeshStandardMaterial({ color: 0x0b0c22 })),
      ],
    );
    floor.position.set((sim.width - 1) / 2, -0.15, (sim.height - 1) / 2);
    floor.receiveShadow = true;
    this.arena.add(floor);

    const edge = new THREE.Mesh(
      new THREE.BoxGeometry(sim.width + 0.3, 0.08, sim.height + 0.3),
      new THREE.MeshBasicMaterial({ color: map.theme.hullTrim, transparent: true, opacity: 0.25 }),
    );
    edge.position.set((sim.width - 1) / 2, -0.32, (sim.height - 1) / 2);
    this.arena.add(edge);
  }

  private buildBlocks(sim: GameSim, map: MapDef): void {
    const hullGeo = new THREE.BoxGeometry(0.94, 0.75, 0.94);
    const hullMat = new THREE.MeshStandardMaterial({
      color: map.theme.hull,
      metalness: map.theme.hullMetalness,
      roughness: 0.3,
    });
    const trimGeo = new THREE.BoxGeometry(0.5, 0.03, 0.08);
    const trimMat = new THREE.MeshStandardMaterial({
      color: map.theme.hullTrim,
      emissive: map.theme.hullTrim,
      emissiveIntensity: 0.9,
    });
    const rockMat = new THREE.MeshStandardMaterial({ color: map.theme.asteroid, roughness: 0.95, flatShading: true });
    const veinMat = new THREE.MeshStandardMaterial({
      color: map.theme.asteroid,
      roughness: 0.8,
      flatShading: true,
      emissive: map.theme.asteroidGlow,
      emissiveIntensity: 0.35,
    });
    for (let y = 0; y < sim.height; y++) {
      for (let x = 0; x < sim.width; x++) {
        const tile = sim.tileAt(x, y);
        if (tile === TILE_HULL) {
          const block = new THREE.Mesh(hullGeo, hullMat);
          block.position.set(x, 0.375, y);
          block.castShadow = true;
          block.receiveShadow = true;
          const trim = new THREE.Mesh(trimGeo, trimMat);
          trim.position.set(0, 0.18, 0.475);
          block.add(trim);
          this.arena.add(block);
        } else if (tile === TILE_ASTEROID) {
          const variant = (x * 7 + y * 13) % ASTEROID_VARIANTS;
          const rock = new THREE.Mesh(this.asteroidGeos[variant], (x + y) % 3 === 0 ? veinMat : rockMat);
          rock.position.set(x, 0.4, y);
          rock.rotation.set(x * 0.7, y * 1.3, (x + y) * 0.4);
          rock.castShadow = true;
          rock.receiveShadow = true;
          this.arena.add(rock);
          this.asteroids.set(sim.idx(x, y), rock);
        }
      }
    }
  }

  private syncPlayers(sim: GameSim, dt: number): void {
    for (const p of sim.players) {
      const view = this.players.get(p.id);
      if (!view) {
        continue;
      }
      const { model } = view;
      if (p.status === "out") {
        view.outT += dt;
        const k = Math.max(0, 1 - view.outT / 0.45);
        model.root.scale.setScalar(k);
        model.root.position.y = (1 - k) * 1.5;
        model.root.visible = k > 0;
        continue;
      }
      model.root.position.x = p.x;
      model.root.position.z = p.y;
      if (p.moving && p.status === "alive") {
        const target = Math.atan2(p.facingX, p.facingY);
        model.root.rotation.y = lerpAngle(model.root.rotation.y, target, Math.min(1, dt * 14));
      }
      const bobSpeed = p.moving ? 14 : 3;
      const bobAmp = p.moving ? 0.06 : 0.025;
      model.body.position.y = Math.abs(Math.sin(this.time * bobSpeed)) * bobAmp;
      if (model.flair) {
        model.flair.rotation.y += dt * (p.moving ? 6 : 2);
      }
      const trapped = p.status === "trapped";
      view.bubble.visible = trapped;
      if (trapped) {
        const wobble = 1 + Math.sin(this.time * 9) * 0.04;
        view.bubble.scale.set(wobble, 2 - wobble, wobble);
        model.body.position.y = 0.25 + Math.sin(this.time * 2) * 0.05;
        (view.bubble.material as THREE.MeshPhysicalMaterial).emissiveIntensity =
          p.trappedTimer < 1.2 ? 0.5 + Math.abs(Math.sin(this.time * 12)) : 0.5;
      }
      view.shield.visible = p.shield;
      view.shield.rotation.y += dt * 1.5;
      view.shield.rotation.x += dt * 0.7;
      model.root.visible = p.invulnTimer <= 0 || Math.floor(this.time * 16) % 2 === 0;
    }
  }

  private syncStars(sim: GameSim): void {
    const live = new Set<number>();
    for (const s of sim.stars) {
      live.add(s.id);
      let mesh = this.stars.get(s.id);
      if (!mesh) {
        mesh = buildStarBomb(sim.getPlayer(s.ownerId)?.color ?? 0xffffff);
        this.arena.add(mesh);
        this.stars.set(s.id, mesh);
      }
      const offset = s.slideX !== 0 || s.slideY !== 0 ? s.slideT : 0;
      mesh.position.set(s.x + s.slideX * offset, 0.45, s.y + s.slideY * offset);
      // Pulse faster as the fuse burns down.
      const urgency = 1 - Math.max(0, s.fuse) / 2.6;
      const pulse = 1 + Math.sin(this.time * (6 + urgency * 22)) * (0.08 + urgency * 0.1);
      mesh.scale.setScalar(pulse);
      mesh.rotation.y += 0.03 + urgency * 0.08;
      const star = mesh.getObjectByName("star") as THREE.Mesh;
      (star.material as THREE.MeshStandardMaterial).emissiveIntensity = 1 + urgency * 2.5;
    }
    for (const [id, mesh] of this.stars) {
      if (!live.has(id)) {
        this.arena.remove(mesh);
        this.stars.delete(id);
      }
    }
  }

  private syncItems(sim: GameSim): void {
    const live = new Set<number>();
    for (const it of sim.items) {
      live.add(it.id);
      let mesh = this.items.get(it.id);
      if (!mesh) {
        mesh = buildItem(it.itemId);
        mesh.position.set(it.x, 0, it.y);
        this.arena.add(mesh);
        this.items.set(it.id, mesh);
      }
      const icon = mesh.getObjectByName("icon");
      if (icon) {
        icon.position.y = 0.9 + Math.sin(this.time * 3 + it.id) * 0.06;
      }
    }
    for (const [id, mesh] of this.items) {
      if (!live.has(id)) {
        this.arena.remove(mesh);
        this.items.delete(id);
      }
    }
  }

  /** Effect text ("💥 줄기 +1") that pops above a character, rises and fades in 1s. */
  private spawnEffectPopup(playerId: string, icon: string, effect: string, color: number): void {
    const sim = this.sim;
    const player = sim?.getPlayer(playerId);
    if (!sim || !player) {
      return;
    }
    // Stack popups when several land at once (e.g. a shop buy plus a pickup).
    const stacked = this.transients.filter(t => t.object.userData.popupFor === playerId).length;
    const sprite = makePopupLabel(`${icon} ${effect}`, color);
    sprite.userData.popupFor = playerId;
    const baseY = 1.55 + stacked * 0.45;
    sprite.position.set(player.x, baseY, player.y);
    this.arena.add(sprite);
    this.transients.push({
      object: sprite,
      age: 0,
      life: 1,
      update: t => {
        const p = sim.getPlayer(playerId);
        if (p) {
          sprite.position.x = p.x;
          sprite.position.z = p.y;
        }
        sprite.position.y = baseY + t * 0.6;
        // Quick pop-in, hold, then fade over the last 40%.
        const pop = t < 0.12 ? 0.6 + (t / 0.12) * 0.5 : t < 0.2 ? 1.1 - ((t - 0.12) / 0.08) * 0.1 : 1;
        sprite.scale.set(2.2 * pop, 0.55 * pop, 1);
        (sprite.material as THREE.SpriteMaterial).opacity = t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4;
      },
    });
  }

  private spawnExplosion(cells: ReadonlyArray<[number, number]>, color: number): void {
    const group = new THREE.Group();
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.55),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const [cx, cy] = cells[0];
    for (const [x, y] of cells) {
      const horizontal = y === cy && x !== cx;
      const vertical = x === cx && y !== cy;
      const core = new THREE.Mesh(
        new THREE.BoxGeometry(horizontal ? 1 : 0.42, 0.3, vertical ? 1 : 0.42),
        coreMat,
      );
      core.position.set(x, 0.35, y);
      const halo = new THREE.Mesh(
        new THREE.BoxGeometry(horizontal ? 1 : 0.8, 0.5, vertical ? 1 : 0.8),
        haloMat,
      );
      halo.position.set(x, 0.35, y);
      group.add(core, halo);
    }
    const flash = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTex,
        color,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    flash.position.set(cx, 0.6, cy);
    flash.scale.setScalar(3);
    group.add(flash);
    this.arena.add(group);
    this.transients.push({
      object: group,
      age: 0,
      life: FLAME_SECONDS + 0.1,
      update: t => {
        const k = 1 - t;
        coreMat.opacity = Math.min(1, k * 1.6);
        haloMat.opacity = k * 0.55;
        (flash.material as THREE.SpriteMaterial).opacity = k;
        flash.scale.setScalar(2 + t * 3);
        group.children.forEach(c => {
          if (c instanceof THREE.Mesh) {
            c.scale.y = 0.6 + Math.sin(t * Math.PI) * 0.8;
          }
        });
      },
    });
    this.spawnSparks(cx, 0.5, cy, color, 50, 5);
  }

  private spawnDebris(x: number, y: number, material: THREE.Material): void {
    const group = new THREE.Group();
    const velocities: THREE.Vector3[] = [];
    for (let i = 0; i < 7; i++) {
      const chunk = new THREE.Mesh(new THREE.TetrahedronGeometry(0.08 + Math.random() * 0.08), material);
      chunk.position.set(x, 0.4, y);
      velocities.push(
        new THREE.Vector3((Math.random() - 0.5) * 4, 2 + Math.random() * 3, (Math.random() - 0.5) * 4),
      );
      group.add(chunk);
    }
    this.arena.add(group);
    this.transients.push({
      object: group,
      age: 0,
      life: 0.8,
      update: (t, dt) => {
        group.children.forEach((c, i) => {
          const v = velocities[i];
          v.y -= 12 * dt;
          c.position.addScaledVector(v, dt);
          c.rotation.x += dt * 8;
          c.scale.setScalar(1 - t);
        });
      },
    });
  }

  private spawnSparks(x: number, y: number, z: number, color: number, count: number, speed: number): void {
    const positions = new Float32Array(count * 3);
    const velocities: number[] = [];
    for (let i = 0; i < count; i++) {
      positions.set([x, y, z], i * 3);
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).normalize();
      const s = speed * (0.4 + Math.random() * 0.6);
      velocities.push(dir.x * s, dir.y * s, dir.z * s);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color,
      size: 0.16,
      map: this.glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const points = new THREE.Points(geo, mat);
    this.arena.add(points);
    this.transients.push({
      object: points,
      age: 0,
      life: 0.7,
      update: (t, dt) => {
        const attr = geo.getAttribute("position") as THREE.BufferAttribute;
        for (let i = 0; i < count; i++) {
          velocities[i * 3 + 1] -= 4 * dt;
          attr.setXYZ(
            i,
            attr.getX(i) + velocities[i * 3] * dt,
            attr.getY(i) + velocities[i * 3 + 1] * dt,
            attr.getZ(i) + velocities[i * 3 + 2] * dt,
          );
        }
        attr.needsUpdate = true;
        mat.opacity = 1 - t;
      },
    });
  }

  private updateTransients(dt: number): void {
    this.transients = this.transients.filter(tr => {
      tr.age += dt;
      const t = Math.min(1, tr.age / tr.life);
      tr.update(t, dt);
      if (t >= 1) {
        tr.object.removeFromParent();
        disposeObject(tr.object);
        if (tr.object instanceof THREE.Sprite && tr.object.userData.popupFor) {
          // Popup textures are one-off canvases, unlike the shared item badges.
          tr.object.material.map?.dispose();
          tr.object.material.dispose();
        }
        return false;
      }
      return true;
    });
  }

  private clearArena(): void {
    this.scene.remove(this.arena);
    disposeObject(this.arena);
    this.arena = new THREE.Group();
    this.scene.add(this.arena);
    this.asteroids = new Map();
    this.players = new Map();
    this.stars = new Map();
    this.items = new Map();
    this.transients = [];
  }
}

function makeAsteroidGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(0.42, 1);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  let s = seed;
  const rand = (): number => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  // Displace shared vertices consistently so the mesh stays watertight.
  const offsets = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const key = `${v.x.toFixed(3)},${v.y.toFixed(3)},${v.z.toFixed(3)}`;
    let k = offsets.get(key);
    if (k === undefined) {
      k = 0.78 + rand() * 0.38;
      offsets.set(key, k);
    }
    v.multiplyScalar(k);
    pos.setXYZ(i, v.x, v.y * 0.85, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) {
    d -= Math.PI * 2;
  }
  while (d < -Math.PI) {
    d += Math.PI * 2;
  }
  return a + d * t;
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse(obj => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Sprite) {
      // Shared module-level geometries are tiny; disposing per-object ones is what matters.
      if (!(obj instanceof THREE.Sprite)) {
        obj.geometry.dispose();
      }
    }
  });
}
