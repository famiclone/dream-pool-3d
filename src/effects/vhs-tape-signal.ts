import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: Authentic VHS Magnetic Tape & Camcorder Optics Signal
 *
 * Adds the physical signature of 1990s VHS / Hi-8 magnetic tape playback and
 * camcorder zoom glass without over-blurring text or details:
 * - Right-ward FM luminance demodulator overshoot/undershoot edge ghosting ("VHS halo")
 * - Camcorder lens radial chromatic dispersion & subtle corner vignette
 * - Magnetic tape dynamic range curve (lifted analog black pedestal + warm highlight knee)
 * - Subtle intermittent 1-line white/dark magnetic oxide dropouts & gentle head shimmer
 */
export class VhsTapeSignalEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-tape-signal',
    name: 'VHS Magnetic Tape Halo, Tone Curve & Camcorder Optics',
    category: 'postfx',
    description:
      'FM luminance right-ward edge ghosting, camcorder lens chromatic aberration & vignette, lifted tape blacks, and subtle oxide dropouts.',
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
    this.postfx.setTapeSignalIntensity(this.active ? this.intensity : 0.0);
  }

  public dispose(): void {
    this.active = false;
    this.postfx.setTapeSignalIntensity(0.0);
  }
}
