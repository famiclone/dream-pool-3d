import type { PocketDef, TableDef, TableTheme, Vec2, WallSegment } from './types';

export const BALL_RADIUS = 0.28;
/** Inner vertical basin walls lie directly on polygon edges; wall thickness extends outward. */
export const RAIL_RADIUS = 0;
export const DRAIN_RADIUS = 0.47;
export const CORNER_DRAIN_RADIUS = 0.49;

function pt(x: number, z: number): Vec2 {
  return { x, z };
}

export function polygonSignedArea(poly: Vec2[]): number {
  let area2 = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    area2 += a.x * b.z - b.x * a.z;
  }
  return area2 * 0.5;
}

/**
 * Offsets a simple polygon outward (`distance > 0`) or inward (`distance < 0`)
 * with mitered corners and automatic chamfering on sharp acute angles.
 */
export function offsetPolygon(poly: Vec2[], distance: number): Vec2[] {
  const n = poly.length;
  if (n < 3 || Math.abs(distance) < 1e-5) return poly.map((p) => ({ ...p }));

  const sign = polygonSignedArea(poly) >= 0 ? 1 : -1;
  const dirs: Vec2[] = [];
  const norms: Vec2[] = [];

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    dirs.push({ x: ux, z: uz });
    // Outward unit normal
    norms.push({ x: uz * sign, z: -ux * sign });
  }

  const out: Vec2[] = [];
  const maxMiter = Math.abs(distance) * 1.85;

  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n;
    const v = poly[i];
    const uPrev = dirs[prev];
    const uCurr = dirs[i];
    const nPrev = norms[prev];
    const nCurr = norms[i];

    const pPrev = { x: v.x + nPrev.x * distance, z: v.z + nPrev.z * distance };
    const pCurr = { x: v.x + nCurr.x * distance, z: v.z + nCurr.z * distance };

    const det = uPrev.x * uCurr.z - uPrev.z * uCurr.x;
    if (Math.abs(det) < 1e-4) {
      out.push(pCurr);
      continue;
    }

    const dx = pCurr.x - pPrev.x;
    const dz = pCurr.z - pPrev.z;
    const t = (dx * uCurr.z - dz * uCurr.x) / det;
    const ix = pPrev.x + uPrev.x * t;
    const iz = pPrev.z + uPrev.z * t;

    const miterDist = Math.hypot(ix - v.x, iz - v.z);
    if (distance > 0 && miterDist > maxMiter) {
      // Clean architectural chamfer on acute outer tips
      const bxRaw = nPrev.x + nCurr.x;
      const bzRaw = nPrev.z + nCurr.z;
      const bl = Math.hypot(bxRaw, bzRaw) || 1;
      const bx = bxRaw / bl;
      const bz = bzRaw / bl;
      const clipDist = distance * 1.32;

      const d1 = uPrev.x * bx + uPrev.z * bz;
      const d2 = uCurr.x * bx + uCurr.z * bz;
      if (Math.abs(d1) > 1e-4 && Math.abs(d2) > 1e-4) {
        const t1 = (clipDist - (nPrev.x * bx + nPrev.z * bz) * distance) / d1;
        const t2 = (clipDist - (nCurr.x * bx + nCurr.z * bz) * distance) / d2;
        out.push({ x: pPrev.x + uPrev.x * t1, z: pPrev.z + uPrev.z * t1 });
        out.push({ x: pCurr.x + uCurr.x * t2, z: pCurr.z + uCurr.z * t2 });
        continue;
      }
    }

    out.push({ x: ix, z: iz });
  }

  return out;
}

/**
 * Places a circular floor drain flush inside a convex polygon corner `vertexIdx`
 * with exact clearance `pad` from both adjacent inner basin walls.
 */
