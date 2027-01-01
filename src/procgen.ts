import type { TableDef } from './types';

export const CELL_SIZE = 1.6; // Exact 2 x 0.80m tiles
export const GRID_SIZE = 52; // Covers [-41.6m .. +41.6m] in X and Z (even half = 26 -> exact 0.80m tile alignment)

export type PortalKind =
  | 'circle_portal'
  | 'oculus_window'
  | 'roman_arch'
  | 'corridor_open'
  | 'door_closed'
  | 'door_ajar'
  | 'fire_door'
  | 'glass_doors'
  | 'window'
  | 'shopfront';

export interface WallSpan {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  thickness: number;
  height: number;
  yOffset: number;
  isMainRoomBoundary: boolean;
}

export interface PortalSpec {
  kind: PortalKind;
  x: number;
  z: number;
  /** Total width of the portal bay along the wall (3.2m .. 6.4m) */
  width: number;
  axis: 'x' | 'z';
  /** +1 or -1 pointing outward from main room into the adjoining space */
  facingSign: 1 | -1;
  wallHeight: number;
  wallThickness: number;
  /** Radius for circle_portal / oculus_window / roman_arch */
  radius: number;
  /** Center height above FLOOR_Y for circular cutouts */
  centerY: number;
  /** Extruded tunnel barrel depth for circular & arched masonry portals */
  barrelDepth: number;
  ajarAngle: number;
  hasExitSign: boolean;
  accentColor: string;
  isMainRoomBoundary: boolean;
}

export interface PillarSpec {
  x: number;
  z: number;
  sizeX: number;
  sizeZ: number;
  height: number;
  round?: boolean;
}

export interface StaircaseSpec {
  x: number;
  z: number;
  dir: 0 | 1 | 2 | 3;
  width: number;
  steps: number;
}

export interface RoomLightSpec {
  x: number;
  y: number;
  z: number;
  color: string;
  intensity: number;
  distance: number;
  ceilingFixture: boolean;
  flicker?: boolean;
}

export interface GeneratedEnvironmentPlan {
  seed: number;
  seedCode: string;
  wallHeight: number;
  hasCeiling: boolean;
  walls: WallSpan[];
  portals: PortalSpec[];
  pillars: PillarSpec[];
  stairs: StaircaseSpec[];
  lights: RoomLightSpec[];
  poolBasins: { x: number; z: number; w: number; d: number }[];
  freestandingDoors: { x: number; z: number; ry: number }[];
  ceilingOculi: { x: number; z: number; radius: number }[];
}

interface RectCell {
  x: number;
  z: number;
  w: number;
  h: number;
}

interface RoomInfo {
  id: number;
  rect: RectCell;
  cx: number;
  cz: number;
}

export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomSeed(): number {
  return ((Math.random() * 0xffffffff) >>> 0) || 0x7f3a9c12;
}

export function formatSeedCode(seed: number): string {
  return (seed & 0xffff).toString(16).toUpperCase().padStart(4, '0');
}

function cellToWorld(c: number): number {
  return (c - GRID_SIZE / 2) * CELL_SIZE;
}

function worldToCellFloor(w: number): number {
  return Math.floor(w / CELL_SIZE + GRID_SIZE / 2);
}

function worldToCellCeil(w: number): number {
  return Math.ceil(w / CELL_SIZE + GRID_SIZE / 2);
}

