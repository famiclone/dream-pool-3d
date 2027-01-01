import * as THREE from 'three';
import { offsetPolygon } from './levels';
import {
  getItemDef,
  MAX_ARTIFACTS,
  MAX_CONSUMABLES,
  type ItemRarity,
  type RoguelikeItemId,
} from './roguelike';
import type { TableDef, Vec2 } from './types';

export type RimPickKind = 'artifact' | 'consumable' | 'shop';

export interface RimPickMeta {
  kind: RimPickKind;
  index: number;
  itemId: RoguelikeItemId;
}

const RARITY_HEX: Record<ItemRarity, string> = {
  common: '#d7e6e8',
  uncommon: '#4de0c4',
  rare: '#ffd463',
};

function enableShadows(root: THREE.Object3D, cast = true): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh && !child.userData.noShadow) {
      child.castShadow = cast;
      child.receiveShadow = true;
    }
  });
}

/**
 * Builds a tactile, surreal 3D mesh for any Roguelike Artifact or Consumable
 * so items physically rest on the wet tiled basin rim and in the 3D Shop.
 */
export function createRoguelikeItem3D(
  itemId: RoguelikeItemId,
  pickMeta: RimPickMeta,
  scale = 1.0
): { root: THREE.Group; ringMat: THREE.MeshBasicMaterial; modelGroup: THREE.Group } {
  const def = getItemDef(itemId);
  const root = new THREE.Group();
  const modelGroup = new THREE.Group();

  // Subtle rarity coaster ring resting flat on the tile rim / shop slab
  const ringGeo = new THREE.RingGeometry(0.22 * scale, 0.275 * scale, 28);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: RARITY_HEX[def.rarity],
    transparent: true,
    opacity: 0.52,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.position.y = 0.006;
  ringMesh.userData.noShadow = true;
  root.add(ringMesh);

  // Dark soft contact shadow disc beneath the object
  const shadowGeo = new THREE.CircleGeometry(0.23 * scale, 24);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMesh = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({
      color: '#081012',
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    })
  );
  shadowMesh.position.y = 0.003;
  shadowMesh.userData.noShadow = true;
  root.add(shadowMesh);

  buildItemGeometry(itemId, modelGroup);
  modelGroup.scale.setScalar(scale);
  enableShadows(modelGroup, pickMeta.kind !== 'shop');
  root.add(modelGroup);

  // Generous invisible raycast collider sphere for effortless clicking & hovering
  const hitMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.34 * scale, 10, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitMesh.position.y = 0.16 * scale;
  hitMesh.userData.noShadow = true;
  hitMesh.userData.rimPick = pickMeta;
  root.add(hitMesh);

  return { root, ringMat, modelGroup };
}

