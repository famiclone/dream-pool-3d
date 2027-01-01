import type { Vec2 } from '../types';
import type { EffectDescriptor, LifecycleEffect } from './types';
import type { VhsVideoSamplerEffect } from './vhs-video-sampler';

export interface CueTapeFrame {
  x: number;
  y: number;
  z: number;
}

export interface RewindBallTrack {
  ballId: number;
  frames: CueTapeFrame[];
  safeLandingSpot: Vec2;
}

export interface BallRewindPose {
  ballId: number;
  x: number;
  y: number;
  z: number;
  spinX: number;
  spinZ: number;
}

export type VhsRewindStage = 'idle' | 'pausing' | 'rewinding';

export interface VhsRewindStepResult {
  stage: VhsRewindStage;
  justStartedRewind: boolean;
  finished: boolean;
  ballPoses: BallRewindPose[];
  tapeTimeDelta: number;
}

interface InternalTrack {
  ballId: number;
  frames: CueTapeFrame[];
  safeStart: Vec2;
  prevPose: CueTapeFrame;
}

/**
 * Effect: VHS Freeze-Pause (0.5s) + Multi-Ball Tape Rewind Trajectory Playback
 *
 * Coordinates with `VhsVideoSamplerEffect` to play real analog pause-bar samples
 * during the 0.50s freeze and fast-rewind storm samples while scrubbing both the
 * white cue ball AND any object balls pocketed during that fouled shot back out of
 * their drains along their exact recorded 3D trajectories to their pre-shot positions.
 */
export class VhsPauseRewindEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-pause-rewind',
    name: 'VHS 0.5s Freeze-Pause & Multi-Ball Tape Rewind',
    category: 'hybrid',
    description:
      'Freezes the frame for 0.5s, then rewinds the cue ball and any balls pocketed on that shot along their recorded paths back to their pre-shot positions.',
  };

  private enabled = true;
  private sampler: VhsVideoSamplerEffect;

  private stage: VhsRewindStage = 'idle';
  private timer = 0;
  private pauseDuration = 0.5;
  private rewindDuration = 0.92;
  private tracks: InternalTrack[] = [];

  constructor(sampler: VhsVideoSamplerEffect) {
    this.sampler = sampler;
  }

  public isActive(): boolean {
    return this.stage !== 'idle';
  }

  public getStage(): VhsRewindStage {
    return this.stage;
  }

  public setActive(active: boolean): void {
    this.enabled = active;
    if (!active) {
      this.cancel();
    }
  }

  public startSequence(
    inputTracks: RewindBallTrack[],
    pauseSec = 0.5,
    rewindSec = 0.92
  ): void {
    const valid = inputTracks.filter((t) => t.frames.length > 0);
    if (!this.enabled || valid.length === 0) {
      this.stage = 'idle';
      this.tracks = [];
      return;
    }

    this.tracks = valid.map((t) => {
      const copied = t.frames.map((f) => ({ ...f }));
      return {
        ballId: t.ballId,
        frames: copied,
        safeStart: { ...t.safeLandingSpot },
        prevPose: { ...copied[copied.length - 1] },
      };
    });

    this.pauseDuration = pauseSec;
    this.rewindDuration = rewindSec;
    this.timer = 0;
    this.stage = 'pausing';
    this.sampler.setTransportMode('vhs_pause');
  }

  public step(dt: number): VhsRewindStepResult {
    if (this.stage === 'idle' || this.tracks.length === 0) {
      return {
        stage: 'idle',
        justStartedRewind: false,
        finished: false,
        ballPoses: [],
        tapeTimeDelta: 0,
      };
    }

    this.timer += dt;

    if (this.stage === 'pausing') {
      const pausedPoses: BallRewindPose[] = this.tracks.map((tr) => {
        const last = tr.frames[tr.frames.length - 1];
        return {
          ballId: tr.ballId,
          x: last.x,
          y: last.y,
          z: last.z,
          spinX: 0,
          spinZ: 0,
        };
      });

      if (this.timer >= this.pauseDuration) {
        this.stage = 'rewinding';
        this.timer = 0;
        for (const tr of this.tracks) {
          tr.prevPose = { ...tr.frames[tr.frames.length - 1] };
        }
        this.sampler.setTransportMode('vhs_rewind');
        return {
          stage: 'rewinding',
          justStartedRewind: true,
          finished: false,
          ballPoses: pausedPoses,
          tapeTimeDelta: 0,
        };
      }

      return {
        stage: 'pausing',
        justStartedRewind: false,
        finished: false,
        ballPoses: pausedPoses,
        tapeTimeDelta: 0,
      };
    }

    const rawT = Math.min(1, this.timer / Math.max(0.1, this.rewindDuration));
    const eased = rawT < 0.5 ? 2 * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 2) / 2;
    const safeDt = Math.max(0.004, dt);
    const landBlend = Math.pow(eased, 2.2);

    const poses: BallRewindPose[] = this.tracks.map((tr) => {
      const maxIdx = tr.frames.length - 1;
      const fPos = (1 - eased) * maxIdx;
      const i0 = Math.max(0, Math.floor(fPos));
      const i1 = Math.min(maxIdx, i0 + 1);
      const frac = fPos - i0;

      const a = tr.frames[i0];
      const b = tr.frames[i1];
      let x = a.x + (b.x - a.x) * frac;
      const y = a.y + (b.y - a.y) * frac;
      let z = a.z + (b.z - a.z) * frac;

      const orig0 = tr.frames[0];
      x += (tr.safeStart.x - orig0.x) * landBlend;
      z += (tr.safeStart.z - orig0.z) * landBlend;

      if (rawT >= 1) {
        return {
          ballId: tr.ballId,
          x: tr.safeStart.x,
          y: orig0.y,
          z: tr.safeStart.z,
          spinX: 0,
          spinZ: 0,
        };
      }

      const prev = tr.prevPose;
      const spinX = (x - prev.x) / safeDt;
      const spinZ = (z - prev.z) / safeDt;
      tr.prevPose = { x, y, z };

      return { ballId: tr.ballId, x, y, z, spinX, spinZ };
    });

    if (rawT >= 1) {
      this.stage = 'idle';
      this.tracks = [];
      this.sampler.setTransportMode('normal');
      return {
        stage: 'idle',
        justStartedRewind: false,
        finished: true,
        ballPoses: poses,
        tapeTimeDelta: -dt * 3.5,
      };
    }

    return {
      stage: 'rewinding',
      justStartedRewind: false,
      finished: false,
      ballPoses: poses,
      tapeTimeDelta: -dt * 3.5,
    };
  }

  public cancel(): void {
    if (this.stage !== 'idle') {
      this.stage = 'idle';
      this.sampler.setTransportMode('normal');
    }
    this.tracks = [];
    this.timer = 0;
  }

  public dispose(): void {
    this.cancel();
    this.enabled = false;
  }
}
