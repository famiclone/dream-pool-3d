import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: Analog NTSC Subcarrier & CRT Shadow-Mask Moiré
 *
 * Simulates the diagonal herring-bone chroma-subcarrier interference pattern
 * (3.58 MHz NTSC RF/composite beat on CH03) combined with subtle curved CRT
 * scanline and RGB shadow-mask triad moiré across both the 3D image and OSD fonts.
 */
export class VhsCrtMoireEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-crt-moire',
    name: 'NTSC Subcarrier & CRT Shadow-Mask Moiré',
    category: 'postfx',
    description:
      'Curved diagonal NTSC chroma-crawl herring-bone interference and CRT scanline/shadow-mask moiré.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private intensity = 1.0;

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

  private sync(): void {
    this.postfx.setMoireIntensity(this.active ? this.intensity : 0.0);
  }

  public dispose(): void {
    this.active = false;
    this.postfx.setMoireIntensity(0.0);
  }
}
