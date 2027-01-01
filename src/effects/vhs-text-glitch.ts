import type { EffectDescriptor, LifecycleEffect } from './types';

export interface TextSliceBand {
  topFrac: number;
  bottomFrac: number;
  shiftX: number;
  shiftY: number;
  scaleX: number;
  scaleY: number;
  skewDeg: number;
}

export interface TextGlitchRenderState {
  opacity: number;
  scaleX: number;
  scaleY: number;
  skewDeg: number;
  shiftX: number;
  shiftY: number;
  sliceA: TextSliceBand | null;
  sliceB: TextSliceBand | null;
}

interface HostSpasm {
  mode: 'none' | 'stretch-y' | 'stretch-x' | 'blink';
  scaleX: number;
  scaleY: number;
  skewDeg: number;
  shiftX: number;
  shiftY: number;
  opacity: number;
}

/**
 * Effect: VHS Pause Text Twitch, Flicker & Font-Stretch
 * Reference: https://codepen.io/derekjp/pen/jWNazq (@derekjp Glitched Text)
 *
 * Drives stochastic VCR-pause head tracking spasms on `[data-fx="vhs-text"]`:
 * - sharp vertical & horizontal font stretching (`scaleY` / `scaleX`)
 * - horizontal `skewX` & pixel-offset jerks
 * - horizontal sliced band tearing (`sliceA` / `sliceB`)
 * - high-frequency CRT phosphor blink dropouts
 *
 * Exposes `sampleHostState(el, elapsed)` so `VhsUiCompositorEffect` renders the
 * exact glitched typography directly into the WebGL VHS shader texture (`tUi`)
 * without mutating DOM layout rects, while maintaining CSS classes when VHS
 * shader compositing is toggled off.
 */
