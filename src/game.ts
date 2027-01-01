import { SoundEngine } from './audio';
import { EffectsLibrary } from './effects';
import type { CueTapeFrame, RewindBallTrack } from './effects/vhs-pause-rewind';
import { TABLES, tableToSvg } from './levels';
import {
  clearRoomCodeFromUrl,
  MultiplayerSession,
  type NetMessage,
  type PlayerNum,
  readRoomCodeFromUrl,
  type RewindLandingSpot,
  sanitizeRoomCode,
  type SerializedBallPose,
} from './multiplayer';
import {
  computeShotPreview,
  createBallsForTable,
  findSafeBallSpot,
  MAX_SHOT_SPEED,
  stepPhysics,
} from './physics';
import { randomSeed } from './procgen';
import { PoolScene } from './scene';
import type { BallState, CameraMode, GamePhase, PhysicsEvent, TableDef, Vec2 } from './types';

const FIXED_PHYSICS_DT = 1 / 120;

export class LunarPoolGame {
  private scene: PoolScene;
  private effects: EffectsLibrary;
  private audio = new SoundEngine();
  private mp = new MultiplayerSession();

  private phase: GamePhase = 'menu';
  private paused = false;
  private mainMenuIdx = 0;
  private stageIndex = 0;
  private table: TableDef = TABLES[0];
  private balls: BallState[] = [];

  // Online 1v1 Duel state
  private onlineMatchActive = false;
  private onlineLobbyStageIdx = 0;
  private onlineTurn: PlayerNum = 1;
  private activeShooter: PlayerNum = 1;
  private nextStarter: PlayerNum = 1;
  private p1Balls = 0;
  private p2Balls = 0;
  private remoteAimTarget: Vec2 = { x: 1, z: 0 };
  private remotePowerTarget = 0;
  private remoteCharging = false;
  private lastAimBroadcastMs = 0;
  private physicsAccum = 0;
  private passiveSettleWaitTimer = 0;
  private pendingRemoteSettle: Extract<NetMessage, { type: 'shot_settle' }> | null = null;
  private pendingRemoteRewind: Extract<NetMessage, { type: 'shot_rewind' }> | null = null;
  private peerDisconnectedInMatch = false;

  // Gameplay state
  private score = 0;
  private shots = 0;
  private missedShots = 0;
  private combo = 0;
  private lives = 3;
  private friction = TABLES[0].defaultFriction;

  // Aiming & charging state
  private aimDir: Vec2 = { x: 1, z: 0 };
  private power = 0;
  private strikeTimer = 0;
  private spaceCharging = false;
  private spaceChargeDir = 1;
  private pointerDown = false;
  private pointerRight = false;
  private dragStartTable: Vec2 | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Recorded ball paths for VHS pause + multi-ball rewind on scratch
  private shotTapeHistory = new Map<number, CueTapeFrame[]>();
  private shotPocketedIds = new Set<number>();
  private currentRewindDuration = 0.92;
  private scratchDropTimer = -1;

  // Shot outcome tracking
  private shotPocketed: number[] = [];
  private shotScratched = false;

  // Keyboard fine aim
  private keys = new Set<string>();

  // Loop & tape timer
  private rafId = 0;
  private lastTime = 0;
  private tapeSec = 0;

  // Minimal VCR OSD status badge (PLAY / WAIT / PAUSE / REW) + Online 1v1 top-right score
  private elOsdStatus = document.getElementById('osd-status')!;
  private elOsdOnlineHud = document.getElementById('osd-online-hud')!;
  private elOsdP1Score = document.getElementById('osd-p1-score')!;
  private elOsdP2Score = document.getElementById('osd-p2-score')!;
  private elOsdOnlineSub = document.getElementById('osd-online-sub')!;

