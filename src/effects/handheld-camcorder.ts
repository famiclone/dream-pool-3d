import * as THREE from 'three';
import type { EffectDescriptor, LifecycleEffect } from './types';

export interface HandheldCameraSample {
  /** World-space position sway offset */
  posOffset: THREE.Vector3;
  /** Angular look offsets in radians */
  pitchOffset: number;
  yawOffset: number;
  rollOffset: number;
  /** Resulting PerspectiveCamera vertical FOV in degrees */
  fov: number;
  /** Current effective zoom multiplier (e.g. 1.0x .. 3.0x) */
  zoom: number;
  /** Total signed zoom velocity (manual + auto) */
  zoomVelocity: number;
  /** Signed zoom velocity driven ONLY by manual player input (for zoom servo SFX) */
  userZoomVelocity: number;
  /** Normalized lens motor speed (0..1) for servo sound & autofocus hunt */
  motorActivity: number;
}

/**
 * Effect: Handheld VHS Camcorder Rig (Motorized Optical Zoom + Autofocus Hunt + Organic Hand Sway)
 *
 * Simulates a 1990s Hi-8 handheld camcorder operator:
 * - Motorized rocker zoom (`0.85x` Wide .. `3.0x` Telephoto) with constant-rate servo glide,
 *   mechanical stop inertia, and subtle contrast-autofocus hunting micro-pulse.
 * - Autonomous operator zoom framing on room entry, pocketed balls, and scratches.
 * - Multi-harmonic human handheld sway (breathing, wrist micro-tremor, Dutch horizon roll)
 *   that naturally amplifies at telephoto zoom and steadies slightly while charging a shot.
 */
export class HandheldCamcorderEffect implements LifecycleEffect {
  public readonly meta: EffectDescriptor = {
    id: 'handheld-vhs-camcorder',
    name: 'Handheld VHS Camcorder Zoom & Shake',
    category: 'hybrid',
    description:
      'Motorized Hi-8 optical FOV zoom with autofocus hunt, viewfinder W/T zoom bar OSD, and multi-frequency handheld camera sway/roll.',
  };

  private active = true;
  private readonly baseFov = 45;

  // Zoom state (1.0 = standard 45deg lens)
  private userZoom = 1.0;
  private currentUserZoom = 1.0;
  private userZoomVelocity = 0;
  private introZoom = 0;
  private targetAutoZoom = 0;
  private autoZoom = 0;
  private autoZoomDecayTimer = 0;
  private currentZoom = 1.0;
  private zoomVelocity = 0;
  private focusHuntTimer = 0;
  private focusHuntAmp = 0;

  // Shake state
  private time = 0;
  private steadyFactor = 1.0; // 1.0 = normal, lower = steadied while aiming/charging
  private joltAmp = 0;
  private stepBumpTimer = 2.5;
  private stepBumpAmp = 0;

  // Viewfinder OSD DOM refs
  private elOsd: HTMLElement | null = null;
  private elMarker: HTMLElement | null = null;
  private elLabel: HTMLElement | null = null;
  private osdVisibleTimer = 0;

  private readonly sampleOut: HandheldCameraSample = {
    posOffset: new THREE.Vector3(),
    pitchOffset: 0,
    yawOffset: 0,
    rollOffset: 0,
    fov: 45,
    zoom: 1.0,
    zoomVelocity: 0,
    userZoomVelocity: 0,
    motorActivity: 0,
  };

  public bindDOM(): void {
    this.elOsd = document.getElementById('vhs-zoom-osd');
    this.elMarker = document.getElementById('vhs-zoom-marker');
    this.elLabel = document.getElementById('vhs-zoom-val');
  }

  public isActive(): boolean {
    return this.active;
  }

  public setActive(active: boolean): void {
    this.active = active;
    if (!active && this.elOsd) {
      this.elOsd.classList.remove('visible');
    }
  }

  /** Adjusts how much the virtual cameraman steadies their hands (e.g. holding breath while charging). */
  public setSteadiness(factor: number): void {
    this.steadyFactor = factor;
  }

  /** Player mouse-wheel or rocker-key zoom input (`delta > 0` zooms out toward W, `delta < 0` zooms in toward T). */
  public addRockerZoom(wheelDeltaY: number): void {
    const step = -wheelDeltaY * 0.0014;
    this.userZoom = THREE.MathUtils.clamp(this.userZoom + step, 0.85, 3.0);
    this.osdVisibleTimer = 1.75;
  }

  /** Continuous keyboard rocker zoom (`dir = +1` Telephoto in, `dir = -1` Wide out). */
  public driveRockerKey(dir: 1 | -1, dt: number): void {
    this.userZoom = THREE.MathUtils.clamp(this.userZoom + dir * dt * 1.15, 0.85, 3.0);
    this.osdVisibleTimer = 1.75;
  }

