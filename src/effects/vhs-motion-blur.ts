import * as THREE from 'three';
import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: VHS Camcorder Whip-Pan Shutter Blur & 60i Interlaced Combing
 *
 * Emulates 1990s Hi-8 / VHS camcorder behavior during sharp camera turns & fast zooms:
 * - 1/60s field-exposure directional shutter smear along screen-space pan, zoom & roll velocity
 * - Subtle 60i odd/even scanline horizontal combing shear during rapid horizontal pans
 * - Asymmetric Vidicon/CCD highlight persistence & low-bandwidth color-under chroma lag
 *
 * Costs 0 extra shader taps when the camera is stationary or gently handheld-breathing.
 */
export class VhsMotionBlurEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-motion-blur',
    name: 'VHS Whip-Pan 1/60s Shutter Blur & 60i Combing',
    category: 'postfx',
    description:
      'Camera-velocity-driven 1/60s directional VHS exposure smear, 60i interlaced scanline shear, and trailing highlight/chroma lag on rapid camera turns.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private intensity = 1.0;

  private smoothPanX = 0;
  private smoothPanY = 0;
  private smoothZoom = 0;
  private smoothRoll = 0;

  constructor(postfx: PostFXPipeline) {
    this.postfx = postfx;
    this.reset();
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.reset();
    }
  }

  public setIntensity(amount: number): void {
    this.intensity = Math.max(0, amount);
  }

  public reset(): void {
    this.smoothPanX = 0;
    this.smoothPanY = 0;
    this.smoothZoom = 0;
    this.smoothRoll = 0;
    this.postfx.setMotionBlur(0, 0, 0, 0);
  }

  /**
   * Called each rendered frame by PoolScene right before PostFX render with raw per-frame
   * screen-UV pan, radial zoom, and roll deltas (normalized to a 1/60s NTSC field exposure).
   */
  public ingestCameraVelocity(
    dt: number,
    rawPanX: number,
    rawPanY: number,
    rawZoom: number,
    rawRoll: number
  ): void {
    if (!this.active || this.intensity <= 0.001 || dt <= 1e-5) {
      this.postfx.setMotionBlur(0, 0, 0, 0);
      return;
    }

    // Normalize per-frame delta to 1/60s NTSC field exposure time
    const fieldScale = (1 / 60) / Math.max(0.006, Math.min(0.05, dt));
    let px = rawPanX * fieldScale;
    let py = rawPanY * fieldScale;
    let zm = rawZoom * fieldScale;
    let rl = rawRoll * fieldScale;

    // Deadzone filters out gentle organic handheld camcorder breathing so aiming stays razor-crisp
    const panMag = Math.hypot(px, py);
    const panDeadzone = 0.0018;
    if (panMag <= panDeadzone) {
      px = 0;
      py = 0;
    } else {
      const excess = (panMag - panDeadzone) / panMag;
      px *= excess;
      py *= excess;
    }

    const zoomDeadzone = 0.0022;
    zm = Math.abs(zm) <= zoomDeadzone ? 0 : Math.sign(zm) * (Math.abs(zm) - zoomDeadzone);

    const rollDeadzone = 0.0025;
    rl = Math.abs(rl) <= rollDeadzone ? 0 : Math.sign(rl) * (Math.abs(rl) - rollDeadzone);

    // Clamp peak whip-pan smear to realistic 1/60s VHS tape bandwidth (~26px max)
    const maxPan = 0.025 * this.intensity;
    const curMag = Math.hypot(px, py);
    if (curMag > maxPan && curMag > 1e-6) {
      const k = maxPan / curMag;
      px *= k;
      py *= k;
    }
    zm = THREE.MathUtils.clamp(zm * this.intensity, -0.026, 0.026);
    rl = THREE.MathUtils.clamp(rl * this.intensity, -0.028, 0.028);

    // Fast attack on sudden whip-pans + brief Vidicon/CCD phosphor decay tail (~110ms)
    const attack = 1 - Math.exp(-dt * 34);
    const decay = 1 - Math.exp(-dt * 16);

    this.smoothPanX += (px - this.smoothPanX) * (Math.abs(px) > Math.abs(this.smoothPanX) ? attack : decay);
    this.smoothPanY += (py - this.smoothPanY) * (Math.abs(py) > Math.abs(this.smoothPanY) ? attack : decay);
    this.smoothZoom += (zm - this.smoothZoom) * (Math.abs(zm) > Math.abs(this.smoothZoom) ? attack : decay);
    this.smoothRoll += (rl - this.smoothRoll) * (Math.abs(rl) > Math.abs(this.smoothRoll) ? attack : decay);

    if (
      Math.hypot(this.smoothPanX, this.smoothPanY) < 0.00035 &&
      Math.abs(this.smoothZoom) < 0.0004 &&
      Math.abs(this.smoothRoll) < 0.0004
    ) {
      this.smoothPanX = 0;
      this.smoothPanY = 0;
      this.smoothZoom = 0;
      this.smoothRoll = 0;
      this.postfx.setMotionBlur(0, 0, 0, 0);
      return;
    }

    this.postfx.setMotionBlur(
      this.smoothPanX,
      this.smoothPanY,
      this.smoothZoom,
      this.smoothRoll
    );
  }

  public dispose(): void {
    this.active = false;
    this.reset();
  }
}