function buildItemGeometry(id: RoguelikeItemId, g: THREE.Group): void {
  const chrome = new THREE.MeshStandardMaterial({
    color: '#d4dfe2',
    roughness: 0.18,
    metalness: 0.88,
  });
  const brass = new THREE.MeshStandardMaterial({
    color: '#d6a94e',
    roughness: 0.26,
    metalness: 0.82,
  });
  const ivory = new THREE.MeshPhysicalMaterial({
    color: '#f4efe2',
    roughness: 0.16,
    clearcoat: 0.85,
  });

  switch (id) {
    case 'scissors': {
      // Crossed chrome dressmaker shears lying slightly open on the rim
      for (const sign of [-1, 1]) {
        const half = new THREE.Group();
        half.rotation.y = sign * 0.24;
        half.position.y = sign > 0 ? 0.036 : 0.024;

        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.012, 0.034), chrome);
        blade.position.set(0.11, 0, 0);
        half.add(blade);

        const shank = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.014, 0.022), chrome);
        shank.position.set(-0.09, 0, sign * 0.015);
        shank.rotation.y = -sign * 0.18;
        half.add(shank);

        const loop = new THREE.Mesh(
          new THREE.TorusGeometry(0.052, 0.013, 10, 20).rotateX(Math.PI / 2),
          chrome
        );
        loop.position.set(-0.185, 0, sign * 0.042);
        loop.scale.set(1.25, 1, 0.88);
        half.add(loop);

        g.add(half);
      }
      const pivot = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.038, 12), brass);
      pivot.position.set(0, 0.03, 0);
      g.add(pivot);
      break;
    }

    case 'cigarettes': {
      // Red & cream soft-pack cigarettes + 2 protruding smokes + 1 lit cigarette with glowing ember
      const packWhite = new THREE.MeshStandardMaterial({ color: '#f2ece0', roughness: 0.55 });
      const packRed = new THREE.MeshStandardMaterial({ color: '#c9382e', roughness: 0.48 });
      const filterMat = new THREE.MeshStandardMaterial({ color: '#d99a52', roughness: 0.6 });
      const emberMat = new THREE.MeshBasicMaterial({ color: '#ff5924' });

      const pack = new THREE.Group();
      pack.position.set(-0.04, 0.065, 0.01);
      pack.rotation.set(0.12, 0.35, -0.06);

      const lower = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.11, 0.24), packRed);
      pack.add(lower);
      const upper = new THREE.Mesh(new THREE.BoxGeometry(0.172, 0.112, 0.09), packWhite);
      upper.position.z = -0.085;
      pack.add(upper);
      const foil = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.095, 0.04), brass);
      foil.position.set(0, 0.004, -0.13);
      pack.add(foil);

      for (const [ox, oz] of [
        [-0.038, -0.18],
        [0.035, -0.16],
      ]) {
        const cig = new THREE.Mesh(
          new THREE.CylinderGeometry(0.014, 0.014, 0.13, 10).rotateX(Math.PI / 2),
          packWhite
        );
        cig.position.set(ox, 0.012, oz);
        pack.add(cig);
        const filt = new THREE.Mesh(
          new THREE.CylinderGeometry(0.0145, 0.0145, 0.045, 10).rotateX(Math.PI / 2),
          filterMat
        );
        filt.position.set(ox, 0.012, oz - 0.055);
        pack.add(filt);
      }
      g.add(pack);

      // Loose lit cigarette beside pack
      const loose = new THREE.Group();
      loose.position.set(0.12, 0.016, 0.02);
      loose.rotation.y = -0.42;
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(0.015, 0.015, 0.18, 10).rotateX(Math.PI / 2),
        packWhite
      );
      loose.add(body);
      const tip = new THREE.Mesh(
        new THREE.CylinderGeometry(0.0155, 0.0155, 0.055, 10).rotateX(Math.PI / 2),
        filterMat
      );
      tip.position.z = 0.095;
      loose.add(tip);
      const ember = new THREE.Mesh(
        new THREE.CylinderGeometry(0.015, 0.014, 0.022, 10).rotateX(Math.PI / 2),
        emberMat
      );
      ember.position.z = -0.096;
      loose.add(ember);
      g.add(loose);
      break;
    }

    case 'chalk': {
      // Classic blue billiard chalk cube with tan paper collar & dark concave tip dimple
      const blueChalk = new THREE.MeshStandardMaterial({ color: '#2474b5', roughness: 0.78 });
      const darkBlue = new THREE.MeshStandardMaterial({ color: '#103e68', roughness: 0.88 });
      const wrapper = new THREE.MeshStandardMaterial({ color: '#dfd2b5', roughness: 0.52 });

      const cubeGroup = new THREE.Group();
      cubeGroup.rotation.y = 0.48;
      const block = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.18, 0.19), blueChalk);
      block.position.y = 0.09;
      cubeGroup.add(block);

      const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.196, 0.135, 0.196), wrapper);
      sleeve.position.y = 0.068;
      cubeGroup.add(sleeve);

      const dimple = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.04, 0.022, 18), darkBlue);
      dimple.position.y = 0.174;
      cubeGroup.add(dimple);
      g.add(cubeGroup);
      break;
    }

    case 'ashtray': {
      // Heavy octagonal amber-brass ashtray + resting cigarette stub
      const basinMat = new THREE.MeshStandardMaterial({ color: '#1b1d1e', roughness: 0.75 });
      const dish = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.165, 0.075, 8), brass);
      dish.position.y = 0.038;
      g.add(dish);

      const well = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.115, 0.05, 16), basinMat);
      well.position.y = 0.055;
      g.add(well);

      const stubWhite = new THREE.MeshStandardMaterial({ color: '#ebe5d8', roughness: 0.6 });
      const stub = new THREE.Mesh(
        new THREE.CylinderGeometry(0.014, 0.014, 0.14, 10).rotateZ(1.36),
        stubWhite
      );
      stub.position.set(0.05, 0.082, 0.02);
      stub.rotation.y = 0.5;
      g.add(stub);
      break;
    }

    case 'coin_purse': {
      // Plump oxblood vintage coin purse with brass kiss-lock clasp + stacked gold coins
      const leather = new THREE.MeshStandardMaterial({ color: '#6b2629', roughness: 0.58 });
      const pouch = new THREE.Mesh(new THREE.SphereGeometry(0.135, 18, 14), leather);
      pouch.scale.set(1.2, 0.92, 0.85);
      pouch.position.set(-0.035, 0.105, 0);
      g.add(pouch);

      const frame = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.024, 0.032), brass);
      frame.position.set(-0.035, 0.215, 0);
      g.add(frame);

      for (const sx of [-0.022, 0.022]) {
        const clasp = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), brass);
        clasp.position.set(-0.035 + sx, 0.242, 0);
        g.add(clasp);
      }

      // Stack of 4 gleaming coins beside purse
      const coinGeo = new THREE.CylinderGeometry(0.048, 0.048, 0.015, 18);
      for (let i = 0; i < 4; i++) {
        const c = new THREE.Mesh(coinGeo, brass);
        c.position.set(0.135 + (i % 2) * 0.008, 0.008 + i * 0.016, 0.045);
        g.add(c);
      }
      break;
    }

    case 'mirror': {
      // Ornate tarnished silver oval hand mirror with reflective glass & diagonal crack
      const mirrorGlass = new THREE.MeshStandardMaterial({
        color: '#e8f7fa',
        roughness: 0.04,
        metalness: 0.96,
      });
      const crackMat = new THREE.MeshBasicMaterial({ color: '#0c1618' });

      const mirrorGroup = new THREE.Group();
      mirrorGroup.position.set(0, 0.11, -0.02);
      mirrorGroup.rotation.set(-0.88, 0.22, 0);

      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.125, 0.018, 12, 26), chrome);
      rim.scale.set(0.88, 1.15, 1);
      mirrorGroup.add(rim);

      const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.122, 0.122, 0.012, 24), mirrorGlass);
      glass.rotation.x = Math.PI / 2;
      glass.scale.set(0.88, 1, 1.15);
      mirrorGroup.add(glass);

      const crack1 = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.007, 0.016), crackMat);
      crack1.rotation.z = 0.62;
      mirrorGroup.add(crack1);
      const crack2 = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.005, 0.016), crackMat);
      crack2.position.set(0.02, -0.02, 0);
      crack2.rotation.z = -0.75;
      mirrorGroup.add(crack2);

      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.14, 10), chrome);
      handle.position.set(0, -0.2, 0);
      mirrorGroup.add(handle);

      g.add(mirrorGroup);
      break;
    }

    case 'twin_cue': {
      // Twin glossy porcelain white cue balls nestled on a brass figure-8 ring stand
      for (const sx of [-0.095, 0.095]) {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.068, 0.012, 10, 22).rotateX(Math.PI / 2),
          brass
        );
        ring.position.set(sx, 0.014, 0);
        g.add(ring);

        const ball = new THREE.Mesh(new THREE.SphereGeometry(0.092, 24, 18), ivory);
        ball.position.set(sx, 0.098, 0);
        g.add(ball);
      }
      break;
    }

    case 'drain_magnet': {
      // Classic red & chrome U-horseshoe magnet resting slightly tilted
      const redMag = new THREE.MeshStandardMaterial({
        color: '#d12c26',
        roughness: 0.32,
        metalness: 0.25,
      });
      const mag = new THREE.Group();
      mag.position.set(0, 0.045, 0.02);
      mag.rotation.set(Math.PI / 2 - 0.28, 0, 0.25);

      const arch = new THREE.Mesh(
        new THREE.TorusGeometry(0.105, 0.032, 12, 22, Math.PI),
        redMag
      );
      mag.add(arch);

      for (const sx of [-0.105, 0.105]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.095, 14), redMag);
        leg.position.set(sx, -0.047, 0);
        mag.add(leg);

        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.033, 0.048, 14), chrome);
        pole.position.set(sx, -0.115, 0);
        mag.add(pole);
      }
      g.add(mag);
      break;
    }

    case 'matches': {
      // Slid-open matchbox + 3 wooden matches with red sulfur heads
      const boxOuter = new THREE.MeshStandardMaterial({ color: '#d9bc7c', roughness: 0.65 });
      const striker = new THREE.MeshStandardMaterial({ color: '#452822', roughness: 0.9 });
      const wood = new THREE.MeshStandardMaterial({ color: '#e6cfa3', roughness: 0.7 });
      const sulfur = new THREE.MeshStandardMaterial({ color: '#cc2f26', roughness: 0.45 });

      const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.055, 0.22), boxOuter);
      sleeve.position.set(-0.02, 0.028, -0.02);
      sleeve.rotation.y = 0.28;
      g.add(sleeve);

      const sideStrip = new THREE.Mesh(new THREE.BoxGeometry(0.164, 0.035, 0.21), striker);
      sideStrip.position.copy(sleeve.position);
      sideStrip.rotation.y = 0.28;
      g.add(sideStrip);

      for (let i = 0; i < 3; i++) {
        const mGroup = new THREE.Group();
        mGroup.position.set(0.05 + i * 0.038, 0.014, 0.06 + (i - 1) * 0.02);
        mGroup.rotation.y = -0.35 + i * 0.22;
        const stick = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.16), wood);
        mGroup.add(stick);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.015, 10, 8), sulfur);
        head.scale.set(1, 1, 1.35);
        head.position.z = 0.082;
        mGroup.add(head);
        g.add(mGroup);
      }
      break;
    }

    case 'candle': {
      // Half-melted ivory wax pillar candle on brass saucer + glowing flame
      const wax = new THREE.MeshStandardMaterial({ color: '#efe6cf', roughness: 0.44 });
      const flameMat = new THREE.MeshBasicMaterial({ color: '#ffc44d' });
      const coreMat = new THREE.MeshBasicMaterial({ color: '#fff8de' });

      const saucer = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.018, 20), brass);
      saucer.position.y = 0.01;
      g.add(saucer);

      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.074, 0.21, 18), wax);
      body.position.y = 0.12;
      g.add(body);

      // Melted wax drips
      for (const [ang, h] of [
        [0.4, 0.14],
        [2.1, 0.11],
        [4.2, 0.16],
      ]) {
        const drip = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 8), wax);
        drip.scale.set(1, 2.2, 1);
        drip.position.set(Math.cos(ang) * 0.067, h, Math.sin(ang) * 0.067);
        g.add(drip);
      }

      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.078, 12), flameMat);
      flame.position.y = 0.268;
      g.add(flame);

      const innerCore = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), coreMat);
      innerCore.position.y = 0.248;
      g.add(innerCore);
      break;
    }

    case 'glass_marble': {
      // Translucent golden-amber cat's-eye swirl marble on a brass ring pedestal
      const glassMat = new THREE.MeshPhysicalMaterial({
        color: '#ffcf54',
        transparent: true,
        opacity: 0.72,
        roughness: 0.05,
        metalness: 0.08,
        clearcoat: 1.0,
      });
      const swirlMat = new THREE.MeshBasicMaterial({
        color: '#fff1b8',
        side: THREE.DoubleSide,
      });

      const base = new THREE.Mesh(
        new THREE.TorusGeometry(0.074, 0.015, 10, 22).rotateX(Math.PI / 2),
        brass
      );
      base.position.y = 0.015;
      g.add(base);

      const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.125, 24, 20), glassMat);
      sphere.position.y = 0.135;
      g.add(sphere);

      for (const ry of [0.3, 1.85]) {
        const ribbon = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.18), swirlMat);
        ribbon.position.y = 0.135;
        ribbon.rotation.set(0.25, ry, 0.35);
        g.add(ribbon);
      }
      break;
    }

    case 'magnet_coil': {
      // Copper solenoid winding around an iron core + electric cyan arc ring
      const copper = new THREE.MeshStandardMaterial({
        color: '#d97a43',
        roughness: 0.24,
        metalness: 0.88,
      });
      const iron = new THREE.MeshStandardMaterial({
        color: '#3a4245',
        roughness: 0.45,
        metalness: 0.75,
      });
      const sparkMat = new THREE.MeshBasicMaterial({ color: '#63f5ff' });

      const core = new THREE.Mesh(
        new THREE.CylinderGeometry(0.048, 0.048, 0.25, 16).rotateZ(Math.PI / 2),
        iron
      );
      core.position.y = 0.095;
      g.add(core);

      for (let i = 0; i < 6; i++) {
        const turn = new THREE.Mesh(
          new THREE.TorusGeometry(0.064, 0.014, 10, 20).rotateY(Math.PI / 2),
          copper
        );
        turn.position.set(-0.085 + i * 0.034, 0.095, 0);
        g.add(turn);
      }

      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.085, 0.007, 8, 22).rotateY(Math.PI / 2),
        sparkMat
      );
      arc.position.set(0, 0.095, 0);
      g.add(arc);
      break;
    }
  }
}