  /** Operator framing zoom when entering a room: starts slightly zoomed in and pulls back to wide (silent). */
  public triggerIntroZoom(): void {
    if (!this.active) return;
    this.introZoom = 0.36;
    this.targetAutoZoom = 0;
    this.autoZoom = 0;
    this.focusHuntTimer = 0.42;
    this.focusHuntAmp = 0.7;
    this.osdVisibleTimer = 1.6;
  }

  /** Subtle operator reaction push-in when a ball drops or a hard break scatters the rack. */
  public triggerActionZoom(amount = 0.2, holdSec = 0.9): void {
    if (!this.active) return;
    this.targetAutoZoom = Math.min(0.65, Math.max(this.targetAutoZoom, amount));
    this.autoZoomDecayTimer = Math.max(this.autoZoomDecayTimer, holdSec);
    this.osdVisibleTimer = 1.5;
  }

  /** Sudden camcorder jolt + unsteady panic zoom when the white cue ball falls into a drain. */
  public triggerPanicZoom(): void {
    if (!this.active) return;
    this.targetAutoZoom = 0.48;
    this.autoZoomDecayTimer = 0.85;
    this.joltAmp = Math.max(this.joltAmp, 1.0);
    this.focusHuntTimer = 0.55;
    this.focusHuntAmp = 1.0;
    this.osdVisibleTimer = 1.8;
  }

  public addImpactJolt(intensity: number): void {
    if (!this.active) return;
    this.joltAmp = Math.max(this.joltAmp, intensity * 0.45);
  }

