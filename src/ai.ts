import { BALL_RADIUS } from './levels';
import { MAX_SHOT_SPEED, stepPhysics } from './physics';
import type { BallState, PhysicsEvent, TableDef, Vec2 } from './types';

export interface AiShotPlan {
  aimDir: Vec2;
  power: number;
}

interface CandidateShot {
  angle: number;
  power: number;
  priority: number;
}

function normalizeAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r <= -Math.PI) r += Math.PI * 2;
  if (r > Math.PI) r -= Math.PI * 2;
  return r;
}

/**
 * Evaluates candidate direct cuts, micro-adjusted angles, and 1-rail bank/kick shots
 * through fast `stepPhysics` rollouts to choose a smart, scratch-safe shot for P2 AI.
 */
export function chooseAiShot(
  balls: BallState[],
  table: TableDef,
  friction: number,
  stageIndex: number
): AiShotPlan {
  const cue = balls.find((b) => b.isCue && b.active);
  const objects = balls.filter((b) => !b.isCue && b.active);
  if (!cue || objects.length === 0) {
    return { aimDir: { x: 1, z: 0 }, power: 0.5 };
  }

  const candidates: CandidateShot[] = [];
  const touchDist = BALL_RADIUS * 2.004;
  const fScale = Math.sqrt(Math.max(0.5, friction));

  // 1. Direct ghost-ball pocket cut candidates for every (object ball, drain pocket) pair
  for (const obj of objects) {
    for (const p of table.pockets) {
      const bpx = p.x - obj.x;
      const bpz = p.z - obj.z;
      const distBP = Math.hypot(bpx, bpz);
      if (distBP < 1e-4) continue;
      const dirBPx = bpx / distBP;
      const dirBPz = bpz / distBP;

      const gx = obj.x - dirBPx * touchDist;
      const gz = obj.z - dirBPz * touchDist;
      const cgx = gx - cue.x;
      const cgz = gz - cue.z;
      const distCG = Math.hypot(cgx, cgz);
      if (distCG < 1e-4) continue;

      const dirCGx = cgx / distCG;
      const dirCGz = cgz / distCG;
      const cosCut = dirCGx * dirBPx + dirCGz * dirBPz;
      if (cosCut < 0.14) continue;

      const baseAngle = Math.atan2(dirCGz, dirCGx);
      const estPow = Math.max(
        0.24,
        Math.min(
          0.92,
          (0.24 + distCG * 0.042 + (distBP / Math.max(0.3, cosCut)) * 0.058) * fScale
        )
      );
      const prio = cosCut * 10 - (distCG + distBP) * 0.35;

      candidates.push({ angle: baseAngle, power: estPow, priority: prio + 3 });
      candidates.push({
        angle: baseAngle,
        power: Math.min(0.94, estPow + 0.16),
        priority: prio + 1.5,
      });
      // Slight thicker/thinner micro-cuts to handle rail/lip geometry & combos
      candidates.push({ angle: baseAngle + 0.0085, power: estPow, priority: prio });
      candidates.push({ angle: baseAngle - 0.0085, power: estPow, priority: prio });
    }

    // Center & half-ball contact candidates for cluster breaks / safeties
    const dx = obj.x - cue.x;
    const dz = obj.z - cue.z;
    const dist = Math.hypot(dx, dz);
    if (dist > touchDist) {
      const centerAng = Math.atan2(dz, dx);
      const halfCut = Math.asin(Math.min(0.95, BALL_RADIUS / dist));
      candidates.push({ angle: centerAng, power: 0.56, priority: 0 });
      candidates.push({ angle: centerAng + halfCut, power: 0.62, priority: 0 });
      candidates.push({ angle: centerAng - halfCut, power: 0.62, priority: 0 });
    }
  }

  // Sort geometric candidates by priority and keep top 36, then add 24 full-compass bank/kick probes
  candidates.sort((a, b) => b.priority - a.priority);
  const tested = candidates.slice(0, 36);
  const bankProbes = 24;
  for (let i = 0; i < bankProbes; i++) {
    const angle = -Math.PI + (i / bankProbes) * Math.PI * 2;
    tested.push({ angle, power: 0.68, priority: -5 });
  }

  // Pre-allocate reusable simulation buffer for zero-GC rollouts
  const simBalls: BallState[] = balls.map((b) => ({
    ...b,
    pocketCenter: b.pocketCenter ? { ...b.pocketCenter } : null,
  }));
  const dummyEvents: PhysicsEvent[] = [];

  let bestScore = -Infinity;
  let bestAngle = tested[0]?.angle ?? 0;
  let bestPower = tested[0]?.power ?? 0.5;

  for (const cand of tested) {
    const score = simulateCandidate(
      balls,
      simBalls,
      dummyEvents,
      table,
      friction,
      cand.angle,
      cand.power
    );
    if (score > bestScore) {
      bestScore = score;
      bestAngle = cand.angle;
      bestPower = cand.power;
    }
  }

  // Subtle human aim & power imperfection (tightens progressively across CH01 -> CH10)
  const skill = Math.max(0, Math.min(1, stageIndex / 9));
  const maxAngErr = 0.0115 * (1 - skill * 0.55); // ~0.66 deg on CH01 -> ~0.30 deg on CH10
  const jitterAng = ((Math.random() + Math.random()) * 0.5 - 0.5) * 2 * maxAngErr;
  const jitterPow = ((Math.random() + Math.random()) * 0.5 - 0.5) * 0.04;

  const finalAngle = bestAngle + jitterAng;
  const finalPower = Math.max(0.16, Math.min(0.96, bestPower + jitterPow));

  return {
    aimDir: { x: Math.cos(finalAngle), z: Math.sin(finalAngle) },
    power: finalPower,
  };
}