function cornerDrain(
  id: string,
  poly: Vec2[],
  vertexIdx: number,
  radius = CORNER_DRAIN_RADIUS,
  pad = 0.055
): PocketDef {
  const n = poly.length;
  const v = poly[vertexIdx];
  const prev = poly[(vertexIdx - 1 + n) % n];
  const next = poly[(vertexIdx + 1) % n];

  const d1x = prev.x - v.x;
  const d1z = prev.z - v.z;
  const l1 = Math.hypot(d1x, d1z) || 1;
  const u1x = d1x / l1;
  const u1z = d1z / l1;

  const d2x = next.x - v.x;
  const d2z = next.z - v.z;
  const l2 = Math.hypot(d2x, d2z) || 1;
  const u2x = d2x / l2;
  const u2z = d2z / l2;

  const bx = u1x + u2x;
  const bz = u1z + u2z;
  const bl = Math.hypot(bx, bz) || 1;

  const cos2a = Math.max(-0.98, Math.min(0.98, u1x * u2x + u1z * u2z));
  const sinHalf = Math.sqrt(Math.max(0.08, (1 - cos2a) * 0.5));
  const dist = (radius + pad) / sinHalf;

  return {
    id,
    x: v.x + (bx / bl) * dist,
    z: v.z + (bz / bl) * dist,
    radius,
  };
}

/**
 * Places a circular floor drain flush along polygon edge `edgeIdx` at fraction `t` (0..1),
 * inset into the basin interior by `radius + pad`.
 */
function edgeDrain(
  id: string,
  poly: Vec2[],
  edgeIdx: number,
  t = 0.5,
  radius = DRAIN_RADIUS,
  pad = 0.055
): PocketDef {
  const n = poly.length;
  const sign = polygonSignedArea(poly) >= 0 ? 1 : -1;
  const a = poly[edgeIdx];
  const b = poly[(edgeIdx + 1) % n];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  // Inward normal is opposite outward normal
  const inX = -(dz / len) * sign;
  const inZ = (dx / len) * sign;
  const px = a.x + dx * t;
  const pz = a.z + dz * t;
  const dist = radius + pad;

  return {
    id,
    x: px + inX * dist,
    z: pz + inZ * dist,
    radius,
  };
}

/** Continuous unbroken vertical basin walls matching every polygon edge 1:1. */
function buildContinuousWalls(vertices: Vec2[], isInner = false): WallSegment[] {
  const segments: WallSegment[] = [];
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    if (Math.hypot(b.x - a.x, b.z - a.z) > 1e-4) {
      segments.push({ a: { ...a }, b: { ...b }, isInner });
    }
  }
  return segments;
}

function computeBounds(outer: Vec2[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const v of outer) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }
  return { minX, maxX, minZ, maxZ };
}

function regularPolygon(sides: number, radius: number, startAngle = 0): Vec2[] {
  const verts: Vec2[] = [];
  for (let i = 0; i < sides; i++) {
    const a = startAngle + (i / sides) * Math.PI * 2;
    verts.push(pt(Math.cos(a) * radius, Math.sin(a) * radius));
  }
  return verts;
}

function createTable(def: {
  id: number;
  name: string;
  subtitle: string;
  defaultFriction: number;
  outer: Vec2[];
  holes?: Vec2[][];
  pockets: PocketDef[];
  cueStart: Vec2;
  balls: { num: number; x: number; z: number }[];
  par: number;
  theme: TableTheme;
}): TableDef {
  const holes = def.holes ?? [];
  const walls: WallSegment[] = [
    ...buildContinuousWalls(def.outer, false),
    ...holes.flatMap((h) => buildContinuousWalls(h, true)),
  ];
  return {
    id: def.id,
    name: def.name,
    zoneCode: def.theme.zoneCode,
    subtitle: def.subtitle,
    defaultFriction: def.defaultFriction,
    outer: def.outer,
    holes,
    pockets: def.pockets,
    walls,
    cueStart: def.cueStart,
    balls: def.balls,
    par: def.par,
    theme: def.theme,
    bounds: computeBounds(def.outer),
  };
}

function triangleRack(
  ax: number,
  az: number,
  rows: number,
  nums: number[],
  dirX = 1
): { num: number; x: number; z: number }[] {
  const spacing = BALL_RADIUS * 2.06;
  const dx = spacing * Math.cos(Math.PI / 6) * dirX;
  const balls: { num: number; x: number; z: number }[] = [];
  let idx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c <= r; c++) {
      if (idx >= nums.length) return balls;
      const x = ax + r * dx;
      const z = az + (c - r / 2) * spacing;
      balls.push({ num: nums[idx++], x, z });
    }
  }
  return balls;
}

