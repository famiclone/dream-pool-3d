export type EffectCategory = 'ui' | 'postfx' | 'world' | 'hybrid';

export interface EffectDescriptor {
  id: string;
  name: string;
  source?: string;
  category: EffectCategory;
  description: string;
}

export interface LifecycleEffect {
  readonly meta: EffectDescriptor;
  setActive(active: boolean): void;
  isActive(): boolean;
  refreshTargets?(): void;
  update?(dt: number, elapsed: number): void;
  dispose(): void;
}