/**
 * Computes 5 Passive Artifact 3D positions (left/center) and 2 Consumable 3D positions (right)
 * seated squarely on the flat `0.80m`-high monolithic basin rim along the North (`-Z`) edge
 * for ANY polygonal table geometry (`CH01–CH10`).
 */
export function computeTableRimItemSlots(
  table: TableDef,
  rimWidth = 0.8
): {
  artifactSlots: Vec2[];
  consumableSlots: Vec2[];
} {
  const midRim = offsetPolygon(table.outer, rimWidth * 0.5);

  // Collect rim segments along the upper/back (-Z) half of the table and sort left-to-right by X
  interface RimSample {
    x: number;
    z: number;
  }
  const samples: RimSample[] = [];
  const centerZ = (table.bounds.minZ + table.bounds.maxZ) * 0.5;

  for (let i = 0; i < midRim.length; i++) {
    const a = midRim[i];
    const b = midRim[(i + 1) % midRim.length];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(2, Math.ceil(segLen / 0.18));
    for (let s = 0; s < steps; s++) {
      const t = (s + 0.5) / steps;
      const px = a.x + (b.x - a.x) * t;
      const pz = a.z + (b.z - a.z) * t;
      if (pz <= centerZ + 0.2) {
        samples.push({ x: px, z: pz });
      }
    }
  }

  // Keep the northernmost sample per X bucket so concave tables (U-Channel / Cross) pick the outer North crest
  const minX = table.bounds.minX - rimWidth * 0.25;
  const maxX = table.bounds.maxX + rimWidth * 0.25;
  const totalSlots = MAX_ARTIFACTS + MAX_CONSUMABLES;
  const picked: Vec2[] = [];

  for (let k = 0; k < totalSlots; k++) {
    // Spread 5 artifacts on left/center (0.08..0.62) and 2 consumables on right (0.76..0.90)
    const frac =
      k < MAX_ARTIFACTS
        ? 0.08 + (k / Math.max(1, MAX_ARTIFACTS - 1)) * 0.52
        : 0.76 + ((k - MAX_ARTIFACTS) / Math.max(1, MAX_CONSUMABLES - 1)) * 0.15;
    const targetX = minX + frac * (maxX - minX);

    let best: RimSample | null = null;
    let bestScore = Infinity;
    for (const sp of samples) {
      const dx = Math.abs(sp.x - targetX);
      // Strongly prefer points near targetX and furthest toward -Z back rim
      const score = dx * 3.2 + (sp.z - table.bounds.minZ) * 0.45;
      if (score < bestScore) {
        bestScore = score;
        best = sp;
      }
    }

    if (best) {
      picked.push({ x: best.x, z: best.z });
    } else {
      picked.push({ x: targetX, z: table.bounds.minZ - rimWidth * 0.5 });
    }
  }

  return {
    artifactSlots: picked.slice(0, MAX_ARTIFACTS),
    consumableSlots: picked.slice(MAX_ARTIFACTS),
  };
}