const THEMES: Record<string, TableTheme> = {
  poolroomsDeck: {
    biome: 'poolrooms',
    surface: 'tile_dry',
    zoneCode: 'POOLROOMS // SECTOR 01',
    surfaceLabel: 'TILED BASIN',
    felt: '#ebeae2',
    feltGlow: '#3d5c5e',
    rail: '#ebeae2',
    railTrim: '#8b9fa1',
    innerTrim: '#63888a',
    fogColor: '#789e9c',
    fogDensity: 0.0095,
    bgColor: '#7ca3a1',
    ambientColor: '#dcebe6',
    lightColor: '#fff0cc',
    lightIntensity: 1.72,
    accentLight: '#3db5b0',
    particleColor: '#d9f4f2',
    rippleColor: '#48b0ab',
    railMetalness: 0.05,
    railRoughness: 0.2,
    feltRoughness: 0.22,
    neon: '#4f8587',
    accent: '#7c9496',
  },
  poolroomsWet: {
    biome: 'poolrooms',
    surface: 'tile_wet',
    zoneCode: 'POOLROOMS // AQUAPARK',
    surfaceLabel: 'WET CERAMIC',
    felt: '#d5eae5',
    feltGlow: '#345e5b',
    rail: '#dceee9',
    railTrim: '#7fa19e',
    innerTrim: '#4c8582',
    fogColor: '#2a5955',
    fogDensity: 0.0115,
    bgColor: '#2c5c58',
    ambientColor: '#8ed6c8',
    lightColor: '#e6fff9',
    lightIntensity: 1.4,
    accentLight: '#2cc2ba',
    particleColor: '#ccf4f5',
    rippleColor: '#45bdb8',
    railMetalness: 0.07,
    railRoughness: 0.15,
    feltRoughness: 0.13,
    neon: '#428783',
    accent: '#769693',
  },
  level0Main: {
    biome: 'level0',
    surface: 'carpet',
    zoneCode: 'LEVEL 0 // YELLOW HALL',
    surfaceLabel: 'DAMP CARPET',
    felt: '#9c8c4c',
    feltGlow: '#6e602e',
    rail: '#c7b66f',
    railTrim: '#635133',
    innerTrim: '#6f5f38',
    fogColor: '#c4b67a',
    fogDensity: 0.0135,
    bgColor: '#bfb175',
    ambientColor: '#e3d59c',
    lightColor: '#fff2c2',
    lightIntensity: 1.4,
    accentLight: '#ffdd88',
    particleColor: '#dfd199',
    rippleColor: '#cab875',
    railMetalness: 0.05,
    railRoughness: 0.72,
    feltRoughness: 0.96,
    neon: '#a68f4e',
    accent: '#635133',
  },
  level0Back: {
    biome: 'level0',
    surface: 'carpet',
    zoneCode: 'LEVEL 0 // BACK OFFICE',
    surfaceLabel: 'OLD CARPET',
    felt: '#8c7e49',
    feltGlow: '#61542b',
    rail: '#baa968',
    railTrim: '#57462c',
    innerTrim: '#695c37',
    fogColor: '#b5a770',
    fogDensity: 0.0145,
    bgColor: '#b0a26b',
    ambientColor: '#dbcca0',
    lightColor: '#f7e7b2',
    lightIntensity: 1.32,
    accentLight: '#f0cf7d',
    particleColor: '#d9caa0',
    rippleColor: '#c4b274',
    railMetalness: 0.05,
    railRoughness: 0.75,
    feltRoughness: 0.98,
    neon: '#9c864c',
    accent: '#57462c',
  },
  mallAtrium: {
    biome: 'mall',
    surface: 'terrazzo',
    zoneCode: 'DEAD MALL // ATRIUM',
    surfaceLabel: 'TERRAZZO',
    felt: '#9c969a',
    feltGlow: '#6d686c',
    rail: '#9c969a',
    railTrim: '#757c85',
    innerTrim: '#789e9a',
    fogColor: '#2d3748',
    fogDensity: 0.012,
    bgColor: '#283142',
    ambientColor: '#98a6b8',
    lightColor: '#f2e8eb',
    lightIntensity: 1.35,
    accentLight: '#e3b5c0',
    particleColor: '#d8cfd4',
    rippleColor: '#a8cfc9',
    railMetalness: 0.14,
    railRoughness: 0.42,
    feltRoughness: 0.46,
    neon: '#8fa8a4',
    accent: '#b89298',
  },
  poolroomsRing: {
    biome: 'poolrooms',
    surface: 'tile_wet',
    zoneCode: 'POOLROOMS // VAULTED POOL',
    surfaceLabel: 'OVERFLOW WELL',
    felt: '#dce6e5',
    feltGlow: '#355759',
    rail: '#e2eceb',
    railTrim: '#7c9699',
    innerTrim: '#44767a',
    fogColor: '#162e30',
    fogDensity: 0.013,
    bgColor: '#173033',
    ambientColor: '#8bb5b8',
    lightColor: '#fff2d6',
    lightIntensity: 1.55,
    accentLight: '#3aaab3',
    particleColor: '#d3f2f4',
    rippleColor: '#48a9b3',
    railMetalness: 0.07,
    railRoughness: 0.18,
    feltRoughness: 0.15,
    neon: '#458085',
    accent: '#769194',
  },
  parkingB2: {
    biome: 'parking',
    surface: 'concrete',
    zoneCode: 'PARKING // LEVEL B2',
    surfaceLabel: 'RAW CONCRETE',
    felt: '#676c70',
    feltGlow: '#3d4145',
    rail: '#5e6367',
    railTrim: '#c4a43d',
    innerTrim: '#8c7e42',
    fogColor: '#33383b',
    fogDensity: 0.015,
    bgColor: '#2d3135',
    ambientColor: '#8d9699',
    lightColor: '#e8efd6',
    lightIntensity: 1.28,
    accentLight: '#d1b558',
    particleColor: '#aeb5b2',
    rippleColor: '#c9b361',
    railMetalness: 0.12,
    railRoughness: 0.82,
    feltRoughness: 0.86,
    neon: '#c4a43d',
    accent: '#7d848a',
  },
  mallB1: {
    biome: 'mall',
    surface: 'marble',
    zoneCode: 'DEAD MALL // LOWER COURT',
    surfaceLabel: 'MATTE MARBLE',
    felt: '#98a3a0',
    feltGlow: '#677370',
    rail: '#98a3a0',
    railTrim: '#788583',
    innerTrim: '#728c88',
    fogColor: '#34424d',
    fogDensity: 0.012,
    bgColor: '#2e3a44',
    ambientColor: '#a6b5bd',
    lightColor: '#f5efe6',
    lightIntensity: 1.35,
    accentLight: '#a6ded1',
    particleColor: '#d9e3df',
    rippleColor: '#b7ded6',
    railMetalness: 0.16,
    railRoughness: 0.34,
    feltRoughness: 0.38,
    neon: '#83a39e',
    accent: '#a8967c',
  },
  corridorWhite: {
    biome: 'corridor',
    surface: 'tile_dry',
    zoneCode: 'WHITE HALL // SECTOR 09',
    surfaceLabel: 'WHITE TILE',
    felt: '#e3e6e2',
    feltGlow: '#8b9496',
    rail: '#e3e6e2',
    railTrim: '#9aa3a6',
    innerTrim: '#9aa3a6',
    fogColor: '#d6dcde',
    fogDensity: 0.011,
    bgColor: '#dce2e3',
    ambientColor: '#eff3f2',
    lightColor: '#ffffff',
    lightIntensity: 1.35,
    accentLight: '#b8cedb',
    particleColor: '#dce4e8',
    rippleColor: '#8ea3b0',
    railMetalness: 0.06,
    railRoughness: 0.24,
    feltRoughness: 0.28,
    neon: '#849196',
    accent: '#6d7980',
  },
  dreamcoreSky: {
    biome: 'dreamcore',
    surface: 'tile_dry',
    zoneCode: 'DREAMCORE // SKY BATH',
    surfaceLabel: 'CLOUD MARBLE',
    felt: '#e6e2da',
    feltGlow: '#9aa8b5',
    rail: '#e6e2da',
    railTrim: '#c9aeb8',
    innerTrim: '#9cb3c4',
    fogColor: '#c2d3e8',
    fogDensity: 0.0095,
    bgColor: '#b0c6e3',
    ambientColor: '#e8e2ea',
    lightColor: '#fff8ed',
    lightIntensity: 1.48,
    accentLight: '#f0cad7',
    particleColor: '#fff7ea',
    rippleColor: '#c9a9b6',
    railMetalness: 0.06,
    railRoughness: 0.28,
    feltRoughness: 0.34,
    neon: '#8fa7bd',
    accent: '#c79eae',
  },
};

