import * as THREE from 'three';
import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';

export type VhsTransportMode = 'normal' | 'overlay_idle' | 'vhs_pause' | 'vhs_rewind';

interface SampleDef {
  url: string;
  tier: 'ambient' | 'burst' | 'storm';
}

const vhsUrl = (file: string): string => `${import.meta.env.BASE_URL}vhs/${file}`;

const VHS_SAMPLES: SampleDef[] = [
  { url: vhsUrl('sample-01.mp4'), tier: 'ambient' },
  { url: vhsUrl('sample-02.mp4'), tier: 'ambient' },
  { url: vhsUrl('sample-03.mp4'), tier: 'ambient' },
  { url: vhsUrl('sample-04.mp4'), tier: 'ambient' },
  { url: vhsUrl('sample-05.mp4'), tier: 'burst' },
  { url: vhsUrl('sample-06.mp4'), tier: 'burst' },
  { url: vhsUrl('sample-07.mp4'), tier: 'burst' },
  { url: vhsUrl('sample-08.mp4'), tier: 'storm' },
  { url: vhsUrl('sample-09.mp4'), tier: 'storm' },
  { url: vhsUrl('sample-10.mp4'), tier: 'storm' },
];

interface VideoDeck {
  video: HTMLVideoElement;
  texture: THREE.VideoTexture;
}

/**
 * Effect: Trigger-Driven Analog VHS Video Sampler + Synchronized VHS Picture Distortion
 * Reference: https://www.youtube.com/watch?v=VdLM5uf2O8Q
 *
 * Stays completely quiet during normal gameplay (`mode === 'normal'`) so aiming is
 * never cluttered, and fires random black-keyed VHS video samples + synchronized
 * scanline/chroma/flagging picture distortion ONLY on triggers (ball pocketed,
 * scratch pause/rewind, pause/menu overlays, stage clear, game over, room reroll).
 */