function simulateCandidate(
  srcBalls: BallState[],
  simBalls: BallState[],
  events: PhysicsEvent[],
  table: TableDef,
  friction: number,
  angle: number,
  power: number
): number {
  let simCue: BallState | null = null;
  for (let i = 0; i < srcBalls.length; i++) {
    const s = srcBalls[i];
    const d = simBalls[i];
    d.id = s.id;
    d.num = s.num;
    d.isCue = s.isCue;
    d.x = s.x;
    d.y = s.y;
    d.z = s.z;
    d.vx = 0;
    d.vy = 0;
    d.vz = 0;
    d.active = s.active;
    d.pocketing = false;
    d.pocketId = null;
    d.pocketTimer = 0;
    d.pocketCenter = null;
    d.spinX = 0;
    d.spinY = 0;
    d.spinZ = 0;
    if (d.isCue && d.active) simCue = d;
  }
  if (!simCue) return -20000;

  const speed = (0.14 + Math.pow(power, 1.15) * 0.86) * MAX_SHOT_SPEED;
  simCue.vx = Math.cos(angle) * speed;
  simCue.vz = Math.sin(angle) * speed;

  let hitAny = false;
  let scratched = false;
  let pocketedCount = 0;

  const simDt = 1 / 60;
  for (let step = 0; step < 140; step++) {
    events.length = 0;
    const moving = stepPhysics(
      simBalls,
      table,
      friction,
      simDt,
      events,
      () => {
        hitAny = true;
      },
      (b) => {
        if (b.isCue) scratched = true;
        else pocketedCount += 1;
      }
    );
    if (scratched) return -12000;
    if (!moving) break;
  }

  if (!simCue.active || simCue.pocketing) return -12000;

  let score = pocketedCount * 2500 + (hitAny ? 140 : -500) - power * 38;

  // Reward leaving object balls closer to drain openings
  for (const b of simBalls) {
    if (b.isCue || !b.active || b.pocketing) continue;
    let bestDist = Infinity;
    for (const p of table.pockets) {
      const d = Math.hypot(p.x - b.x, p.z - b.z);
      if (d < bestDist) bestDist = d;
    }
    score += 65 / (0.75 + bestDist);
  }

  // Penalize parking the white cue ball perilously close to a drain lip
  for (const p of table.pockets) {
    const cuePocketDist = Math.hypot(p.x - simCue.x, p.z - simCue.z);
    if (cuePocketDist < p.radius * 1.55) {
      score -= 340;
    }
  }

  return score;
}