// Predefine polygon outlines so drain helpers reference exact vertices/edges
const OUTER_1 = [pt(-6.2, -3.4), pt(6.2, -3.4), pt(6.2, 3.4), pt(-6.2, 3.4)];
const OUTER_2 = regularPolygon(6, 5.4, Math.PI / 6);
const OUTER_3 = [pt(-7.0, 0), pt(0, -4.6), pt(7.0, 0), pt(0, 4.6)];
const OUTER_4 = [
  pt(-5.6, -4.2),
  pt(0.6, -4.2),
  pt(0.6, -0.4),
  pt(5.8, -0.4),
  pt(5.8, 4.2),
  pt(-5.6, 4.2),
];
const OUTER_5 = [
  pt(-2.2, -5.2),
  pt(2.2, -5.2),
  pt(2.2, -2.2),
  pt(5.8, -2.2),
  pt(5.8, 2.2),
  pt(2.2, 2.2),
  pt(2.2, 5.2),
  pt(-2.2, 5.2),
  pt(-2.2, 2.2),
  pt(-5.8, 2.2),
  pt(-5.8, -2.2),
  pt(-2.2, -2.2),
];
const OUTER_6 = [
  pt(-5.0, -4.2),
  pt(5.0, -4.2),
  pt(6.4, -2.2),
  pt(6.4, 2.2),
  pt(5.0, 4.2),
  pt(-5.0, 4.2),
  pt(-6.4, 2.2),
  pt(-6.4, -2.2),
];
const OUTER_7 = [
  pt(-6.6, -3.9),
  pt(-2.4, -3.9),
  pt(-0.9, -1.25),
  pt(0.9, -1.25),
  pt(2.4, -3.9),
  pt(6.6, -3.9),
  pt(6.6, 3.9),
  pt(2.4, 3.9),
  pt(0.9, 1.25),
  pt(-0.9, 1.25),
  pt(-2.4, 3.9),
  pt(-6.6, 3.9),
];
const OUTER_8 = [pt(-6.6, -3.9), pt(6.6, -3.9), pt(6.6, 3.9), pt(-6.6, 3.9)];
const OUTER_9 = [
  pt(-5.8, -4.6),
  pt(5.8, -4.6),
  pt(5.8, 4.6),
  pt(2.1, 4.6),
  pt(2.1, -0.7),
  pt(-2.1, -0.7),
  pt(-2.1, 4.6),
  pt(-5.8, 4.6),
];
const OUTER_10 = regularPolygon(8, 5.8, Math.PI / 8);

