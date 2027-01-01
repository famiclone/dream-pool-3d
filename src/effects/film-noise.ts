import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

/**
 * Effect: Subtle Analog Tape / Film Noise
 *
 * Provides a clean, lightweight animated luma grain layer over the image
 * without intrusive scanlines or bars during active aiming/gameplay.
 */
export class FilmNoiseEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'analog-film-noise',
    name: 'Subtle Analog Film & Tape Grain',
    category: 'postfx',
    description:
      'High-frequency animated analog grain with highlight protection; stays subtle during gameplay and slightly deepens on overlays.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private baseIntensity = 0.036;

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
    this.baseIntensity = amount;
    this.sync();
  }

  private sync(): void {
    this.postfx.setNoiseIntensity(this.active ? this.baseIntensity : 0.0);
  }

  public dispose(): void {
    this.active = false;
    this.postfx.setNoiseIntensity(0.0);
  }
}
