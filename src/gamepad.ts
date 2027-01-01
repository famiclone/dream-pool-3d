/**
 * Hardware Controller & Retroid Pocket Gamepad Support + 2D Spatial Modal Focus Navigator.
 *
 * Supports W3C Standard Gamepads (Retroid Pocket Xbox & Retro controller modes, Android HID
 * D-Pad hat axes fallback, DualSense/Xbox/8BitDo) and keyboard 2D modal navigation.
 */

export interface GamepadSnapshot {
  connected: boolean;
  anyActivity: boolean;

  /** Deadzone-filtered Left Analog Stick (-1..1) */
  lx: number;
  ly: number;
  /** Deadzone-filtered Right Analog Stick (-1..1) */
  rx: number;
  ry: number;

  /** Raw held states */
  south: boolean;
  east: boolean;
  west: boolean;
  north: boolean;
  l1: boolean;
  r1: boolean;
  l2: boolean;
  r2: boolean;
  l2Val: number;
  r2Val: number;
  select: boolean;
  start: boolean;
  dpadUp: boolean;
  dpadDown: boolean;
  dpadLeft: boolean;
  dpadRight: boolean;

  /** Rising-edge single-frame presses */
  southJustPressed: boolean;
  southJustReleased: boolean;
  eastJustPressed: boolean;
  westJustPressed: boolean;
  northJustPressed: boolean;
  l1JustPressed: boolean;
  r1JustPressed: boolean;
  r2JustPressed: boolean;
  r2JustReleased: boolean;
  selectJustPressed: boolean;
  startJustPressed: boolean;
  l3JustPressed: boolean;
  r3JustPressed: boolean;

  /** Menu / Modal navigation pulses (D-Pad + Left Stick with initial delay & auto-repeat) */
  navUp: boolean;
  navDown: boolean;
  navLeft: boolean;
  navRight: boolean;
}

const STICK_DEADZONE = 0.18;
const TRIGGER_THRESHOLD = 0.25;
const NAV_AXIS_THRESHOLD = 0.52;
const NAV_REPEAT_INITIAL = 0.28;
const NAV_REPEAT_INTERVAL = 0.11;

function applyDeadzone(v: number, dz = STICK_DEADZONE): number {
  const av = Math.abs(v);
  if (av <= dz) return 0;
  const norm = Math.min(1, (av - dz) / (1 - dz));
  return Math.sign(v) * norm;
}

export class GamepadController {
  private prevBtns = new Array<boolean>(16).fill(false);
  private navDirX = 0;
  private navDirY = 0;
  private navRepeatTimerX = 0;
  private navRepeatTimerY = 0;
  private focusedEl: HTMLElement | null = null;
  private lastModalId = '';

  private readonly snap: GamepadSnapshot = {
    connected: false,
    anyActivity: false,
    lx: 0,
    ly: 0,
    rx: 0,
    ry: 0,
    south: false,
    east: false,
    west: false,
    north: false,
    l1: false,
    r1: false,
    l2: false,
    r2: false,
    l2Val: 0,
    r2Val: 0,
    select: false,
    start: false,
    dpadUp: false,
    dpadDown: false,
    dpadLeft: false,
    dpadRight: false,
    southJustPressed: false,
    southJustReleased: false,
    eastJustPressed: false,
    westJustPressed: false,
    northJustPressed: false,
    l1JustPressed: false,
    r1JustPressed: false,
    r2JustPressed: false,
    r2JustReleased: false,
    selectJustPressed: false,
    startJustPressed: false,
    l3JustPressed: false,
    r3JustPressed: false,
    navUp: false,
    navDown: false,
    navLeft: false,
    navRight: false,
  };

  constructor() {
    window.addEventListener('gamepadconnected', () => {
      this.snap.connected = true;
    });
  }