export const TABLES: TableDef[] = [
  // 1. Poolrooms Entry Tub — Rectangular tiled basin with 6 water drains
  createTable({
    id: 1,
    name: 'CLASSIC',
    subtitle: 'Sunken tiled bathtub inside a quiet natatorium',
    defaultFriction: 0.9,
    outer: OUTER_1,
    pockets: [
      cornerDrain('tl', OUTER_1, 0),
      edgeDrain('tm', OUTER_1, 0, 0.5),
      cornerDrain('tr', OUTER_1, 1),
      cornerDrain('br', OUTER_1, 2),
      edgeDrain('bm', OUTER_1, 2, 0.5),
      cornerDrain('bl', OUTER_1, 3),
    ],
    cueStart: pt(-3.5, 0),
    balls: triangleRack(2.0, 0, 3, [1, 2, 3, 4, 5, 6]),
    par: 5,
    theme: THEMES.poolroomsDeck,
  }),

  // 2. Poolrooms II — Hexagonal wet hydro-basin
  createTable({
    id: 2,
    name: 'HEXAGON',
    subtitle: 'Hexagonal flooded basin with slippery glazed tiles',
    defaultFriction: 0.48,
    outer: OUTER_2,
    pockets: OUTER_2.map((_, i) => cornerDrain(`h${i}`, OUTER_2, i, 0.47)),
    cueStart: pt(-2.7, 0),
    balls: [
      { num: 1, x: 1.5, z: 0 },
      { num: 2, x: 2.05, z: -0.6 },
      { num: 3, x: 2.05, z: 0.6 },
      { num: 4, x: 0.5, z: -1.75 },
      { num: 5, x: 0.5, z: 1.75 },
      { num: 6, x: 2.65, z: 0 },
    ],
    par: 5,
    theme: THEMES.poolroomsWet,
  }),

  // 3. Level 0 Yellow Hall — Sunken carpeted diamond pit
  createTable({
    id: 3,
    name: 'DIAMOND',
    subtitle: 'Recessed carpeted pit beneath humming yellow fluorescents',
    defaultFriction: 1.55,
    outer: OUTER_3,
    pockets: [
      cornerDrain('l', OUTER_3, 0, 0.46),
      cornerDrain('t', OUTER_3, 1, 0.47),
      cornerDrain('r', OUTER_3, 2, 0.46),
      cornerDrain('b', OUTER_3, 3, 0.47),
    ],
    cueStart: pt(-3.7, 0),
    balls: [
      { num: 1, x: 1.2, z: 0 },
      { num: 2, x: 2.0, z: -0.7 },
      { num: 3, x: 2.0, z: 0.7 },
      { num: 4, x: 2.9, z: 0 },
      { num: 5, x: 0.1, z: -1.7 },
      { num: 6, x: 0.1, z: 1.7 },
      { num: 7, x: 3.8, z: 0 },
    ],
    par: 6,
    theme: THEMES.level0Main,
  }),

  // 4. Level 0 Back Office — L-shaped office pit
  createTable({
    id: 4,
    name: 'L-CORNER',
    subtitle: 'Built-in office podium with brass floor vents',
    defaultFriction: 1.72,
    outer: OUTER_4,
    pockets: [
      cornerDrain('p0', OUTER_4, 0),
      cornerDrain('p1', OUTER_4, 1),
      cornerDrain('p2', OUTER_4, 3),
      cornerDrain('p3', OUTER_4, 4),
      edgeDrain('p5', OUTER_4, 4, 0.49),
      cornerDrain('p4', OUTER_4, 5),
    ],
    cueStart: pt(-2.6, 2.0),
    balls: [
      { num: 1, x: -2.6, z: -1.1 },
      { num: 2, x: -1.8, z: -2.1 },
      { num: 3, x: -3.5, z: -2.0 },
      { num: 4, x: 1.8, z: 1.9 },
      { num: 5, x: 3.0, z: 1.1 },
      { num: 6, x: 3.0, z: 2.7 },
      { num: 7, x: 4.1, z: 1.9 },
    ],
    par: 6,
    theme: THEMES.level0Back,
  }),

  // 5. Dead Mall Atrium — Cross-shaped empty mall fountain
  createTable({
    id: 5,
    name: 'CROSS',
    subtitle: 'Drained cross fountain in a shuttered night mall',
    defaultFriction: 1.0,
    outer: OUTER_5,
    pockets: [
      edgeDrain('n', OUTER_5, 0, 0.5, 0.48),
      edgeDrain('e', OUTER_5, 3, 0.5, 0.48),
      edgeDrain('s', OUTER_5, 6, 0.5, 0.48),
      edgeDrain('w', OUTER_5, 9, 0.5, 0.48),
    ],
    cueStart: pt(-3.4, 0),
    balls: [
      { num: 1, x: 0, z: 0 },
      { num: 2, x: 0, z: -2.3 },
      { num: 3, x: 0, z: 2.3 },
      { num: 4, x: 2.5, z: 0 },
      { num: 5, x: 3.6, z: -0.68 },
      { num: 6, x: 3.6, z: 0.68 },
      { num: 7, x: 0, z: -3.45 },
      { num: 8, x: 0, z: 3.45 },
    ],
    par: 6,
    theme: THEMES.mallAtrium,
  }),

  // 6. Flooded Ring — Poolrooms ring basin with central tiled overflow shaft
  createTable({
    id: 6,
    name: 'THE RING',
    subtitle: 'Ring tub surrounding a central overflow water shaft',
    defaultFriction: 0.48,
    outer: OUTER_6,
    holes: [
      [
        pt(-2.1, -1.4),
        pt(2.1, -1.4),
        pt(2.5, 0),
        pt(2.1, 1.4),
        pt(-2.1, 1.4),
        pt(-2.5, 0),
      ],
    ],
    pockets: [
      cornerDrain('nw', OUTER_6, 0, 0.47),
      edgeDrain('tm', OUTER_6, 0, 0.5, 0.46),
      cornerDrain('ne', OUTER_6, 1, 0.47),
      cornerDrain('se', OUTER_6, 4, 0.47),
      edgeDrain('bm', OUTER_6, 4, 0.5, 0.46),
      cornerDrain('sw', OUTER_6, 5, 0.47),
    ],
    cueStart: pt(-4.2, 0),
    balls: [
      { num: 1, x: -2.0, z: -2.75 },
      { num: 2, x: 2.0, z: -2.75 },
      { num: 3, x: -2.0, z: 2.75 },
      { num: 4, x: 2.0, z: 2.75 },
      { num: 5, x: 4.3, z: -1.05 },
      { num: 6, x: 4.3, z: 1.05 },
      { num: 7, x: 4.85, z: 0 },
    ],
    par: 6,
    theme: THEMES.poolroomsRing,
  }),

  // 7. Parking Level B2 — Concrete inspection pit with cast-iron storm drains
  createTable({
    id: 7,
    name: 'HOURGLASS',
    subtitle: 'Concrete service pit with cast-iron storm drains',
    defaultFriction: 1.12,
    outer: OUTER_7,
    pockets: [
      cornerDrain('tl', OUTER_7, 0),
      edgeDrain('tc', OUTER_7, 2, 0.5, 0.41, 0.045),
      cornerDrain('tr', OUTER_7, 5),
      cornerDrain('br', OUTER_7, 6),
      edgeDrain('bc', OUTER_7, 8, 0.5, 0.41, 0.045),
      cornerDrain('bl', OUTER_7, 11),
    ],
    cueStart: pt(-4.2, 0),
    balls: [
      { num: 1, x: -2.2, z: -1.8 },
      { num: 2, x: -2.2, z: 1.8 },
      { num: 3, x: 2.5, z: 0 },
      { num: 4, x: 3.6, z: -1.1 },
      { num: 5, x: 3.6, z: 1.1 },
      { num: 6, x: 4.7, z: -1.95 },
      { num: 7, x: 4.7, z: 1.95 },
    ],
    par: 6,
    theme: THEMES.parkingB2,
  }),

  // 8. Dead Mall B1 — Marble basin with twin planter pedestals
  createTable({
    id: 8,
    name: 'TWIN ISLES',
    subtitle: 'Twin marble columns inside a quiet lower plaza basin',
    defaultFriction: 0.95,
    outer: OUTER_8,
    holes: [
      [pt(-2.5, 0), pt(-1.3, -1.25), pt(-0.1, 0), pt(-1.3, 1.25)],
      [pt(0.9, 0), pt(2.1, -1.25), pt(3.3, 0), pt(2.1, 1.25)],
    ],
    pockets: [
      cornerDrain('tl', OUTER_8, 0),
      edgeDrain('tm', OUTER_8, 0, 0.53),
      cornerDrain('tr', OUTER_8, 1),
      cornerDrain('br', OUTER_8, 2),
      edgeDrain('bm', OUTER_8, 2, 0.47),
      cornerDrain('bl', OUTER_8, 3),
    ],
    cueStart: pt(-4.5, 0),
    balls: [
      { num: 1, x: -3.2, z: -2.1 },
      { num: 2, x: -3.2, z: 2.1 },
      { num: 3, x: 0.4, z: -2.1 },
      { num: 4, x: 0.4, z: 2.1 },
      { num: 5, x: 4.45, z: -1.45 },
      { num: 6, x: 4.45, z: 0 },
      { num: 7, x: 4.45, z: 1.45 },
      { num: 8, x: 5.2, z: 0 },
    ],
    par: 7,
    theme: THEMES.mallB1,
  }),

  // 9. Endless White Corridor — U-shaped tiled washbasin
  createTable({
    id: 9,
    name: 'HORSESHOE',
    subtitle: 'U-shaped tiled washbasin fused into an endless white hall',
    defaultFriction: 0.85,
    outer: OUTER_9,
    pockets: [
      cornerDrain('nw', OUTER_9, 0),
      edgeDrain('tm', OUTER_9, 0, 0.5),
      cornerDrain('ne', OUTER_9, 1),
      edgeDrain('se', OUTER_9, 2, 0.5, 0.48),
      edgeDrain('sw', OUTER_9, 6, 0.5, 0.48),
    ],
    cueStart: pt(-3.95, 2.2),
    balls: [
      { num: 1, x: -3.95, z: -1.1 },
      { num: 2, x: -3.95, z: -2.55 },
      { num: 3, x: -1.2, z: -2.55 },
      { num: 4, x: 0.4, z: -2.55 },
      { num: 5, x: 2.0, z: -2.55 },
      { num: 6, x: 3.95, z: -2.35 },
      { num: 7, x: 3.95, z: -0.6 },
      { num: 8, x: 3.95, z: 1.6 },
    ],
    par: 7,
    theme: THEMES.corridorWhite,
  }),

  // 10. Dreamcore Sky — Octagonal tiled bath monolith with central whirlpool drain
  createTable({
    id: 10,
    name: 'CITADEL',
    subtitle: 'Octagonal sky bath with a central whirlpool drain',
    defaultFriction: 0.72,
    outer: OUTER_10,
    holes: [],
    pockets: [
      { id: 'center', x: 0, z: 0, radius: 0.68 },
      ...OUTER_10.map((_, i) => i)
        .filter((i) => i % 2 === 0)
        .map((idx, i) => cornerDrain(`o${i}`, OUTER_10, idx, 0.48)),
    ],
    cueStart: pt(-3.6, -1.45),
    balls: [
      { num: 1, x: 0, z: -2.25 },
      { num: 2, x: 1.75, z: -1.55 },
      { num: 3, x: 2.45, z: 0.2 },
      { num: 4, x: 1.55, z: 1.95 },
      { num: 5, x: -0.2, z: 2.45 },
      { num: 6, x: -1.95, z: 1.65 },
      { num: 7, x: 3.4, z: -0.7 },
      { num: 8, x: 3.1, z: 1.35 },
      { num: 9, x: -0.9, z: -3.4 },
    ],
    par: 7,
    theme: THEMES.dreamcoreSky,
  }),
];

