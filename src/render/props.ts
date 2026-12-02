import * as THREE from "three";

import { getItem, type ItemId } from "@/config/items";
import { getLang, loc } from "@/i18n";

import { makeStarGeometry } from "./character-mesh";

const starGeometry = makeStarGeometry(0.34, 0.15, 0.14);
const starCoreGeometry = new THREE.SphereGeometry(0.12, 16, 12);

/** Star-bomb mesh tinted with the owner's color. */
export function buildStarBomb(color: number): THREE.Group {
  const group = new THREE.Group();
  const star = new THREE.Mesh(
    starGeometry,
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 1.2,
      metalness: 0.3,
      roughness: 0.3,
    }),
  );
  star.name = "star";
  const core = new THREE.Mesh(
    starCoreGeometry,
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  core.name = "core";
  group.add(star, core);
  return group;
}

const badgeCache = new Map<string, THREE.Texture>();

/** Canvas badge: emoji in a glowing disc with the short effect label below. */
function badgeTexture(itemId: ItemId): THREE.Texture {
  // The label is localized, so cache one texture per item and language.
  const key = `${itemId}:${getLang()}`;
  const cached = badgeCache.get(key);
  if (cached) {
    return cached;
  }
  const { color, icon, effect } = loc(getItem(itemId));
  const hex = `#${color.toString(16).padStart(6, "0")}`;
  const canvas = document.createElement("canvas");
  canvas.width = 192;
  canvas.height = 224;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.shadowColor = hex;
  ctx.shadowBlur = 24;
  ctx.beginPath();
  ctx.arc(96, 84, 64, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(10, 12, 40, 0.92)";
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = hex;
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (itemId === "usdc-coin") {
    // Drawn by hand: the coin emoji renders as a grey disc that reads as a moon.
    ctx.beginPath();
    ctx.arc(96, 84, 44, 0, Math.PI * 2);
    ctx.fillStyle = "#2775ca";
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = "900 58px 'Orbitron', sans-serif";
    ctx.fillText("$", 96, 88);
  } else {
    ctx.font = "72px 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
    ctx.fillText(icon, 96, 88);
  }
  ctx.font = "bold 34px 'Noto Sans KR', 'Apple SD Gothic Neo', sans-serif";
  ctx.lineWidth = 7;
  ctx.strokeStyle = "rgba(5, 6, 20, 0.95)";
  ctx.strokeText(effect, 96, 192);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(effect, 96, 192);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  badgeCache.set(key, tex);
  return tex;
}

/** Floating item pickup: a glowing floor ring with a readable icon badge above it. */
export function buildItem(itemId: ItemId): THREE.Group {
  const { color } = getItem(itemId);
  const group = new THREE.Group();
  const pad = new THREE.Mesh(
    new THREE.RingGeometry(0.24, 0.36, 32),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
  );
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.03;
  // depthTest off: the billboard leans into the floor at this camera tilt,
  // which would clip the effect label; drops always sit on open tiles anyway.
  const badge = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: badgeTexture(itemId), transparent: true, depthTest: false }),
  );
  badge.renderOrder = 5;
  badge.name = "icon";
  badge.scale.set(1.1, 1.28, 1);
  badge.position.y = 0.9;
  group.add(pad, badge);
  return group;
}

/** Canvas texture of a soft radial glow, used for nebula sprites and flashes. */
export function makeGlowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.3, "rgba(255,255,255,0.5)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Text sprite used for player name tags. */
export function makeLabel(text: string, color: number): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.font = "bold 34px 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 7;
  ctx.strokeStyle = "rgba(5,6,20,0.9)";
  ctx.strokeText(text, 128, 34);
  ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  ctx.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(1.2, 0.3, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/** Big outlined text sprite for the "+1" style effect popups over characters. */
export function makePopupLabel(text: string, color: number): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.font = "900 64px 'Noto Sans KR', 'Apple SD Gothic Neo', 'Apple Color Emoji', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = 14;
  ctx.strokeStyle = "rgba(5, 6, 20, 0.95)";
  ctx.strokeText(text, 256, 68);
  ctx.shadowColor = `#${color.toString(16).padStart(6, "0")}`;
  ctx.shadowBlur = 18;
  ctx.fillStyle = `#${new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.35).getHexString()}`;
  ctx.fillText(text, 256, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sprite.scale.set(2.2, 0.55, 1);
  sprite.renderOrder = 20;
  return sprite;
}