  public poll(dt: number): GamepadSnapshot {
    const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
    const btns = new Array<boolean>(16).fill(false);
    let lx = 0;
    let ly = 0;
    let rx = 0;
    let ry = 0;
    let l2Val = 0;
    let r2Val = 0;
    let anyConnected = false;

    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const gp = pads[i];
        if (!gp || !gp.connected) continue;
        anyConnected = true;

        for (let b = 0; b < 16 && b < gp.buttons.length; b++) {
          const btn = gp.buttons[b];
          if (!btn) continue;
          if (btn.pressed || btn.value > (b === 6 || b === 7 ? TRIGGER_THRESHOLD : 0.5)) {
            btns[b] = true;
          }
          if (b === 6) l2Val = Math.max(l2Val, btn.value || (btn.pressed ? 1 : 0));
          if (b === 7) r2Val = Math.max(r2Val, btn.value || (btn.pressed ? 1 : 0));
        }

        const ax0 = applyDeadzone(gp.axes[0] ?? 0);
        const ax1 = applyDeadzone(gp.axes[1] ?? 0);
        const ax2 = applyDeadzone(gp.axes[2] ?? 0);
        const ax3 = applyDeadzone(gp.axes[3] ?? 0);
        if (Math.hypot(ax0, ax1) > Math.hypot(lx, ly)) {
          lx = ax0;
          ly = ax1;
        }
        if (Math.hypot(ax2, ax3) > Math.hypot(rx, ry)) {
          rx = ax2;
          ry = ax3;
        }

        // Fallback for non-standard Android HID modes exposing D-Pad on axes[6]/axes[7]
        if (gp.mapping !== 'standard' && gp.axes.length >= 8) {
          const hatX = gp.axes[6] ?? 0;
          const hatY = gp.axes[7] ?? 0;
          if (hatX < -0.5) btns[14] = true;
          if (hatX > 0.5) btns[15] = true;
          if (hatY < -0.5) btns[12] = true;
          if (hatY > 0.5) btns[13] = true;
        }
      }
    }

    const s = this.snap;
    s.connected = anyConnected;
    s.lx = lx;
    s.ly = ly;
    s.rx = rx;
    s.ry = ry;
    s.l2Val = l2Val;
    s.r2Val = r2Val;

    s.south = btns[0];
    s.east = btns[1];
    s.west = btns[2];
    s.north = btns[3];
    s.l1 = btns[4];
    s.r1 = btns[5];
    s.l2 = btns[6];
    s.r2 = btns[7];
    s.select = btns[8];
    s.start = btns[9];
    s.dpadUp = btns[12];
    s.dpadDown = btns[13];
    s.dpadLeft = btns[14];
    s.dpadRight = btns[15];

    s.southJustPressed = btns[0] && !this.prevBtns[0];
    s.southJustReleased = !btns[0] && this.prevBtns[0];
    s.eastJustPressed = btns[1] && !this.prevBtns[1];
    s.westJustPressed = btns[2] && !this.prevBtns[2];
    s.northJustPressed = btns[3] && !this.prevBtns[3];
    s.l1JustPressed = btns[4] && !this.prevBtns[4];
    s.r1JustPressed = btns[5] && !this.prevBtns[5];
    s.r2JustPressed = btns[7] && !this.prevBtns[7];
    s.r2JustReleased = !btns[7] && this.prevBtns[7];
    s.selectJustPressed = btns[8] && !this.prevBtns[8];
    s.startJustPressed = btns[9] && !this.prevBtns[9];
    s.l3JustPressed = btns[10] && !this.prevBtns[10];
    s.r3JustPressed = btns[11] && !this.prevBtns[11];

    const wantX =
      btns[14] || lx < -NAV_AXIS_THRESHOLD ? -1 : btns[15] || lx > NAV_AXIS_THRESHOLD ? 1 : 0;
    const wantY =
      btns[12] || ly < -NAV_AXIS_THRESHOLD ? -1 : btns[13] || ly > NAV_AXIS_THRESHOLD ? 1 : 0;

    s.navLeft = false;
    s.navRight = false;
    s.navUp = false;
    s.navDown = false;

    if (wantX === 0) {
      this.navDirX = 0;
      this.navRepeatTimerX = 0;
    } else if (wantX !== this.navDirX) {
      this.navDirX = wantX;
      this.navRepeatTimerX = NAV_REPEAT_INITIAL;
      if (wantX < 0) s.navLeft = true;
      else s.navRight = true;
    } else {
      this.navRepeatTimerX -= dt;
      if (this.navRepeatTimerX <= 0) {
        this.navRepeatTimerX += NAV_REPEAT_INTERVAL;
        if (wantX < 0) s.navLeft = true;
        else s.navRight = true;
      }
    }

    if (wantY === 0) {
      this.navDirY = 0;
      this.navRepeatTimerY = 0;
    } else if (wantY !== this.navDirY) {
      this.navDirY = wantY;
      this.navRepeatTimerY = NAV_REPEAT_INITIAL;
      if (wantY < 0) s.navUp = true;
      else s.navDown = true;
    } else {
      this.navRepeatTimerY -= dt;
      if (this.navRepeatTimerY <= 0) {
        this.navRepeatTimerY += NAV_REPEAT_INTERVAL;
        if (wantY < 0) s.navUp = true;
        else s.navDown = true;
      }
    }

    let activity = Math.hypot(lx, ly) > 0.05 || Math.hypot(rx, ry) > 0.05;
    for (let b = 0; b < 16; b++) {
      if (btns[b]) activity = true;
      this.prevBtns[b] = btns[b];
    }
    s.anyActivity = activity;

    return s;
  }

  public clearModalFocus(): void {
    if (this.focusedEl) {
      this.focusedEl.classList.remove('gp-focus');
      this.focusedEl = null;
    }
    this.lastModalId = '';
  }

  private getActiveModalRoot(): HTMLElement | null {
    // Priority order from topmost submodal down to active result/shop/pause screen
    const ids = [
      'overlay-online',
      'overlay-stages',
      'overlay-pause',
      'overlay-shop',
      'overlay-clear',
      'overlay-gameover',
    ];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && el.classList.contains('visible')) return el;
    }
    return null;
  }

  private collectModalControls(modal: HTMLElement): HTMLElement[] {
    const raw = modal.querySelectorAll<HTMLElement>(
      'button:not(.hidden):not([disabled]), input:not(.hidden):not([disabled])'
    );
    const out: HTMLElement[] = [];
    for (let i = 0; i < raw.length; i++) {
      const el = raw[i];
      if (el.closest('.hidden')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push(el);
      }
    }
    return out;
  }

  public hasOpenFocusableModal(): boolean {
    return this.getActiveModalRoot() !== null;
  }

  /** Ensures a default control is highlighted when navigating an open modal via gamepad/D-pad. */
  public ensureModalFocus(): HTMLElement | null {
    const modal = this.getActiveModalRoot();
    if (!modal) {
      this.clearModalFocus();
      return null;
    }
    const controls = this.collectModalControls(modal);
    if (controls.length === 0) {
      this.clearModalFocus();
      return null;
    }

    if (modal.id !== this.lastModalId || !this.focusedEl || !controls.includes(this.focusedEl)) {
      if (this.focusedEl) this.focusedEl.classList.remove('gp-focus');
      this.lastModalId = modal.id;
      const preferred =
        controls.find((c) => c.classList.contains('active')) ??
        controls.find((c) => c.classList.contains('primary-btn')) ??
        controls[0];
      this.focusedEl = preferred;
      this.focusedEl.classList.add('gp-focus');
    }

    return this.focusedEl;
  }

  /** Moves 2D spatial `.gp-focus` inside the active modal (`dx, dy` in `{-1, 0, 1}`). Returns true if focus moved. */
  public moveModalFocus(dx: number, dy: number): boolean {
    const modal = this.getActiveModalRoot();
    if (!modal) return false;
    const controls = this.collectModalControls(modal);
    if (controls.length === 0) return false;

    const current = this.ensureModalFocus();
    if (!current) return false;

    const cr = current.getBoundingClientRect();
    const cx = cr.left + cr.width * 0.5;
    const cy = cr.top + cr.height * 0.5;

    let best: HTMLElement | null = null;
    let bestScore = Infinity;

    for (const cand of controls) {
      if (cand === current) continue;
      const r = cand.getBoundingClientRect();
      const px = r.left + r.width * 0.5;
      const py = r.top + r.height * 0.5;
      const vx = px - cx;
      const vy = py - cy;

      const along = vx * dx + vy * dy;
      if (along <= 4) continue;
      const perp = Math.abs(vx * dy - vy * dx);
      // Weight perpendicular offset stronger so grid columns & rows snap predictably
      const score = along + perp * 2.65;
      if (score < bestScore) {
        bestScore = score;
        best = cand;
      }
    }

    if (!best) return false;

    current.classList.remove('gp-focus');
    this.focusedEl = best;
    best.classList.add('gp-focus');
    best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  /** Activates the currently `.gp-focus`ed modal control. Returns true if an action was triggered. */
  public activateModalFocus(): boolean {
    const target = this.ensureModalFocus();
    if (!target) return false;
    if (target instanceof HTMLInputElement) {
      if (document.activeElement === target) {
        target.blur();
      } else {
        target.focus();
      }
      return true;
    }
    target.click();
    return true;
  }
}
