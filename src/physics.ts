import { BALL_RADIUS, pointInPolygon, RAIL_RADIUS } from './levels';
import type { BallState, PhysicsEvent, ShotPreview, TableDef, Vec2 } from './types';

export const MAX_SHOT_SPEED = 21.5;
const SUBSTEPS = 14;
const WALL_RESTITUTION = 0.86;
const BALL_RESTITUTION = 0.96;
const STOP_SPEED = 0.085;
const GRAVITY = 28;

export function createBallsForTable(table: TableDef): BallState[] {
  const balls: BallState[] = [
    {
      id: 0,
      num: 0,
      isCue: true,
      x: table.cueStart.x,
      y: BALL_RADIUS,
      z: table.cueStart.z,
      vx: 0,
      vy: 0,
      vz: 0,
      active: true,
      pocketing: false,
      pocketId: null,
      pocketTimer: 0,
      pocketCenter: null,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
    },
  ];

  table.balls.forEach((b, idx) => {
    balls.push({
      id: idx + 1,
      num: b.num,
      isCue: false,
      x: b.x,
      y: BALL_RADIUS,
      z: b.z,
      vx: 0,
      vy: 0,
      vz: 0,
      active: true,
      pocketing: false,
      pocketId: null,
      pocketTimer: 0,
      pocketCenter: null,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
    });
  });

  return balls;
}