  private elOverlayMenu = document.getElementById('overlay-menu')!;
  private elMainMenuItems = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#main-menu-list .vcr-menu-item')
  );
  private elOverlayOnline = document.getElementById('overlay-online')!;
  private elOnlineChannelName = document.getElementById('online-channel-name')!;
  private elOnlineRoomCode = document.getElementById('online-room-code')!;
  private elOnlineShareActions = document.getElementById('online-share-actions')!;
  private elOnlineCodeInput = document.getElementById('online-code-input') as HTMLInputElement;
  private elOnlineStatus = document.getElementById('online-status')!;
  private elOverlayPause = document.getElementById('overlay-pause')!;
  private elPauseSubtitle = document.getElementById('pause-subtitle')!;
  private elBtnPauseRestart = document.getElementById('btn-pause-restart')!;
  private elBtnPauseStages = document.getElementById('btn-pause-stages')!;
  private elOverlayStages = document.getElementById('overlay-stages')!;
  private elOverlayClear = document.getElementById('overlay-clear')!;
  private elOverlayGameover = document.getElementById('overlay-gameover')!;
  private elStagesGrid = document.getElementById('stages-grid')!;
  private elClearStats = document.getElementById('clear-stats')!;
  private elClearTitle = document.getElementById('clear-title')!;
  private elClearEyebrow = document.getElementById('clear-eyebrow')!;
  private elGameoverStats = document.getElementById('gameover-stats')!;
  private elBtnNextStage = document.getElementById('btn-next-stage')!;
  private elBtnReplayStage = document.getElementById('btn-replay-stage')!;

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new PoolScene(canvas);
    this.effects = new EffectsLibrary(this.scene.postfx);
    this.scene.onMenuCameraCut = () => {
      this.effects.vhsSampler.triggerOneShot('ambient', 0.16, 0.55, 0.48);
    };
    this.effects.camcorder.bindDOM();
    this.buildStagePicker();
    this.bindMultiplayerCallbacks();
    this.loadStage(0, true);
    this.bindUI(canvas);
    this.checkAutoJoinInviteUrl();
    this.lastTime = performance.now();
    this.loop(this.lastTime);
  }

  private isMyTurn(): boolean {
    if (!this.onlineMatchActive) return true;
    if (this.peerDisconnectedInMatch) return false;
    return this.onlineTurn === this.mp.localPlayer;
  }

  private isSubModalOpen(): boolean {
    return (
      this.elOverlayStages.classList.contains('visible') ||
      this.elOverlayOnline.classList.contains('visible')
    );
  }

  private getCueBall(): BallState | undefined {
    return this.balls.find((b) => b.isCue);
  }

  private remainingObjectBalls(): number {
    return this.balls.filter((b) => !b.isCue && b.active).length;
  }

  private loadStage(index: number, keepMenu = false, explicitSeed?: number): void {
    this.setPaused(false);
    this.stageIndex = (index + TABLES.length) % TABLES.length;
    this.table = TABLES[this.stageIndex];
    this.balls = createBallsForTable(this.table);
    this.shots = 0;
    this.missedShots = 0;
    this.combo = 0;
    this.power = 0;
    this.physicsAccum = 0;
    this.passiveSettleWaitTimer = 0;
    this.spaceCharging = false;
    this.pointerDown = false;
    this.dragStartTable = null;
    this.shotTapeHistory.clear();
    this.shotPocketedIds.clear();
    this.scratchDropTimer = -1;
    this.effects.vhsRewind.cancel();
    this.audio.stopVhsRewind();

    const seed = explicitSeed ?? randomSeed();
    this.friction = this.table.defaultFriction;

    const cue = this.getCueBall();
    const firstObj = this.balls.find((b) => !b.isCue);
    if (cue && firstObj) {
      const dx = firstObj.x - cue.x;
      const dz = firstObj.z - cue.z;
      const l = Math.hypot(dx, dz) || 1;
      this.aimDir = { x: dx / l, z: dz / l };
    } else {
      this.aimDir = { x: 1, z: 0 };
    }
    this.remoteAimTarget = { ...this.aimDir };
    this.remotePowerTarget = 0;
    this.remoteCharging = false;

    this.scene.loadTable(this.table, this.balls, seed);
    this.audio.setLocationAcoustics(this.table.theme.biome, this.table.id, seed);
    if (!keepMenu) {
      this.effects.camcorder.triggerIntroZoom();
      this.effects.triggerRoomRerollGlitch();
    }
    this.setPhase(keepMenu ? 'menu' : 'aiming');
    this.updateHUD();
    this.highlightStageCard();
  }

  private blurActiveElement(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      active.blur();
    }
  }

  private setPhase(phase: GamePhase): void {
    this.phase = phase;
    if (phase === 'menu' || phase === 'stage_clear' || phase === 'game_over') {
      this.paused = false;
      this.elOverlayPause.classList.remove('visible');
    }
    if (phase !== 'menu' && phase !== 'stage_clear' && phase !== 'game_over') {
      this.blurActiveElement();
    }
    const inHud = phase !== 'menu';
    this.elOsdStatus.classList.toggle('hidden', !inHud);

    this.elOverlayMenu.classList.toggle('visible', phase === 'menu');
    this.elOverlayClear.classList.toggle('visible', phase === 'stage_clear');
    this.elOverlayGameover.classList.toggle('visible', phase === 'game_over');
    this.syncMenuOrPauseEffects();
    this.updateHUD();
  }

  private setPaused(next: boolean): void {
    if (
      this.phase === 'menu' ||
      this.phase === 'stage_clear' ||
      this.phase === 'game_over' ||
      this.phase === 'scratch_vhs'
    ) {
      this.paused = false;
    } else {
      this.paused = next;
    }

    if (this.paused) {
      this.pointerDown = false;
      this.spaceCharging = false;
      this.elPauseSubtitle.textContent = this.onlineMatchActive
        ? `ONLINE 1V1 • ROOM ${this.mp.roomCode}`
        : `${this.table.zoneCode} • ${this.table.name}`;
      this.elBtnPauseRestart.classList.toggle('hidden', this.onlineMatchActive);
      this.elBtnPauseStages.classList.toggle('hidden', this.onlineMatchActive);
    } else {
      this.blurActiveElement();
    }

    this.elOverlayPause.classList.toggle('visible', this.paused);
    this.syncMenuOrPauseEffects();
  }

  private togglePause(): void {
    if (
      this.phase === 'menu' ||
      this.phase === 'stage_clear' ||
      this.phase === 'game_over' ||
      this.phase === 'scratch_vhs'
    )
      return;
    this.setPaused(!this.paused);
  }

  private syncMenuOrPauseEffects(): void {
    const rewindStage = this.effects.vhsRewind.getStage();
    const isVhsPause = this.phase === 'scratch_vhs' && rewindStage === 'pausing';
    const isVhsRew = this.phase === 'scratch_vhs' && rewindStage === 'rewinding';
    const isPausedState = this.paused || isVhsPause;
    const isTextGlitch = this.phase === 'menu' || isPausedState;
    const isOverlayScreen =
      isTextGlitch || this.phase === 'stage_clear' || this.phase === 'game_over';

    this.elOsdStatus.textContent = isVhsRew
      ? 'REW'
      : isPausedState
        ? 'PAUSE'
        : this.onlineMatchActive && !this.isMyTurn()
          ? 'WAIT'
          : 'PLAY';

    this.effects.setOverlayState(isTextGlitch, isOverlayScreen);
  }

  private updateHUD(): void {
    const showOnline = this.onlineMatchActive && this.phase !== 'menu';
    this.elOsdOnlineHud.classList.toggle('hidden', !showOnline);
    if (showOnline) {
      this.elOsdP1Score.textContent = `P1 ${String(this.p1Balls).padStart(2, '0')}`;
      this.elOsdP2Score.textContent = `${String(this.p2Balls).padStart(2, '0')} P2`;
      this.elOsdP1Score.classList.toggle('active-turn', this.onlineTurn === 1);
      this.elOsdP2Score.classList.toggle('active-turn', this.onlineTurn === 2);

      if (this.peerDisconnectedInMatch) {
        this.elOsdOnlineSub.textContent = 'OPPONENT LEFT // ESC FOR MENU';
        this.elOsdOnlineSub.classList.add('warn');
      } else {
        const turnInfo = this.isMyTurn() ? 'YOUR SHOT' : `P${this.onlineTurn} TURN`;
        this.elOsdOnlineSub.textContent = `YOU P${this.mp.localPlayer} • ${turnInfo}`;
        this.elOsdOnlineSub.classList.remove('warn');
      }
    }
    this.syncMenuOrPauseEffects();
  }

  private serializeBalls(): SerializedBallPose[] {
    return this.balls.map((b) => ({
      id: b.id,
      x: b.x,
      y: b.y,
      z: b.z,
      active: b.active,
    }));
  }

  private applySerializedBalls(poses: SerializedBallPose[]): void {
    for (const p of poses) {
      const b = this.balls.find((ball) => ball.id === p.id);
      if (!b) continue;
      b.x = p.x;
      b.y = p.y;
      b.z = p.z;
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.spinX = 0;
      b.spinZ = 0;
      b.active = p.active;
      b.pocketing = false;
      b.pocketId = null;
      b.pocketCenter = null;
      b.pocketTimer = 0;
    }
  }

  private refreshOnlineLobbyUI(): void {
    const t = TABLES[this.onlineLobbyStageIdx];
    this.elOnlineChannelName.textContent = `CH${String(this.onlineLobbyStageIdx + 1).padStart(
      2,
      '0'
    )} ${t.name}`;
    const hasHostCode =
      this.mp.role === 'host' &&
      this.mp.roomCode.length === 5 &&
      (this.mp.state === 'waiting_guest' || this.mp.state === 'creating');
    this.elOnlineRoomCode.textContent = hasHostCode ? this.mp.roomCode : '-----';
    this.elOnlineShareActions.classList.toggle('hidden', this.mp.state !== 'waiting_guest');
    this.elOnlineStatus.textContent = this.mp.statusText;
    this.elOnlineStatus.classList.toggle('error', this.mp.state === 'error');
  }

  private checkAutoJoinInviteUrl(): void {
    const code = readRoomCodeFromUrl();
    if (!code) return;
    clearRoomCodeFromUrl();
    this.elOnlineCodeInput.value = code;
    this.elOverlayOnline.classList.add('visible');
    this.refreshOnlineLobbyUI();
    this.mp.joinRoom(code);
  }

  private startOnlineMatch(stageIdx: number, seed: number, startingTurn: PlayerNum): void {
    this.elOverlayOnline.classList.remove('visible');
    this.elOverlayStages.classList.remove('visible');
    this.elOverlayClear.classList.remove('visible');
    this.elOverlayGameover.classList.remove('visible');
    this.onlineMatchActive = true;
    this.peerDisconnectedInMatch = false;
    this.onlineLobbyStageIdx = (stageIdx + TABLES.length) % TABLES.length;
    this.onlineTurn = startingTurn;
    this.activeShooter = startingTurn;
    this.p1Balls = 0;
    this.p2Balls = 0;
    this.lives = 99;
    this.pendingRemoteSettle = null;
    this.pendingRemoteRewind = null;
    this.loadStage(this.onlineLobbyStageIdx, false, seed);
    this.elBtnReplayStage.textContent = 'REMATCH';
    this.updateHUD();
  }

  private leaveOnlineToMenu(): void {
    if (this.onlineMatchActive || this.mp.state !== 'idle') {
      this.mp.disconnect(true);
    }
    this.onlineMatchActive = false;
    this.peerDisconnectedInMatch = false;
    this.pendingRemoteSettle = null;
    this.pendingRemoteRewind = null;
    this.elBtnReplayStage.textContent = 'REPLAY';
    this.setPaused(false);
    this.setPhase('menu');
    this.refreshOnlineLobbyUI();
  }

  private bindMultiplayerCallbacks(): void {
    this.mp.onStateChange = () => {
      this.refreshOnlineLobbyUI();
    };

    this.mp.onPeerConnected = (role) => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (role === 'host') {
        const seed = randomSeed();
        const starter = this.nextStarter;
        this.nextStarter = starter === 1 ? 2 : 1;
        this.mp.send({
          type: 'match_start',
          stageIndex: this.onlineLobbyStageIdx,
          seed,
          startingTurn: starter,
        });
        this.startOnlineMatch(this.onlineLobbyStageIdx, seed, starter);
      }
    };

    this.mp.onPeerDisconnected = () => {
      if (this.onlineMatchActive) {
        this.peerDisconnectedInMatch = true;
        this.effects.triggerRoomRerollGlitch();
        this.updateHUD();
      }
      this.refreshOnlineLobbyUI();
    };

    this.mp.onMessage = (msg) => {
      if (msg.type === 'match_start') {
        this.audio.unlock();
        this.audio.playMenuTransition();
        this.startOnlineMatch(msg.stageIndex, msg.seed, msg.startingTurn);
        return;
      }

      if (msg.type === 'leave') {
        this.mp.disconnect(false);
        if (this.onlineMatchActive) {
          this.peerDisconnectedInMatch = true;
          this.effects.triggerRoomRerollGlitch();
          this.updateHUD();
        }
        return;
      }

      if (msg.type === 'rematch_req') {
        if (this.mp.role === 'host') {
          const nextIdx = msg.nextStage
            ? (this.stageIndex + 1) % TABLES.length
            : this.stageIndex;
          const seed = randomSeed();
          const starter = this.nextStarter;
          this.nextStarter = starter === 1 ? 2 : 1;
          this.mp.send({
            type: 'match_start',
            stageIndex: nextIdx,
            seed,
            startingTurn: starter,
          });
          this.startOnlineMatch(nextIdx, seed, starter);
        }
        return;
      }

      if (!this.onlineMatchActive) return;

      if (msg.type === 'aim') {
        if (!this.isMyTurn() && (this.phase === 'aiming' || this.phase === 'charging')) {
          this.remoteAimTarget = { x: msg.aimX, z: msg.aimZ };
          this.remotePowerTarget = msg.power;
          this.remoteCharging = msg.charging;
          const wantPhase: GamePhase = msg.charging ? 'charging' : 'aiming';
          if (this.phase !== wantPhase) {
            this.phase = wantPhase;
          }
        }
        return;
      }

      if (msg.type === 'shot') {
        this.applySerializedBalls(msg.balls);
        this.aimDir = { x: msg.aimX, z: msg.aimZ };
        this.remoteAimTarget = { ...this.aimDir };
        this.power = msg.power;
        this.remotePowerTarget = msg.power;
        this.remoteCharging = false;
        this.activeShooter = msg.shooter;
        this.onlineTurn = msg.shooter;
        this.pendingRemoteSettle = null;
        this.pendingRemoteRewind = null;
        this.passiveSettleWaitTimer = 0;
        this.shotPocketed = [];
        this.shotPocketedIds.clear();
        this.shotScratched = false;
        this.scratchDropTimer = -1;
        this.physicsAccum = 0;
        this.shots += 1;
        this.strikeTimer = 0;
        this.setPhase('striking');
        return;
      }

      if (msg.type === 'shot_rewind') {
        this.pendingRemoteRewind = msg;
        if (this.phase === 'simulating' || this.phase === 'aiming') {
          this.applyRemoteScratchRewind(msg);
        }
        return;
      }

      if (msg.type === 'shot_settle') {
        this.pendingRemoteSettle = msg;
        if (this.phase === 'aiming' || this.passiveSettleWaitTimer > 0) {
          this.applyRemoteShotSettle(msg);
        }
      }
    };
  }

  private applyRemoteScratchRewind(msg: Extract<NetMessage, { type: 'shot_rewind' }>): void {
    this.pendingRemoteRewind = null;
    this.passiveSettleWaitTimer = 0;
    this.p1Balls = msg.p1Score;
    this.p2Balls = msg.p2Score;
    this.onlineTurn = msg.nextTurn;
    this.beginScratchVhsRewind(msg.landings);
  }

  private applyRemoteShotSettle(msg: Extract<NetMessage, { type: 'shot_settle' }>): void {
    this.pendingRemoteSettle = null;
    this.passiveSettleWaitTimer = 0;
    this.applySerializedBalls(msg.balls);
    this.p1Balls = msg.p1Score;
    this.p2Balls = msg.p2Score;
    this.onlineTurn = msg.nextTurn;
    this.remotePowerTarget = 0;
    this.remoteCharging = false;
    this.power = 0;

    if (msg.winner !== 0) {
      this.showOnlineMatchResult(msg.winner, msg.tiebreakWin);
      return;
    }

    this.setPhase('aiming');
    this.updateHUD();
  }

  private showOnlineMatchResult(winner: PlayerNum, tiebreakWin: boolean): void {
    this.audio.playStageClear();
    this.effects.triggerStageClear();
    const didIWin = winner === this.mp.localPlayer;

    this.elClearEyebrow.textContent = tiebreakWin
      ? `ONLINE 1V1 • FINAL BALL TIEBREAK`
      : `ONLINE 1V1 • CH${String(this.stageIndex + 1).padStart(2, '0')} CLEARED`;
    this.elClearTitle.textContent = didIWin ? 'YOU WIN' : `P${winner} WINS`;
    this.elBtnNextStage.textContent = 'NEXT CH ▸';
    this.elBtnReplayStage.textContent = 'REMATCH';
    this.elClearStats.innerHTML = `
      <div class="result-stat"><span class="label">P1 BALLS</span><span class="value">${this.p1Balls}</span></div>
      <div class="result-stat"><span class="label">P2 BALLS</span><span class="value">${this.p2Balls}</span></div>
      <div class="result-stat"><span class="label">CHANNEL</span><span class="value">CH${String(
        this.stageIndex + 1
      ).padStart(2, '0')} ${this.table.name}</span></div>
      <div class="result-stat"><span class="label">ROOM</span><span class="value">${this.mp.roomCode || 'P2P'}</span></div>
    `;
    this.setPhase('stage_clear');
    this.updateHUD();
  }

  private setCameraMode(mode: CameraMode): void {
    this.scene.setCameraMode(mode);
  }

  private cycleCameraMode(): void {
    const order: CameraMode[] = ['orbit', 'cue', 'top'];
    const idx = order.indexOf(this.scene.camMode);
    this.setCameraMode(order[(idx + 1) % order.length]);
  }

  private toggleVHS(): void {
    const enabled = this.scene.toggleVHS();
    this.effects.setVHSEnabled(enabled);
  }

  private rerollRoom(): void {
    const seed = randomSeed();
    this.scene.regenerateEnvironment(this.table, seed);
    this.audio.setLocationAcoustics(this.table.theme.biome, this.table.id, seed);
    this.effects.triggerRoomRerollGlitch();
    this.effects.camcorder.triggerIntroZoom();
  }

  private buildStagePicker(): void {
    this.elStagesGrid.innerHTML = '';
    TABLES.forEach((t, i) => {
      const btn = document.createElement('button');
      btn.className = 'stage-card';
      btn.dataset.index = String(i);
      btn.innerHTML = `
        <span class="num">CH${String(i + 1).padStart(2, '0')}</span>
        ${tableToSvg(t)}
        <span class="name">${t.name}</span>
        <span class="zone">${t.theme.surfaceLabel}</span>
      `;
      btn.addEventListener('click', () => {
        this.audio.unlock();
        this.audio.playMenuTransition();
        this.elOverlayStages.classList.remove('visible');
        if (this.onlineMatchActive) {
          this.mp.disconnect(true);
          this.onlineMatchActive = false;
        }
        this.elBtnReplayStage.textContent = 'REPLAY';
        this.lives = 3;
        this.loadStage(i, false);
      });
      this.elStagesGrid.appendChild(btn);
    });
  }

  private highlightStageCard(): void {
    this.elStagesGrid.querySelectorAll<HTMLButtonElement>('.stage-card').forEach((card) => {
      card.classList.toggle('active', Number(card.dataset.index) === this.stageIndex);
    });
  }

  private fireShot(): void {
    const cue = this.getCueBall();
    if (!cue || !cue.active || this.power < 0.06) {
      this.power = 0;
      this.setPhase('aiming');
      this.updateHUD();
      return;
    }

    this.activeShooter = this.onlineMatchActive ? this.mp.localPlayer : 1;
    if (this.onlineMatchActive) {
      this.mp.send({
        type: 'shot',
        aimX: this.aimDir.x,
        aimZ: this.aimDir.z,
        power: this.power,
        shooter: this.mp.localPlayer,
        balls: this.serializeBalls(),
      });
    }

    this.shotPocketed = [];
    this.shotPocketedIds.clear();
    this.shotScratched = false;
    this.scratchDropTimer = -1;
    this.physicsAccum = 0;
    this.passiveSettleWaitTimer = 0;
    this.shots += 1;
    this.strikeTimer = 0;
    this.setPhase('striking');
    this.updateHUD();
  }

  private executeCueImpact(): void {
    const cue = this.getCueBall();
    if (!cue) return;
    this.shotTapeHistory.clear();
    for (const b of this.balls) {
      if (b.active) {
        this.shotTapeHistory.set(b.id, [{ x: b.x, y: b.y, z: b.z }]);
      }
    }
    this.scratchDropTimer = -1;

    const hitPower = this.power;
    const speed = (0.14 + Math.pow(hitPower, 1.15) * 0.86) * MAX_SHOT_SPEED;
    cue.vx = this.aimDir.x * speed;
    cue.vz = this.aimDir.z * speed;
    this.audio.playCueStrike(hitPower);
    this.effects.camcorder.addImpactJolt(hitPower * 0.75);
    if (hitPower > 0.68) {
      this.effects.camcorder.triggerActionZoom(0.14, 0.65);
    }
    this.power = 0;
    this.setPhase('simulating');
    this.updateHUD();
  }

  private beginScratchVhsRewind(forcedLandings?: RewindLandingSpot[]): void {
    // Identify every ball that fell into a pocket during this fouled shot (cue + any pocketed object balls)
    const rewindingIds = new Set<number>();
    if (forcedLandings && forcedLandings.length > 0) {
      for (const l of forcedLandings) rewindingIds.add(l.id);
    } else {
      for (const b of this.balls) {
        if (b.isCue || this.shotPocketedIds.has(b.id) || b.pocketing) {
          if (this.shotTapeHistory.has(b.id)) {
            rewindingIds.add(b.id);
          }
        }
      }
    }

    const occupiedSpots: Vec2[] = [];
    for (const b of this.balls) {
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.spinX = 0;
      b.spinZ = 0;
      if (!rewindingIds.has(b.id) && b.active) {
        occupiedSpots.push({ x: b.x, z: b.z });
      }
    }

    this.shotPocketed = [];
    this.shotPocketedIds.clear();
    this.combo = 0;

    if (!this.onlineMatchActive) {
      this.lives -= 1;
      this.score = Math.max(0, this.score - 100);
      this.updateHUD();

      if (this.lives <= 0) {
        // Restore pocketed object balls to count accurately in BALLS LEFT on fatal foul
        for (const b of this.balls) {
          if (!b.isCue && rewindingIds.has(b.id)) {
            b.active = true;
            b.pocketing = false;
          }
        }
        const remaining = this.remainingObjectBalls();
        this.effects.triggerGameOverGlitch();
        this.audio.playScratch();
        this.elGameoverStats.innerHTML = `
          <div class="result-stat"><span class="label">CHANNEL</span><span class="value">CH${String(
            this.stageIndex + 1
          ).padStart(2, '0')} ${this.table.name}</span></div>
          <div class="result-stat"><span class="label">SCORE</span><span class="value">${this.score}</span></div>
          <div class="result-stat"><span class="label">BALLS LEFT</span><span class="value">${remaining}</span></div>
          <div class="result-stat"><span class="label">SHOTS</span><span class="value">${this.shots}</span></div>
        `;
        this.setPhase('game_over');
        return;
      }
    }

    // Build synchronized rewind tracks for all pocketed object balls + the white cue ball
    const tracks: RewindBallTrack[] = [];
    let maxFrameCount = 1;
    const orderedRewindBalls = this.balls
      .filter((b) => rewindingIds.has(b.id))
      .sort((a, b) => Number(a.isCue) - Number(b.isCue));

    for (const b of orderedRewindBalls) {
      let frames = this.shotTapeHistory.get(b.id);
      if (!frames || frames.length === 0) {
        frames = [{ x: b.x, y: b.y, z: b.z }];
      }
      maxFrameCount = Math.max(maxFrameCount, frames.length);
      const forced = forcedLandings?.find((l) => l.id === b.id);
      const safeSpot = forced
        ? { x: forced.x, z: forced.z }
        : findSafeBallSpot(this.table, occupiedSpots, { x: frames[0].x, z: frames[0].z });
      occupiedSpots.push(safeSpot);

      b.pocketing = false;
      b.pocketId = null;
      b.pocketCenter = null;
      b.pocketTimer = 0;
      b.active = b.y > -0.48;

      tracks.push({
        ballId: b.id,
        frames,
        safeLandingSpot: safeSpot,
      });
    }

    // In Online 1v1, scratching forfeits the turn to the opponent after the synchronized VHS rewind
    if (this.onlineMatchActive && !forcedLandings && this.activeShooter === this.mp.localPlayer) {
      const nextTurn: PlayerNum = this.activeShooter === 1 ? 2 : 1;
      this.onlineTurn = nextTurn;
      this.mp.send({
        type: 'shot_rewind',
        p1Score: this.p1Balls,
        p2Score: this.p2Balls,
        nextTurn,
        landings: tracks.map((t) => ({
          id: t.ballId,
          x: t.safeLandingSpot.x,
          z: t.safeLandingSpot.z,
        })),
      });
    }
    this.updateHUD();

    this.currentRewindDuration = Math.min(1.15, Math.max(0.75, maxFrameCount * 0.0065));
    this.effects.vhsRewind.startSequence(tracks, 0.5, this.currentRewindDuration);
    this.audio.playVhsPause();
    this.setPhase('scratch_vhs');
  }

  private handleShotFinished(): void {
    const remaining = this.remainingObjectBalls();
    const cue = this.getCueBall();

    if (this.shotScratched || !cue || !cue.active) {
      this.beginScratchVhsRewind();
      return;
    }

    if (this.onlineMatchActive) {
      const pocketedCount = this.shotPocketed.length;
      if (pocketedCount > 0) {
        if (this.activeShooter === 1) this.p1Balls += pocketedCount;
        else this.p2Balls += pocketedCount;
      }

      if (remaining === 0) {
        const tiebreakWin = this.p1Balls === this.p2Balls;
        const winner: PlayerNum =
          this.p1Balls > this.p2Balls
            ? 1
            : this.p2Balls > this.p1Balls
              ? 2
              : this.activeShooter;
        this.mp.send({
          type: 'shot_settle',
          balls: this.serializeBalls(),
          p1Score: this.p1Balls,
          p2Score: this.p2Balls,
          nextTurn: this.onlineTurn,
          pocketedCount,
          winner,
          tiebreakWin,
        });
        this.showOnlineMatchResult(winner, tiebreakWin);
        return;
      }

      const nextTurn: PlayerNum =
        pocketedCount > 0 ? this.activeShooter : this.activeShooter === 1 ? 2 : 1;
      this.onlineTurn = nextTurn;
      this.mp.send({
        type: 'shot_settle',
        balls: this.serializeBalls(),
        p1Score: this.p1Balls,
        p2Score: this.p2Balls,
        nextTurn,
        pocketedCount,
        winner: 0,
        tiebreakWin: false,
      });
      this.setPhase('aiming');
      this.updateHUD();
      return;
    }

    if (this.shotPocketed.length > 0) {
      const gainedCombo = this.shotPocketed.length;
      let shotPoints = 0;
      for (let i = 0; i < gainedCombo; i++) {
        this.combo += 1;
        const mult = Math.min(8, this.combo);
        shotPoints += 100 * mult;
      }
      this.score += shotPoints;
    } else {
      this.combo = 0;
      this.missedShots += 1;
    }

    if (remaining === 0) {
      const perfectBonus = this.missedShots === 0 ? 500 : 0;
      const parBonus = this.shots <= this.table.par ? (this.table.par - this.shots + 1) * 120 : 0;
      const stageBonus = 200 + perfectBonus + parBonus;
      this.score += stageBonus;
      this.audio.playStageClear();
      this.effects.triggerStageClear();

      const isLast = this.stageIndex === TABLES.length - 1;
      this.elClearEyebrow.textContent = isLast
        ? 'ALL 10 CHANNELS CLEARED'
        : `${this.table.zoneCode} • CLEARED`;
      this.elClearTitle.textContent = perfectBonus > 0 ? 'PERFECT CLEAR' : 'PASSAGE OPEN';
      this.elBtnNextStage.textContent = isLast ? 'RESTART TAPE' : 'NEXT CH ▸';
      this.elClearStats.innerHTML = `
        <div class="result-stat"><span class="label">SHOTS</span><span class="value">${this.shots} (PAR ${this.table.par})</span></div>
        <div class="result-stat"><span class="label">CLEAR BONUS</span><span class="value">+${stageBonus}</span></div>
        <div class="result-stat"><span class="label">PERFECT</span><span class="value">${perfectBonus > 0 ? '+500' : '--'}</span></div>
        <div class="result-stat"><span class="label">SCORE</span><span class="value">${this.score}</span></div>
      `;
      this.setPhase('stage_clear');
      this.updateHUD();
      return;
    }

    this.setPhase('aiming');
    this.updateHUD();
  }

  private setMainMenuSelection(idx: number, playSound = false): void {
    const count = this.elMainMenuItems.length;
    if (count === 0) return;
    const next = ((idx % count) + count) % count;
    if (next !== this.mainMenuIdx && playSound) {
      this.audio.unlock();
      this.audio.playUiClick();
    }
    this.mainMenuIdx = next;
    this.elMainMenuItems.forEach((btn, i) => {
      btn.classList.toggle('selected', i === this.mainMenuIdx);
    });
  }

  private activateMainMenuItem(idx: number): void {
    this.audio.unlock();
    this.audio.playMenuTransition();
    if (idx === 0) {
      this.onlineMatchActive = false;
      this.peerDisconnectedInMatch = false;
      this.elBtnReplayStage.textContent = 'REPLAY';
      this.score = 0;
      this.lives = 3;
      this.loadStage(0, false);
    } else if (idx === 1) {
      this.refreshOnlineLobbyUI();
      this.elOverlayOnline.classList.add('visible');
    } else if (idx === 2) {
      this.elOverlayStages.classList.add('visible');
    }
  }

  private copyTextWithStatus(text: string, label: string): void {
    void navigator.clipboard?.writeText(text).then(() => {
      this.elOnlineStatus.textContent = `${label} COPIED // WAITING FOR P2...`;
      this.elOnlineStatus.classList.remove('error');
    });
  }

  private bindUI(canvas: HTMLCanvasElement): void {
    this.elMainMenuItems.forEach((btn, idx) => {
      btn.addEventListener('pointerenter', () => {
        this.setMainMenuSelection(idx, true);
      });
      btn.addEventListener('click', () => {
        this.setMainMenuSelection(idx, false);
        this.activateMainMenuItem(idx);
      });
    });

    document.getElementById('btn-close-stages')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.elOverlayStages.classList.remove('visible');
    });

    document.getElementById('btn-close-online')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (!this.onlineMatchActive && this.mp.state !== 'idle') {
        this.mp.disconnect(false);
      }
      this.elOverlayOnline.classList.remove('visible');
    });

    document.getElementById('btn-online-prev-ch')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.onlineLobbyStageIdx = (this.onlineLobbyStageIdx - 1 + TABLES.length) % TABLES.length;
      this.refreshOnlineLobbyUI();
    });

    document.getElementById('btn-online-next-ch')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      this.onlineLobbyStageIdx = (this.onlineLobbyStageIdx + 1) % TABLES.length;
      this.refreshOnlineLobbyUI();
    });

    document.getElementById('btn-host-room')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.mp.hostRoom();
    });

    document.getElementById('btn-copy-code')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      if (this.mp.roomCode) {
        this.copyTextWithStatus(this.mp.roomCode, `CODE ${this.mp.roomCode}`);
      }
    });

    document.getElementById('btn-copy-link')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      if (this.mp.roomCode) {
        this.copyTextWithStatus(this.mp.getInviteUrl(), 'INVITE LINK');
      }
    });

    this.elOnlineCodeInput.addEventListener('input', () => {
      const clean = sanitizeRoomCode(this.elOnlineCodeInput.value);
      if (this.elOnlineCodeInput.value !== clean) {
        this.elOnlineCodeInput.value = clean;
      }
    });

    document.getElementById('btn-join-room')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.mp.joinRoom(this.elOnlineCodeInput.value);
    });

    // Top-left VCR OSD status badge (toggles PLAY <-> PAUSE when clicked)
    this.elOsdStatus.addEventListener('click', () => {
      this.elOsdStatus.blur();
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.togglePause();
    });

    document.getElementById('btn-resume')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPaused(false);
    });
    document.getElementById('btn-pause-restart')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPaused(false);
      this.loadStage(this.stageIndex, false);
    });
    document.getElementById('btn-pause-stages')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPaused(false);
      this.elOverlayStages.classList.add('visible');
    });
    document.getElementById('btn-pause-menu')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (this.onlineMatchActive) {
        this.leaveOnlineToMenu();
        return;
      }
      this.setPaused(false);
      this.setPhase('menu');
    });

    document.getElementById('btn-next-stage')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (this.onlineMatchActive) {
        if (!this.mp.isConnected()) {
          this.leaveOnlineToMenu();
          return;
        }
        if (this.mp.role === 'host') {
          const nextIdx = (this.stageIndex + 1) % TABLES.length;
          const seed = randomSeed();
          const starter = this.nextStarter;
          this.nextStarter = starter === 1 ? 2 : 1;
          this.mp.send({
            type: 'match_start',
            stageIndex: nextIdx,
            seed,
            startingTurn: starter,
          });
          this.startOnlineMatch(nextIdx, seed, starter);
        } else {
          this.mp.send({ type: 'rematch_req', nextStage: true });
        }
        return;
      }
      const next = this.stageIndex + 1;
      if (next >= TABLES.length) {
        this.score = 0;
        this.lives = 3;
        this.loadStage(0, false);
      } else {
        this.lives = Math.min(3, this.lives + 1);
        this.loadStage(next, false);
      }
    });

    document.getElementById('btn-replay-stage')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (this.onlineMatchActive) {
        if (!this.mp.isConnected()) {
          this.leaveOnlineToMenu();
          return;
        }
        if (this.mp.role === 'host') {
          const seed = randomSeed();
          const starter = this.nextStarter;
          this.nextStarter = starter === 1 ? 2 : 1;
          this.mp.send({
            type: 'match_start',
            stageIndex: this.stageIndex,
            seed,
            startingTurn: starter,
          });
          this.startOnlineMatch(this.stageIndex, seed, starter);
        } else {
          this.mp.send({ type: 'rematch_req', nextStage: false });
        }
        return;
      }
      this.loadStage(this.stageIndex, false);
    });

    document.getElementById('btn-retry-stage')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.lives = 3;
      this.loadStage(this.stageIndex, false);
    });

    document.getElementById('btn-back-menu')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPhase('menu');
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    canvas.addEventListener('pointerdown', (e) => {
      this.audio.unlock();
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (e.button === 2 || e.button === 1) {
        this.pointerRight = true;
        return;
      }

      if (this.paused || this.isSubModalOpen()) return;

      if (this.phase === 'aiming' && e.button === 0 && this.isMyTurn()) {
        this.pointerDown = true;
        const pt = this.scene.screenToTable(e.clientX, e.clientY);
        this.dragStartTable = pt;
        this.power = 0;
        this.setPhase('charging');
      }
    });

    window.addEventListener('pointermove', (e) => {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (this.pointerRight) {
        if (this.scene.camMode !== 'orbit') this.setCameraMode('orbit');
        this.scene.addCameraOrbit(dx, dy);
        return;
      }

      if (this.paused || this.isSubModalOpen() || !this.isMyTurn()) return;

      if (this.phase === 'aiming') {
        const pt = this.scene.screenToTable(e.clientX, e.clientY);
        const cue = this.getCueBall();
        if (pt && cue && cue.active) {
          const vx = pt.x - cue.x;
          const vz = pt.z - cue.z;
          const len = Math.hypot(vx, vz);
          if (len > 0.12) {
            this.aimDir = { x: vx / len, z: vz / len };
          }
        }
      } else if (this.phase === 'charging' && this.pointerDown) {
        const pt = this.scene.screenToTable(e.clientX, e.clientY);
        if (pt && this.dragStartTable) {
          const pullX = this.dragStartTable.x - pt.x;
          const pullZ = this.dragStartTable.z - pt.z;
          const projected = pullX * this.aimDir.x + pullZ * this.aimDir.z;
          this.power = Math.max(0, Math.min(1, Math.max(projected, 0) / 3.2));
          this.updateHUD();
        }
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (e.button === 2 || e.button === 1) {
        this.pointerRight = false;
        return;
      }
      if (this.pointerDown && this.phase === 'charging' && this.isMyTurn()) {
        this.pointerDown = false;
        this.dragStartTable = null;
        this.fireShot();
      }
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.phase === 'menu' || this.paused) return;
        e.preventDefault();
        this.audio.unlock();
        this.effects.camcorder.addRockerZoom(e.deltaY);
      },
      { passive: false }
    );

    window.addEventListener('keydown', (e) => {
      const code = e.code;

      // Do not hijack typing inside the room-code input field
      if (document.activeElement === this.elOnlineCodeInput) {
        if (code === 'Escape') {
          e.preventDefault();
          this.elOnlineCodeInput.blur();
        } else if (code === 'Enter') {
          e.preventDefault();
          this.audio.unlock();
          this.audio.playMenuTransition();
          this.mp.joinRoom(this.elOnlineCodeInput.value);
        }
        return;
      }

      this.keys.add(code);

      if (this.phase === 'menu' && !this.isSubModalOpen()) {
        if (code === 'ArrowUp' || code === 'KeyW') {
          e.preventDefault();
          this.setMainMenuSelection(this.mainMenuIdx - 1, true);
          return;
        }
        if (code === 'ArrowDown' || code === 'KeyS') {
          e.preventDefault();
          this.setMainMenuSelection(this.mainMenuIdx + 1, true);
          return;
        }
        if ((code === 'Enter' || code === 'Space') && !e.repeat) {
          e.preventDefault();
          this.activateMainMenuItem(this.mainMenuIdx);
          return;
        }
      }

      if (
        code === 'KeyP' &&
        this.phase !== 'menu' &&
        this.phase !== 'stage_clear' &&
        this.phase !== 'game_over' &&
        this.phase !== 'scratch_vhs'
      ) {
        this.audio.unlock();
        this.audio.playMenuTransition();
        this.togglePause();
      } else if (code === 'KeyC' && !this.paused && !this.isSubModalOpen()) {
        this.audio.unlock();
        this.audio.playUiClick();
        this.cycleCameraMode();
      } else if (
        code === 'KeyG' &&
        this.phase !== 'menu' &&
        !this.paused &&
        !this.onlineMatchActive
      ) {
        this.audio.unlock();
        this.audio.playUiClick();
        this.rerollRoom();
      } else if (code === 'KeyF' && !this.isSubModalOpen()) {
        this.audio.unlock();
        this.audio.playUiClick();
        this.toggleVHS();
      } else if (
        code === 'KeyR' &&
        this.phase !== 'menu' &&
        !this.paused &&
        !this.onlineMatchActive
      ) {
        this.audio.unlock();
        this.audio.playMenuTransition();
        this.loadStage(this.stageIndex, false);
      } else if (code === 'KeyM' && this.phase !== 'menu' && !this.onlineMatchActive) {
        this.audio.unlock();
        this.audio.playMenuTransition();
        if (this.paused) this.setPaused(false);
        this.elOverlayStages.classList.toggle('visible');
      } else if (code === 'KeyV') {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        if (!muted) this.audio.playUiClick();
      } else if (code === 'Escape') {
        this.audio.unlock();
        if (this.elOverlayOnline.classList.contains('visible')) {
          this.audio.playMenuTransition();
          if (!this.onlineMatchActive && this.mp.state !== 'idle') {
            this.mp.disconnect(false);
          }
          this.elOverlayOnline.classList.remove('visible');
        } else if (this.elOverlayStages.classList.contains('visible')) {
          this.audio.playMenuTransition();
          this.elOverlayStages.classList.remove('visible');
        } else if (this.onlineMatchActive && this.peerDisconnectedInMatch) {
          this.audio.playMenuTransition();
          this.leaveOnlineToMenu();
        } else if (this.paused) {
          this.audio.playMenuTransition();
          this.setPaused(false);
        } else if (this.phase === 'charging' && this.isMyTurn()) {
          this.audio.playUiClick();
          this.pointerDown = false;
          this.spaceCharging = false;
          this.power = 0;
          this.setPhase('aiming');
          this.updateHUD();
        } else if (
          this.phase !== 'menu' &&
          this.phase !== 'stage_clear' &&
          this.phase !== 'game_over' &&
          this.phase !== 'scratch_vhs'
        ) {
          this.audio.playMenuTransition();
          this.setPaused(true);
        }
      } else if (code === 'Space' && !this.paused && !this.isSubModalOpen()) {
        if (this.phase !== 'menu' && this.phase !== 'stage_clear' && this.phase !== 'game_over') {
          e.preventDefault();
        }
        if (!e.repeat && this.isMyTurn()) {
          this.audio.unlock();
          if (this.phase === 'aiming') {
            this.spaceCharging = true;
            this.spaceChargeDir = 1;
            this.power = 0;
            this.setPhase('charging');
          }
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (document.activeElement === this.elOnlineCodeInput) return;
      if (e.code === 'Space') {
        if (
          !this.paused &&
          !this.isSubModalOpen() &&
          this.phase !== 'menu' &&
          this.phase !== 'stage_clear' &&
          this.phase !== 'game_over'
        ) {
          e.preventDefault();
        }
        if (this.spaceCharging && this.phase === 'charging' && this.isMyTurn()) {
          this.spaceCharging = false;
          this.fireShot();
        }
      }
    });

    // Unlock Web Audio on the very first pointer or key interaction anywhere (including Menu)
    const unlockOnce = () => {
      this.audio.unlock();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    window.addEventListener('resize', () => this.scene.resize());
  }

  private updateTapeTimecode(dt: number): void {
    this.tapeSec = Math.max(0, this.tapeSec + dt);
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    this.effects.updateCameraDistance(this.scene.getWorldViewSpan(), this.phase === 'menu');
    this.effects.update(dt, now * 0.001);

    // Do not freeze live online physics when local pause card is open
    if (this.paused && !this.onlineMatchActive) {
      this.audio.updateZoomServo(0);
      const cuePaused = this.getCueBall();
      this.effects.camcorder.setSteadiness(0.18);
      const pausedSample = this.effects.camcorder.sample(dt);
      this.scene.update(dt, false, cuePaused, this.aimDir, pausedSample);
      return;
    }

    if (this.phase !== 'menu') {
      if (this.keys.has('BracketRight') || this.keys.has('Equal')) {
        this.effects.camcorder.driveRockerKey(1, dt);
      } else if (this.keys.has('BracketLeft') || this.keys.has('Minus')) {
        this.effects.camcorder.driveRockerKey(-1, dt);
      }
    }

    const steadiness =
      this.phase === 'charging'
        ? 0.18
        : this.phase === 'aiming'
          ? 0.36
          : this.phase === 'scratch_vhs'
            ? 0.15
            : this.phase === 'simulating'
              ? 0.52
              : 0.95;
    this.effects.camcorder.setSteadiness(steadiness);
    const camSample = this.effects.camcorder.sample(dt);
    // Play zoom servo sound ONLY when the player manually zooms (never on automatic gameplay zooms)
    this.audio.updateZoomServo(this.phase === 'menu' ? 0 : camSample.userZoomVelocity);

    if (this.phase !== 'scratch_vhs') {
      this.updateTapeTimecode(dt);
    }

    if (
      this.isMyTurn() &&
      !this.paused &&
      (this.phase === 'aiming' || (this.phase === 'charging' && this.spaceCharging))
    ) {
      let rot = 0;
      if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) rot -= 1;
      if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) rot += 1;
      if (rot !== 0) {
        const speed = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 0.4 : 1.45;
        const angle = Math.atan2(this.aimDir.z, this.aimDir.x) + rot * speed * dt;
        this.aimDir = { x: Math.cos(angle), z: Math.sin(angle) };
      }
    }

    if (this.isMyTurn() && this.phase === 'charging' && this.spaceCharging) {
      this.power += this.spaceChargeDir * dt * 1.15;
      if (this.power >= 1) {
        this.power = 1;
        this.spaceChargeDir = -1;
      } else if (this.power <= 0.08) {
        this.power = 0.08;
        this.spaceChargeDir = 1;
      }
      this.updateHUD();
    }

    // Broadcast live cue aim & power pullback at ~28 Hz on our turn; smoothly interpolate opponent's cue on theirs
    if (this.onlineMatchActive && (this.phase === 'aiming' || this.phase === 'charging')) {
      if (this.isMyTurn()) {
        if (now - this.lastAimBroadcastMs >= 35) {
          this.lastAimBroadcastMs = now;
          this.mp.send({
            type: 'aim',
            aimX: this.aimDir.x,
            aimZ: this.aimDir.z,
            power: this.power,
            charging: this.phase === 'charging',
          });
        }
      } else {
        const k = Math.min(1, dt * 18);
        const curAng = Math.atan2(this.aimDir.z, this.aimDir.x);
        const dstAng = Math.atan2(this.remoteAimTarget.z, this.remoteAimTarget.x);
        let dAng = dstAng - curAng;
        while (dAng > Math.PI) dAng -= Math.PI * 2;
        while (dAng < -Math.PI) dAng += Math.PI * 2;
        const nextAng = curAng + dAng * k;
        this.aimDir = { x: Math.cos(nextAng), z: Math.sin(nextAng) };
        const targetPow = this.remoteCharging ? this.remotePowerTarget : 0;
        this.power += (targetPow - this.power) * k;
      }
    }

    let strikeProgress: number | null = null;
    if (this.phase === 'striking') {
      this.strikeTimer += dt;
      strikeProgress = Math.min(1, this.strikeTimer / 0.09);
      if (strikeProgress >= 1) {
        this.executeCueImpact();
        strikeProgress = null;
      }
    }

    if (this.phase === 'scratch_vhs') {
      const rew = this.effects.vhsRewind.step(dt);
      if (rew.justStartedRewind) {
        this.audio.playVhsRewind(this.currentRewindDuration);
        this.syncMenuOrPauseEffects();
      }
      if (rew.tapeTimeDelta !== 0) {
        this.updateTapeTimecode(rew.tapeTimeDelta);
      }
      for (const pose of rew.ballPoses) {
        const b = this.balls.find((ball) => ball.id === pose.ballId);
        if (!b) continue;
        b.pocketing = false;
        b.x = pose.x;
        b.y = pose.y;
        b.z = pose.z;
        b.spinX = pose.spinX;
        b.spinZ = pose.spinZ;
        b.active = rew.finished ? true : pose.y > -0.48;
      }
      if (rew.finished) {
        this.setPhase('aiming');
        this.updateHUD();
      }
    }

    if (this.phase === 'simulating') {
      const isAuthoritativeShooter =
        !this.onlineMatchActive ||
        this.activeShooter === this.mp.localPlayer ||
        this.peerDisconnectedInMatch;

      this.physicsAccum = Math.min(this.physicsAccum + dt, 0.1);
      let moving = true;

      while (this.physicsAccum >= FIXED_PHYSICS_DT && this.phase === 'simulating') {
        this.physicsAccum -= FIXED_PHYSICS_DT;
        const events: PhysicsEvent[] = [];
        moving = stepPhysics(
          this.balls,
          this.table,
          this.friction,
          FIXED_PHYSICS_DT,
          events,
          undefined,
          (ball) => {
            if (ball.isCue) {
              this.shotScratched = true;
              this.scratchDropTimer = 0.22;
              this.audio.playPocket(0, true);
            } else {
              this.shotPocketed.push(ball.num);
              this.shotPocketedIds.add(ball.id);
              const nextCombo = this.combo + this.shotPocketed.length;
              this.effects.camcorder.triggerActionZoom(0.18, 0.85);
              this.audio.playPocket(nextCombo);
            }
          }
        );

        for (const b of this.balls) {
          const hist = this.shotTapeHistory.get(b.id);
          if (hist) {
            hist.push({ x: b.x, y: b.y, z: b.z });
          }
        }

        for (const ev of events) {
          if (ev.type === 'ball_hit') this.audio.playBallHit(ev.intensity);
          else if (ev.type === 'wall_hit') this.audio.playWallHit(ev.intensity);
        }
        this.scene.emitPhysicsEvents(
          events,
          this.table.theme.particleColor,
          this.table.theme.rippleColor
        );

        if (isAuthoritativeShooter) {
          if (this.shotScratched && this.scratchDropTimer > 0) {
            this.scratchDropTimer -= FIXED_PHYSICS_DT;
            if (this.scratchDropTimer <= 0) {
              this.beginScratchVhsRewind();
              break;
            }
          } else if (!moving) {
            this.handleShotFinished();
            break;
          }
        } else {
          if (this.pendingRemoteRewind) {
            this.applyRemoteScratchRewind(this.pendingRemoteRewind);
            break;
          }
          if (!moving) {
            if (this.pendingRemoteSettle) {
              this.applyRemoteShotSettle(this.pendingRemoteSettle);
            } else {
              this.passiveSettleWaitTimer += FIXED_PHYSICS_DT;
              if (this.passiveSettleWaitTimer > 0.65) {
                // Fallback if packet was delayed
                this.handleShotFinished();
              }
            }
            break;
          }
        }
      }
    }

    this.scene.syncBalls(this.balls, dt);

    const cueBall = this.getCueBall();
    const showCue =
      this.phase === 'aiming' || this.phase === 'charging' || this.phase === 'striking';
    const preview =
      cueBall && this.isMyTurn() && (this.phase === 'aiming' || this.phase === 'charging')
        ? computeShotPreview(cueBall, this.aimDir, this.balls, this.table)
        : null;

    this.scene.updateCueAndAim(cueBall, this.aimDir, this.power, preview, showCue, strikeProgress);
    this.scene.updateBallInHandPreview(null, false);

    this.scene.update(dt, this.phase === 'menu', cueBall, this.aimDir, camSample);
    const camPos = this.scene.camera.position;
    const focPos = this.scene.getFocusTarget();
    this.audio.updateMusicSpatial(camPos.x, camPos.z, focPos.x, focPos.z);
  };

  public destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.mp.disconnect(true);
    this.effects.dispose();
  }
}
