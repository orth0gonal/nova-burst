import * as THREE from "three";

import { CHARACTERS, type CharacterId } from "@/config/characters";
import { buildCharacter } from "@/render/character-mesh";

let cache: Map<CharacterId, string> | undefined;

/** Render each character once to a PNG data URL for the selection cards. */
export function getPortraits(): Map<CharacterId, string> {
  if (cache) {
    return cache;
  }
  cache = new Map();
  const size = 220;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(size, size);
  renderer.setPixelRatio(1);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  camera.position.set(0, 0.75, 2.4);
  camera.lookAt(0, 0.42, 0);
  for (const def of CHARACTERS) {
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xc8d4ff, 0x30184a, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 3);
    scene.add(key);
    const model = buildCharacter(def.id);
    model.root.rotation.y = -0.45;
    scene.add(model.root);
    renderer.render(scene, camera);
    cache.set(def.id, renderer.domElement.toDataURL("image/png"));
  }
  renderer.dispose();
  return cache;
}