export class VhsVideoSamplerEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-video-sampler',
    name: 'Trigger-Driven Analog VHS Video Sampler & Distortion',
    source: 'https://www.youtube.com/watch?v=VdLM5uf2O8Q',
    category: 'postfx',
    description:
      'Plays random sliced VHS static samples with black keyed out and distorts the 3D frame synchronously during gameplay/UI triggers.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private blobUrls: (string | null)[] = new Array(VHS_SAMPLES.length).fill(null);
  private decks: [VideoDeck, VideoDeck];
  private activeDeckIdx: 0 | 1 = 0;

  private mode: VhsTransportMode = 'overlay_idle';
  private clipTimer = 0;
  private gapTimer = 0;
  private triggerTimer = 0;

  private currentMix = 0;
  private targetMix = 0;
  private currentDistort = 0;
  private targetDistort = 0;
  private currentFlipX = false;
  private lastPickedIdx = -1;
  private disposed = false;

  constructor(postfx: PostFXPipeline) {
    this.postfx = postfx;
    this.decks = [this.createDeck(), this.createDeck()];
    void this.preloadAllSamples();
    this.cueRandomClip('ambient', 0.8, 0.72, 0.55);
  }

  private createDeck(): VideoDeck {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.loop = true;
    video.style.display = 'none';
    document.body.appendChild(video);

    const texture = new THREE.VideoTexture(video);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.colorSpace = THREE.SRGBColorSpace;
    return { video, texture };
  }

  private async preloadAllSamples(): Promise<void> {
    await Promise.all(
      VHS_SAMPLES.map(async (s, idx) => {
        try {
          const resp = await fetch(s.url);
          if (!resp.ok || this.disposed) return;
          const blob = await resp.blob();
          if (this.disposed) return;
          this.blobUrls[idx] = URL.createObjectURL(blob);
        } catch {
          // Fallback to static URL path
        }
      })
    );
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.currentMix = 0;
      this.targetMix = 0;
      this.currentDistort = 0;
      this.targetDistort = 0;
      this.triggerTimer = 0;
      this.postfx.setVhsSampleFrame(null, 0, 0, false);
      for (const d of this.decks) {
        d.video.pause();
      }
    }
  }

  public setTransportMode(mode: VhsTransportMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.gapTimer = 0;

    if (mode === 'vhs_pause') {
      this.cueRandomClip('burst', 0.55, 0.9, 1.05);
    } else if (mode === 'vhs_rewind') {
      this.cueRandomClip('storm', 1.25, 0.56, 1.25);
    } else if (mode === 'overlay_idle') {
      if (this.active && this.triggerTimer <= 0) {
        this.cueRandomClip(Math.random() < 0.45 ? 'burst' : 'ambient', 0.65, 0.78, 0.72);
      }
    } else {
      // Entering normal active gameplay: immediately fade out unless an explicit one-shot trigger is running
      if (this.triggerTimer <= 0) {
        this.targetMix = 0;
        this.targetDistort = 0;
      }
    }
  }

  /** Fires a timed random VHS sample + synchronized VHS picture distortion on a gameplay trigger. */
  public triggerOneShot(
    tier: 'ambient' | 'burst' | 'storm',
    durationSec: number,
    mix = 0.82,
    distort = 0.9
  ): void {
    if (!this.active && tier === 'ambient') return;
    this.triggerTimer = Math.max(this.triggerTimer, durationSec);
    this.gapTimer = 0;
    this.cueRandomClip(tier, durationSec, mix, distort);
  }

  private cueRandomClip(
    tier: 'ambient' | 'burst' | 'storm',
    duration: number,
    mix: number,
    distort: number
  ): void {
    const candidates: number[] = [];
    VHS_SAMPLES.forEach((s, i) => {
      if (s.tier === tier && i !== this.lastPickedIdx) {
        candidates.push(i);
      }
    });
    const pool =
      candidates.length > 0
        ? candidates
        : VHS_SAMPLES.map((_, i) => i).filter((i) => VHS_SAMPLES[i].tier === tier);

    const picked = pool[Math.floor(Math.random() * pool.length)] ?? 0;
    this.lastPickedIdx = picked;

    this.activeDeckIdx = this.activeDeckIdx === 0 ? 1 : 0;
    const deck = this.decks[this.activeDeckIdx];
    const srcUrl = this.blobUrls[picked] ?? VHS_SAMPLES[picked].url;

    if (deck.video.src !== srcUrl) {
      deck.video.src = srcUrl;
    }

    deck.video.playbackRate =
      tier === 'storm' ? 1.15 + Math.random() * 0.25 : 0.9 + Math.random() * 0.3;

    try {
      deck.video.currentTime = Math.random() * 0.35;
    } catch {
      // ignore before metadata loaded
    }
    void deck.video.play().catch(() => {});

    this.currentFlipX = Math.random() < 0.5;
    this.clipTimer = duration;
    this.targetMix = mix;
    this.targetDistort = distort;
  }

  public update(dt: number): void {
    const isCriticalTransport = this.mode === 'vhs_pause' || this.mode === 'vhs_rewind';
    if (!this.active && !isCriticalTransport) {
      return;
    }

    // 1. Handle explicit gameplay trigger bursts (pocket, stage clear, game over, reroll)
    if (this.triggerTimer > 0) {
      this.triggerTimer = Math.max(0, this.triggerTimer - dt);
      if (this.triggerTimer <= 0 && this.mode === 'normal') {
        this.targetMix = 0;
        this.targetDistort = 0;
      }
    } else if (this.mode === 'normal') {
      // Clean picture during normal gameplay! Zero unprompted background glitches.
      this.targetMix = 0;
      this.targetDistort = 0;
    } else if (this.mode === 'overlay_idle') {
      // Menu / Pause / Stage Clear / Game Over overlays: intermittent VHS sample bursts with calm pauses
      if (this.gapTimer > 0) {
        this.gapTimer -= dt;
        this.targetMix = 0;
        this.targetDistort = 0;
        if (this.gapTimer <= 0) {
          const isBurst = Math.random() < 0.42;
          this.cueRandomClip(
            isBurst ? 'burst' : 'ambient',
            0.42 + Math.random() * 0.65,
            isBurst ? 0.78 : 0.72,
            isBurst ? 0.85 : 0.52
          );
        }
      } else {
        this.clipTimer -= dt;
        if (this.clipTimer <= 0) {
          this.gapTimer = 0.85 + Math.random() * 1.75;
          this.targetMix = 0;
          this.targetDistort = 0;
        }
      }
    } else {
      // Continuous critical transport ('vhs_pause' or 'vhs_rewind')
      this.clipTimer -= dt;
      if (this.clipTimer <= 0) {
        if (this.mode === 'vhs_rewind') {
          this.cueRandomClip('storm', 0.9, 0.56, 1.25);
        } else {
          this.cueRandomClip('burst', 0.55, 0.9, 1.05);
        }
      }
    }

    const fastSnap = isCriticalTransport || this.triggerTimer > 0;
    const fadeRate = 1 - Math.exp(-dt * (fastSnap ? 26 : 16));
    this.currentMix += (this.targetMix - this.currentMix) * fadeRate;
    this.currentDistort += (this.targetDistort - this.currentDistort) * fadeRate;

    if (this.currentMix < 0.006 && this.targetMix === 0) {
      this.currentMix = 0;
      this.currentDistort = 0;
      const deck = this.decks[this.activeDeckIdx];
      if (!deck.video.paused) {
        deck.video.pause();
      }
      this.postfx.setVhsSampleFrame(null, 0, 0, false);
      return;
    }

    const deck = this.decks[this.activeDeckIdx];
    const hasVideoFrame = deck.video.readyState >= 2;

    this.postfx.setVhsSampleFrame(
      hasVideoFrame ? deck.texture : null,
      this.currentMix,
      this.currentDistort,
      this.currentFlipX
    );
  }

  public dispose(): void {
    this.disposed = true;
    this.postfx.setVhsSampleFrame(null, 0, 0, false);
    for (const d of this.decks) {
      d.video.pause();
      d.video.removeAttribute('src');
      d.video.load();
      d.video.remove();
      d.texture.dispose();
    }
    for (const b of this.blobUrls) {
      if (b) URL.revokeObjectURL(b);
    }
  }
}