export class VhsTextGlitchEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-text-glitch',
    name: 'VHS Text Twitch, Flicker & Font Stretch',
    source: 'https://codepen.io/derekjp/pen/jWNazq',
    category: 'ui',
    description:
      'Cloned slice clipping, CRT flicker, and stochastic vertical/horizontal font stretching for Main Menu and Pause screens.',
  };

  private active = false;
  private domCssFallback = false;
  private hosts: HTMLElement[] = [];
  private spasms = new Map<HTMLElement, HostSpasm>();
  private burstTimer: number | null = null;
  private cleanupTimers: number[] = [];

  public isActive(): boolean {
    return this.active;
  }

  /** Controls whether CSS DOM transforms should also be applied (used only when WebGL UI compositing is off). */
  public setDomCssFallback(enabled: boolean): void {
    this.domCssFallback = enabled;
    if (this.active && enabled) {
      document.body.classList.add('fx-vhs-active');
    } else {
      document.body.classList.remove('fx-vhs-active');
      this.resetHostClasses();
    }
  }

  /** Scans `[data-fx="vhs-text"]` elements and injects dual `.fx-vhs-clone` layers if not yet initialized. */
  public refreshTargets(): void {
    const nodes = document.querySelectorAll<HTMLElement>('[data-fx="vhs-text"]');
    this.hosts = [];

    nodes.forEach((el) => {
      el.classList.add('fx-vhs-host');
      this.syncElementClones(el);
      this.hosts.push(el);
    });
  }

  /** Updates cloned overlay text whenever dynamic text changes (e.g. STOP <-> PAUSE or zone subtitle). */
  public syncElementClones(el: HTMLElement): void {
    const existing = el.querySelectorAll('.fx-vhs-clone');
    existing.forEach((n) => n.remove());
    const cleanHtml = el.innerHTML;

    for (const cls of ['slice-a', 'slice-b']) {
      const clone = document.createElement('span');
      clone.className = `fx-vhs-clone ${cls}`;
      clone.setAttribute('aria-hidden', 'true');
      clone.innerHTML = cleanHtml;
      el.appendChild(clone);
    }
  }

  public setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;

    if (active) {
      this.refreshTargets();
      if (this.domCssFallback) {
        document.body.classList.add('fx-vhs-active');
      }
      this.scheduleNextBurst();
    } else {
      document.body.classList.remove('fx-vhs-active');
      this.clearTimers();
      this.spasms.clear();
      this.resetHostClasses();
    }
  }

  /** Samples the live @derekjp twitch/flicker/stretch/slice state for WebGL UI canvas compositing. */
  public sampleHostState(el: HTMLElement, elapsed: number): TextGlitchRenderState | null {
    if (!this.active) return null;
    const isSubtle = el.dataset.fxTier === 'subtle';
    const seed = (this.hosts.indexOf(el) + 1) * 1.37;

    // 1. Stepped CRT phosphor flicker
    const flickPeriod = isSubtle ? 3.4 : 2.9;
    const fp = ((elapsed + seed * 0.41) % flickPeriod) / flickPeriod;
    let opacity = 1.0;
    if (!isSubtle) {
      if (fp > 0.07 && fp < 0.085) opacity = 0.72;
      else if (fp > 0.29 && fp < 0.305) opacity = 0.35;
      else if (fp > 0.305 && fp < 0.32) opacity = 0.55;
      else if (fp > 0.855 && fp < 0.872) opacity = 0.24;
    } else {
      if (fp > 0.18 && fp < 0.195) opacity = 0.68;
      else if (fp > 0.57 && fp < 0.585) opacity = 0.42;
      else if (fp > 0.91 && fp < 0.925) opacity = 0.76;
    }

    // 2. Stepped base jitter & stretch
    const jitPeriod = isSubtle ? 4.3 : 3.7;
    const jp = ((elapsed + seed * 0.73) % jitPeriod) / jitPeriod;
    let scaleX = 1.0;
    let scaleY = 1.0;
    let skewDeg = 0;
    let shiftX = 0;
    let shiftY = 0;

    if (!isSubtle) {
      if (jp > 0.09 && jp < 0.102) {
        shiftX = -3;
        scaleX = 1.02;
        scaleY = 1.42;
        skewDeg = -12;
      } else if (jp >= 0.102 && jp < 0.114) {
        shiftX = 4;
        shiftY = -1;
        scaleX = 1.12;
        scaleY = 0.74;
        skewDeg = 15;
      } else if (jp > 0.41 && jp < 0.422) {
        shiftX = 2;
        shiftY = 1;
        scaleX = 0.98;
        scaleY = 1.82;
        skewDeg = 22;
      } else if (jp >= 0.422 && jp < 0.434) {
        shiftX = -5;
        scaleX = 1.18;
        scaleY = 0.64;
        skewDeg = -18;
      } else if (jp > 0.73 && jp < 0.742) {
        shiftX = -2;
        shiftY = -1;
        scaleX = 1.06;
        scaleY = 1.32;
        skewDeg = -8;
      }
    } else {
      if (jp > 0.23 && jp < 0.244) {
        shiftX = -2;
        scaleX = 1.03;
        scaleY = 1.24;
        skewDeg = -9;
      } else if (jp >= 0.244 && jp < 0.256) {
        shiftX = 2;
        scaleX = 1.05;
        scaleY = 0.84;
        skewDeg = 7;
      } else if (jp > 0.68 && jp < 0.694) {
        shiftX = 3;
        shiftY = -1;
        scaleX = 0.99;
        scaleY = 1.34;
        skewDeg = 11;
      }
    }

    // 3. Override with active stochastic JS spasm if firing on this element
    const spasm = this.spasms.get(el);
    if (spasm && spasm.mode !== 'none') {
      if (spasm.mode === 'blink') {
        opacity = spasm.opacity;
      } else {
        scaleX = spasm.scaleX;
        scaleY = spasm.scaleY;
        skewDeg = spasm.skewDeg;
        shiftX = spasm.shiftX;
        shiftY = spasm.shiftY;
      }
    }

    // 4. Stepped horizontal sliced clone band tears (sliceA & sliceB)
    const saP = ((elapsed + seed * 0.29) % 2.1) / 2.1;
    let sliceA: TextSliceBand | null = null;
    if (saP < 0.12) {
      sliceA = { topFrac: 0.12, bottomFrac: 0.34, shiftX: -3, shiftY: 0, scaleX: 1, scaleY: 1, skewDeg: -4 };
    } else if (saP < 0.145) {
      sliceA = { topFrac: 0.56, bottomFrac: 0.84, shiftX: 6, shiftY: -1, scaleX: 1.08, scaleY: 1.24, skewDeg: 16 };
    } else if (saP > 0.38 && saP < 0.41) {
      sliceA = { topFrac: 0.24, bottomFrac: 0.56, shiftX: -7, shiftY: 1, scaleX: 1.04, scaleY: 1.46, skewDeg: -20 };
    } else if (saP > 0.67 && saP < 0.705) {
      sliceA = { topFrac: 0.68, bottomFrac: 0.94, shiftX: 5, shiftY: 0, scaleX: 1, scaleY: 1, skewDeg: 12 };
    } else if (saP > 0.88 && saP < 0.92) {
      sliceA = { topFrac: 0.08, bottomFrac: 0.4, shiftX: -5, shiftY: 0, scaleX: 1.12, scaleY: 0.8, skewDeg: -14 };
    }

    const sbP = ((elapsed + seed * 0.61) % 2.6) / 2.6;
    let sliceB: TextSliceBand | null = null;
    if (sbP < 0.11) {
      sliceB = { topFrac: 0.62, bottomFrac: 0.88, shiftX: 3, shiftY: 0, scaleX: 1, scaleY: 1, skewDeg: 3 };
    } else if (sbP > 0.19 && sbP < 0.225) {
      sliceB = { topFrac: 0.15, bottomFrac: 0.44, shiftX: -6, shiftY: 1, scaleX: 1.05, scaleY: 1.32, skewDeg: -18 };
    } else if (sbP > 0.51 && sbP < 0.545) {
      sliceB = { topFrac: 0.4, bottomFrac: 0.72, shiftX: 8, shiftY: -1, scaleX: 1.14, scaleY: 0.74, skewDeg: 24 };
    } else if (sbP > 0.79 && sbP < 0.825) {
      sliceB = { topFrac: 0.2, bottomFrac: 0.48, shiftX: -4, shiftY: 0, scaleX: 1, scaleY: 1, skewDeg: -10 };
    }

    return { opacity, scaleX, scaleY, skewDeg, shiftX, shiftY, sliceA, sliceB };
  }

  private scheduleNextBurst(): void {
    if (!this.active) return;
    const delay = 140 + Math.random() * 540;
    this.burstTimer = window.setTimeout(() => {
      if (!this.active) return;
      this.triggerRandomSpasm();
      this.scheduleNextBurst();
    }, delay);
  }

  private triggerRandomSpasm(): void {
    const visibleHosts = this.hosts.filter((h) => h.offsetParent !== null);
    if (visibleHosts.length === 0) return;

    const target = visibleHosts[Math.floor(Math.random() * visibleHosts.length)];
    const isSubtle = target.dataset.fxTier === 'subtle';
    const roll = Math.random();

    if (roll < 0.46) {
      const sy = (isSubtle ? 1.28 : 1.65) + Math.random() * (isSubtle ? 0.35 : 0.95);
      const sk = (Math.random() - 0.5) * (isSubtle ? 22 : 44);
      const dx = (Math.random() - 0.5) * (isSubtle ? 5 : 11);
      const dy = (Math.random() - 0.5) * 3;
      this.spasms.set(target, {
        mode: 'stretch-y',
        scaleX: 0.96,
        scaleY: sy,
        skewDeg: sk,
        shiftX: dx,
        shiftY: dy,
        opacity: 1,
      });

      if (this.domCssFallback) {
        target.style.setProperty('--fx-stretch-y', sy.toFixed(2));
        target.style.setProperty('--fx-skew-x', `${sk.toFixed(1)}deg`);
        target.style.setProperty('--fx-shift-x', `${dx.toFixed(1)}px`);
        target.style.setProperty('--fx-shift-y', `${dy.toFixed(1)}px`);
        target.classList.add('is-stretching-y');
      }

      const t = window.setTimeout(() => {
        this.spasms.delete(target);
        target.classList.remove('is-stretching-y');
      }, 42 + Math.random() * 68);
      this.cleanupTimers.push(t);
    } else if (roll < 0.78) {
      const sx = (isSubtle ? 1.08 : 1.16) + Math.random() * (isSubtle ? 0.12 : 0.28);
      const sk = (Math.random() - 0.5) * (isSubtle ? 26 : 52);
      const dx = (Math.random() - 0.5) * (isSubtle ? 6 : 14);
      this.spasms.set(target, {
        mode: 'stretch-x',
        scaleX: sx,
        scaleY: 0.6,
        skewDeg: sk,
        shiftX: dx,
        shiftY: 0,
        opacity: 1,
      });

      if (this.domCssFallback) {
        target.style.setProperty('--fx-stretch-x', sx.toFixed(2));
        target.style.setProperty('--fx-skew-x', `${sk.toFixed(1)}deg`);
        target.style.setProperty('--fx-shift-x', `${dx.toFixed(1)}px`);
        target.classList.add('is-stretching-x');
      }

      const t = window.setTimeout(() => {
        this.spasms.delete(target);
        target.classList.remove('is-stretching-x');
      }, 38 + Math.random() * 62);
      this.cleanupTimers.push(t);
    } else {
      const blinkState: HostSpasm = {
        mode: 'blink',
        scaleX: 1,
        scaleY: 1,
        skewDeg: 0,
        shiftX: 0,
        shiftY: 0,
        opacity: 0.18,
      };
      this.spasms.set(target, blinkState);
      if (this.domCssFallback) target.classList.add('is-blinking');

      const t1 = window.setTimeout(() => {
        this.spasms.delete(target);
        target.classList.remove('is-blinking');
        const t2 = window.setTimeout(() => {
          if (!this.active) return;
          this.spasms.set(target, blinkState);
          if (this.domCssFallback) target.classList.add('is-blinking');
          const t3 = window.setTimeout(() => {
            this.spasms.delete(target);
            target.classList.remove('is-blinking');
          }, 36);
          this.cleanupTimers.push(t3);
        }, 40);
        this.cleanupTimers.push(t2);
      }, 44);
      this.cleanupTimers.push(t1);
    }
  }

  private resetHostClasses(): void {
    for (const h of this.hosts) {
      h.classList.remove('is-stretching-y', 'is-stretching-x', 'is-blinking');
    }
  }

  private clearTimers(): void {
    if (this.burstTimer !== null) {
      window.clearTimeout(this.burstTimer);
      this.burstTimer = null;
    }
    for (const t of this.cleanupTimers) {
      window.clearTimeout(t);
    }
    this.cleanupTimers = [];
  }

  public dispose(): void {
    this.setActive(false);
    for (const el of this.hosts) {
      el.querySelectorAll('.fx-vhs-clone').forEach((n) => n.remove());
      el.classList.remove('fx-vhs-host');
    }
    this.hosts = [];
  }
}