  public sample(dt: number): HandheldCameraSample {
    this.time += dt;

    // 1. Decay autonomous operator zooms (introZoom & autoZoom) silently
    this.introZoom *= Math.exp(-dt * 3.2);
    if (this.introZoom < 0.002) this.introZoom = 0;

    if (this.autoZoomDecayTimer > 0) {
      this.autoZoomDecayTimer -= dt;
    } else {
      this.targetAutoZoom = THREE.MathUtils.lerp(
        this.targetAutoZoom,
        0,
        1 - Math.exp(-dt * 2.2)
      );
      if (this.targetAutoZoom < 0.004) this.targetAutoZoom = 0;
    }
    this.autoZoom = THREE.MathUtils.lerp(
      this.autoZoom,
      this.targetAutoZoom,
      1 - Math.exp(-dt * 4.5)
    );

    // 2. Manual player motorized servo zoom glide (drives zoom SFX exclusively)
    const maxServoSpeed = 1.65;
    const userDiff = this.userZoom - this.currentUserZoom;
    const targetUserVel = THREE.MathUtils.clamp(userDiff * 7.5, -maxServoSpeed, maxServoSpeed);
    const prevVel = this.userZoomVelocity;
    this.userZoomVelocity = THREE.MathUtils.lerp(
      this.userZoomVelocity,
      targetUserVel,
      1 - Math.exp(-dt * 14)
    );
    this.currentUserZoom += this.userZoomVelocity * dt;
    if (Math.abs(this.userZoom - this.currentUserZoom) < 0.0008 && Math.abs(this.userZoomVelocity) < 0.01) {
      this.currentUserZoom = this.userZoom;
      this.userZoomVelocity = 0;
    }

    const prevTotalZoom = this.currentZoom;
    this.currentZoom = THREE.MathUtils.clamp(
      this.currentUserZoom + this.autoZoom + this.introZoom,
      0.85,
      3.15
    );
    this.zoomVelocity = dt > 1e-5 ? (this.currentZoom - prevTotalZoom) / dt : 0;

    const motorActivity = THREE.MathUtils.clamp(
      Math.abs(this.userZoomVelocity) / maxServoSpeed,
      0,
      1
    );

    // Trigger subtle contrast-autofocus hunting pulse right when a fast manual zoom stops
    if (Math.abs(prevVel) > 0.28 && Math.abs(this.userZoomVelocity) <= 0.28) {
      this.focusHuntTimer = 0.34;
      this.focusHuntAmp = Math.min(1, Math.abs(prevVel) * 0.7);
    }

    let huntFovWobble = 0;
    if (this.focusHuntTimer > 0) {
      this.focusHuntTimer = Math.max(0, this.focusHuntTimer - dt);
      const env = this.focusHuntTimer / 0.45;
      huntFovWobble = Math.sin(this.time * 26) * 0.42 * env * this.focusHuntAmp;
    }

    // Optical zoom converts multiplier -> vertical FOV via pinhole tangent formula
    const baseTan = Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5));
    const zoomedFov =
      THREE.MathUtils.radToDeg(2 * Math.atan(baseTan / Math.max(0.5, this.currentZoom))) +
      huntFovWobble;

    // Update Viewfinder W/T OSD zoom indicator
    if (motorActivity > 0.04) {
      this.osdVisibleTimer = Math.max(this.osdVisibleTimer, 1.1);
    }
    if (this.osdVisibleTimer > 0) {
      this.osdVisibleTimer = Math.max(0, this.osdVisibleTimer - dt);
    }
    this.updateOSD();

    if (!this.active) {
      this.sampleOut.posOffset.set(0, 0, 0);
      this.sampleOut.pitchOffset = 0;
      this.sampleOut.yawOffset = 0;
      this.sampleOut.rollOffset = 0;
      this.sampleOut.fov = zoomedFov;
      this.sampleOut.zoom = this.currentZoom;
      this.sampleOut.zoomVelocity = this.zoomVelocity;
      this.sampleOut.userZoomVelocity = this.userZoomVelocity;
      this.sampleOut.motorActivity = motorActivity;
      return this.sampleOut;
    }

    // 3. Organic Multi-Harmonic Handheld Shake & Horizon Roll
    // Telephoto zoom naturally magnifies angular hand tremor (just like a real camcorder!)
    const teleMagnification = 0.75 + Math.pow(this.currentZoom, 0.85) * 0.42;
    const amp = this.steadyFactor;

    // Occasional subtle operator footstep / grip shift every 3.5..7s
    this.stepBumpTimer -= dt;
    if (this.stepBumpTimer <= 0) {
      this.stepBumpTimer = 3.4 + Math.random() * 4.2;
      this.stepBumpAmp = 0.45 + Math.random() * 0.55;
    }
    this.stepBumpAmp *= Math.exp(-5.5 * dt);
    this.joltAmp *= Math.exp(-9.5 * dt);

    const t = this.time;

    // Slow body breathing + weight sway (world meters)
    const breatheX =
      (Math.sin(t * 1.15) * 0.055 + Math.sin(t * 2.45 + 1.3) * 0.018) * amp;
    const breatheY =
      (Math.sin(t * 1.62 + 0.5) * 0.048 +
        Math.cos(t * 3.35) * 0.014 -
        this.stepBumpAmp * 0.045) *
      amp;
    const breatheZ =
      (Math.cos(t * 0.94 + 2.1) * 0.045 + Math.sin(t * 2.1) * 0.015) * amp;

    // Wrist micro-tremor & jolt (radians)
    const tremorPitch =
      (Math.sin(t * 2.85 + 0.4) * 0.0042 +
        Math.sin(t * 6.4 + 1.7) * 0.0017 +
        Math.sin(t * 13.5) * 0.00065 * (0.4 + this.joltAmp * 3)) *
      amp *
      teleMagnification;

    const tremorYaw =
      (Math.cos(t * 2.25 + 1.1) * 0.0046 +
        Math.sin(t * 5.7 + 2.9) * 0.0018 +
        Math.cos(t * 11.8) * 0.0006 * (0.4 + this.joltAmp * 3)) *
      amp *
      teleMagnification;

    // Signature handheld Dutch roll (horizon tilt +-0.4..0.9 deg)
    const roll =
      (Math.sin(t * 1.38 + 0.8) * 0.0085 +
        Math.sin(t * 3.7 + 2.2) * 0.0032 +
        this.stepBumpAmp * 0.006 * Math.sin(t * 9.0) +
        this.joltAmp * 0.016 * Math.cos(t * 17.0)) *
      amp;

    this.sampleOut.posOffset.set(breatheX, breatheY, breatheZ);
    this.sampleOut.pitchOffset = tremorPitch;
    this.sampleOut.yawOffset = tremorYaw;
    this.sampleOut.rollOffset = roll;
    this.sampleOut.fov = zoomedFov;
    this.sampleOut.zoom = this.currentZoom;
    this.sampleOut.zoomVelocity = this.zoomVelocity;
    this.sampleOut.userZoomVelocity = this.userZoomVelocity;
    this.sampleOut.motorActivity = motorActivity;
    return this.sampleOut;
  }

  private updateOSD(): void {
    if (!this.elOsd || !this.elMarker || !this.elLabel) return;
    const show = this.active && this.osdVisibleTimer > 0.01;
    this.elOsd.classList.toggle('visible', show);
    if (!show) return;

    const norm = THREE.MathUtils.clamp((this.currentZoom - 0.85) / (3.0 - 0.85), 0, 1);
    this.elMarker.style.left = `${(norm * 100).toFixed(1)}%`;
    this.elLabel.textContent = `${this.currentZoom.toFixed(1)}x`;
  }

  public dispose(): void {
    this.active = false;
  }
}