export function stepPhysics(
  balls: BallState[],
  table: TableDef,
  friction: number,
  dt: number,
  events: PhysicsEvent[],
  onHitBall?: (ballNum: number) => void,
  onPocketed?: (ball: BallState) => void
): boolean {
  const clampedDt = Math.min(dt, 0.05);
  const subDt = clampedDt / SUBSTEPS;

  // Exponential-ish rolling drag tuned so classic friction (~1.05) feels crisp and authentic
  const dragPerSub = Math.exp(-friction * 1.18 * subDt);
  const linearDecel = friction * 0.42 * subDt;

  let anyMoving = false;

  for (let s = 0; s < SUBSTEPS; s++) {
    // 1. Integrate positions & friction
    for (const b of balls) {
      if (!b.active) continue;

      if (b.pocketing && b.pocketCenter) {
        b.pocketTimer += subDt;
        const dx = b.pocketCenter.x - b.x;
        const dz = b.pocketCenter.z - b.z;
        const dist = Math.hypot(dx, dz);

        // Funnel pull into pocket center
        const pull = Math.min(1, subDt * 11);
        b.x += dx * pull + b.vx * subDt * 0.25;
        b.z += dz * pull + b.vz * subDt * 0.25;
        b.vx *= Math.exp(-6 * subDt);
        b.vz *= Math.exp(-6 * subDt);

        // Gravity drop through the table hole
        b.vy -= GRAVITY * subDt;
        b.y += b.vy * subDt;

        // Keep slight swirl inside pocket cylinder
        if (dist < 0.05) {
          b.vx *= 0.85;
          b.vz *= 0.85;
        }

        if (b.pocketTimer > 0.36 || b.y < -0.52) {
          b.active = false;
          b.pocketing = false;
          b.vx = 0;
          b.vy = 0;
          b.vz = 0;
        } else {
          anyMoving = true;
        }
        continue;
      }

      b.x += b.vx * subDt;
      b.z += b.vz * subDt;

      // Apply rolling drag + small constant rolling resistance so balls settle smoothly
      b.vx *= dragPerSub;
      b.vz *= dragPerSub;
      const spd = Math.hypot(b.vx, b.vz);
      if (spd > 0) {
        const nextSpd = Math.max(0, spd - linearDecel);
        if (nextSpd < STOP_SPEED && spd < STOP_SPEED * 1.4) {
          b.vx = 0;
          b.vz = 0;
        } else {
          const k = nextSpd / spd;
          b.vx *= k;
          b.vz *= k;
        }
      }

      b.spinX = b.vx;
      b.spinZ = b.vz;
    }

    // 2. Check pocket capture (before walls so pocket lips never push out captured balls)
    for (const b of balls) {
      if (!b.active || b.pocketing) continue;
      for (const p of table.pockets) {
        const dx = p.x - b.x;
        const dz = p.z - b.z;
        const dist = Math.hypot(dx, dz);
        const captureR = p.radius * 0.9;
        if (dist < captureR) {
          b.pocketing = true;
          b.pocketId = p.id;
          b.pocketCenter = { x: p.x, z: p.z };
          b.pocketTimer = 0;
          b.vy = -1.2;
          events.push({
            type: 'pocket_drop',
            intensity: Math.min(1, Math.hypot(b.vx, b.vz) / 10 + 0.35),
            x: p.x,
            z: p.z,
            ballNum: b.num,
            isCue: b.isCue,
          });
          onPocketed?.(b);
          anyMoving = true;
          break;
        } else if (dist < p.radius * 1.18) {
          // Subtle gravity lip pull near the rim of the pocket
          const edgeFactor = 1 - (dist - captureR) / (p.radius * 1.18 - captureR);
          const nx = dx / (dist || 1);
          const nz = dz / (dist || 1);
          b.vx += nx * edgeFactor * 14 * subDt;
          b.vz += nz * edgeFactor * 14 * subDt;
        }
      }
    }

    // 3. Ball-to-ball elastic collisions
    const minDist = BALL_RADIUS * 2;
    const minDistSq = minDist * minDist;
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (!a.active || a.pocketing) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (!b.active || b.pocketing) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDistSq || distSq < 1e-9) continue;

        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;

        // Positional separation
        const overlap = (minDist - dist) * 0.501;
        a.x -= nx * overlap;
        a.z -= nz * overlap;
        b.x += nx * overlap;
        b.z += nz * overlap;

        // Relative velocity along normal
        const rvx = b.vx - a.vx;
        const rvz = b.vz - a.vz;
        const relVel = rvx * nx + rvz * nz;

        if (relVel < 0) {
          const jImp = (-(1 + BALL_RESTITUTION) * relVel) / 2;
          a.vx -= jImp * nx;
          a.vz -= jImp * nz;
          b.vx += jImp * nx;
          b.vz += jImp * nz;

          const intensity = Math.min(1, Math.abs(relVel) / 16);
          if (intensity > 0.04) {
            events.push({
              type: 'ball_hit',
              intensity,
              x: (a.x + b.x) * 0.5,
              z: (a.z + b.z) * 0.5,
            });
          }

          if (a.isCue && !b.isCue) onHitBall?.(b.num);
          else if (b.isCue && !a.isCue) onHitBall?.(a.num);
        }
      }
    }

    // 4. Ball-to-wall collisions (closest point on segment handles rounded corners automatically!)
    const wallHitR = BALL_RADIUS + RAIL_RADIUS;
    const wallHitRSq = wallHitR * wallHitR;
    for (const b of balls) {
      if (!b.active || b.pocketing) continue;

      for (const w of table.walls) {
        const abx = w.b.x - w.a.x;
        const abz = w.b.z - w.a.z;
        const lenSq = abx * abx + abz * abz;
        if (lenSq < 1e-8) continue;

        const t = Math.max(0, Math.min(1, ((b.x - w.a.x) * abx + (b.z - w.a.z) * abz) / lenSq));
        const cx = w.a.x + abx * t;
        const cz = w.a.z + abz * t;

        const dx = b.x - cx;
        const dz = b.z - cz;
        const distSq = dx * dx + dz * dz;
        if (distSq >= wallHitRSq) continue;

        const dist = Math.sqrt(distSq);
        let nx = 0;
        let nz = 0;
        if (dist > 1e-6) {
          nx = dx / dist;
          nz = dz / dist;
        } else {
          // Rare exact overlap fallback
          const len = Math.sqrt(lenSq);
          nx = -abz / len;
          nz = abx / len;
        }

        // Push ball out of wall
        const pen = wallHitR - dist;
        b.x += nx * (pen + 0.0005);
        b.z += nz * (pen + 0.0005);

        const vn = b.vx * nx + b.vz * nz;
        if (vn < 0) {
          b.vx -= (1 + WALL_RESTITUTION) * vn * nx;
          b.vz -= (1 + WALL_RESTITUTION) * vn * nz;

          // Subtle rail friction on tangential component
          const tx = -nz;
          const tz = nx;
          const vt = b.vx * tx + b.vz * tz;
          b.vx -= vt * 0.025 * tx;
          b.vz -= vt * 0.025 * tz;

          const intensity = Math.min(1, Math.abs(vn) / 14);
          if (intensity > 0.05) {
            events.push({
              type: 'wall_hit',
              intensity,
              x: cx + nx * RAIL_RADIUS,
              z: cz + nz * RAIL_RADIUS,
            });
          }
        }
      }

      // Safety clamp: keep fast balls inside outer polygon if they somehow squeezed past a corner
      if (!pointInPolygon(b.x, b.z, table.outer)) {
        const nearPocket = table.pockets.some(
          (p) => Math.hypot(b.x - p.x, b.z - p.z) < p.radius * 1.15
        );
        if (!nearPocket) {
          // Pull gently toward nearest valid edge point
          let bestDist = Infinity;
          let bestX = table.cueStart.x;
          let bestZ = table.cueStart.z;
          for (const w of table.walls) {
            const mx = (w.a.x + w.b.x) * 0.5;
            const mz = (w.a.z + w.b.z) * 0.5;
            const d = Math.hypot(b.x - mx, b.z - mz);
            if (d < bestDist) {
              bestDist = d;
              bestX = mx;
              bestZ = mz;
            }
          }
          const dx = bestX - b.x;
          const dz = bestZ - b.z;
          const dl = Math.hypot(dx, dz) || 1;
          b.x = bestX + (dx / dl) * (BALL_RADIUS + 0.05);
          b.z = bestZ + (dz / dl) * (BALL_RADIUS + 0.05);
          b.vx *= -0.5;
          b.vz *= -0.5;
        }
      }
    }
  }

  for (const b of balls) {
    if (!b.active) continue;
    if (b.pocketing || Math.hypot(b.vx, b.vz) >= STOP_SPEED) {
      anyMoving = true;
      break;
    }
  }

  return anyMoving;
}

