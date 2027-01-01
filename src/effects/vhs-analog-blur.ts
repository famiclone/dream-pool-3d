import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: Analog VHS Luma/Chroma Bandwidth Blur (Distance-Adaptive)
 *
 * Emulates authentic VHS magnetic tape resolution (~240 TVL luminance with
 * ~40 TVL horizontal chrominance smear and subtle right-ward head delay), and
 * dynamically attenuates blur & chroma bleed as the camera pulls/zooms far back
 * so distant billiard balls stay crisp and distinguishable on white tiles.
 */
export class VhsAnalogBlurEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-analog-blur',
    name: 'Distance-Adaptive Analog VHS Luma & Chroma Blur',
    category: 'postfx',
    description:
      'YCbCr directional VHS luma/chroma blur that stays rich on close-ups and tightens dynamically as the camera zooms out.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private intensity = 0.95;
  private distanceScale = 1.0;

  constructor(postfx: PostFXPipeline) {
    this.postfx = postfx;
    this.sync();
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    this.active = active;
    this.sync();
  }

  public setIntensity(amount: number): void {
    this.intensity = amount;
    this.sync();
  }

  public setDistanceScale(scale: number): void {
    this.distanceScale = scale;
    this.sync();
  }

  private sync(): void {
    this.postfx.setBlurIntensity(this.active ? this.intensity * this.distanceScale : 0.0);
  }

  public dispose(): void {
    this.active = false;
    this.postfx.setBlurIntensity(0.0);
  }
}
