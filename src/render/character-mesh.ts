import * as THREE from "three";

import { getCharacter, type CharacterId } from "@/config/characters";

/** A built character model plus the parts the renderer animates. */
export interface CharacterModel {
  readonly root: THREE.Group;
  /** Part that bobs while walking/idle. */
  readonly body: THREE.Object3D;
  /** Optional part that spins or sways (antenna star, tail, tentacles). */
  readonly flair?: THREE.Object3D;
}

const eyeWhite = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
const eyePupil = new THREE.MeshStandardMaterial({ color: 0x111122, roughness: 0.2 });

function std(color: number, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1, ...extra });
}

function glow(color: number, intensity = 1.6): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: intensity, roughness: 0.4 });
}

function addEyes(parent: THREE.Object3D, y: number, z: number, spread: number, size: number): void {
  for (const side of [-1, 1]) {
    const white = new THREE.Mesh(new THREE.SphereGeometry(size, 16, 12), eyeWhite);
    white.position.set(side * spread, y, z);
    white.scale.set(1, 1.2, 0.6);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(size * 0.55, 12, 10), eyePupil);
    pupil.position.set(0, 0, size * 0.75);
    white.add(pupil);
    parent.add(white);
  }
}

/** Flat 5-point star geometry, centered, lying in the XY plane. */
export function makeStarGeometry(outer: number, inner: number, depth: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) {
      shape.moveTo(x, y);
    } else {
      shape.lineTo(x, y);
    }
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: depth * 0.4,
    bevelSize: outer * 0.08,
    bevelSegments: 2,
  });
  geo.center();
  return geo;
}

function buildLumi(color: number, accent: number): CharacterModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 18), std(accent));
  torso.position.y = 0.32;
  const visor = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 20, 14, 0, Math.PI * 2, 0, Math.PI / 2),
    std(0x223366, { metalness: 0.6, roughness: 0.15 }),
  );
  visor.rotation.x = Math.PI / 2;
  visor.position.set(0, 0.36, 0.14);
  visor.scale.set(1, 0.6, 0.8);
  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.05, 8, 24), std(color));
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 0.16;
  const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.22), std(accent));
  stalk.position.y = 0.7;
  const flair = new THREE.Mesh(makeStarGeometry(0.12, 0.05, 0.04), glow(color, 2));
  flair.position.y = 0.86;
  body.add(torso, visor, scarf, stalk, flair);
  addEyes(body, 0.38, 0.27, 0.09, 0.05);
  root.add(body);
  return { root, body, flair };
}

function buildZippo(color: number, accent: number): CharacterModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const chassis = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 0.42, 0.42),
    std(accent, { metalness: 0.7, roughness: 0.25 }),
  );
  chassis.position.y = 0.38;
  const screen = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.18, 0.02), glow(color, 1.8));
  screen.position.set(0, 0.42, 0.22);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.05, 10, 20), std(0x333344));
  wheel.rotation.y = Math.PI / 2;
  wheel.position.y = 0.12;
  const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.2), std(0x999999));
  ant.position.set(0.15, 0.68, 0);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), glow(color, 2.5));
  tip.position.set(0.15, 0.79, 0);
  const flair = new THREE.Group();
  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.22, 4), std(color, { metalness: 0.5 }));
    fin.rotation.z = (side * Math.PI) / 2;
    fin.position.set(side * 0.34, 0.38, -0.05);
    flair.add(fin);
  }
  body.add(chassis, screen, wheel, ant, tip, flair);
  addEyes(screen, 0, 0.02, 0.08, 0.035);
  root.add(body);
  return { root, body, flair };
}

function buildGorbo(color: number, accent: number): CharacterModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const rock = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.36, 1),
    std(accent, { flatShading: true, roughness: 0.9 }),
  );
  rock.position.y = 0.38;
  rock.scale.set(1.1, 0.95, 1);
  for (let i = 0; i < 5; i++) {
    const crater = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), std(color, { roughness: 1 }));
    const a = (i / 5) * Math.PI * 2;
    crater.position.set(Math.cos(a) * 0.3, 0.42 + Math.sin(a * 2) * 0.12, Math.sin(a) * 0.3 - 0.05);
    crater.scale.set(1, 1, 0.4);
    crater.lookAt(0, 0.4, 0);
    body.add(crater);
  }
  const flair = new THREE.Group();
  for (const side of [-1, 1]) {
    const fist = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12), std(color, { flatShading: true }));
    fist.position.set(side * 0.42, 0.25, 0.05);
    flair.add(fist);
  }
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.07), glow(color, 2.2));
  core.position.set(0, 0.28, 0.36);
  body.add(rock, flair, core);
  addEyes(body, 0.5, 0.3, 0.12, 0.055);
  root.add(body);
  return { root, body, flair };
}

function buildVexa(color: number, accent: number): CharacterModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 22, 16), std(color));
  head.position.y = 0.36;
  head.scale.set(1, 0.92, 0.95);
  const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), std(accent));
  muzzle.position.set(0, 0.3, 0.22);
  muzzle.scale.set(1.1, 0.8, 1);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 8), eyePupil);
  nose.position.set(0, 0.33, 0.33);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.24, 4), std(color));
    ear.position.set(side * 0.15, 0.66, 0);
    ear.rotation.z = -side * 0.35;
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.14, 4), std(accent));
    inner.position.set(0, -0.02, 0.03);
    ear.add(inner);
    body.add(ear);
  }
  // Comet tail: a glowing cone trailing behind.
  const flair = new THREE.Mesh(
    new THREE.ConeGeometry(0.12, 0.55, 12),
    new THREE.MeshStandardMaterial({
      color: 0xffd36b,
      emissive: 0xff7a2a,
      emissiveIntensity: 1.6,
      transparent: true,
      opacity: 0.85,
    }),
  );
  flair.rotation.x = -Math.PI / 2 - 0.5;
  flair.position.set(0, 0.32, -0.38);
  body.add(head, muzzle, nose, flair);
  addEyes(body, 0.42, 0.22, 0.1, 0.05);
  root.add(body);
  return { root, body, flair };
}

function buildNebby(color: number, accent: number): CharacterModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 24, 16, 0, Math.PI * 2, 0, Math.PI / 1.8),
    new THREE.MeshPhysicalMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.75,
      roughness: 0.15,
      clearcoat: 1,
    }),
  );
  dome.position.y = 0.3;
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), glow(accent, 2));
  core.position.y = 0.42;
  const flair = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const tentacle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.015, 0.3, 6),
      std(color, { transparent: true, opacity: 0.85 }),
    );
    tentacle.position.set(Math.cos(a) * 0.2, 0.15, Math.sin(a) * 0.2);
    tentacle.rotation.z = Math.cos(a) * 0.3;
    tentacle.rotation.x = -Math.sin(a) * 0.3;
    flair.add(tentacle);
  }
  body.add(dome, core, flair);
  addEyes(body, 0.4, 0.27, 0.1, 0.05);
  root.add(body);
  return { root, body, flair };
}

const BUILDERS: Record<CharacterId, (color: number, accent: number) => CharacterModel> = {
  lumi: buildLumi,
  zippo: buildZippo,
  gorbo: buildGorbo,
  vexa: buildVexa,
  nebby: buildNebby,
};

/** Build a fresh model for a character. */
export function buildCharacter(id: CharacterId): CharacterModel {
  const def = getCharacter(id);
  const model = BUILDERS[id](def.color, def.accent);
  model.root.traverse(obj => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = true;
    }
  });
  return model;
}
