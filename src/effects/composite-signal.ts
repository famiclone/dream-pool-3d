import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: NTSC Composite Video Baseband Signal (CVBS)
 *
 * Simulates an authentic analog RCA composite video cable (4xfsc YIQ quadrature
 * modulation & demodulation with 1H comb-filter separation):
 * - Animated 3.58 MHz checkerboard dot-crawl (cross-luminance) along saturated color borders
 * - Rainbow chroma crosstalk (cross-color fringing) on sharp high-frequency tile & OSD edges
 * - Analog CRT composite luma peaking / ringing micro-halo without extra blur
 */
export class CompositeSignalEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'composite-video-signal',
    name: 'NTSC Composite Video (CVBS) Signal',
    category: 'postfx',
    description:
      '4xfsc YIQ quadrature CVBS modulation/demodulation with animated dot-crawl, rainbow cross-color edge fringing, 1H comb artifacts, and composite luma peaking.',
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
    this.postfx.setCompositeIntensity(this.active ? this.intensity : 0.0);
  }

  public dispose(): void {
    this.active = false;
    this.postfx.setCompositeIntensity(0.0);
  }
}
