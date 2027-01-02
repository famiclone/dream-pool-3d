import './effects.css';
import type { PostFXPipeline } from '../postfx';
import { CompositeSignalEffect } from './composite-signal';
import { FilmNoiseEffect } from './film-noise';
import { HandheldCamcorderEffect } from './handheld-camcorder';
import type { EffectDescriptor, LifecycleEffect } from './types';
import { VhsAnalogBlurEffect } from './vhs-analog-blur';
import { VhsCrtMoireEffect } from './vhs-crt-moire';
import { VhsMotionBlurEffect } from './vhs-motion-blur';
import { VhsPauseRewindEffect } from './vhs-pause-rewind';
import { VhsTapeSignalEffect } from './vhs-tape-signal';
import { VhsTextGlitchEffect } from './vhs-text-glitch';
import { VhsUiCompositorEffect } from './vhs-ui-compositor';
import { VhsVideoSamplerEffect } from './vhs-video-sampler';

/**
 * Central registry & controller for all visual/UI/shader effects added to Liminal Pool 3D.
 * New effects dropped by the user should be added as standalone modules in `src/effects/`
 * and registered here.
 */
export class EffectsLibrary {
  private registry = new Map<string, LifecycleEffect>();
  private overlayActive = true;

  public readonly vhsBlur: VhsAnalogBlurEffect;
  public readonly vhsTapeSignal: VhsTapeSignalEffect;
  public readonly compositeSignal: CompositeSignalEffect;
  public readonly vhsMoire: VhsCrtMoireEffect;
  public readonly filmNoise: FilmNoiseEffect;
  public readonly vhsSampler: VhsVideoSamplerEffect;
  public readonly vhsTextGlitch: VhsTextGlitchEffect;
  public readonly vhsUiCompositor: VhsUiCompositorEffect;
  public readonly camcorder: HandheldCamcorderEffect;
  public readonly vhsRewind: VhsPauseRewindEffect;
  public readonly vhsMotionBlur: VhsMotionBlurEffect;

  constructor(postfx: PostFXPipeline) {
    this.vhsBlur = new VhsAnalogBlurEffect(postfx);
    this.vhsTapeSignal = new VhsTapeSignalEffect(postfx);
    this.compositeSignal = new CompositeSignalEffect(postfx);
    this.vhsMoire = new VhsCrtMoireEffect(postfx);
    this.filmNoise = new FilmNoiseEffect(postfx);
    this.vhsSampler = new VhsVideoSamplerEffect(postfx);
    this.vhsTextGlitch = new VhsTextGlitchEffect();
    this.vhsUiCompositor = new VhsUiCompositorEffect(postfx, this.vhsTextGlitch);
    this.camcorder = new HandheldCamcorderEffect();
    this.vhsRewind = new VhsPauseRewindEffect(this.vhsSampler);
    this.vhsMotionBlur = new VhsMotionBlurEffect(postfx);

    this.register(this.vhsBlur);
    this.register(this.vhsTapeSignal);
    this.register(this.compositeSignal);
    this.register(this.vhsMoire);
    this.register(this.filmNoise);
    this.register(this.vhsSampler);
    this.register(this.vhsTextGlitch);
    this.register(this.vhsUiCompositor);
    this.register(this.camcorder);
    this.register(this.vhsRewind);
    this.register(this.vhsMotionBlur);
  }

  public register(effect: LifecycleEffect): void {
    this.registry.set(effect.meta.id, effect);
  }

  public get<T extends LifecycleEffect = LifecycleEffect>(id: string): T | undefined {
    return this.registry.get(id) as T | undefined;
  }

  public listCatalog(): EffectDescriptor[] {
    return Array.from(this.registry.values()).map((e) => e.meta);
  }

  public setVHSEnabled(enabled: boolean): void {
    this.vhsBlur.setActive(enabled);
    this.vhsTapeSignal.setActive(enabled);
    this.compositeSignal.setActive(enabled);
    this.vhsMoire.setActive(enabled);
    this.filmNoise.setActive(enabled);
    this.vhsSampler.setActive(enabled);
    this.vhsUiCompositor.setActive(enabled);
    this.camcorder.setActive(enabled);
    this.vhsMotionBlur.setActive(enabled);
  }

  public setOverlayState(_isTextGlitch: boolean, isOverlayScreen: boolean): void {
    this.overlayActive = isOverlayScreen;
    this.vhsTextGlitch.setActive(false);
    this.filmNoise.setIntensity(isOverlayScreen ? 0.048 : 0.035);
    this.vhsBlur.setIntensity(isOverlayScreen ? 1.08 : 0.95);
    this.vhsTapeSignal.setIntensity(isOverlayScreen ? 1.08 : 0.95);
    this.compositeSignal.setIntensity(isOverlayScreen ? 1.0 : 0.8);
    this.vhsMoire.setIntensity(isOverlayScreen ? 0.85 : 0.65);
    if (!this.vhsRewind.isActive()) {
      this.vhsSampler.setTransportMode(isOverlayScreen ? 'overlay_idle' : 'normal');
    }
  }

  /**
   * Dynamically attenuates VHS blur, chroma bleed, lens CA & composite crosstalk as the
   * camera pulls/zooms back (`worldViewSpan` in meters), preserving the full VHS close-up
   * look while keeping distant billiard balls crisp and readable.
   */
  public updateCameraDistance(worldViewSpan: number, isMenu: boolean): void {
    if (isMenu) {
      this.vhsBlur.setDistanceScale(1.0);
      return;
    }
    // worldViewSpan <= 5.2m -> close/zoomed-in (full 1.0 VHS blur); >= 13.5m -> wide shot (0.28 blur)
    const rawT = Math.max(0, Math.min(1, (worldViewSpan - 5.2) / (13.5 - 5.2)));
    const farT = rawT * rawT * (3 - 2 * rawT);

    const blurScale = 1.0 - farT * 0.72; // 1.0 -> 0.28
    this.vhsBlur.setDistanceScale(blurScale);

    if (!this.overlayActive) {
      this.vhsTapeSignal.setIntensity(0.95 * (1.0 - farT * 0.52)); // 0.95 -> 0.456
      this.compositeSignal.setIntensity(0.8 * (1.0 - farT * 0.5)); // 0.80 -> 0.40
    }
  }

  public syncGlitchElement(el: HTMLElement): void {
    this.vhsTextGlitch.syncElementClones(el);
  }

  public triggerBallPocketed(combo: number): void {
    const isCombo = combo >= 2;
    this.vhsSampler.triggerOneShot(
      isCombo ? 'burst' : 'ambient',
      isCombo ? 0.44 : 0.34,
      isCombo ? 0.82 : 0.72,
      isCombo ? 0.92 : 0.65
    );
  }

  public triggerStageClear(): void {
    this.vhsSampler.triggerOneShot('burst', 0.88, 0.86, 1.0);
  }

  public triggerGameOverGlitch(): void {
    this.vhsSampler.triggerOneShot('storm', 1.35, 0.68, 1.25);
  }

  public triggerRoomRerollGlitch(): void {
    this.vhsSampler.triggerOneShot('burst', 0.34, 0.76, 0.85);
  }

  public update(dt: number, elapsed: number): void {
    for (const fx of this.registry.values()) {
      fx.update?.(dt, elapsed);
    }
  }

  public dispose(): void {
    for (const fx of this.registry.values()) {
      fx.dispose();
    }
    this.registry.clear();
  }
}

export * from './types';