export function generateLiminalEnvironment(
  table: TableDef,
  seed: number
): GeneratedEnvironmentPlan {
  const rng = createRng(seed ^ (table.id * 0x9e3779b1));
  const biome = table.theme.biome;

  const randInt = (min: number, max: number) =>
    Math.floor(rng() * (max - min + 1)) + min;
  const chance = (p: number) => rng() < p;
  const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

  // Exact multiples of 0.80m tile height
  const wallHeight =
    biome === 'dreamcore'
      ? 6.4
      : biome === 'parking' || biome === 'level0'
        ? 10.4
        : 12.8;

  const hasCeiling = biome !== 'dreamcore';

  const grid: number[][] = Array.from({ length: GRID_SIZE }, () =>
    new Array<number>(GRID_SIZE).fill(0)
  );

  const fillRect = (r: RectCell, id: number, onlyIfZero = false) => {
    const xEnd = Math.min(GRID_SIZE - 1, r.x + r.w);
    const zEnd = Math.min(GRID_SIZE - 1, r.z + r.h);
    for (let gz = Math.max(1, r.z); gz < zEnd; gz++) {
      for (let gx = Math.max(1, r.x); gx < xEnd; gx++) {
        if (!onlyIfZero || grid[gz][gx] === 0) {
          grid[gz][gx] = id;
        }
      }
    }
  };

  // 1. Spacious monumental central hall around the pool basin (8.0m .. 14.5m clearance!)
  const padMin = biome === 'level0' ? 7.6 : 8.8;
  const padMax = biome === 'poolrooms' || biome === 'mall' ? 14.2 : 12.2;

  const minWorldX = table.bounds.minX - (padMin + rng() * (padMax - padMin));
  const maxWorldX = table.bounds.maxX + (padMin + rng() * (padMax - padMin));
  const minWorldZ = table.bounds.minZ - (padMin + rng() * (padMax - padMin));
  const maxWorldZ = table.bounds.maxZ + (padMin + rng() * (padMax - padMin));

  const mainX0 = Math.max(8, worldToCellFloor(minWorldX));
  const mainX1 = Math.min(GRID_SIZE - 8, worldToCellCeil(maxWorldX));
  const mainZ0 = Math.max(8, worldToCellFloor(minWorldZ));
  const mainZ1 = Math.min(GRID_SIZE - 8, worldToCellCeil(maxWorldZ));

  const mainRect: RectCell = {
    x: mainX0,
    z: mainZ0,
    w: mainX1 - mainX0,
    h: mainZ1 - mainZ0,
  };
  fillRect(mainRect, 1);

  // Carve 2-3 broad asymmetric architectural wings/alcoves off the main hall
  const alcoveCount = randInt(2, 3);
  for (let a = 0; a < alcoveCount; a++) {
    const side = (a + randInt(0, 1)) % 4;
    const aw = randInt(5, Math.max(5, Math.floor(mainRect.w * 0.5)));
    const ah = randInt(3, 5);
    if (side === 0 && mainRect.z - ah >= 4) {
      fillRect(
        { x: mainRect.x + randInt(0, Math.max(0, mainRect.w - aw)), z: mainRect.z - ah, w: aw, h: ah },
        1
      );
    } else if (side === 1 && mainRect.z + mainRect.h + ah <= GRID_SIZE - 4) {
      fillRect(
        {
          x: mainRect.x + randInt(0, Math.max(0, mainRect.w - aw)),
          z: mainRect.z + mainRect.h,
          w: aw,
          h: ah,
        },
        1
      );
    } else if (side === 2 && mainRect.x - ah >= 4) {
      const zh = randInt(5, Math.max(5, Math.floor(mainRect.h * 0.55)));
      fillRect(
        { x: mainRect.x - ah, z: mainRect.z + randInt(0, Math.max(0, mainRect.h - zh)), w: ah, h: zh },
        1
      );
    } else if (mainRect.x + mainRect.w + ah <= GRID_SIZE - 4) {
      const zh = randInt(5, Math.max(5, Math.floor(mainRect.h * 0.55)));
      fillRect(
        {
          x: mainRect.x + mainRect.w,
          z: mainRect.z + randInt(0, Math.max(0, mainRect.h - zh)),
          w: ah,
          h: zh,
        },
        1
      );
    }
  }

  const rooms: RoomInfo[] = [
    {
      id: 1,
      rect: mainRect,
      cx: Math.floor(mainRect.x + mainRect.w / 2),
      cz: Math.floor(mainRect.z + mainRect.h / 2),
    },
  ];
  let nextRegionId = 2;

  // 2. BSP outer ring subdivision with large architectural chambers (8m .. 19m)
  const minLeaf = biome === 'level0' ? 5 : 6;
  const maxLeaf = biome === 'level0' ? 9 : 12;

  const bspSubdivide = (rect: RectCell, depth: number): RectCell[] => {
    if (rect.w <= minLeaf || rect.h <= minLeaf) return [rect];
    if (depth > 3 || (rect.w <= maxLeaf && rect.h <= maxLeaf && chance(0.35))) {
      return [rect];
    }

    const splitH =
      rect.w > rect.h * 1.35
        ? false
        : rect.h > rect.w * 1.35
          ? true
          : chance(0.5);

    if (splitH) {
      if (rect.h < minLeaf * 2) return [rect];
      const split = randInt(minLeaf, rect.h - minLeaf);
      return [
        ...bspSubdivide({ x: rect.x, z: rect.z, w: rect.w, h: split }, depth + 1),
        ...bspSubdivide({ x: rect.x, z: rect.z + split, w: rect.w, h: rect.h - split }, depth + 1),
      ];
    } else {
      if (rect.w < minLeaf * 2) return [rect];
      const split = randInt(minLeaf, rect.w - minLeaf);
      return [
        ...bspSubdivide({ x: rect.x, z: rect.z, w: split, h: rect.h }, depth + 1),
        ...bspSubdivide({ x: rect.x + split, z: rect.z, w: rect.w - split, h: rect.h }, depth + 1),
      ];
    }
  };

  const sectors: RectCell[] = [
    { x: 2, z: 2, w: GRID_SIZE - 4, h: mainRect.z - 2 },
    {
      x: 2,
      z: mainRect.z + mainRect.h,
      w: GRID_SIZE - 4,
      h: GRID_SIZE - 2 - (mainRect.z + mainRect.h),
    },
    { x: 2, z: mainRect.z, w: mainRect.x - 2, h: mainRect.h },
    {
      x: mainRect.x + mainRect.w,
      z: mainRect.z,
      w: GRID_SIZE - 2 - (mainRect.x + mainRect.w),
      h: mainRect.h,
    },
  ];

  const keepProb = biome === 'dreamcore' ? 0.55 : biome === 'corridor' ? 0.7 : 0.85;

  for (const sec of sectors) {
    if (sec.w < 4 || sec.h < 4) continue;
    const leaves = bspSubdivide(sec, 0);
    for (const leaf of leaves) {
      if (leaf.w < 4 || leaf.h < 4 || !chance(keepProb)) continue;

      const insetX = leaf.w >= 7 && chance(0.3) ? 1 : 0;
      const insetZ = leaf.h >= 7 && chance(0.3) ? 1 : 0;
      const r: RectCell = {
        x: leaf.x + insetX,
        z: leaf.z + insetZ,
        w: leaf.w - insetX,
        h: leaf.h - insetZ,
      };
      if (r.w < 4 || r.h < 4) continue;

      const id = nextRegionId++;
      fillRect(r, id, true);
      rooms.push({
        id,
        rect: r,
        cx: Math.floor(r.x + r.w / 2),
        cz: Math.floor(r.z + r.h / 2),
      });
    }
  }

  // 3. Wide monumental corridors (3 cells = 4.8m wide in poolrooms/mall/parking/corridor, 2 cells = 3.2m in level0)
  const corrWidth = biome === 'level0' || biome === 'dreamcore' ? 2 : 3;
  const CORRIDOR_ID = 999;

  const carveCorridor = (x0: number, z0: number, x1: number, z1: number, id: number) => {
    const stepX = x1 >= x0 ? 1 : -1;
    for (let x = x0; x !== x1 + stepX; x += stepX) {
      for (let w = 0; w < corrWidth; w++) {
        const gx = Math.max(1, Math.min(GRID_SIZE - 2, x));
        const gz = Math.max(1, Math.min(GRID_SIZE - 2, z0 + w));
        if (grid[gz][gx] === 0) grid[gz][gx] = id;
      }
    }
    const stepZ = z1 >= z0 ? 1 : -1;
    for (let z = z0; z !== z1 + stepZ; z += stepZ) {
      for (let w = 0; w < corrWidth; w++) {
        const gx = Math.max(1, Math.min(GRID_SIZE - 2, x1 + w));
        const gz = Math.max(1, Math.min(GRID_SIZE - 2, z));
        if (grid[gz][gx] === 0) grid[gz][gx] = id;
      }
    }
  };

  for (let i = 1; i < rooms.length; i++) {
    const a = rooms[i];
    const b = i === 1 ? rooms[0] : rooms[randInt(0, i - 1)];
    carveCorridor(a.cx, a.cz, b.cx, b.cz, CORRIDOR_ID);
  }

  const exitHallCount = randInt(3, 5);
  for (let e = 0; e < exitHallCount; e++) {
    const dir = (e + randInt(0, 1)) % 4;
    if (dir === 0) {
      const gx = randInt(mainRect.x + 2, mainRect.x + mainRect.w - 4);
      carveCorridor(gx, mainRect.z, gx, 1, CORRIDOR_ID);
      carveCorridor(gx, 3, Math.max(2, Math.min(GRID_SIZE - 4, gx + (chance(0.5) ? 8 : -8))), 3, CORRIDOR_ID);
    } else if (dir === 1) {
      const gx = randInt(mainRect.x + 2, mainRect.x + mainRect.w - 4);
      carveCorridor(gx, mainRect.z + mainRect.h - 1, gx, GRID_SIZE - 2, CORRIDOR_ID);
      carveCorridor(
        gx,
        GRID_SIZE - 5,
        Math.max(2, Math.min(GRID_SIZE - 4, gx + (chance(0.5) ? 8 : -8))),
        GRID_SIZE - 5,
        CORRIDOR_ID
      );
    } else if (dir === 2) {
      const gz = randInt(mainRect.z + 2, mainRect.z + mainRect.h - 4);
      carveCorridor(mainRect.x, gz, 1, gz, CORRIDOR_ID);
      carveCorridor(3, gz, 3, Math.max(2, Math.min(GRID_SIZE - 4, gz + (chance(0.5) ? 8 : -8))), CORRIDOR_ID);
    } else {
      const gz = randInt(mainRect.z + 2, mainRect.z + mainRect.h - 4);
      carveCorridor(mainRect.x + mainRect.w - 1, gz, GRID_SIZE - 2, gz, CORRIDOR_ID);
      carveCorridor(
        GRID_SIZE - 5,
        gz,
        GRID_SIZE - 5,
        Math.max(2, Math.min(GRID_SIZE - 4, gz + (chance(0.5) ? 8 : -8))),
        CORRIDOR_ID
      );
    }
  }

  // 4. Extract merged architectural wall runs & wide/circular portals
  const walls: WallSpan[] = [];
  const portals: PortalSpec[] = [];
  const stairs: StaircaseSpec[] = [];

  const wallThickness = biome === 'poolrooms' || biome === 'parking' ? 0.48 : 0.36;

  // Curved masonry portals (`circle_portal`, `oculus_window`, `roman_arch`) extrude the entire wall bay seamlessly
  const isFullBayExtrude = (k: PortalKind) =>
    k === 'circle_portal' || k === 'oculus_window' || k === 'roman_arch';

  const chooseSharedPortalKind = (
    runCells: number,
    touchesMain: boolean
  ): { kind: PortalKind; span: number } => {
    if (biome === 'poolrooms') {
      const r = rng();
      if (runCells >= 3 && r < 0.42) {
        return { kind: 'circle_portal', span: Math.min(runCells, chance(0.5) ? 4 : 3) };
      }
      if (runCells >= 2 && r < 0.64) {
        return { kind: 'oculus_window', span: Math.min(runCells, 3) };
      }
      return { kind: 'roman_arch', span: Math.min(runCells, runCells >= 4 && chance(0.5) ? 4 : 3) };
    }

    if (biome === 'dreamcore') {
      const r = rng();
      if (runCells >= 3 && r < 0.44) return { kind: 'circle_portal', span: Math.min(runCells, 4) };
      if (runCells >= 2 && r < 0.68) return { kind: 'oculus_window', span: Math.min(runCells, 3) };
      return { kind: 'roman_arch', span: Math.min(runCells, 3) };
    }

    if (biome === 'corridor') {
      const r = rng();
      if (runCells >= 3 && r < 0.36) return { kind: 'circle_portal', span: Math.min(runCells, 4) };
      if (runCells >= 2 && r < 0.56) return { kind: 'oculus_window', span: Math.min(runCells, 3) };
      if (r < 0.85) return { kind: 'roman_arch', span: Math.min(runCells, 3) };
      return { kind: 'door_ajar', span: Math.min(runCells, 2) };
    }

    if (biome === 'mall') {
      const r = rng();
      if (runCells >= 3 && r < 0.25) return { kind: 'circle_portal', span: Math.min(runCells, 4) };
      if (runCells >= 3 && r < 0.52) return { kind: 'shopfront', span: Math.min(runCells, 3) };
      if (runCells >= 2 && r < 0.76) return { kind: 'glass_doors', span: Math.min(runCells, 3) };
      return { kind: 'roman_arch', span: Math.min(runCells, 3) };
    }

    if (biome === 'parking') {
      const r = rng();
      if (runCells >= 3 && r < 0.3) return { kind: 'circle_portal', span: Math.min(runCells, 4) };
      if (runCells >= 2 && r < 0.72) return { kind: 'roman_arch', span: Math.min(runCells, 3) };
      return { kind: 'fire_door', span: Math.min(runCells, 2) };
    }

    // level0 (Backrooms): spacious portals + occasional uncanny circular drywall tunnels/oculi + big office doors
    const r = rng();
    if (runCells >= 3 && r < 0.2) return { kind: 'circle_portal', span: 3 };
    if (runCells >= 2 && r < 0.32 && touchesMain) return { kind: 'oculus_window', span: Math.min(runCells, 3) };
    if (r < 0.62) return { kind: 'corridor_open', span: Math.min(runCells, 3) };
    if (r < 0.84) return { kind: 'door_ajar', span: Math.min(runCells, 2) };
    return { kind: touchesMain ? 'window' : 'door_closed', span: Math.min(runCells, 2) };
  };

  const chooseOuterWallPortal = (
    runCells: number,
    touchesMain: boolean
  ): { kind: PortalKind; span: number } | null => {
    if (!touchesMain || runCells < 3) return null;
    if ((biome === 'poolrooms' || biome === 'corridor') && chance(0.32)) {
      return { kind: 'oculus_window', span: 3 };
    }
    if (biome === 'mall' && runCells >= 3 && chance(0.55)) {
      return { kind: 'shopfront', span: 3 };
    }
    if (biome === 'level0' && chance(0.25)) {
      return { kind: 'door_closed', span: 2 };
    }
    if (biome === 'parking' && chance(0.3)) {
      return { kind: 'fire_door', span: 2 };
    }
    return null;
  };

  const accentPalette =
    biome === 'mall'
      ? ['#e0a7b8', '#9bd1c8', '#e6cfa3']
      : biome === 'parking' || biome === 'level0'
        ? ['#52b77a', '#d9534f']
        : ['#9bd1d4', '#e8dfd1'];

  const processEdgeRun = (
    axis: 'x' | 'z',
    fixedCoord: number,
    startIdx: number,
    endIdx: number,
    negId: number,
    posId: number
  ) => {
    const runLen = endIdx - startIdx;
    if (runLen <= 0) return;

    const isOuterBoundary = negId === 0 || posId === 0;
    const touchesMain = negId === 1 || posId === 1;

    let localWallHeight = wallHeight;
    if (biome === 'dreamcore') {
      if (isOuterBoundary && chance(0.48)) {
        if (touchesMain && runLen >= 3 && stairs.length < 4 && chance(0.6)) {
          const midCell = startIdx + Math.floor(runLen / 2);
          const wx = axis === 'x' ? cellToWorld(midCell) + CELL_SIZE * 0.5 : cellToWorld(fixedCoord);
          const wz = axis === 'z' ? cellToWorld(midCell) + CELL_SIZE * 0.5 : cellToWorld(fixedCoord);
          const outDir: 0 | 1 | 2 | 3 =
            axis === 'x' ? (posId === 0 ? 0 : 2) : posId === 0 ? 1 : 3;
          stairs.push({ x: wx, z: wz, dir: outDir, width: 3.2, steps: 12 });
        }
        return;
      }
      localWallHeight = pick([4.8, 5.6, 6.4]);
    }

    let pStart = -1;
    let pSpan = 0;
    let pKind: PortalKind = 'roman_arch';

    if (!isOuterBoundary) {
      // On very long shared walls (e.g. >= 8 cells = 12.8m), place up to 2 spacious portals!
      const choice = chooseSharedPortalKind(runLen, touchesMain);
      pKind = choice.kind;
      pSpan = Math.min(runLen, choice.span);
      pStart = startIdx + Math.floor((runLen - pSpan) / 2);
    } else {
      const choice = chooseOuterWallPortal(runLen, touchesMain);
      if (choice) {
        pKind = choice.kind;
        pSpan = Math.min(runLen, choice.span);
        pStart = startIdx + Math.floor((runLen - pSpan) / 2);
      }
    }

    const emitSolidSubrun = (c0: number, c1: number, yOff: number, h: number) => {
      if (c1 <= c0 || h <= 0.05) return;
      if (axis === 'x') {
        const z = cellToWorld(fixedCoord);
        walls.push({
          x0: cellToWorld(c0),
          z0: z,
          x1: cellToWorld(c1),
          z1: z,
          thickness: wallThickness,
          height: h,
          yOffset: yOff,
          isMainRoomBoundary: touchesMain,
        });
      } else {
        const x = cellToWorld(fixedCoord);
        walls.push({
          x0: x,
          z0: cellToWorld(c0),
          x1: x,
          z1: cellToWorld(c1),
          thickness: wallThickness,
          height: h,
          yOffset: yOff,
          isMainRoomBoundary: touchesMain,
        });
      }
    };

    // Flanking left and right solid wall sections (butt-aligned exactly at portal edges; outer corners extended by halfThickness)
    const halfT = wallThickness * 0.5;
    const emitFlank = (c0: number, c1: number, extendStart: boolean, extendEnd: boolean) => {
      if (c1 <= c0) return;
      const s = cellToWorld(c0) - (extendStart ? halfT : 0);
      const e = cellToWorld(c1) + (extendEnd ? halfT : 0);
      if (axis === 'x') {
        const z = cellToWorld(fixedCoord);
        walls.push({
          x0: s,
          z0: z,
          x1: e,
          z1: z,
          thickness: wallThickness,
          height: localWallHeight,
          yOffset: 0,
          isMainRoomBoundary: touchesMain,
        });
      } else {
        const x = cellToWorld(fixedCoord);
        walls.push({
          x0: x,
          z0: s,
          x1: x,
          z1: e,
          thickness: wallThickness,
          height: localWallHeight,
          yOffset: 0,
          isMainRoomBoundary: touchesMain,
        });
      }
    };

    if (pStart < 0) {
      emitFlank(startIdx, endIdx, true, true);
      return;
    }

    emitFlank(startIdx, pStart, true, false);
    emitFlank(pStart + pSpan, endIdx, false, true);

    const bayWidth = pSpan * CELL_SIZE;

    // For box-framed portals (doors, windows, shopfronts, flat corridor mouths), emit overhead lintel + sill
    if (!isFullBayExtrude(pKind)) {
      const openingHeight =
        pKind === 'corridor_open' || pKind === 'shopfront' || pKind === 'glass_doors'
          ? Math.min(localWallHeight - 0.8, 5.6)
          : Math.min(localWallHeight - 0.8, 4.4);

      if (localWallHeight > openingHeight + 0.2) {
        emitSolidSubrun(pStart, pStart + pSpan, openingHeight, localWallHeight - openingHeight);
      }
      if (pKind === 'window') {
        emitSolidSubrun(pStart, pStart + pSpan, 0, 1.4);
      }
    }

    const centerCoord = cellToWorld(pStart) + bayWidth * 0.5;
    const lineCoord = cellToWorld(fixedCoord);
    const wx = axis === 'x' ? centerCoord : lineCoord;
    const wz = axis === 'x' ? lineCoord : centerCoord;
    const facingSign: 1 | -1 = negId === 1 ? 1 : posId === 1 ? -1 : 1;

    // Compute exact circular / arch radius & vertical placement
    let radius = bayWidth * 0.38;
    let centerY = 2.8;
    let barrelDepth = wallThickness;

    if (pKind === 'circle_portal') {
      // Giant walk-through circular tunnel opening (diameter up to 4.8m!)
      radius = Math.min(bayWidth * 0.42, (localWallHeight - 1.2) * 0.45, 2.4);
      // Bottom of circle sits just above floor/waterline (~0.35m) like iconic Poolrooms round tunnels!
      centerY = radius + 0.36;
      barrelDepth = biome === 'poolrooms' || biome === 'parking' ? 1.44 : 1.12;
    } else if (pKind === 'oculus_window') {
      // Elevated architectural circular window aperture
      radius = Math.min(bayWidth * 0.36, 1.65);
      centerY = Math.min(localWallHeight - radius - 0.7, 3.6);
      barrelDepth = 0.88;
    } else if (pKind === 'roman_arch') {
      // Tall smooth semicircular archway (width 3.2m .. 5.2m, total height ~5.8m .. 7.2m!)
      radius = Math.min(bayWidth * 0.42, 2.4);
      centerY = Math.min(localWallHeight - radius - 0.8, 4.2); // springline height of arch crown
      barrelDepth = biome === 'poolrooms' ? 1.12 : 0.8;
    }

    const hasExitSign =
      (biome === 'level0' || biome === 'parking' || biome === 'mall') &&
      (pKind === 'corridor_open' || pKind === 'fire_door' || pKind === 'glass_doors') &&
      chance(0.45);

    portals.push({
      kind: pKind,
      x: wx,
      z: wz,
      width: bayWidth,
      axis,
      facingSign,
      wallHeight: localWallHeight,
      wallThickness,
      radius,
      centerY,
      barrelDepth,
      ajarAngle: (0.45 + rng() * 0.45) * (chance(0.5) ? 1 : -1),
      hasExitSign,
      accentColor: pick(accentPalette),
      isMainRoomBoundary: touchesMain,
    });

    if (
      !isOuterBoundary &&
      touchesMain &&
      (pKind === 'circle_portal' || pKind === 'roman_arch' || pKind === 'corridor_open') &&
      stairs.length < 3 &&
      chance(0.32)
    ) {
      const pushDist = 4.2;
      const sx = axis === 'x' ? wx : wx + facingSign * pushDist;
      const sz = axis === 'x' ? wz + facingSign * pushDist : wz;
      const sDir: 0 | 1 | 2 | 3 =
        axis === 'x' ? (facingSign > 0 ? 0 : 2) : facingSign > 0 ? 1 : 3;
      stairs.push({
        x: sx,
        z: sz,
        dir: sDir,
        width: Math.min(3.2, bayWidth * 0.78),
        steps: 11,
      });
    }
  };

  for (let hz = 1; hz < GRID_SIZE; hz++) {
    let runStart = 0;
    let prevNeg = grid[hz - 1][0];
    let prevPos = grid[hz][0];

    for (let gx = 1; gx <= GRID_SIZE; gx++) {
      const curNeg = gx < GRID_SIZE ? grid[hz - 1][gx] : -1;
      const curPos = gx < GRID_SIZE ? grid[hz][gx] : -1;

      if (curNeg !== prevNeg || curPos !== prevPos) {
        if (prevNeg !== prevPos && (prevNeg > 0 || prevPos > 0)) {
          processEdgeRun('x', hz, runStart, gx, prevNeg, prevPos);
        }
        runStart = gx;
        prevNeg = curNeg;
        prevPos = curPos;
      }
    }
  }

  for (let vx = 1; vx < GRID_SIZE; vx++) {
    let runStart = 0;
    let prevNeg = grid[0][vx - 1];
    let prevPos = grid[0][vx];

    for (let gz = 1; gz <= GRID_SIZE; gz++) {
      const curNeg = gz < GRID_SIZE ? grid[gz][vx - 1] : -1;
      const curPos = gz < GRID_SIZE ? grid[gz][vx] : -1;

      if (curNeg !== prevNeg || curPos !== prevPos) {
        if (prevNeg !== prevPos && (prevNeg > 0 || prevPos > 0)) {
          processEdgeRun('z', vx, runStart, gz, prevNeg, prevPos);
        }
        runStart = gz;
        prevNeg = curNeg;
        prevPos = curPos;
      }
    }
  }

  // 5. Spacious columns (pushed well back from the basin), ceiling circular oculi & secondary room lighting
  const pillars: PillarSpec[] = [];
  const lights: RoomLightSpec[] = [];
  const poolBasins: { x: number; z: number; w: number; d: number }[] = [];
  const freestandingDoors: { x: number; z: number; ry: number }[] = [];
  const ceilingOculi: { x: number; z: number; radius: number }[] = [];

  const safeMinX = table.bounds.minX - 5.2;
  const safeMaxX = table.bounds.maxX + 5.2;
  const safeMinZ = table.bounds.minZ - 5.2;
  const safeMaxZ = table.bounds.maxZ + 5.2;
  const isOutsideSafeZone = (x: number, z: number) =>
    x < safeMinX || x > safeMaxX || z < safeMinZ || z > safeMaxZ;

  const pillarCount =
    biome === 'level0'
      ? randInt(4, 6)
      : biome === 'poolrooms' || biome === 'parking' || biome === 'mall'
        ? randInt(3, 5)
        : randInt(2, 4);

  for (let p = 0; p < pillarCount * 4 && pillars.length < pillarCount; p++) {
    const gx = randInt(5, GRID_SIZE - 6);
    const gz = randInt(5, GRID_SIZE - 6);
    if (grid[gz][gx] === 0) continue;
    const wx = cellToWorld(gx) + CELL_SIZE * 0.5;
    const wz = cellToWorld(gz) + CELL_SIZE * 0.5;
    if (!isOutsideSafeZone(wx, wz)) continue;
    if (pillars.some((ex) => Math.hypot(ex.x - wx, ex.z - wz) < 5.2)) continue;
    if (portals.some((po) => Math.hypot(po.x - wx, po.z - wz) < 3.6)) continue;

    const pSize = biome === 'mall' ? 1.1 : 1.6; // 1.6m = exact 2x2 tiles
    pillars.push({
      x: wx,
      z: wz,
      sizeX: pSize,
      sizeZ: pSize,
      height: biome === 'dreamcore' ? pick([4.0, 5.6, 6.4]) : wallHeight,
      round: biome === 'mall' || (biome === 'poolrooms' && chance(0.45)),
    });
  }

  // Circular overhead skylight oculi in Poolrooms, Mall & White Corridor!
  if (biome === 'poolrooms' || biome === 'mall' || biome === 'corridor') {
    const oculusCount = randInt(2, 3);
    for (let i = 0; i < oculusCount; i++) {
      const ox = (i - (oculusCount - 1) / 2) * 9.6 + (rng() - 0.5) * 2.0;
      const oz = (rng() - 0.5) * 8.0;
      ceilingOculi.push({
        x: ox,
        z: oz,
        radius: 2.0 + rng() * 1.1,
      });
    }
  }

  if (biome === 'dreamcore') {
    const doorCount = randInt(2, 4);
    for (let i = 0; i < doorCount * 3 && freestandingDoors.length < doorCount; i++) {
      const a = rng() * Math.PI * 2;
      const dist = 14 + rng() * 9;
      const dx = Math.cos(a) * dist;
      const dz = Math.sin(a) * dist;
      if (!isOutsideSafeZone(dx, dz)) continue;
      freestandingDoors.push({ x: dx, z: dz, ry: rng() * Math.PI * 2 });
    }
  }

  if (biome === 'poolrooms') {
    for (const r of rooms.slice(1, 6)) {
      if (r.rect.w >= 4 && r.rect.h >= 4) {
        poolBasins.push({
          x: cellToWorld(r.rect.x) + (r.rect.w * CELL_SIZE) * 0.5,
          z: cellToWorld(r.rect.z) + (r.rect.h * CELL_SIZE) * 0.5,
          w: (r.rect.w - 1.2) * CELL_SIZE,
          d: (r.rect.h - 1.2) * CELL_SIZE,
        });
      }
    }
  }

  const mainLampColor =
    biome === 'level0'
      ? '#fff2be'
      : biome === 'parking'
        ? '#e5f0c8'
        : biome === 'poolrooms'
          ? '#f5ffff'
          : '#ffffff';

  for (const lx of [-8.0, 0, 8.0]) {
    for (const lz of [-6.4, 6.4]) {
      lights.push({
        x: lx + (rng() - 0.5) * 1.0,
        y: wallHeight - 0.15,
        z: lz + (rng() - 0.5) * 1.0,
        color: mainLampColor,
        intensity: 0,
        distance: 0,
        ceilingFixture: hasCeiling && ceilingOculi.length === 0,
        flicker: (biome === 'level0' || biome === 'parking') && lx > 4 && lz < 0,
      });
    }
  }

  const adjCandidates = rooms.slice(1).sort(() => rng() - 0.5);
  const secondaryColors =
    biome === 'poolrooms'
      ? ['#67e4ec', '#fff6d9', '#6fd5e8']
      : biome === 'level0'
        ? ['#ffe89e', '#ffd97d', '#98e0ad']
        : biome === 'mall'
          ? ['#f0acc2', '#9be3d6', '#ffe4b5']
          : biome === 'parking'
            ? ['#ffd269', '#e3645b', '#d9ebba']
            : ['#dcebf7', '#fff5e4', '#d4e8e6'];

  for (let i = 0; i < Math.min(3, adjCandidates.length); i++) {
    const r = adjCandidates[i];
    const wx = cellToWorld(r.cx) + CELL_SIZE * 0.5;
    const wz = cellToWorld(r.cz) + CELL_SIZE * 0.5;
    lights.push({
      x: wx,
      y: Math.min(wallHeight - 0.8, 5.2),
      z: wz,
      color: secondaryColors[i % secondaryColors.length],
      intensity: biome === 'parking' || biome === 'mall' ? 20 : 15,
      distance: 28,
      ceilingFixture: hasCeiling,
    });
  }

  return {
    seed,
    seedCode: formatSeedCode(seed),
    wallHeight,
    hasCeiling,
    walls,
    portals,
    pillars,
    stairs,
    lights,
    poolBasins,
    freestandingDoors,
    ceilingOculi,
  };
}