/**
 * Predicts the first ball, cushion, or pocket hit by sweeping the cue ball
 * along `dir` (normalized Vec2). Used for the 3D aiming guide and ghost ball.
 */
export function computeShotPreview(
  cueBall: BallState,
  dir: Vec2,
  balls: BallState[],
  table: TableDef
): ShotPreview {
  const maxDist = 20;
  let bestT = maxDist;
  let hitType: ShotPreview['hitType'] = 'none';
  let targetBallId: number | null = null;
  let normalX = 0;
  let normalZ = 0;

  const ox = cueBall.x;
  const oz = cueBall.z;
  const dx = dir.x;
  const dz = dir.z;

  // 1. Ray-circle against every active object ball (swept radius = 2 * BALL_RADIUS)
  const hitR = BALL_RADIUS * 2;
  const hitRSq = hitR * hitR;

  for (const b of balls) {
    if (!b.active || b.pocketing || b.isCue) continue;
    const fx = b.x - ox;
    const fz = b.z - oz;
    const proj = fx * dx + fz * dz;
    if (proj <= 0) continue;
    const perpSq = fx * fx + fz * fz - proj * proj;
    if (perpSq >= hitRSq) continue;
    const t = proj - Math.sqrt(hitRSq - perpSq);
    if (t >= 0 && t < bestT) {
      bestT = t;
      hitType = 'ball';
      targetBallId = b.id;
      const hx = ox + dx * t;
      const hz = oz + dz * t;
      const nx = b.x - hx;
      const nz = b.z - hz;
      const nl = Math.hypot(nx, nz) || 1;
      normalX = nx / nl;
      normalZ = nz / nl;
    }
  }

  // 2. Ray-capsule against wall segments (swept radius = BALL_RADIUS + RAIL_RADIUS)
  const wallSweepR = BALL_RADIUS + RAIL_RADIUS;
  for (const w of table.walls) {
    const tHit = sweepCircleSegment(ox, oz, dx, dz, w.a.x, w.a.z, w.b.x, w.b.z, wallSweepR, bestT);
    if (tHit && tHit.t < bestT) {
      bestT = tHit.t;
      hitType = 'wall';
      targetBallId = null;
      normalX = tHit.nx;
      normalZ = tHit.nz;
    }
  }

  // 3. Check if aim line enters a floor drain capture zone before hitting a wall/ball
  for (const p of table.pockets) {
    const fx = p.x - ox;
    const fz = p.z - oz;
    const proj = fx * dx + fz * dz;
    if (proj <= 0) continue;
    const perpSq = fx * fx + fz * fz - proj * proj;
    const pr = p.radius * 0.9;
    if (perpSq < pr * pr) {
      const t = Math.max(0, proj - Math.sqrt(pr * pr - perpSq));
      if (t < bestT) {
        bestT = t;
        hitType = 'pocket';
        targetBallId = null;
      }
    }
  }

  const hitPoint = { x: ox + dx * bestT, z: oz + dz * bestT };
  let cueBounceDir: Vec2 | null = null;
  let targetDir: Vec2 | null = null;

  if (hitType === 'ball') {
    targetDir = { x: normalX, z: normalZ };
    // Cue ball deflects along tangent perpendicular to impact normal
    const dot = dx * normalX + dz * normalZ;
    const bx = dx - normalX * dot;
    const bz = dz - normalZ * dot;
    const bl = Math.hypot(bx, bz);
    if (bl > 0.08) {
      cueBounceDir = { x: bx / bl, z: bz / bl };
    }
  } else if (hitType === 'wall') {
    const dot = dx * normalX + dz * normalZ;
    const rx = dx - 2 * dot * normalX;
    const rz = dz - 2 * dot * normalZ;
    const rl = Math.hypot(rx, rz) || 1;
    cueBounceDir = { x: rx / rl, z: rz / rl };
  }

  return {
    hitType,
    hitPoint,
    cueBounceDir,
    targetBallId,
    targetDir,
    distance: bestT,
  };
}

