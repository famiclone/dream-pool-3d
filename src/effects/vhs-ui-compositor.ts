import * as THREE from 'three';
import type { PostFXPipeline } from '../postfx';
import type { EffectDescriptor, LifecycleEffect } from './types';
import type { VhsTextGlitchEffect } from './vhs-text-glitch';

interface CachedTypo {
  fontSize: number;
  letterSpacing: string;
  textAlign: CanvasTextAlign;
  padX: number;
  lineHeight: number;
}

/**
 * Effect: WebGL VHS UI & OSD Signal Compositor
 *
 * Rasterizes the live VCR Camcorder OSD, HUD controls, and Menu/Pause/Result
 * overlays onto an NTSC-resolution (~480p) CanvasTexture (`tUi`) fed directly
 * into `PostFXPipeline` BEFORE YCbCr VHS luma/chroma blur, scanline tearing,
 * top-edge flagging, V-hold hop, NTSC moiré, and film grain.
 *
 * Keeps the real HTML DOM intact at `opacity: 0` when active so all native
 * pointer hit-targets, `:hover` states, sliders, and buttons remain 100% responsive.
 */
export class VhsUiCompositorEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'vhs-ui-compositor',
    name: 'Composite VHS OSD & Font Signal Rasterizer',
    category: 'ui',
    description:
      'Feeds all VCR OSD & Menu fonts into the WebGL VHS composite signal so typography blurs, distorts, tears, and moirés identically to the 3D scene.',
  };

  private active = true;
  private postfx: PostFXPipeline;
  private textGlitch: VhsTextGlitchEffect;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;
  private scratchRange = document.createRange();
  private typoCache = new WeakMap<Element, CachedTypo>();
  private elIds = new WeakMap<Element, number>();
  private nextElId = 1;
  private lastSignature = '';
  private lastElapsed = 0;
  private lastVw = 0;
  private lastVh = 0;
  private uiScale = 1;
  private onResizeBound: () => void;

  constructor(postfx: PostFXPipeline, textGlitch: VhsTextGlitchEffect) {
    this.postfx = postfx;
    this.textGlitch = textGlitch;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 768;
    this.canvas.height = 480;
    this.ctx = this.canvas.getContext('2d', { alpha: true })!;

    this.texture = new THREE.CanvasTexture(this.canvas);
    // Keep NoColorSpace so sRGB Canvas2D colors match post-OutputPass sRGB tDiffuse without double-gamma darkening
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;

    this.onResizeBound = () => {
      this.typoCache = new WeakMap<Element, CachedTypo>();
      this.lastSignature = '';
    };
    window.addEventListener('resize', this.onResizeBound);
    document.fonts?.ready.then(() => {
      this.lastSignature = '';
    });

    this.syncDomMode();
  }

  public markDirty(): void {
    this.lastSignature = '';
  }

  private getStableElId(el: Element | null): number {
    if (!el) return 0;
    let id = this.elIds.get(el);
    if (!id) {
      id = this.nextElId++;
      this.elIds.set(el, id);
    }
    return id;
  }

  private computeUiSignature(
    vw: number,
    vh: number,
    rw: number,
    rh: number,
    elapsed: number
  ): string {
    const uiRoot = document.getElementById('ui-root');
    const hoveredId = uiRoot
      ? this.getStableElId(uiRoot.querySelector('button:hover, .stage-card:hover'))
      : 0;
    const gpFocusId = uiRoot ? this.getStableElId(uiRoot.querySelector('.gp-focus')) : 0;
    const fontStatus = document.fonts ? document.fonts.status : 'loaded';

    let sig = `${vw}x${vh}:${rw}x${rh}|h${hoveredId}|g${gpFocusId}|f:${fontStatus}`;

    const vhsFrame = document.getElementById('vhs-frame');
    if (vhsFrame && !vhsFrame.classList.contains('hidden')) {
      const status = document.getElementById('osd-status');
      const blind = document.getElementById('osd-rogue-blind');
      const onlineHud = document.getElementById('osd-online-hud');
      const rogueHud = document.getElementById('osd-rogue-hud');
      const waiting = document.getElementById('osd-waiting');
      const tip = document.getElementById('osd-rogue-tip');

      if (status && !status.classList.contains('hidden')) {
        sig += `|st:${status.textContent}`;
      }
      if (blind && !blind.classList.contains('hidden')) {
        sig += `|bl:${blind.textContent}`;
      }
      if (onlineHud && !onlineHud.classList.contains('hidden')) {
        const p1 = document.getElementById('osd-p1-score');
        const p2 = document.getElementById('osd-p2-score');
        sig += `|on:${p1?.className}:${p1?.textContent}:${p2?.className}:${p2?.textContent}`;
      }
      if (rogueHud && !rogueHud.classList.contains('hidden')) {
        const rScore = document.getElementById('osd-rogue-score')?.textContent ?? '';
        const rMeta = document.getElementById('osd-rogue-meta')?.textContent ?? '';
        const rForm = document.getElementById('osd-rogue-formula');
        const rTags = document.getElementById('osd-rogue-tags');
        sig += `|rg:${rScore}:${rMeta}`;
        if (rForm && !rForm.classList.contains('hidden')) {
          sig += `:fm:${rForm.textContent}`;
        }
        if (rTags && !rTags.classList.contains('hidden')) {
          sig += `:tg:${rTags.textContent}`;
        }
      }
      if (waiting && !waiting.classList.contains('hidden')) {
        sig += `|wt:${waiting.textContent}`;
      }
      if (tip && !tip.classList.contains('hidden')) {
        sig += `|tp:${tip.textContent}`;
      }
      const touchCtrl = document.getElementById('touch-controls');
      if (touchCtrl && !touchCtrl.classList.contains('hidden')) {
        const camBtn = document.getElementById('btn-touch-cam');
        const pwrTrack = document.getElementById('touch-power-track');
        sig += `|tc:${camBtn?.textContent ?? ''}:${pwrTrack?.className ?? ''}:${pwrTrack?.dataset.power ?? '0'}`;
      }
    }

    const overlays = document.querySelectorAll<HTMLElement>('#ui-root > .overlay.visible');
    for (let i = 0; i < overlays.length; i++) {
      const ov = overlays[i];
      const id = ov.id;
      sig += `|ov:${id}`;
      if (id === 'overlay-menu') {
        const sel = ov.querySelector('.vcr-menu-item.selected');
        sig += `:${sel?.textContent ?? ''}:${ov.textContent ?? ''}`;
      } else if (id === 'overlay-online') {
        const codeInput = document.getElementById('online-code-input') as HTMLInputElement | null;
        const focused = codeInput !== null && document.activeElement === codeInput;
        const blink = focused ? Math.floor((elapsed % 0.9) / 0.45) : -1;
        const shareCls = document.getElementById('online-share-actions')?.className ?? '';
        const stEl = document.getElementById('online-status');
        sig += `:${document.getElementById('online-channel-name')?.textContent ?? ''}:${document.getElementById('online-room-code')?.textContent ?? ''}:${shareCls}:${codeInput?.value ?? ''}:${blink}:${stEl?.className ?? ''}:${stEl?.textContent ?? ''}`;
      } else if (id === 'overlay-shop') {
        sig += `:${ov.textContent ?? ''}`;
      } else if (id === 'overlay-stages') {
        const activeCard = ov.querySelector('.stage-card.active');
        const grid = document.getElementById('stages-grid');
        const lockedCount = grid ? grid.querySelectorAll('.stage-card.locked').length : 0;
        const header = document.getElementById('stages-header-title')?.textContent ?? '';
        sig += `:${this.getStableElId(activeCard)}:${ov.children.length}:${lockedCount}:${Math.round(grid?.scrollTop ?? 0)}:${header}`;
      } else {
        sig += `:${ov.className}:${ov.textContent ?? ''}`;
      }
    }

    return sig;
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    this.active = active;
    this.lastSignature = '';
    this.syncDomMode();
  }

  private syncDomMode(): void {
    const uiRoot = document.getElementById('ui-root');
    if (uiRoot) {
      uiRoot.classList.toggle('vhs-composited', this.active);
    }
    this.textGlitch.setDomCssFallback(!this.active);
    if (!this.active) {
      this.postfx.setUiTexture(null, false);
    } else {
      this.postfx.setUiTexture(this.texture, true);
    }
  }

  public update(_dt: number, elapsed: number): void {
    this.lastElapsed = elapsed;
    if (!this.active) return;

    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    if (vw !== this.lastVw || vh !== this.lastVh) {
      this.lastVw = vw;
      this.lastVh = vh;
      this.typoCache = new WeakMap<Element, CachedTypo>();
    }
    this.uiScale = Math.max(0.22, Math.min(4.0, Math.min(vw / 1440, vh / 900)));

    const targetSize = this.postfx.getRenderSize();
    const rw = Math.max(320, targetSize.x);
    const rh = Math.max(200, targetSize.y);

    const sig = this.computeUiSignature(vw, vh, rw, rh, elapsed);
    if (sig === this.lastSignature && this.canvas.width === rw && this.canvas.height === rh) {
      this.postfx.setUiTexture(this.texture, true);
      return;
    }
    this.lastSignature = sig;

    if (this.canvas.width !== rw || this.canvas.height !== rh) {
      this.canvas.width = rw;
      this.canvas.height = rh;
    }

    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, rw, rh);

    // Map CSS viewport coordinates directly into the ~480p VHS composite UI canvas
    ctx.setTransform(rw / vw, 0, 0, rh / vh, 0, 0);

    // 1. VCR Camcorder OSD (#vhs-frame)
    const vhsFrame = document.getElementById('vhs-frame');
    if (vhsFrame && !vhsFrame.classList.contains('hidden')) {
      this.drawSubtree(vhsFrame, elapsed);
    }

    // 2. Active modal overlay (#overlay-menu, #overlay-online, #overlay-pause, #overlay-stages, #overlay-clear, #overlay-gameover)
    const overlays = document.querySelectorAll<HTMLElement>('#ui-root > .overlay.visible');
    const subModalOpen =
      Boolean(document.getElementById('overlay-stages')?.classList.contains('visible')) ||
      Boolean(document.getElementById('overlay-online')?.classList.contains('visible'));
    overlays.forEach((ov) => {
      if (ov.classList.contains('vcr-main-menu')) {
        // Skip drawing top-left main menu while Channels or Online modal is open on top of it
        if (!subModalOpen) {
          this.drawSubtree(ov, elapsed);
        }
        return;
      }
      if (ov.classList.contains('vcr-shop-overlay')) {
        // Keep center viewport crystal-clear so 3D Shop Offers & 3D Rim Artifacts are visible
        this.drawSubtree(ov, elapsed);
        return;
      }
      ctx.fillStyle = 'rgba(10, 26, 78, 0.44)';
      ctx.fillRect(0, 0, vw, vh);
      this.drawSubtree(ov, elapsed);
    });

    this.texture.needsUpdate = true;
    this.postfx.setUiTexture(this.texture, true);
  }

  private getTypo(el: Element): CachedTypo {
    let cached = this.typoCache.get(el);
    if (!cached) {
      const cs = window.getComputedStyle(el);
      const fontSize = parseFloat(cs.fontSize) || 18;
      const ls = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
      const rawAlign = cs.textAlign;
      const textAlign: CanvasTextAlign =
        rawAlign === 'center' ? 'center' : rawAlign === 'right' || rawAlign === 'end' ? 'right' : 'left';
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.35;
      cached = { fontSize, letterSpacing: ls, textAlign, padX, lineHeight };
      this.typoCache.set(el, cached);
    }
    return cached;
  }

  private drawSubtree(root: HTMLElement, elapsed: number): void {
    if (root.classList.contains('hidden')) return;
    if (root.classList.contains('fx-vhs-clone')) return;
    if (root.classList.contains('overlay') && !root.classList.contains('visible')) return;

    // Draw graphical widgets & panel/button boxes before descending into children
    this.drawElementChrome(root);

    if (root.tagName.toLowerCase() === 'svg') {
      this.drawInlineSvg(root as unknown as SVGSVGElement);
      return;
    }

    if (root.classList.contains('online-code-input')) {
      this.drawTextInput(root as HTMLInputElement, elapsed);
      return;
    }

    const isScrollClip = root.id === 'stages-grid';
    if (isScrollClip) {
      const r = root.getBoundingClientRect();
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.rect(r.left, r.top, r.width, r.height);
      this.ctx.clip();
    }

    const childNodes = root.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const node = childNodes[i];
      if (node.nodeType === Node.ELEMENT_NODE) {
        this.drawSubtree(node as HTMLElement, elapsed);
      } else if (node.nodeType === Node.TEXT_NODE) {
        this.drawTextNode(node as Text, root, null);
      }
    }

    if (isScrollClip) {
      this.ctx.restore();
    }
  }

  private drawElementChrome(el: HTMLElement): void {
    const ctx = this.ctx;
    const cl = el.classList;

    if (cl.contains('vcr-menu-item')) {
      if (cl.contains('selected')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0) {
          ctx.fillStyle = 'rgba(20, 52, 168, 0.88)';
          ctx.fillRect(r.left, r.top, r.width, r.height);
        }
      }
      return;
    }

    if (cl.contains('touch-cam-btn')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0) {
        const hovered = el.matches(':hover') || cl.contains('gp-focus');
        const bw = Math.max(1, 2 * this.uiScale);
        ctx.fillStyle = 'rgba(10, 26, 76, 0.78)';
        ctx.fillRect(r.left, r.top, r.width, r.height);
        ctx.strokeStyle = hovered ? '#ffe27a' : 'rgba(243, 246, 255, 0.72)';
        ctx.lineWidth = bw;
        ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);
      }
      return;
    }

    if (cl.contains('touch-power-track')) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const s = this.uiScale;
      const bw = Math.max(1, 2 * s);
      const charging = cl.contains('charging');
      const power = Math.max(0, Math.min(1, parseFloat(el.dataset.power || '0') || 0));

      ctx.fillStyle = 'rgba(8, 20, 62, 0.76)';
      ctx.fillRect(r.left, r.top, r.width, r.height);
      ctx.strokeStyle = charging ? '#ffe27a' : 'rgba(243, 246, 255, 0.72)';
      ctx.lineWidth = bw;
      ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);

      const topPad = Math.min(r.height * 0.22, 26 * s + 10);
      const botPad = Math.max(8, 10 * s);
      const trackTop = r.top + topPad;
      const trackH = Math.max(12, r.height - topPad - botPad);
      const railX = r.left + r.width * 0.5;
      const railW = Math.max(4, r.width * 0.24);

      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(railX - railW * 0.5, trackTop, railW, trackH);

      // Hi-8 viewfinder graduation ticks (25%, 50%, 75%)
      ctx.fillStyle = 'rgba(232, 239, 255, 0.45)';
      for (let t = 1; t <= 3; t++) {
        const ty = trackTop + (trackH * t) / 4;
        ctx.fillRect(r.left + r.width * 0.16, ty, r.width * 0.68, Math.max(1, 1.4 * s));
      }

      if (power > 0.005) {
        const fillH = trackH * power;
        ctx.fillStyle = power > 0.78 ? '#ff645c' : power > 0.35 ? '#ffe27a' : '#f3f6ff';
        ctx.fillRect(railX - railW * 0.5, trackTop, railW, fillH);
      }

      // Cue tip pull handle
      const knobY = trackTop + trackH * power;
      const knobW = r.width * 0.74;
      const knobH = Math.max(5, 7 * s);
      ctx.fillStyle = charging ? '#ffe27a' : '#f3f6ff';
      ctx.fillRect(railX - knobW * 0.5, knobY - knobH * 0.5, knobW, knobH);
      return;
    }

    if (cl.contains('osd-btn') && cl.contains('active')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0) {
        ctx.fillStyle = 'rgba(243, 246, 255, 0.18)';
        ctx.fillRect(r.left, r.top, r.width, r.height);
      }
      return;
    }

    if (
      cl.contains('menu-card') ||
      cl.contains('result-card') ||
      cl.contains('stages-card') ||
      cl.contains('shop-top-bar') ||
      cl.contains('rogue-tip-box')
    ) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0) return;
      const isDanger = cl.contains('danger');
      const isStages = cl.contains('stages-card');
      const s = this.uiScale;
      const bw = Math.max(1, 2 * s);
      const drop = 6 * s;

      // Hard VCR box drop shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fillRect(r.left + drop, r.top + drop, r.width, r.height);

      ctx.fillStyle = isDanger
        ? 'rgba(48, 16, 28, 0.86)'
        : isStages
          ? 'rgba(10, 26, 76, 0.88)'
          : 'rgba(12, 31, 88, 0.78)';
      ctx.fillRect(r.left, r.top, r.width, r.height);

      ctx.strokeStyle = isDanger ? '#ff645c' : 'rgba(243, 246, 255, 0.82)';
      ctx.lineWidth = bw;
      ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);
      return;
    }

    if (cl.contains('primary-btn') || cl.contains('secondary-btn')) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0) return;
      const hovered = el.matches(':hover') || cl.contains('gp-focus');
      const isPrimary = cl.contains('primary-btn');
      const s = this.uiScale;
      const bw = Math.max(1, 2 * s);
      const drop = 3 * s;

      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(r.left + drop, r.top + drop, r.width, r.height);

      ctx.fillStyle = isPrimary
        ? hovered
          ? 'rgba(255, 226, 122, 0.34)'
          : 'rgba(243, 246, 255, 0.22)'
        : 'rgba(0, 0, 0, 0.32)';
      ctx.fillRect(r.left, r.top, r.width, r.height);

      ctx.strokeStyle = isPrimary
        ? hovered
          ? '#ffe27a'
          : '#f3f6ff'
        : hovered
          ? '#f3f6ff'
          : 'rgba(243, 246, 255, 0.54)';
      ctx.lineWidth = bw;
      ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);
      return;
    }

    if (
      cl.contains('stage-card') ||
      cl.contains('result-stat') ||
      cl.contains('online-channel-row') ||
      cl.contains('online-host-box') ||
      cl.contains('shop-offer-card') ||
      cl.contains('shop-owned-pill')
    ) {
      const r = el.getBoundingClientRect();
      if (r.width <= 0) return;
      const isCard = cl.contains('stage-card');
      const isLocked = isCard && cl.contains('locked');
      const hovered = isCard && !isLocked && (el.matches(':hover') || cl.contains('gp-focus'));
      const active = isCard && cl.contains('active');
      const bw = Math.max(1, 2 * this.uiScale);

      ctx.fillStyle = isLocked
        ? 'rgba(0, 0, 0, 0.24)'
        : active
          ? 'rgba(243, 246, 255, 0.20)'
          : 'rgba(0, 0, 0, 0.34)';
      ctx.fillRect(r.left, r.top, r.width, r.height);

      ctx.strokeStyle = isLocked
        ? 'rgba(243, 246, 255, 0.16)'
        : hovered
          ? '#ffe27a'
          : active
            ? '#f3f6ff'
            : 'rgba(243, 246, 255, 0.38)';
      ctx.lineWidth = bw;
      ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);
    }
  }

  private drawTextInput(input: HTMLInputElement, elapsed: number): void {
    const r = input.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const ctx = this.ctx;
    const focused = document.activeElement === input;
    const bw = Math.max(1, 2 * this.uiScale);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
    ctx.fillRect(r.left, r.top, r.width, r.height);
    ctx.strokeStyle = focused ? '#ffe27a' : 'rgba(243, 246, 255, 0.68)';
    ctx.lineWidth = bw;
    ctx.strokeRect(r.left + bw * 0.5, r.top + bw * 0.5, r.width - bw, r.height - bw);

    const typo = this.getTypo(input);
    const val = (input.value || '').toUpperCase().slice(0, 5);
    const blinkCursor = focused && val.length < 5 && Math.floor((elapsed % 0.9) / 0.45) === 0;
    const displayStr =
      val.length > 0
        ? blinkCursor
          ? `${val}_`
          : val
        : focused
          ? blinkCursor
            ? '_'
            : ''
          : (input.placeholder || 'CODE').toUpperCase();
    const textColor =
      val.length > 0 ? '#f3f6ff' : focused ? '#ffe27a' : 'rgba(232, 239, 255, 0.42)';

    ctx.save();
    ctx.font = `${typo.fontSize.toFixed(2)}px 'VCR OSD Mono', 'VT323', monospace, sans-serif`;
    ctx.textBaseline = 'middle';
    (ctx as unknown as { letterSpacing?: string }).letterSpacing = typo.letterSpacing;
    this.paintVcrString(
      ctx,
      displayStr,
      r.left + r.width * 0.5,
      r.top + r.height * 0.52,
      typo.fontSize,
      textColor,
      'center',
      null
    );
    ctx.restore();
  }

  private drawInlineSvg(svg: SVGSVGElement): void {
    const r = svg.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const vb = svg.viewBox.baseVal;
    const vbW = vb && vb.width > 0 ? vb.width : 110;
    const vbH = vb && vb.height > 0 ? vb.height : 80;
    const vbX = vb ? vb.x : -55;
    const vbY = vb ? vb.y : -40;

    const scale = Math.min(r.width / vbW, r.height / vbH);
    const ox = r.left + (r.width - vbW * scale) * 0.5 - vbX * scale;
    const oy = r.top + (r.height - vbH * scale) * 0.5 - vbY * scale;

    const ctx = this.ctx;
    ctx.save();

    const polys = svg.querySelectorAll('polygon');
    polys.forEach((poly) => {
      const ptsAttr = poly.getAttribute('points');
      if (!ptsAttr) return;
      const coords = ptsAttr
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (coords.length < 4) return;
      ctx.beginPath();
      for (let i = 0; i < coords.length; i += 2) {
        const px = ox + coords[i] * scale;
        const py = oy + coords[i + 1] * scale;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(180, 224, 240, 0.16)';
      ctx.fill();
      ctx.strokeStyle = '#f3f6ff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    });

    const circles = svg.querySelectorAll('circle');
    circles.forEach((c) => {
      const cx = ox + (parseFloat(c.getAttribute('cx') || '0') || 0) * scale;
      const cy = oy + (parseFloat(c.getAttribute('cy') || '0') || 0) * scale;
      const rad = Math.max(1.8, (parseFloat(c.getAttribute('r') || '3') || 3) * scale);
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = '#09122b';
      ctx.fill();
      ctx.strokeStyle = '#ffe27a';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    });

    ctx.restore();
  }

  private resolveTextColor(el: HTMLElement): { color: string; alpha: number } {
    const cl = el.classList;
    if (
      cl.contains('osd-status-badge') ||
      cl.contains('vcr-main-title') ||
      cl.contains('vcr-menu-item')
    ) {
      return { color: '#f3f6ff', alpha: 1 };
    }
    const btn = el.closest('button');
    if (btn && btn.classList.contains('locked')) {
      return { color: 'rgba(232, 239, 255, 0.42)', alpha: 0.72 };
    }
    if (btn && (btn.matches(':hover') || btn.classList.contains('gp-focus'))) {
      return { color: '#ffe27a', alpha: 1 };
    }

    if (cl.contains('low-lives')) {
      const blinkOn = Math.floor((this.lastElapsed % 0.7) / 0.35) === 0;
      return { color: '#ff645c', alpha: blinkOn ? 1 : 0.25 };
    }

    if (cl.contains('chips-col')) return { color: '#7cc8ff', alpha: 1 };
    if (cl.contains('mult-col')) return { color: '#ff6e66', alpha: 1 };
    if (cl.contains('rarity-uncommon')) return { color: '#5eead4', alpha: 1 };
    if (cl.contains('warn') || cl.contains('error')) return { color: '#ff645c', alpha: 1 };
    if (
      cl.contains('gold') ||
      cl.contains('cleared') ||
      cl.contains('rarity-rare') ||
      cl.contains('active-turn') ||
      cl.contains('online-ch-val') ||
      cl.contains('online-room-code') ||
      cl.contains('online-status')
    ) {
      return { color: '#ffe27a', alpha: 1 };
    }

    if (cl.contains('eyebrow')) {
      return { color: el.closest('.danger') ? '#ff645c' : '#ffe27a', alpha: 1 };
    }

    if (
      cl.contains('osd-tag') ||
      cl.contains('num') ||
      (cl.contains('osd-bars') && cl.contains('hot')) ||
      (el.id === 'hud-combo' && el.closest('#hud-combo-pill.hot')) ||
      (el.tagName === 'SPAN' && el.parentElement?.classList.contains('title'))
    ) {
      return { color: '#ffe27a', alpha: 1 };
    }

    if (cl.contains('osd-btn') || cl.contains('osd-btn-sm')) {
      return {
        color: cl.contains('active') ? '#f3f6ff' : 'rgba(232, 239, 255, 0.76)',
        alpha: 1,
      };
    }

    if (el.parentElement?.id === 'controls-hint') {
      return { color: 'rgba(243, 246, 255, 0.68)', alpha: 1 };
    }

    if (
      cl.contains('subtitle') ||
      cl.contains('osd-sep') ||
      cl.contains('osd-dim-line') ||
      cl.contains('osd-seed') ||
      cl.contains('osd-player-tag') ||
      cl.contains('osd-rogue-sub') ||
      cl.contains('shop-offer-desc') ||
      cl.contains('online-label') ||
      cl.contains('zone') ||
      cl.contains('label') ||
      el.parentElement?.classList.contains('osd-dim-line') ||
      el.parentElement?.classList.contains('osd-seed')
    ) {
      return { color: 'rgba(232, 239, 255, 0.76)', alpha: 1 };
    }

    return { color: '#f3f6ff', alpha: 1 };
  }

  private drawTextNode(
    textNode: Text,
    parentEl: HTMLElement,
    chromaGhost: { color: string; dx: number } | null
  ): void {
    const raw = textNode.nodeValue;
    if (!raw) return;
    const firstMatch = raw.search(/\S/);
    if (firstMatch === -1) return;
    let lastEnd = raw.length;
    while (lastEnd > firstMatch && /\s/.test(raw[lastEnd - 1])) {
      lastEnd--;
    }

    this.scratchRange.setStart(textNode, firstMatch);
    this.scratchRange.setEnd(textNode, lastEnd);
    const rects = this.scratchRange.getClientRects();
    if (rects.length === 0) return;

    const typo = this.getTypo(parentEl);
    const { color, alpha } = this.resolveTextColor(parentEl);
    const ctx = this.ctx;

    ctx.save();
    if (alpha < 1) ctx.globalAlpha *= alpha;
    ctx.font = `${typo.fontSize.toFixed(2)}px 'VCR OSD Mono', 'VT323', monospace, sans-serif`;
    ctx.textBaseline = 'middle';
    (ctx as unknown as { letterSpacing?: string }).letterSpacing = typo.letterSpacing;

    if (rects.length === 1) {
      const r = rects[0];
      if (r.width <= 0 || r.height <= 0) {
        ctx.restore();
        return;
      }
      const drawStr = raw.slice(firstMatch, lastEnd).replace(/\s+/g, ' ').toUpperCase();
      this.paintVcrString(
        ctx,
        drawStr,
        r.left,
        r.top + r.height * 0.52,
        typo.fontSize,
        color,
        'left',
        chromaGhost
      );
    } else {
      // Multi-line wrapped paragraph (e.g. Menu subtitle)
      const pRect = parentEl.getBoundingClientRect();
      const maxWidth = Math.max(80, pRect.width - typo.padX + 6);
      const words = raw.replace(/\s+/g, ' ').trim().toUpperCase().split(' ');
      const lines: string[] = [];
      let cur = '';
      for (const w of words) {
        const test = cur ? `${cur} ${w}` : w;
        if (cur && ctx.measureText(test).width > maxWidth) {
          lines.push(cur);
          cur = w;
        } else {
          cur = test;
        }
      }
      if (cur) lines.push(cur);

      const firstRect = rects[0];
      const stepY = rects.length > 1 ? rects[1].top - rects[0].top : typo.lineHeight;
      const anchorX =
        typo.textAlign === 'center'
          ? pRect.left + pRect.width * 0.5
          : typo.textAlign === 'right'
            ? pRect.right - typo.padX * 0.5
            : pRect.left + typo.padX * 0.5;

      for (let i = 0; i < lines.length; i++) {
        const cy = firstRect.top + i * stepY + firstRect.height * 0.52;
        this.paintVcrString(
          ctx,
          lines[i],
          anchorX,
          cy,
          typo.fontSize,
          color,
          typo.textAlign,
          chromaGhost
        );
      }
    }

    ctx.restore();
  }

  private paintVcrString(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    fontSize: number,
    color: string,
    align: CanvasTextAlign,
    chromaGhost: { color: string; dx: number } | null
  ): void {
    if (!text) return;
    ctx.textAlign = align;

    // 1. Hard VCR character-generator black drop shadow + outline (scaled proportionally to fontSize)
    const sh = Math.max(0.75, fontSize * 0.052);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.94)';
    ctx.fillText(text, x + sh, y + sh);

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
    ctx.lineWidth = Math.max(0.85, fontSize * 0.115);
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);

    // 2. Optional @derekjp sliced chromatic separation ghost
    if (chromaGhost) {
      ctx.fillStyle = chromaGhost.color;
      ctx.fillText(text, x + chromaGhost.dx, y);
    }

    // 3. Phosphor glyph fill
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  public dispose(): void {
    window.removeEventListener('resize', this.onResizeBound);
    this.setActive(false);
    this.texture.dispose();
  }
}