/**
 * Drives natural human-like 3D cue stick aiming sweep, micro-settle, pullback charge,
 * and release pause for Player 2 AI during singleplayer 1v1 matches.
 */
export class AiTurnController {
  private active = false;
  private stage: 'pause' | 'sweeping' | 'charging' | 'hold' = 'pause';
  private timer = 0;
  private duration = 0.4;
  private startAngle = 0;
  private targetAngle = 0;
  private overshootSign = 1;
  private targetPower = 0.5;

  public isActive(): boolean {
    return this.active;
  }

  public cancel(): void {
    this.active = false;
  }

  public beginTurn(
    balls: BallState[],
    table: TableDef,
    friction: number,
    stageIndex: number,
    currentAim: Vec2
  ): void {
    const plan = chooseAiShot(balls, table, friction, stageIndex);
    this.startAngle = Math.atan2(currentAim.z, currentAim.x);
    const rawTarget = Math.atan2(plan.aimDir.z, plan.aimDir.x);
    const delta = normalizeAngle(rawTarget - this.startAngle);
    this.targetAngle = this.startAngle + delta;
    this.overshootSign = delta >= 0 ? 1 : -1;
    this.targetPower = plan.power;

    this.active = true;
    this.stage = 'pause';
    this.timer = 0;
    this.duration = 0.38 + Math.random() * 0.18;
  }

  public step(dt: number): {
    aimDir: Vec2;
    power: number;
    charging: boolean;
    fire: boolean;
  } {
    this.timer += dt;

    if (this.stage === 'pause') {
      if (this.timer >= this.duration) {
        this.stage = 'sweeping';
        this.timer = 0;
        const sweepArc = Math.abs(this.targetAngle - this.startAngle);
        this.duration = 0.68 + (sweepArc / Math.PI) * 0.58;
      }
      return {
        aimDir: { x: Math.cos(this.startAngle), z: Math.sin(this.startAngle) },
        power: 0,
        charging: false,
        fire: false,
      };
    }

    if (this.stage === 'sweeping') {
      const t = Math.min(1, this.timer / Math.max(0.2, this.duration));
      // Smooth cubic ease-in-out + subtle human micro-overshoot settling onto target line
      const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const microSettle = Math.sin(t * Math.PI) * (1 - t) * 0.032 * this.overshootSign;
      const ang = this.startAngle + (this.targetAngle - this.startAngle) * ease + microSettle;

      if (t >= 1) {
        this.stage = 'charging';
        this.timer = 0;
        this.duration = 0.42 + this.targetPower * 0.32;
      }
      return {
        aimDir: { x: Math.cos(ang), z: Math.sin(ang) },
        power: 0,
        charging: false,
        fire: false,
      };
    }

    if (this.stage === 'charging') {
      const t = Math.min(1, this.timer / Math.max(0.2, this.duration));
      const ease = 1 - Math.pow(1 - t, 2.2);
      const pow = this.targetPower * ease;
      if (t >= 1) {
        this.stage = 'hold';
        this.timer = 0;
        this.duration = 0.11;
      }
      return {
        aimDir: { x: Math.cos(this.targetAngle), z: Math.sin(this.targetAngle) },
        power: pow,
        charging: true,
        fire: false,
      };
    }

    // Brief 110ms pause at peak backswing before striking
    if (this.timer >= this.duration) {
      this.active = false;
      return {
        aimDir: { x: Math.cos(this.targetAngle), z: Math.sin(this.targetAngle) },
        power: this.targetPower,
        charging: true,
        fire: true,
      };
    }

    return {
      aimDir: { x: Math.cos(this.targetAngle), z: Math.sin(this.targetAngle) },
      power: this.targetPower,
      charging: true,
      fire: false,
    };
  }
}