function sweepCircleSegment(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  radius: number,
  maxT: number
): { t: number; nx: number; nz: number } | null {
  const abx = bx - ax;
  const abz = bz - az;
  const len = Math.hypot(abx, abz);
  if (len < 1e-6) return null;

  let best: { t: number; nx: number; nz: number } | null = null;
  const ux = abx / len;
  const uz = abz / len;
  const pnx = -uz;
  const pnz = ux;

  // Offset line both sides
  for (const sign of [-1, 1]) {
    const nx = pnx * sign;
    const nz = pnz * sign;
    const denom = dx * nx + dz * nz;
    if (denom >= -1e-6) continue;
    const sx = ax + nx * radius;
    const sz = az + nz * radius;
    const t = ((sx - ox) * nx + (sz - oz) * nz) / denom;
    if (t < 0 || t >= maxT || (best && t >= best.t)) continue;
    const hx = ox + dx * t;
    const hz = oz + dz * t;
    const proj = (hx - ax) * ux + (hz - az) * uz;
    if (proj >= 0 && proj <= len) {
      best = { t, nx, nz };
    }
  }

  // Endpoint circles for rounded rail tips
  const rSq = radius * radius;
  const endpoints = [
    [ax, az],
    [bx, bz],
  ];
  for (const [ex, ez] of endpoints) {
    const fx = ex - ox;
    const fz = ez - oz;
    const proj = fx * dx + fz * dz;
    if (proj <= 0) continue;
    const perpSq = fx * fx + fz * fz - proj * proj;
    if (perpSq >= rSq) continue;
    const t = proj - Math.sqrt(rSq - perpSq);
    if (t >= 0 && t < maxT && (!best || t < best.t)) {
      const hx = ox + dx * t;
      const hz = oz + dz * t;
      const nx = hx - ex;
      const nz = hz - ez;
      const nl = Math.hypot(nx, nz) || 1;
      best = { t, nx: nx / nl, nz: nz / nl };
    }
  }

  return best;
}

export function findSafeBallSpot(
  table: TableDef,
  occupiedSpots: Vec2[],
  preferred: Vec2
): Vec2 {
  const isClear = (x: number, z: number) => {
    for (const spot of occupiedSpots) {
      if (Math.hypot(spot.x - x, spot.z - z) < BALL_RADIUS * 2.2) return false;
    }
    return true;
  };

  if (isClear(preferred.x, preferred.z)) return { ...preferred };

  // Spiral search near preferred spot
  for (let r = 0.35; r <= 3.8; r += 0.35) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const cx = preferred.x + Math.cos(a) * r;
      const cz = preferred.z + Math.sin(a) * r;
      if (pointInPolygon(cx, cz, table.outer) && isClear(cx, cz)) {
        const inHole = table.holes.some((h) => pointInPolygon(cx, cz, h));
        const inPocket = table.pockets.some(
          (p) => Math.hypot(cx - p.x, cz - p.z) < p.radius + BALL_RADIUS
        );
        if (!inHole && !inPocket) return { x: cx, z: cz };
      }
    }
  }
  return { ...preferred };
}

export function findSafeCueSpot(table: TableDef, balls: BallState[], preferred: Vec2): Vec2 {
  const occupied = balls
    .filter((b) => b.active && !b.isCue)
    .map((b) => ({ x: b.x, z: b.z }));
  return findSafeBallSpot(table, occupied, preferred);
}