/** Point-in-polygon ray casting on XZ plane. */
export function pointInPolygon(x: number, z: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function isValidPlayPoint(
  table: TableDef,
  x: number,
  z: number,
  margin = BALL_RADIUS + 0.05
): boolean {
  if (!pointInPolygon(x, z, table.outer)) return false;
  for (const h of table.holes) {
    if (pointInPolygon(x, z, h)) return false;
  }
  for (const p of table.pockets) {
    if (Math.hypot(x - p.x, z - p.z) < p.radius + margin * 0.65) return false;
  }
  for (const w of table.walls) {
    const abx = w.b.x - w.a.x;
    const abz = w.b.z - w.a.z;
    const lenSq = abx * abx + abz * abz;
    if (lenSq < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((x - w.a.x) * abx + (z - w.a.z) * abz) / lenSq));
    const cx = w.a.x + abx * t;
    const cz = w.a.z + abz * t;
    if (Math.hypot(x - cx, z - cz) < margin) return false;
  }
  return true;
}

export function tableToSvg(table: TableDef): string {
  const outerRim = offsetPolygon(table.outer, 0.75);
  const { minX, maxX, minZ, maxZ } = computeBounds(outerRim);
  const pad = 0.6;
  const w = maxX - minX + pad * 2;
  const h = maxZ - minZ + pad * 2;
  const polyPath = (pts: Vec2[]) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(' ') + ' Z';
  const rimPath = polyPath(outerRim);
  const outerPath = polyPath(table.outer);
  const holesPath = table.holes.map(polyPath).join(' ');
  const pocketsSvg = table.pockets
    .map(
      (p) =>
        `<circle cx="${p.x.toFixed(2)}" cy="${p.z.toFixed(2)}" r="${(p.radius * 0.88).toFixed(
          2
        )}" fill="#1c2224" stroke="${table.theme.railTrim}" stroke-width="0.16" />`
    )
    .join('');

  return `<svg viewBox="${(minX - pad).toFixed(2)} ${(minZ - pad).toFixed(2)} ${w.toFixed(
    2
  )} ${h.toFixed(2)}" xmlns="http://www.w3.org/2000/svg">
    <path d="${rimPath}" fill="${table.theme.rail}" stroke="${table.theme.feltGlow}" stroke-width="0.16" stroke-linejoin="round" />
    <path d="${outerPath} ${holesPath}" fill="${table.theme.felt}" fill-rule="evenodd" stroke="${
    table.theme.feltGlow
  }" stroke-width="0.18" stroke-linejoin="round" />
    ${pocketsSvg}
  </svg>`;
}
