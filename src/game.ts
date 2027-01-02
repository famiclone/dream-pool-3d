import { AiTurnController } from './ai';
import type { RimPickMeta } from './artifacts3d';
import { SoundEngine } from './audio';
import { EffectsLibrary } from './effects';
import type { CueTapeFrame, RewindBallTrack } from './effects/vhs-pause-rewind';
import { GamepadController } from './gamepad';
import { BALL_RADIUS, TABLES, tableToSvg } from './levels';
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
  createRoguelikeBallsForTable,
  findSafeBallSpot,
  MAX_SHOT_SPEED,
  spawnBonusGoldMarbles,
  stepPhysics,
} from './physics';
import { randomSeed } from './procgen';
import {
  getItemDef,
  MAX_ARTIFACTS,
  MAX_CONSUMABLES,
  type PocketedBallShotRecord,
  resetShotBallFlags,
  RoguelikeRunState,
} from './roguelike';
import { PoolScene } from './scene';
import type { BallState, CameraMode, GamePhase, PhysicsEvent, TableDef, Vec2 } from './types';

const FIXED_PHYSICS_DT = 1 / 120;
const UNLOCKED_STORAGE_KEY = 'dreampool_unlocked_count';

export class LunarPoolGame {
  private scene: PoolScene;
  private effects: EffectsLibrary;
  private audio = new SoundEngine();
  private mp = new MultiplayerSession();
  private ai = new AiTurnController();
  private rogue = new RoguelikeRunState();
  private gamepad = new GamepadController();

  private roguePocketedRecords: PocketedBallShotRecord[] = [];
  private activeOneTouchRef: { charges: number } | null = null;
  private rogueFormulaTimer = 0;
  private hoveredRimItem: RimPickMeta | null = null;
  private gpRimCycleIdx = -1;

  private phase: GamePhase = 'menu';
  private paused = false;
  private mainMenuPage: 'root' | 'play' | 'multiplayer' = 'root';
  private mainMenuIdx = 0;
  private stageIndex = 0;
  private unlockedCount = 1;
  private playerCamMode: CameraMode = 'orbit';
  private autoOpponentTopActive = false;
  private localCoopActive = false;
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
  private shots = 0;
  private combo = 0;
  private friction = TABLES[0].defaultFriction;

  // Aiming & charging state
  private aimDir: Vec2 = { x: 1, z: 0 };
  private power = 0;
  private strikeTimer = 0;
  private spaceCharging = false;
  private spaceChargeDir = 1;
  private gpCharging = false;
  private gpChargeDir = 1;
  private pointerDown = false;
  private pointerRight = false;
  private dragStartTable: Vec2 | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Touchscreen aiming, multi-touch pinch/orbit & dedicated VCR pull-bar state
  private touchUiEnabled = false;
  private activeTouches = new Map<number, { x: number; y: number }>();
  private touchPrimaryId: number | null = null;
  private touchMode: 'none' | 'aim' | 'orbit' | 'gesture' = 'none';
  private touchDownX = 0;
  private touchDownY = 0;
  private touchDownTime = 0;
  private touchMovedPx = 0;
  private touchLastTablePt: Vec2 | null = null;
  private pinchPrevDist = 0;
  private pinchPrevMidX = 0;
  private pinchPrevMidY = 0;
  private touchPowerPointerId: number | null = null;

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
  private lastRenderMs = 0;
  private tapeSec = 0;

  // Minimal VCR OSD status badge (PLAY / P1 / P2 / ANTE / PAUSE / REW) + Online & Roguelike HUD
  private elOsdStatus = document.getElementById('osd-status')!;
  private elOsdRogueBlind = document.getElementById('osd-rogue-blind')!;
  private elOsdOnlineHud = document.getElementById('osd-online-hud')!;
  private elOsdRogueHud = document.getElementById('osd-rogue-hud')!;
  private elOsdRogueScore = document.getElementById('osd-rogue-score')!;
  private elOsdRogueMeta = document.getElementById('osd-rogue-meta')!;
  private elOsdRogueFormula = document.getElementById('osd-rogue-formula')!;
  private elOsdRogueChips = document.getElementById('osd-rogue-chips')!;
  private elOsdRogueMult = document.getElementById('osd-rogue-mult')!;
  private elOsdRogueTotal = document.getElementById('osd-rogue-total')!;
  private elOsdRogueTags = document.getElementById('osd-rogue-tags')!;
  private elOsdWaiting = document.getElementById('osd-waiting')!;
  private elOsdRogueTip = document.getElementById('osd-rogue-tip')!;
  private elTouchControls = document.getElementById('touch-controls')!;
  private elBtnTouchCam = document.getElementById('btn-touch-cam')!;
  private elTouchPowerTrack = document.getElementById('touch-power-track')!;
  private elOsdP1Score = document.getElementById('osd-p1-score')!;
  private elOsdP2Score = document.getElementById('osd-p2-score')!;

  private elOverlayMenu = document.getElementById('overlay-menu')!;
  private elMainMenuList = document.getElementById('main-menu-list')!;
  private elMainMenuItems: HTMLButtonElement[] = [];
  private elOverlayShop = document.getElementById('overlay-shop')!;
  private elShopTitle = document.getElementById('shop-title')!;
  private elShopPayout = document.getElementById('shop-payout')!;
  private elShopCoins = document.getElementById('shop-coins')!;
  private elBtnShopReroll = document.getElementById('btn-shop-reroll')!;
  private elShopOffersRow = document.getElementById('shop-offers-row')!;
  private elShopOwnedRow = document.getElementById('shop-owned-row')!;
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
  private elStagesHeaderTitle = document.getElementById('stages-header-title')!;
  private elOverlayClear = document.getElementById('overlay-clear')!;
  private elOverlayGameover = document.getElementById('overlay-gameover')!;
  private elStagesGrid = document.getElementById('stages-grid')!;
  private elClearStats = document.getElementById('clear-stats')!;
  private elClearTitle = document.getElementById('clear-title')!;
  private elClearEyebrow = document.getElementById('clear-eyebrow')!;
  private elGameoverEyebrow = document.getElementById('gameover-eyebrow')!;
  private elGameoverTitle = document.getElementById('gameover-title')!;
  private elGameoverStats = document.getElementById('gameover-stats')!;
  private elBtnNextStage = document.getElementById('btn-next-stage')!;
  private elBtnReplayStage = document.getElementById('btn-replay-stage')!;

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new PoolScene(canvas);
    this.effects = new EffectsLibrary(this.scene.postfx);
    this.scene.onMenuCameraCut = () => {
      this.effects.vhsSampler.triggerOneShot('ambient', 0.16, 0.55, 0.48);
      this.effects.vhsMotionBlur.reset();
    };
    this.scene.onCameraMotion = (dt, panX, panY, zoom, roll) => {
      this.effects.vhsMotionBlur.ingestCameraVelocity(dt, panX, panY, zoom, roll);
    };
    this.effects.camcorder.bindDOM();
    this.unlockedCount = this.loadUnlockedCount();
    this.buildStagePicker();
    this.bindMultiplayerCallbacks();
    this.touchUiEnabled =
      window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
    this.loadStage(0, true);
    this.bindUI(canvas);
    this.checkAutoJoinInviteUrl();
    this.lastTime = performance.now();
    this.lastRenderMs = 0;
    this.loop(this.lastTime);
  }

  private loadUnlockedCount(): number {
    try {
      const raw = window.localStorage.getItem(UNLOCKED_STORAGE_KEY);
      const parsed = raw ? parseInt(raw, 10) : 1;
      if (!Number.isFinite(parsed) || parsed < 1) return 1;
      return Math.min(TABLES.length, parsed);
    } catch {
      return 1;
    }
  }

  private saveUnlockedCount(): void {
    try {
      window.localStorage.setItem(UNLOCKED_STORAGE_KEY, String(this.unlockedCount));
    } catch {
      // ignore storage quota / privacy mode errors
    }
  }

  private unlockNextChannelAfterWin(clearedStageIdx: number): void {
    const target = Math.min(TABLES.length, clearedStageIdx + 2);
    if (target > this.unlockedCount) {
      this.unlockedCount = target;
      this.saveUnlockedCount();
      this.buildStagePicker();
      this.highlightStageCard();
    }
  }

  private syncTurnCameraMode(): void {
    if (this.phase === 'menu' || this.phase === 'roguelike_shop') {
      return;
    }
    const opponentTurn =
      !this.rogue.active &&
      !this.isMyTurn() &&
      this.phase !== 'stage_clear' &&
      this.phase !== 'game_over';

    if (opponentTurn) {
      this.autoOpponentTopActive = true;
      if (this.scene.camMode !== 'top') {
        this.scene.setCameraMode('top');
      }
    } else if (this.autoOpponentTopActive) {
      this.autoOpponentTopActive = false;
      if (this.scene.camMode !== this.playerCamMode) {
        this.scene.setCameraMode(this.playerCamMode);
      }
    }
  }

  private isMyTurn(): boolean {
    if (this.rogue.active || this.localCoopActive) return true;
    if (!this.onlineMatchActive) {
      // Singleplayer 1v1: Human is P1, AI is P2
      return this.onlineTurn === 1;
    }
    if (this.peerDisconnectedInMatch) return false;
    return this.onlineTurn === this.mp.localPlayer;
  }

  private isSubModalOpen(): boolean {
    return (
      this.elOverlayStages.classList.contains('visible') ||
      this.elOverlayOnline.classList.contains('visible')
    );
  }

  private getActiveCueBalls(): BallState[] {
    return this.balls.filter((b) => b.isCue && b.active && !b.pocketing);
  }

  private getCueBall(): BallState | undefined {
    return this.getActiveCueBalls()[0] ?? this.balls.find((b) => b.isCue);
  }

  private getSecondaryCueBall(): BallState | undefined {
    return this.getActiveCueBalls()[1];
  }

  private remainingObjectBalls(): number {
    return this.balls.filter((b) => !b.isCue && b.active).length;
  }

  private loadStage(index: number, keepMenu = false, explicitSeed?: number): void {
    this.setPaused(false);
    this.ai.cancel();
    this.stageIndex = (index + TABLES.length) % TABLES.length;
    this.table = TABLES[this.stageIndex];
    this.balls = createBallsForTable(this.table);
    this.shots = 0;
    this.combo = 0;
    this.power = 0;
    if (!this.onlineMatchActive) {
      this.p1Balls = 0;
      this.p2Balls = 0;
      this.onlineTurn = 1;
      this.activeShooter = 1;
    }
    this.physicsAccum = 0;
    this.passiveSettleWaitTimer = 0;
    this.spaceCharging = false;
    this.gpCharging = false;
    this.pointerDown = false;
    this.touchPowerPointerId = null;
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
    this.scene.setSealedPockets(this.table, new Set());
    this.scene.syncRoguelike3D(false, [], [], [], false);
    this.audio.setLocationAcoustics(this.table.theme.biome, this.table.id, seed);
    if (!keepMenu) {
      this.effects.camcorder.triggerIntroZoom();
      this.effects.triggerRoomRerollGlitch();
    }
    this.setPhase(keepMenu ? 'menu' : 'aiming');
    this.updateHUD();
    this.highlightStageCard();
  }

  private startRoguelikeRun(): void {
    this.setPaused(false);
    this.ai.cancel();
    this.rogue.startNewRun(TABLES.length);
    this.loadCurrentRoguelikeBlind();
  }

  private loadCurrentRoguelikeBlind(): void {
    this.setPaused(false);
    this.ai.cancel();
    this.stageIndex = this.rogue.stageIndex;
    this.table = TABLES[this.stageIndex];
    this.rogue.configureSealedPockets(this.table);
    this.friction = this.rogue.getEffectiveFriction(this.table);

    const extraBalls = this.rogue.countArtifact('scissors') * 2;
    const twinCue = this.rogue.hasArtifact('twin_cue');
    this.balls = createRoguelikeBallsForTable(this.table, extraBalls, twinCue);

    this.shots = 0;
    this.combo = 0;
    this.power = 0;
    this.rogueFormulaTimer = 0;
    this.hoveredRimItem = null;
    this.scene.setHoveredRoguelikeItem(null);
    this.physicsAccum = 0;
    this.passiveSettleWaitTimer = 0;
    this.spaceCharging = false;
    this.gpCharging = false;
    this.pointerDown = false;
    this.touchPowerPointerId = null;
    this.dragStartTable = null;
    this.shotTapeHistory.clear();
    this.shotPocketedIds.clear();
    this.scratchDropTimer = -1;
    this.effects.vhsRewind.cancel();
    this.audio.stopVhsRewind();

    const seed = randomSeed();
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

    this.scene.loadTable(this.table, this.balls, seed);
    this.scene.setSealedPockets(this.table, this.rogue.sealedPocketIds);
    this.syncRoguelikeScene3D(false);
    this.audio.setLocationAcoustics(this.table.theme.biome, this.table.id, seed);
    this.effects.camcorder.triggerIntroZoom();
    this.effects.triggerRoomRerollGlitch();
    this.setPhase('aiming');
    this.updateHUD();
  }

  private syncRoguelikeScene3D(inShop: boolean): void {
    this.scene.syncRoguelike3D(
      this.rogue.active,
      this.rogue.artifacts,
      this.rogue.consumables,
      this.rogue.shopOffers,
      inShop
    );
  }

  private respawnRoguelikeObjectBalls(): void {
    const activeCues = this.getActiveCueBalls();
    const extraBalls = this.rogue.countArtifact('scissors') * 2;
    const twinCue = this.rogue.hasArtifact('twin_cue');
    const fresh = createRoguelikeBallsForTable(this.table, extraBalls, twinCue);

    if (activeCues.length > 0) {
      const keptObjs = fresh.filter((b) => !b.isCue);
      const occupied: Vec2[] = activeCues.map((c) => ({ x: c.x, z: c.z }));
      for (const obj of keptObjs) {
        const spot = findSafeBallSpot(this.table, occupied, { x: obj.x, z: obj.z });
        obj.x = spot.x;
        obj.z = spot.z;
        occupied.push(spot);
      }
      // Also restore 2nd twin cue ball if it was missing
      if (twinCue && activeCues.length < 2) {
        const c0 = activeCues[0];
        const spot = findSafeBallSpot(this.table, occupied, {
          x: c0.x + BALL_RADIUS * 2.4,
          z: c0.z,
        });
        activeCues.push({
          id: 900,
          num: 0,
          isCue: true,
          x: spot.x,
          y: BALL_RADIUS,
          z: spot.z,
          vx: 0,
          vy: 0,
          vz: 0,
          active: true,
          pocketing: false,
          pocketId: null,
          pocketTimer: 0,
          pocketCenter: null,
          spinX: 0,
          spinY: 0,
          spinZ: 0,
        });
      }
      this.balls = [...activeCues, ...keptObjs];
    } else {
      this.balls = fresh;
    }

    this.scene.replaceBalls(this.balls);
    this.effects.triggerRoomRerollGlitch();
  }

  private openRoguelikeShop(): void {
    this.rogue.completeBlindAndOpenShop();
    this.hoveredRimItem = null;
    this.scene.setHoveredRoguelikeItem(null);
    this.syncRoguelikeScene3D(true);
    this.renderShopUI();
    this.setPhase('roguelike_shop');
  }

  private renderShopUI(): void {
    this.elShopTitle.textContent = `LIMINAL SHOP // ANTE ${this.rogue.ante} (${this.rogue.artifacts.length}/${MAX_ARTIFACTS} ARTIFACTS)`;
    this.elShopPayout.textContent = this.rogue.lastPayoutSummary || 'BLIND CLEARED';
    this.elShopCoins.textContent = `$${String(this.rogue.coins).padStart(2, '0')}`;
    this.elBtnShopReroll.textContent = `REROLL $${this.rogue.rerollCost}`;

    this.elShopOffersRow.innerHTML = '';
    this.rogue.shopOffers.forEach((offer, idx) => {
      const card = document.createElement('div');
      card.className = 'shop-offer-card';
      const rarityClass =
        offer.item.rarity === 'rare'
          ? 'rarity-rare'
          : offer.item.rarity === 'uncommon'
            ? 'rarity-uncommon'
            : '';
      const check = this.rogue.canBuyOffer(idx);
      const btnLabel = offer.sold
        ? 'SOLD'
        : check.ok
          ? `BUY $${offer.item.cost}`
          : check.reason === 'NOT ENOUGH $'
            ? `NEED $${offer.item.cost}`
            : 'SLOTS FULL';

      card.innerHTML = `
        <div class="shop-offer-head">
          <span class="${rarityClass}">${offer.item.name}</span>
          <span class="gold">$${offer.item.cost}</span>
        </div>
        <div class="shop-offer-desc">${offer.item.shortDesc}</div>
      `;
      const btn = document.createElement('button');
      btn.className = check.ok ? 'primary-btn' : 'secondary-btn';
      btn.textContent = btnLabel;
      btn.disabled = !check.ok;
      btn.addEventListener('click', () => {
        this.handleShopBuy(idx);
      });
      card.appendChild(btn);
      this.elShopOffersRow.appendChild(card);
    });

    this.elShopOwnedRow.innerHTML = '';
    this.rogue.artifacts.forEach((artId, idx) => {
      const def = getItemDef(artId);
      const pill = document.createElement('div');
      pill.className = 'shop-owned-pill';
      pill.innerHTML = `<span>${def.name}</span>`;
      const sellBtn = document.createElement('button');
      sellBtn.className = 'osd-btn';
      sellBtn.textContent = `[SELL $${def.sellValue}]`;
      sellBtn.addEventListener('click', () => {
        this.handleShopSellArtifact(idx);
      });
      pill.appendChild(sellBtn);
      this.elShopOwnedRow.appendChild(pill);
    });

    this.rogue.consumables.forEach((conId, idx) => {
      const def = getItemDef(conId);
      const pill = document.createElement('div');
      pill.className = 'shop-owned-pill';
      pill.innerHTML = `<span class="rarity-uncommon">${def.name}</span>`;
      const sellBtn = document.createElement('button');
      sellBtn.className = 'osd-btn';
      sellBtn.textContent = `[SELL $${def.sellValue}]`;
      sellBtn.addEventListener('click', () => {
        this.handleShopSellConsumable(idx);
      });
      pill.appendChild(sellBtn);
      this.elShopOwnedRow.appendChild(pill);
    });
  }

  private handleShopBuy(idx: number): void {
    this.audio.unlock();
    if (this.rogue.buyOffer(idx)) {
      this.audio.playMenuTransition();
      this.syncRoguelikeScene3D(true);
      this.renderShopUI();
      this.updateHUD();
    } else {
      this.audio.playUiClick();
    }
  }

  private handleShopSellArtifact(idx: number): void {
    this.audio.unlock();
    if (this.rogue.sellArtifact(idx) > 0) {
      this.audio.playUiClick();
      this.syncRoguelikeScene3D(true);
      this.renderShopUI();
      this.updateHUD();
    }
  }

  private handleShopSellConsumable(idx: number): void {
    this.audio.unlock();
    if (this.rogue.sellConsumable(idx) > 0) {
      this.audio.playUiClick();
      this.syncRoguelikeScene3D(true);
      this.renderShopUI();
      this.updateHUD();
    }
  }

  private useRoguelikeConsumable(slotIdx: number): void {
    if (!this.rogue.active || this.phase !== 'aiming') return;
    const used = this.rogue.consumeSlot(slotIdx);
    if (!used) return;
    this.audio.unlock();
    this.audio.playMenuTransition();

    if (used === 'glass_marble') {
      const added = spawnBonusGoldMarbles(this.table, this.balls, 3);
      this.scene.spawnBallMeshes(added);
      this.effects.triggerRoomRerollGlitch();
    }

    this.hoveredRimItem = null;
    this.scene.setHoveredRoguelikeItem(null);
    this.syncRoguelikeScene3D(false);
    this.updateHUD();
  }

  private triggerRoguelikeGameOver(): void {
    this.audio.playScratch();
    this.effects.triggerGameOverGlitch();
    this.elGameoverEyebrow.textContent = `ROGUELIKE RUN ENDED • ANTE ${this.rogue.ante}`;
    this.elGameoverTitle.textContent = 'OUT OF SHOTS';
    this.elGameoverStats.innerHTML = `
      <div class="result-stat"><span class="label">SCORE / TARGET</span><span class="value">${this.rogue.roundScore} / ${this.rogue.targetScore}</span></div>
      <div class="result-stat"><span class="label">ANTE / BLIND</span><span class="value">ANTE ${this.rogue.ante} • ${this.rogue.getBlindLabel()}</span></div>
      <div class="result-stat"><span class="label">BEST SHOT</span><span class="value">${this.rogue.bestShotScore}</span></div>
      <div class="result-stat"><span class="label">BLINDS CLEARED</span><span class="value">${this.rogue.blindsCleared}</span></div>
    `;
    this.setPhase('game_over');
    this.updateHUD();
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
    const inHud = phase !== 'menu' && phase !== 'roguelike_shop';
    this.elOsdStatus.classList.toggle('hidden', !inHud);

    if (phase === 'menu') {
      this.setMainMenuPage('root', 0);
    }
    this.elOverlayMenu.classList.toggle('visible', phase === 'menu');
    this.elOverlayShop.classList.toggle('visible', phase === 'roguelike_shop');
    this.elOverlayClear.classList.toggle('visible', phase === 'stage_clear');
    this.elOverlayGameover.classList.toggle('visible', phase === 'game_over');
    this.syncMenuOrPauseEffects();
    this.updateHUD();
  }

  private setPaused(next: boolean): void {
    if (
      this.phase === 'menu' ||
      this.phase === 'roguelike_shop' ||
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
      this.gpCharging = false;
      this.touchPowerPointerId = null;
      this.elPauseSubtitle.textContent = this.rogue.active
        ? `ROGUELIKE • ANTE ${this.rogue.ante} (${this.rogue.getBlindLabel()})`
        : this.onlineMatchActive
          ? `ONLINE CO-OP • ROOM ${this.mp.roomCode}`
          : this.localCoopActive
            ? `LOCAL CO-OP • ${this.table.name}`
            : `${this.table.zoneCode} • ${this.table.name}`;
      this.elBtnPauseRestart.classList.toggle('hidden', this.onlineMatchActive);
      this.elBtnPauseStages.classList.toggle(
        'hidden',
        this.onlineMatchActive || this.rogue.active
      );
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
        : this.rogue.active
          ? `ANTE ${this.rogue.ante}`
          : `P${this.onlineTurn}`;

    const showRogueSub =
      this.rogue.active && this.phase !== 'menu' && this.phase !== 'roguelike_shop';
    this.elOsdRogueBlind.classList.toggle('hidden', !showRogueSub);
    if (showRogueSub) {
      this.elOsdRogueBlind.textContent = this.rogue.getBlindLabel();
    }

    const showWaiting =
      !this.rogue.active &&
      (!this.onlineMatchActive || !this.peerDisconnectedInMatch) &&
      !this.isMyTurn() &&
      !isPausedState &&
      this.phase !== 'menu' &&
      this.phase !== 'stage_clear' &&
      this.phase !== 'game_over';
    this.elOsdWaiting.classList.toggle('hidden', !showWaiting);

    this.effects.setOverlayState(isTextGlitch, isOverlayScreen);
  }

  private updateHUD(): void {
    const inGame = this.phase !== 'menu' && this.phase !== 'roguelike_shop';
    const showDuelScore = !this.rogue.active && inGame;
    this.elOsdOnlineHud.classList.toggle('hidden', !showDuelScore);
    if (showDuelScore) {
      this.elOsdP1Score.textContent = `P1 ${String(this.p1Balls).padStart(2, '0')}`;
      this.elOsdP2Score.textContent = `${String(this.p2Balls).padStart(2, '0')} P2`;
      this.elOsdP1Score.classList.toggle('active-turn', this.onlineTurn === 1);
      this.elOsdP2Score.classList.toggle('active-turn', this.onlineTurn === 2);
    }

    const showRogueHud = this.rogue.active && inGame;
    this.elOsdRogueHud.classList.toggle('hidden', !showRogueHud);
    if (showRogueHud) {
      this.elOsdRogueScore.textContent = `${String(this.rogue.roundScore).padStart(4, '0')} / ${String(
        this.rogue.targetScore
      ).padStart(4, '0')}`;
      this.elOsdRogueScore.classList.toggle(
        'cleared',
        this.rogue.roundScore >= this.rogue.targetScore
      );

      const extras: string[] = [];
      const mag = this.rogue.previewIdleMagnetCharges();
      if (mag > 0) extras.push(`MAG X${mag}`);
      if (this.rogue.candleDoubleNextShot) extras.push('CANDLE X2');
      if (this.rogue.streak >= 2) extras.push(`STRK ${this.rogue.streak}`);
      const suffix = extras.length > 0 ? ` • ${extras.join(' • ')}` : '';
      this.elOsdRogueMeta.textContent = `SHOTS ${String(this.rogue.shotsLeft).padStart(
        2,
        '0'
      )} • $${String(this.rogue.coins).padStart(2, '0')}${suffix}`;

      const bd = this.rogue.lastShotBreakdown;
      const showBd = Boolean(bd && this.rogueFormulaTimer > 0);
      this.elOsdRogueFormula.classList.toggle('hidden', !showBd);
      this.elOsdRogueTags.classList.toggle('hidden', !showBd || !bd || bd.tags.length === 0);
      if (showBd && bd) {
        this.elOsdRogueChips.textContent = String(bd.chips);
        this.elOsdRogueMult.textContent = String(bd.mult);
        this.elOsdRogueTotal.textContent = `+${bd.total}`;
        this.elOsdRogueTags.textContent = bd.tags.join(' • ');
      }
    }

    this.updateTouchControlsHUD();
    this.syncTurnCameraMode();
    this.updateRogueHoverTip();
    this.syncMenuOrPauseEffects();
  }

  private enableTouchUi(): void {
    if (!this.touchUiEnabled) {
      this.touchUiEnabled = true;
      this.updateTouchControlsHUD();
    }
  }

  private updateTouchControlsHUD(): void {
    const showTouch =
      this.touchUiEnabled &&
      !this.paused &&
      !this.isSubModalOpen() &&
      (this.phase === 'aiming' ||
        this.phase === 'charging' ||
        this.phase === 'striking' ||
        this.phase === 'simulating');
    this.elTouchControls.classList.toggle('hidden', !showTouch);
    if (!showTouch) return;

    const camLabel =
      this.scene.camMode === 'top' ? 'TOP' : this.scene.camMode === 'cue' ? 'CUE' : 'ORBIT';
    this.elBtnTouchCam.textContent = `CAM: ${camLabel}`;

    const canPull =
      this.isMyTurn() && (this.phase === 'aiming' || this.phase === 'charging');
    this.elTouchPowerTrack.classList.toggle('hidden', !canPull);
    this.elTouchPowerTrack.classList.toggle('charging', this.phase === 'charging');
    this.elTouchPowerTrack.dataset.power = this.power.toFixed(2);
  }

  private updateRogueHoverTip(): void {
    if (
      !this.rogue.active ||
      this.paused ||
      (this.phase !== 'aiming' && this.phase !== 'roguelike_shop') ||
      !this.hoveredRimItem
    ) {
      this.elOsdRogueTip.classList.add('hidden');
      return;
    }

    const hit = this.hoveredRimItem;
    const def = getItemDef(hit.itemId);
    let action = '';
    if (this.phase === 'roguelike_shop') {
      action =
        hit.kind === 'shop'
          ? this.touchUiEnabled
            ? ` [TAP AGAIN: BUY $${def.cost}]`
            : ` [CLICK: BUY $${def.cost}]`
          : this.touchUiEnabled
            ? ` [TAP AGAIN: SELL $${def.sellValue}]`
            : ` [CLICK: SELL $${def.sellValue}]`;
    } else if (hit.kind === 'consumable') {
      action = this.touchUiEnabled
        ? ` [TAP AGAIN: USE]`
        : ` [CLICK / X / KEY ${hit.index + 1}: USE]`;
    } else {
      action = ` [${this.rogue.artifacts.length}/${MAX_ARTIFACTS} RIM]`;
    }
    this.elOsdRogueTip.textContent = `[${def.rarity.toUpperCase()}] ${def.name} — ${def.shortDesc}${action}`;
    this.elOsdRogueTip.classList.remove('hidden');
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
    this.elOnlineChannelName.textContent = `RM${String(this.onlineLobbyStageIdx + 1).padStart(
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
    this.rogue.active = false;
    this.localCoopActive = false;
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
    this.pendingRemoteSettle = null;
    this.pendingRemoteRewind = null;
    this.loadStage(this.onlineLobbyStageIdx, false, seed);
    this.onlineTurn = startingTurn;
    this.activeShooter = startingTurn;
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
    if (didIWin) {
      this.unlockNextChannelAfterWin(this.stageIndex);
    }

    this.elClearEyebrow.textContent = tiebreakWin
      ? `ONLINE 1V1 • FINAL BALL TIEBREAK`
      : `ONLINE 1V1 • RM${String(this.stageIndex + 1).padStart(2, '0')} CLEARED`;
    this.elClearTitle.textContent = didIWin ? 'YOU WIN' : `P${winner} WINS`;
    this.elBtnNextStage.textContent = 'NEXT ROOM ▸';
    this.elBtnReplayStage.textContent = 'REMATCH';
    this.elClearStats.innerHTML = `
      <div class="result-stat"><span class="label">P1 BALLS</span><span class="value">${this.p1Balls}</span></div>
      <div class="result-stat"><span class="label">P2 BALLS</span><span class="value">${this.p2Balls}</span></div>
      <div class="result-stat"><span class="label">ROOM</span><span class="value">RM${String(
        this.stageIndex + 1
      ).padStart(2, '0')} ${this.table.name}</span></div>
      <div class="result-stat"><span class="label">CODE</span><span class="value">${this.mp.roomCode || 'P2P'}</span></div>
    `;
    this.setPhase('stage_clear');
    this.updateHUD();
  }

  private setCameraMode(mode: CameraMode, fromPlayer = false): void {
    if (fromPlayer) {
      this.playerCamMode = mode;
      if (!this.isMyTurn() && this.autoOpponentTopActive) {
        this.updateTouchControlsHUD();
        return;
      }
    }
    this.scene.setCameraMode(mode);
  }

  private cycleCameraMode(): void {
    const order: CameraMode[] = ['orbit', 'cue', 'top'];
    const base = this.autoOpponentTopActive ? this.playerCamMode : this.scene.camMode;
    const idx = order.indexOf(base);
    this.setCameraMode(order[(idx + 1) % order.length], true);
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
    this.elStagesHeaderTitle.textContent = `SELECT ROOM // ${String(
      this.unlockedCount
    ).padStart(2, '0')}/${TABLES.length}`;
    this.elStagesGrid.innerHTML = '';
    TABLES.forEach((t, i) => {
      const unlocked = i < this.unlockedCount;
      const btn = document.createElement('button');
      btn.className = unlocked ? 'stage-card' : 'stage-card locked';
      btn.dataset.index = String(i);
      btn.disabled = !unlocked;
      btn.innerHTML = unlocked
        ? `
          <span class="num">RM${String(i + 1).padStart(2, '0')}</span>
          ${tableToSvg(t)}
          <span class="name">${t.name}</span>
          <span class="zone">${t.theme.surfaceLabel}</span>
        `
        : `
          <span class="num">RM${String(i + 1).padStart(2, '0')}</span>
          <span class="name">LOCKED</span>
          <span class="zone">CLEAR RM${String(i).padStart(2, '0')}</span>
        `;
      if (unlocked) {
        btn.addEventListener('click', () => {
          this.audio.unlock();
          this.audio.playMenuTransition();
          this.elOverlayStages.classList.remove('visible');
          if (this.onlineMatchActive) {
            this.mp.disconnect(true);
            this.onlineMatchActive = false;
          }
          if (this.phase === 'menu') {
            this.localCoopActive = false;
          }
          this.rogue.active = false;
          this.elBtnReplayStage.textContent = 'REMATCH';
          this.loadStage(i, false);
        });
      }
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

    this.ai.cancel();
    if (this.rogue.active) {
      this.rogue.shotsLeft = Math.max(0, this.rogue.shotsLeft - 1);
    }
    this.activeShooter = this.onlineMatchActive ? this.mp.localPlayer : this.onlineTurn;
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
    this.roguePocketedRecords = [];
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
    const activeCues = this.getActiveCueBalls();
    if (activeCues.length === 0) return;
    resetShotBallFlags(this.balls);
    this.activeOneTouchRef = this.rogue.active ? this.rogue.prepareShotCharges() : null;

    this.shotTapeHistory.clear();
    for (const b of this.balls) {
      if (b.active) {
        this.shotTapeHistory.set(b.id, [{ x: b.x, y: b.y, z: b.z }]);
      }
    }
    this.scratchDropTimer = -1;

    const hitPower = this.power;
    const speed = (0.14 + Math.pow(hitPower, 1.15) * 0.86) * MAX_SHOT_SPEED;
    const baseAngle = Math.atan2(this.aimDir.z, this.aimDir.x);

    activeCues.forEach((cBall, idx) => {
      // Twin Cue fires both white cue balls simultaneously along aimDir with subtle fan clearance
      const fanOffset = activeCues.length > 1 ? (idx === 0 ? 0 : 0.022) : 0;
      const spdScale = idx === 0 ? 1.0 : 0.985;
      cBall.vx = Math.cos(baseAngle + fanOffset) * speed * spdScale;
      cBall.vz = Math.sin(baseAngle + fanOffset) * speed * spdScale;
    });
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
        const cueFell = b.isCue && (this.shotPocketedIds.has(b.id) || b.pocketing || !b.active);
        const objFell = !b.isCue && (this.shotPocketedIds.has(b.id) || b.pocketing);
        if (cueFell || objFell) {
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
    this.roguePocketedRecords = [];
    this.shotPocketedIds.clear();
    this.combo = 0;
    if (this.rogue.active) {
      this.rogue.onScratchFoul();
      this.rogueFormulaTimer = 2.4;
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

    // Scratching forfeits the turn to the other player (P2 AI in solo, opponent in online)
    if (this.rogue.active) {
      // Solo Roguelike keeps player control; shot count was already spent
    } else if (!this.onlineMatchActive) {
      this.onlineTurn = this.activeShooter === 1 ? 2 : 1;
    } else if (!forcedLandings && this.activeShooter === this.mp.localPlayer) {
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
    const anyActiveCue = this.getActiveCueBalls().length > 0;

    if (this.shotScratched || !anyActiveCue) {
      this.beginScratchVhsRewind();
      return;
    }

    if (this.rogue.active) {
      const rackCleared = remaining === 0;
      const bd = this.rogue.evaluateShot(this.roguePocketedRecords, rackCleared);
      this.rogueFormulaTimer = 3.2;
      for (const slotIdx of bd.triggeredArtifactSlots) {
        this.scene.pulseRoguelikeArtifact(slotIdx);
      }

      if (this.rogue.roundScore >= this.rogue.targetScore) {
        this.audio.playStageClear();
        this.effects.triggerStageClear();
        this.openRoguelikeShop();
        return;
      }

      if (this.rogue.shotsLeft <= 0) {
        this.triggerRoguelikeGameOver();
        return;
      }

      if (rackCleared) {
        this.respawnRoguelikeObjectBalls();
      }

      this.setPhase('aiming');
      this.updateHUD();
      return;
    }

    const pocketedCount = this.shotPocketed.length;
    if (pocketedCount > 0) {
      this.combo += pocketedCount;
      if (this.activeShooter === 1) this.p1Balls += pocketedCount;
      else this.p2Balls += pocketedCount;
    } else {
      this.combo = 0;
    }

    if (this.onlineMatchActive) {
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

    // Local Co-Op (P1 Human vs P2 Human on same device) & Singleplayer (P1 Human vs P2 AI)
    if (remaining === 0) {
      const tiebreakWin = this.p1Balls === this.p2Balls;
      const winner: PlayerNum =
        this.p1Balls > this.p2Balls
          ? 1
          : this.p2Balls > this.p1Balls
            ? 2
            : this.activeShooter;

      const p2Label = this.localCoopActive ? 'P2 BALLS' : 'P2 AI BALLS';
      const statsHtml = `
        <div class="result-stat"><span class="label">P1 BALLS</span><span class="value">${this.p1Balls}</span></div>
        <div class="result-stat"><span class="label">${p2Label}</span><span class="value">${this.p2Balls}</span></div>
        <div class="result-stat"><span class="label">ROOM</span><span class="value">RM${String(
          this.stageIndex + 1
        ).padStart(2, '0')} ${this.table.name}</span></div>
        <div class="result-stat"><span class="label">TOTAL SHOTS</span><span class="value">${this.shots}</span></div>
      `;

      if (this.localCoopActive) {
        this.audio.playStageClear();
        this.effects.triggerStageClear();
        this.unlockNextChannelAfterWin(this.stageIndex);
        const isLast = this.stageIndex === TABLES.length - 1;
        this.elClearEyebrow.textContent = tiebreakWin
          ? 'LOCAL CO-OP • FINAL BALL TIEBREAK'
          : isLast
            ? `LOCAL CO-OP • ALL ${TABLES.length} ROOMS CLEARED`
            : `LOCAL CO-OP • RM${String(this.stageIndex + 1).padStart(2, '0')} CLEARED`;
        this.elClearTitle.textContent = `P${winner} WINS`;
        this.elBtnNextStage.textContent = isLast ? 'RESTART TAPE' : 'NEXT ROOM ▸';
        this.elBtnReplayStage.textContent = 'REMATCH';
        this.elClearStats.innerHTML = statsHtml;
        this.setPhase('stage_clear');
      } else if (winner === 1) {
        this.audio.playStageClear();
        this.effects.triggerStageClear();
        this.unlockNextChannelAfterWin(this.stageIndex);
        const isLast = this.stageIndex === TABLES.length - 1;
        this.elClearEyebrow.textContent = tiebreakWin
          ? '1V1 VS AI • FINAL BALL TIEBREAK'
          : isLast
            ? `ALL ${TABLES.length} ROOMS CLEARED`
            : `${this.table.zoneCode} • CLEARED`;
        this.elClearTitle.textContent = 'YOU WIN';
        this.elBtnNextStage.textContent = isLast ? 'RESTART TAPE' : 'NEXT ROOM ▸';
        this.elBtnReplayStage.textContent = 'REMATCH';
        this.elClearStats.innerHTML = statsHtml;
        this.setPhase('stage_clear');
      } else {
        this.audio.playScratch();
        this.effects.triggerGameOverGlitch();
        this.elGameoverEyebrow.textContent = tiebreakWin
          ? '1V1 VS AI • FINAL BALL TIEBREAK'
          : `1V1 VS AI • RM${String(this.stageIndex + 1).padStart(2, '0')}`;
        this.elGameoverTitle.textContent = 'P2 WINS';
        this.elGameoverStats.innerHTML = statsHtml;
        this.setPhase('game_over');
      }
      this.updateHUD();
      return;
    }

    // Keep shooting on pocketed ball; pass turn between P1 and P2 AI on a miss
    this.onlineTurn = pocketedCount > 0 ? this.activeShooter : this.activeShooter === 1 ? 2 : 1;
    this.setPhase('aiming');
    this.updateHUD();
  }

  private setMainMenuPage(page: 'root' | 'play' | 'multiplayer', initialIdx = 0): void {
    this.mainMenuPage = page;
    const labels =
      page === 'root'
        ? ['PLAY', 'ROOMS']
        : page === 'play'
          ? ['SINGLEPLAYER', 'MULTIPLAYER', 'BACK']
          : ['ONLINE CO-OP', 'LOCAL CO-OP', 'BACK'];

    this.elMainMenuList.innerHTML = '';
    this.elMainMenuItems = labels.map((label, idx) => {
      const btn = document.createElement('button');
      btn.className = 'vcr-menu-item';
      btn.dataset.menuIdx = String(idx);
      btn.textContent = label;
      btn.addEventListener('pointerenter', () => {
        this.setMainMenuSelection(idx, true);
      });
      btn.addEventListener('click', () => {
        this.setMainMenuSelection(idx, false);
        this.activateMainMenuItem(idx);
      });
      this.elMainMenuList.appendChild(btn);
      return btn;
    });
    this.mainMenuIdx = -1;
    this.setMainMenuSelection(initialIdx, false);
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

  private startLocalMatch(localCoop: boolean): void {
    if (this.onlineMatchActive) {
      this.mp.disconnect(true);
      this.onlineMatchActive = false;
    }
    this.rogue.active = false;
    this.localCoopActive = localCoop;
    this.peerDisconnectedInMatch = false;
    this.elBtnReplayStage.textContent = 'REMATCH';
    const resumeIdx = Math.min(this.unlockedCount - 1, TABLES.length - 1);
    this.loadStage(resumeIdx, false);
  }

  private activateMainMenuItem(idx: number): void {
    this.audio.unlock();
    this.audio.playMenuTransition();

    if (this.mainMenuPage === 'root') {
      if (idx === 0) {
        this.setMainMenuPage('play', 0);
      } else if (idx === 1) {
        this.elOverlayStages.classList.add('visible');
      }
      return;
    }

    if (this.mainMenuPage === 'play') {
      if (idx === 0) {
        this.startLocalMatch(false);
      } else if (idx === 1) {
        this.setMainMenuPage('multiplayer', 0);
      } else {
        this.setMainMenuPage('root', 0);
      }
      return;
    }

    // this.mainMenuPage === 'multiplayer'
    if (idx === 0) {
      this.rogue.active = false;
      this.localCoopActive = false;
      this.refreshOnlineLobbyUI();
      this.elOverlayOnline.classList.add('visible');
    } else if (idx === 1) {
      this.startLocalMatch(true);
    } else {
      this.setMainMenuPage('play', 1);
    }
  }

  private copyTextWithStatus(text: string, label: string): void {
    void navigator.clipboard?.writeText(text).then(() => {
      this.elOnlineStatus.textContent = `${label} COPIED // WAITING FOR P2...`;
      this.elOnlineStatus.classList.remove('error');
    });
  }

  private bindUI(canvas: HTMLCanvasElement): void {
    this.setMainMenuPage(this.mainMenuPage, 0);

    document.getElementById('btn-close-stages')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.elOverlayStages.classList.remove('visible');
      this.updateTouchControlsHUD();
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
      const maxCh = Math.max(1, this.unlockedCount);
      this.onlineLobbyStageIdx = (this.onlineLobbyStageIdx - 1 + maxCh) % maxCh;
      this.refreshOnlineLobbyUI();
    });

    document.getElementById('btn-online-next-ch')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playUiClick();
      const maxCh = Math.max(1, this.unlockedCount);
      this.onlineLobbyStageIdx = (this.onlineLobbyStageIdx + 1) % maxCh;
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

    this.elBtnShopReroll.addEventListener('click', () => {
      this.audio.unlock();
      if (this.rogue.rerollShop()) {
        this.audio.playMenuTransition();
        this.syncRoguelikeScene3D(true);
        this.renderShopUI();
      } else {
        this.audio.playUiClick();
      }
    });

    document.getElementById('btn-shop-next')!.addEventListener('click', () => {
      if (!this.rogue.active || this.phase !== 'roguelike_shop') return;
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.rogue.advanceToNextBlind(TABLES.length);
      this.loadCurrentRoguelikeBlind();
    });

    // Top-left VCR OSD status badge (toggles PLAY <-> PAUSE when clicked)
    this.elOsdStatus.addEventListener('click', () => {
      this.elOsdStatus.blur();
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.togglePause();
    });

    // Touch Camera Switcher & Dedicated VCR Cue Power Pull-Back Bar
    this.elBtnTouchCam.addEventListener('click', (e) => {
      e.stopPropagation();
      this.enableTouchUi();
      this.audio.unlock();
      this.audio.playUiClick();
      this.cycleCameraMode();
      this.updateTouchControlsHUD();
    });

    const updatePowerFromTrackY = (clientY: number) => {
      const r = this.elTouchPowerTrack.getBoundingClientRect();
      if (r.height <= 0) return;
      const topPad = Math.min(r.height * 0.22, 28);
      const botPad = 10;
      const avail = Math.max(20, r.height - topPad - botPad);
      const ratio = (clientY - (r.top + topPad)) / avail;
      this.power = Math.max(0, Math.min(1, ratio));
      this.updateHUD();
    };

    this.elTouchPowerTrack.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.enableTouchUi();
      this.audio.unlock();
      if (this.paused || this.isSubModalOpen() || !this.isMyTurn()) return;
      if (this.phase !== 'aiming' && this.phase !== 'charging') return;

      this.touchPowerPointerId = e.pointerId;
      try {
        this.elTouchPowerTrack.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture unsupported
      }
      this.setPhase('charging');
      updatePowerFromTrackY(e.clientY);
    });

    this.elTouchPowerTrack.addEventListener('pointermove', (e) => {
      if (this.touchPowerPointerId !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.phase === 'charging' && this.isMyTurn()) {
        updatePowerFromTrackY(e.clientY);
      }
    });

    const finishTouchPowerPull = (e: PointerEvent, cancelled: boolean) => {
      if (this.touchPowerPointerId !== e.pointerId) return;
      this.touchPowerPointerId = null;
      if (this.phase !== 'charging' || !this.isMyTurn()) return;
      if (cancelled || this.power < 0.06) {
        this.power = 0;
        this.setPhase('aiming');
        this.updateHUD();
      } else {
        this.fireShot();
      }
    };

    this.elTouchPowerTrack.addEventListener('pointerup', (e) => finishTouchPowerPull(e, false));
    this.elTouchPowerTrack.addEventListener('pointercancel', (e) => finishTouchPowerPull(e, true));

    document.getElementById('btn-resume')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPaused(false);
    });
    document.getElementById('btn-pause-restart')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.setPaused(false);
      if (this.rogue.active) {
        this.startRoguelikeRun();
      } else {
        if (this.localCoopActive) {
        const starter = this.nextStarter === 1 ? 2 : 1;
        this.nextStarter = starter;
        this.loadStage(this.stageIndex, false);
        this.onlineTurn = starter;
        this.activeShooter = starter;
        this.updateHUD();
        return;
      }
      this.loadStage(this.stageIndex, false);
      }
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
      this.rogue.active = false;
      this.localCoopActive = false;
      this.scene.syncRoguelike3D(false, [], [], [], false);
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
      const nextStageIdx = next >= TABLES.length ? 0 : next;
      if (this.localCoopActive) {
        const starter = this.nextStarter === 1 ? 2 : 1;
        this.nextStarter = starter;
        this.loadStage(nextStageIdx, false);
        this.onlineTurn = starter;
        this.activeShooter = starter;
        this.updateHUD();
        return;
      }
      this.loadStage(nextStageIdx, false);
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
      if (this.localCoopActive) {
        const starter = this.nextStarter === 1 ? 2 : 1;
        this.nextStarter = starter;
        this.loadStage(this.stageIndex, false);
        this.onlineTurn = starter;
        this.activeShooter = starter;
        this.updateHUD();
        return;
      }
      this.loadStage(this.stageIndex, false);
    });

    document.getElementById('btn-retry-stage')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      if (this.rogue.active) {
        this.startRoguelikeRun();
      } else {
        if (this.localCoopActive) {
        const starter = this.nextStarter === 1 ? 2 : 1;
        this.nextStarter = starter;
        this.loadStage(this.stageIndex, false);
        this.onlineTurn = starter;
        this.activeShooter = starter;
        this.updateHUD();
        return;
      }
      this.loadStage(this.stageIndex, false);
      }
    });

    document.getElementById('btn-back-menu')!.addEventListener('click', () => {
      this.audio.unlock();
      this.audio.playMenuTransition();
      this.rogue.active = false;
      this.localCoopActive = false;
      this.scene.syncRoguelike3D(false, [], [], [], false);
      this.setPhase('menu');
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    const syncPinchGestureAnchor = () => {
      const pts = Array.from(this.activeTouches.values());
      if (pts.length < 2) return;
      this.pinchPrevDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      this.pinchPrevMidX = (pts[0].x + pts[1].x) * 0.5;
      this.pinchPrevMidY = (pts[0].y + pts[1].y) * 0.5;
    };

    canvas.addEventListener('pointerdown', (e) => {
      this.audio.unlock();

      if (e.pointerType === 'touch') {
        this.enableTouchUi();
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this.activeTouches.size >= 2) {
          this.touchMode = 'gesture';
          this.touchPrimaryId = null;
          this.touchLastTablePt = null;
          syncPinchGestureAnchor();
          return;
        }

        this.touchPrimaryId = e.pointerId;
        this.touchDownX = e.clientX;
        this.touchDownY = e.clientY;
        this.touchDownTime = performance.now();
        this.touchMovedPx = 0;

        if (this.paused || this.isSubModalOpen()) {
          this.touchMode = 'none';
          return;
        }

        // Tap-once-to-inspect, tap-again-to-act for 3D Rim Artifacts, Consumables & Shop items on touch
        if (this.rogue.active && (this.phase === 'aiming' || this.phase === 'roguelike_shop')) {
          const hit3D = this.scene.pickRoguelikeItemAt(e.clientX, e.clientY);
          if (hit3D) {
            const sameAsInspected =
              this.hoveredRimItem !== null &&
              this.hoveredRimItem.kind === hit3D.kind &&
              this.hoveredRimItem.index === hit3D.index;
            if (sameAsInspected) {
              if (this.phase === 'roguelike_shop') {
                if (hit3D.kind === 'shop') this.handleShopBuy(hit3D.index);
                else if (hit3D.kind === 'artifact') this.handleShopSellArtifact(hit3D.index);
                else if (hit3D.kind === 'consumable') this.handleShopSellConsumable(hit3D.index);
              } else if (this.phase === 'aiming' && hit3D.kind === 'consumable') {
                this.useRoguelikeConsumable(hit3D.index);
              } else {
                this.hoveredRimItem = null;
                this.scene.setHoveredRoguelikeItem(null);
                this.updateRogueHoverTip();
              }
            } else {
              this.audio.playUiClick();
              this.hoveredRimItem = hit3D;
              this.scene.setHoveredRoguelikeItem(hit3D);
              this.updateRogueHoverTip();
            }
            this.touchMode = 'none';
            return;
          }
          if (this.hoveredRimItem && this.phase === 'aiming') {
            this.hoveredRimItem = null;
            this.scene.setHoveredRoguelikeItem(null);
            this.updateRogueHoverTip();
          }
        }

        if (this.phase === 'aiming' && this.isMyTurn()) {
          this.touchMode = 'aim';
          this.touchLastTablePt = this.scene.screenToTable(e.clientX, e.clientY);
        } else if (this.phase !== 'menu' && this.phase !== 'roguelike_shop') {
          this.touchMode = 'orbit';
        } else {
          this.touchMode = 'none';
        }
        return;
      }

      this.gamepad.clearModalFocus();
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (e.button === 2 || e.button === 1) {
        this.pointerRight = true;
        return;
      }

      if (this.paused || this.isSubModalOpen()) return;

      // Direct 3D interaction with Rim Artifacts, Rim Consumables, and 3D Shop Offers!
      if (this.rogue.active && e.button === 0) {
        const hit3D = this.scene.pickRoguelikeItemAt(e.clientX, e.clientY);
        if (this.phase === 'roguelike_shop' && hit3D) {
          if (hit3D.kind === 'shop') this.handleShopBuy(hit3D.index);
          else if (hit3D.kind === 'artifact') this.handleShopSellArtifact(hit3D.index);
          else if (hit3D.kind === 'consumable') this.handleShopSellConsumable(hit3D.index);
          return;
        }
        if (this.phase === 'aiming' && hit3D && hit3D.kind === 'consumable') {
          this.useRoguelikeConsumable(hit3D.index);
          return;
        }
      }

      if (this.phase === 'aiming' && e.button === 0 && this.isMyTurn()) {
        this.pointerDown = true;
        const pt = this.scene.screenToTable(e.clientX, e.clientY);
        this.dragStartTable = pt;
        this.power = 0;
        this.setPhase('charging');
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (!this.activeTouches.has(e.pointerId)) return;
        const prev = this.activeTouches.get(e.pointerId)!;
        const tdx = e.clientX - prev.x;
        const tdy = e.clientY - prev.y;
        prev.x = e.clientX;
        prev.y = e.clientY;

        if (this.paused || this.isSubModalOpen()) return;

        // 2-Finger Pinch-to-Zoom + 2-Finger Camera Orbit
        if (this.activeTouches.size >= 2) {
          this.touchMode = 'gesture';
          const pts = Array.from(this.activeTouches.values());
          const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
          const midX = (pts[0].x + pts[1].x) * 0.5;
          const midY = (pts[0].y + pts[1].y) * 0.5;

          if (this.pinchPrevDist > 1) {
            const dPinch = dist - this.pinchPrevDist;
            const dMidX = midX - this.pinchPrevMidX;
            const dMidY = midY - this.pinchPrevMidY;

            if (this.phase !== 'menu') {
              if (Math.abs(dPinch) > 0.4) {
                this.effects.camcorder.addRockerZoom(-dPinch * 2.6);
                this.scene.addCameraZoom(-dPinch * 1.4);
              }
              if (this.isMyTurn() && Math.hypot(dMidX, dMidY) > 0.4 && this.scene.camMode !== 'top') {
                if (this.scene.camMode !== 'orbit') {
                  this.setCameraMode('orbit', true);
                  this.updateTouchControlsHUD();
                }
                this.scene.addCameraOrbit(dMidX * 1.15, dMidY * 1.15);
              }
            }
          }

          this.pinchPrevDist = dist;
          this.pinchPrevMidX = midX;
          this.pinchPrevMidY = midY;
          return;
        }

        if (e.pointerId !== this.touchPrimaryId) return;
        this.touchMovedPx = Math.max(
          this.touchMovedPx,
          Math.hypot(e.clientX - this.touchDownX, e.clientY - this.touchDownY)
        );

        if (this.touchMode === 'orbit') {
          if (this.isMyTurn() && this.scene.camMode !== 'top') {
            if (this.scene.camMode !== 'orbit') {
              this.setCameraMode('orbit', true);
              this.updateTouchControlsHUD();
            }
            this.scene.addCameraOrbit(tdx * 1.1, tdy * 1.1);
          }
          return;
        }

        if (this.touchMode === 'aim' && this.phase === 'aiming' && this.isMyTurn()) {
          const cue = this.getCueBall();
          if (!cue || !cue.active) return;

          if (this.scene.camMode === 'cue') {
            // In behind-ball Cue view, horizontal finger drag smoothly rotates aim angle
            const curAng = Math.atan2(this.aimDir.z, this.aimDir.x);
            const nextAng = curAng + tdx * 0.0042;
            this.aimDir = { x: Math.cos(nextAng), z: Math.sin(nextAng) };
          } else {
            const pt = this.scene.screenToTable(e.clientX, e.clientY);
            if (pt) {
              if (
                this.touchLastTablePt &&
                Math.hypot(pt.x - cue.x, pt.z - cue.z) > 0.22 &&
                Math.hypot(this.touchLastTablePt.x - cue.x, this.touchLastTablePt.z - cue.z) > 0.22
              ) {
                const aPrev = Math.atan2(
                  this.touchLastTablePt.z - cue.z,
                  this.touchLastTablePt.x - cue.x
                );
                const aNow = Math.atan2(pt.z - cue.z, pt.x - cue.x);
                let dAng = aNow - aPrev;
                while (dAng > Math.PI) dAng -= Math.PI * 2;
                while (dAng < -Math.PI) dAng += Math.PI * 2;
                // Adaptive sensitivity: slow drags give ultra-fine cut precision; fast sweeps turn 1:1
                const sens = Math.abs(dAng) < 0.018 ? 0.68 : 0.96;
                const curAng = Math.atan2(this.aimDir.z, this.aimDir.x) + dAng * sens;
                this.aimDir = { x: Math.cos(curAng), z: Math.sin(curAng) };
              }
              this.touchLastTablePt = pt;
            }
          }
        }
        return;
      }

      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      if (this.pointerRight) {
        if (this.isMyTurn() && this.scene.camMode !== 'orbit') this.setCameraMode('orbit', true);
        if (this.isMyTurn()) this.scene.addCameraOrbit(dx, dy);
        return;
      }

      if (this.paused || this.isSubModalOpen()) return;

      if (
        this.rogue.active &&
        !this.pointerDown &&
        (this.phase === 'aiming' || this.phase === 'roguelike_shop')
      ) {
        const hit3D = this.scene.pickRoguelikeItemAt(e.clientX, e.clientY);
        const changed =
          (hit3D?.kind ?? null) !== (this.hoveredRimItem?.kind ?? null) ||
          (hit3D?.index ?? -1) !== (this.hoveredRimItem?.index ?? -1);
        if (changed) {
          this.hoveredRimItem = hit3D;
          this.scene.setHoveredRoguelikeItem(hit3D);
          this.updateRogueHoverTip();
        }
      }

      if (!this.isMyTurn()) return;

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

    const handleTouchEnd = (e: PointerEvent, isCancel: boolean) => {
      if (!this.activeTouches.has(e.pointerId)) return;
      this.activeTouches.delete(e.pointerId);

      // Quick single-finger tap on table points aim line straight toward tapped ball/pocket
      if (
        !isCancel &&
        e.pointerId === this.touchPrimaryId &&
        this.touchMode === 'aim' &&
        this.touchMovedPx < 11 &&
        performance.now() - this.touchDownTime < 280 &&
        this.phase === 'aiming' &&
        this.isMyTurn()
      ) {
        const pt = this.scene.screenToTable(e.clientX, e.clientY);
        const cue = this.getCueBall();
        if (pt && cue && cue.active) {
          const vx = pt.x - cue.x;
          const vz = pt.z - cue.z;
          const len = Math.hypot(vx, vz);
          if (len > 0.25) {
            this.aimDir = { x: vx / len, z: vz / len };
          }
        }
      }

      if (this.activeTouches.size >= 2) {
        syncPinchGestureAnchor();
      } else if (this.activeTouches.size === 0) {
        this.touchPrimaryId = null;
        this.touchMode = 'none';
        this.touchLastTablePt = null;
      } else {
        this.touchPrimaryId = null;
        this.touchMode = 'none';
      }
    };

    window.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') {
        handleTouchEnd(e, false);
        return;
      }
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

    window.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'touch') {
        handleTouchEnd(e, true);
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

      // Android handheld / keyboard D-Pad 2D navigation inside any open modal
      if (this.gamepad.hasOpenFocusableModal()) {
        if (code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
          e.preventDefault();
          const mdx = code === 'ArrowLeft' ? -1 : code === 'ArrowRight' ? 1 : 0;
          const mdy = code === 'ArrowUp' ? -1 : code === 'ArrowDown' ? 1 : 0;
          if (this.gamepad.moveModalFocus(mdx, mdy)) {
            this.audio.unlock();
            this.audio.playUiClick();
          }
          return;
        }
        if (code === 'Enter' && !e.repeat) {
          e.preventDefault();
          this.audio.unlock();
          this.gamepad.activateModalFocus();
          return;
        }
      }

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

      if (this.rogue.active && this.phase === 'roguelike_shop') {
        if ((code === 'Enter' || code === 'Space') && !e.repeat) {
          e.preventDefault();
          this.audio.unlock();
          this.audio.playMenuTransition();
          this.rogue.advanceToNextBlind(TABLES.length);
          this.loadCurrentRoguelikeBlind();
          return;
        }
        if (code === 'KeyR' && !e.repeat) {
          e.preventDefault();
          this.audio.unlock();
          if (this.rogue.rerollShop()) {
            this.audio.playMenuTransition();
            this.syncRoguelikeScene3D(true);
            this.renderShopUI();
          }
          return;
        }
      }

      if (this.rogue.active && this.phase === 'aiming' && !this.paused && !e.repeat) {
        if (code === 'Digit1' && MAX_CONSUMABLES >= 1) {
          this.useRoguelikeConsumable(0);
          return;
        }
        if (code === 'Digit2' && MAX_CONSUMABLES >= 2) {
          this.useRoguelikeConsumable(1);
          return;
        }
      }

      if (
        code === 'KeyP' &&
        this.phase !== 'menu' &&
        this.phase !== 'roguelike_shop' &&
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
        this.phase !== 'roguelike_shop' &&
        !this.paused &&
        !this.onlineMatchActive
      ) {
        this.audio.unlock();
        this.audio.playMenuTransition();
        if (this.rogue.active) {
          this.startRoguelikeRun();
        } else {
          if (this.localCoopActive) {
        const starter = this.nextStarter === 1 ? 2 : 1;
        this.nextStarter = starter;
        this.loadStage(this.stageIndex, false);
        this.onlineTurn = starter;
        this.activeShooter = starter;
        this.updateHUD();
        return;
      }
      this.loadStage(this.stageIndex, false);
        }
      } else if (
        code === 'KeyM' &&
        this.phase !== 'menu' &&
        !this.onlineMatchActive &&
        !this.rogue.active
      ) {
        this.audio.unlock();
        this.audio.playMenuTransition();
        if (this.paused) this.setPaused(false);
        this.elOverlayStages.classList.toggle('visible');
        this.updateTouchControlsHUD();
      } else if (code === 'KeyV') {
        this.audio.unlock();
        const muted = this.audio.toggleMute();
        if (!muted) this.audio.playUiClick();
      } else if (code === 'Escape' || code === 'Backspace' || code === 'BrowserBack') {
        e.preventDefault();
        this.audio.unlock();
        this.handleBackOrCancelAction();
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

  private handleBackOrCancelAction(): void {
    if (this.elOverlayOnline.classList.contains('visible')) {
      this.audio.playMenuTransition();
      if (!this.onlineMatchActive && this.mp.state !== 'idle') {
        this.mp.disconnect(false);
      }
      this.elOverlayOnline.classList.remove('visible');
    } else if (this.elOverlayStages.classList.contains('visible')) {
      this.audio.playMenuTransition();
      this.elOverlayStages.classList.remove('visible');
      this.updateTouchControlsHUD();
    } else if (this.phase === 'menu') {
      if (this.mainMenuPage === 'multiplayer') {
        this.audio.playMenuTransition();
        this.setMainMenuPage('play', 1);
      } else if (this.mainMenuPage === 'play') {
        this.audio.playMenuTransition();
        this.setMainMenuPage('root', 0);
      }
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
      this.gpCharging = false;
      this.touchPowerPointerId = null;
      this.power = 0;
      this.setPhase('aiming');
      this.updateHUD();
    } else if (
      this.phase !== 'roguelike_shop' &&
      this.phase !== 'stage_clear' &&
      this.phase !== 'game_over' &&
      this.phase !== 'scratch_vhs'
    ) {
      this.audio.playMenuTransition();
      this.setPaused(true);
    }
  }

  private cycleRoguelikeRimInspector(): void {
    if (!this.rogue.active || this.phase !== 'aiming') return;
    const total = this.rogue.artifacts.length + this.rogue.consumables.length;
    if (total === 0) return;

    this.gpRimCycleIdx = (this.gpRimCycleIdx + 1) % (total + 1);
    if (this.gpRimCycleIdx >= total) {
      this.hoveredRimItem = null;
      this.scene.setHoveredRoguelikeItem(null);
      this.updateRogueHoverTip();
      return;
    }

    if (this.gpRimCycleIdx < this.rogue.artifacts.length) {
      const idx = this.gpRimCycleIdx;
      this.hoveredRimItem = {
        kind: 'artifact',
        index: idx,
        itemId: this.rogue.artifacts[idx],
      };
    } else {
      const idx = this.gpRimCycleIdx - this.rogue.artifacts.length;
      this.hoveredRimItem = {
        kind: 'consumable',
        index: idx,
        itemId: this.rogue.consumables[idx],
      };
    }
    this.scene.setHoveredRoguelikeItem(this.hoveredRimItem);
    this.updateRogueHoverTip();
  }

  /** Processes Retroid Pocket / HTML5 Gamepad controls across all menus, modals, shop, and 3D gameplay. */
  private stepGamepadInput(dt: number): void {
    const gp = this.gamepad.poll(dt);
    if (!gp.connected) return;

    if (gp.anyActivity) {
      this.audio.unlock();
    }

    if (gp.l3JustPressed) {
      const muted = this.audio.toggleMute();
      if (!muted) this.audio.playUiClick();
    }
    if (gp.r3JustPressed && !this.isSubModalOpen()) {
      this.audio.playUiClick();
      this.toggleVHS();
    }

    // 1. Open focusable modals (Online, Channels, Pause, Roguelike Shop, Stage Clear, Game Over)
    if (this.gamepad.hasOpenFocusableModal()) {
      if (gp.anyActivity) {
        this.gamepad.ensureModalFocus();
      }
      const mdx = gp.navLeft ? -1 : gp.navRight ? 1 : 0;
      const mdy = gp.navUp ? -1 : gp.navDown ? 1 : 0;
      if ((mdx !== 0 || mdy !== 0) && this.gamepad.moveModalFocus(mdx, mdy)) {
        this.audio.playUiClick();
      }
      if (gp.southJustPressed) {
        this.gamepad.activateModalFocus();
        return;
      }
      if (gp.eastJustPressed) {
        if (document.activeElement === this.elOnlineCodeInput) {
          this.elOnlineCodeInput.blur();
        } else if (this.phase !== 'roguelike_shop' && this.phase !== 'stage_clear' && this.phase !== 'game_over') {
          this.handleBackOrCancelAction();
        }
        return;
      }
      if (this.phase === 'roguelike_shop') {
        if (gp.westJustPressed) {
          if (this.rogue.rerollShop()) {
            this.audio.playMenuTransition();
            this.syncRoguelikeScene3D(true);
            this.renderShopUI();
          } else {
            this.audio.playUiClick();
          }
          return;
        }
        if (gp.startJustPressed) {
          this.audio.playMenuTransition();
          this.rogue.advanceToNextBlind(TABLES.length);
          this.loadCurrentRoguelikeBlind();
          return;
        }
      } else if (gp.startJustPressed && this.paused) {
        this.audio.playMenuTransition();
        this.setPaused(false);
        return;
      }
      return;
    }

    this.gamepad.clearModalFocus();

    // 2. Main Menu (no submodal open)
    if (this.phase === 'menu') {
      if (gp.navUp) {
        this.setMainMenuSelection(this.mainMenuIdx - 1, true);
      } else if (gp.navDown) {
        this.setMainMenuSelection(this.mainMenuIdx + 1, true);
      }
      if (gp.southJustPressed || gp.startJustPressed) {
        this.activateMainMenuItem(this.mainMenuIdx);
      } else if (gp.eastJustPressed) {
        if (this.mainMenuPage !== 'root') {
          this.handleBackOrCancelAction();
        } else {
          this.activateMainMenuItem(this.mainMenuIdx);
        }
      }
      return;
    }

    // 3. Live Gameplay Controls
    if (gp.startJustPressed) {
      this.audio.playMenuTransition();
      this.togglePause();
      return;
    }

    if (gp.northJustPressed) {
      this.audio.playUiClick();
      this.cycleCameraMode();
      this.updateTouchControlsHUD();
    }

    if (gp.selectJustPressed) {
      if (this.rogue.active && this.phase === 'aiming') {
        this.audio.playUiClick();
        this.cycleRoguelikeRimInspector();
      } else if (!this.rogue.active && !this.onlineMatchActive) {
        this.audio.playMenuTransition();
        this.elOverlayStages.classList.add('visible');
        this.gamepad.ensureModalFocus();
        return;
      }
    }

    if (gp.westJustPressed) {
      if (this.rogue.active && this.phase === 'aiming' && this.rogue.consumables.length > 0) {
        const slot =
          this.hoveredRimItem && this.hoveredRimItem.kind === 'consumable'
            ? this.hoveredRimItem.index
            : 0;
        this.useRoguelikeConsumable(slot);
      } else if (!this.rogue.active && !this.onlineMatchActive) {
        this.audio.playUiClick();
        this.rerollRoom();
      }
    }

    // Right Analog Stick -> 3D Camera Orbit (only during player's own turn)
    if (this.isMyTurn() && Math.hypot(gp.rx, gp.ry) > 0.02) {
      if (this.scene.camMode !== 'top' || Math.hypot(gp.rx, gp.ry) > 0.45) {
        if (this.scene.camMode !== 'orbit') {
          this.setCameraMode('orbit', true);
          this.updateTouchControlsHUD();
        }
        this.scene.addCameraOrbit(gp.rx * dt * 210, gp.ry * dt * 165);
      }
    }

    // D-Pad Up / Down -> Motorized Handheld Camcorder Zoom
    if (gp.dpadUp) {
      this.effects.camcorder.driveRockerKey(1, dt);
    } else if (gp.dpadDown) {
      this.effects.camcorder.driveRockerKey(-1, dt);
    }

    if (!this.isMyTurn()) return;

    // Cancel shot while charging via East button (B)
    if (gp.eastJustPressed && this.phase === 'charging') {
      this.handleBackOrCancelAction();
      return;
    }

    // Cue Aiming: Left Analog Stick (camera-relative 360° or behind-ball) + D-Pad Left/Right fine rotation
    if (this.phase === 'aiming' || (this.phase === 'charging' && this.gpCharging)) {
      const fineMul = gp.l1 ? 0.24 : 1.0;

      // D-Pad Left / Right fine angular micro-adjust
      let dpadRot = 0;
      if (gp.dpadLeft) dpadRot -= 1;
      if (gp.dpadRight) dpadRot += 1;
      if (dpadRot !== 0) {
        const curAng = Math.atan2(this.aimDir.z, this.aimDir.x);
        const nextAng = curAng + dpadRot * 1.15 * fineMul * dt;
        this.aimDir = { x: Math.cos(nextAng), z: Math.sin(nextAng) };
      }

      // Left Stick aiming
      const lMag = Math.hypot(gp.lx, gp.ly);
      if (lMag > 0.02) {
        if (this.scene.camMode === 'cue') {
          const curve = gp.lx * (0.25 + 0.75 * gp.lx * gp.lx);
          const curAng = Math.atan2(this.aimDir.z, this.aimDir.x);
          const nextAng = curAng + curve * 1.75 * fineMul * dt;
          this.aimDir = { x: Math.cos(nextAng), z: Math.sin(nextAng) };
        } else {
          // Project camera screen-right and screen-up vectors onto the XZ table plane
          const cam = this.scene.camera;
          const e = cam.matrixWorld.elements;
          // Column 0 of camera matrixWorld is world-space camera Right; Column 1 is world-space camera Up
          let rightX = e[0];
          let rightZ = e[2];
          let upX = e[4];
          let upZ = e[6];
          const rLen = Math.hypot(rightX, rightZ) || 1;
          rightX /= rLen;
          rightZ /= rLen;
          const uLen = Math.hypot(upX, upZ) || 1;
          upX /= uLen;
          upZ /= uLen;

          // Stick Up is negative ly -> maps to +screenUp on table
          const worldDirX = rightX * gp.lx - upX * gp.ly;
          const worldDirZ = rightZ * gp.lx - upZ * gp.ly;
          if (Math.hypot(worldDirX, worldDirZ) > 0.05) {
            const targetAng = Math.atan2(worldDirZ, worldDirX);
            const curAng = Math.atan2(this.aimDir.z, this.aimDir.x);
            let diff = targetAng - curAng;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            const turnRate = (1.6 + 8.5 * lMag * lMag) * fineMul;
            const nextAng = curAng + diff * Math.min(1, turnRate * dt);
            this.aimDir = { x: Math.cos(nextAng), z: Math.sin(nextAng) };
          }
        }
      }
    }

    // Shot Charging & Firing via South (A) or R2 trigger (hold L2 for slow-motion power control)
    if (this.phase === 'aiming' && (gp.southJustPressed || gp.r2JustPressed)) {
      this.gpCharging = true;
      this.gpChargeDir = 1;
      this.power = 0.08;
      this.setPhase('charging');
      this.updateHUD();
    } else if (this.phase === 'charging' && this.gpCharging) {
      const stillHeld = gp.south || gp.r2;
      if (!stillHeld || gp.southJustReleased || gp.r2JustReleased) {
        this.gpCharging = false;
        this.fireShot();
      } else {
        const speedMul = gp.l2 ? 0.38 : 1.05;
        this.power += this.gpChargeDir * dt * speedMul;
        if (this.power >= 1) {
          this.power = 1;
          this.gpChargeDir = -1;
        } else if (this.power <= 0.08) {
          this.power = 0.08;
          this.gpChargeDir = 1;
        }
        this.updateHUD();
      }
    }
  }

  private updateTapeTimecode(dt: number): void {
    this.tapeSec = Math.max(0, this.tapeSec + dt);
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);
    // Cap rendering to 60 FPS on 120 Hz ProMotion displays (12.5 ms midpoint avoids 60 Hz jitter drops)
    // and throttle to ~8 FPS when the tab/window is hidden to preserve battery & thermals.
    const minFrameMs = document.hidden ? 120 : 12.5;
    if (this.lastRenderMs > 0 && now - this.lastRenderMs < minFrameMs) {
      return;
    }
    this.lastRenderMs = now;
    const dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    this.stepGamepadInput(dt);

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

    if (this.rogueFormulaTimer > 0) {
      this.rogueFormulaTimer = Math.max(0, this.rogueFormulaTimer - dt);
      if (this.rogueFormulaTimer === 0) {
        this.updateHUD();
      }
    }

    // Drive Player 2 AI cue aiming, charging & shot release in singleplayer 1v1 (disabled in Roguelike & Local Co-Op)
    if (!this.rogue.active && !this.onlineMatchActive && !this.localCoopActive && this.onlineTurn === 2) {
      if (this.phase === 'aiming' && !this.ai.isActive()) {
        this.ai.beginTurn(this.balls, this.table, this.friction, this.stageIndex, this.aimDir);
      }
      if (this.ai.isActive() && (this.phase === 'aiming' || this.phase === 'charging')) {
        const aiStep = this.ai.step(dt);
        this.aimDir = aiStep.aimDir;
        this.power = aiStep.power;
        if (aiStep.fire) {
          this.fireShot();
        } else {
          const wantPhase: GamePhase = aiStep.charging ? 'charging' : 'aiming';
          if (this.phase !== wantPhase) {
            this.setPhase(wantPhase);
          }
        }
      }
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
        if (this.rogue.active) {
          if (this.rogue.roundScore >= this.rogue.targetScore) {
            this.audio.playStageClear();
            this.effects.triggerStageClear();
            this.openRoguelikeShop();
          } else if (this.rogue.shotsLeft <= 0) {
            this.triggerRoguelikeGameOver();
          } else {
            this.setPhase('aiming');
            this.updateHUD();
          }
        } else {
          this.setPhase('aiming');
          this.updateHUD();
        }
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
              this.shotPocketedIds.add(ball.id);
              this.scratchDropTimer = 0.22;
              this.audio.playPocket(0, true);
            } else {
              this.shotPocketed.push(ball.num);
              this.shotPocketedIds.add(ball.id);
              if (this.rogue.active) {
                this.roguePocketedRecords.push({
                  num: ball.num,
                  banked: (ball.railBounces ?? 0) > 0,
                  carom: Boolean(ball.caromTouched),
                  bonusChips: ball.bonusChips ?? 0,
                });
              }
              const nextCombo = this.combo + this.shotPocketed.length;
              if (Math.random() < 0.25) {
                this.effects.camcorder.triggerActionZoom(0.18, 0.85);
              }
              this.audio.playPocket(nextCombo);
            }
          },
          this.rogue.active
            ? {
                sealedPocketIds: this.rogue.sealedPocketIds,
                oneTouchChargesRef: this.activeOneTouchRef ?? undefined,
                onOneTouchActivated: (ball) => {
                  this.audio.playUiClick();
                  events.push({
                    type: 'ball_hit',
                    intensity: 0.9,
                    x: ball.x,
                    z: ball.z,
                  });
                },
              }
            : undefined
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

    if (
      this.phase === 'striking' ||
      this.phase === 'simulating' ||
      this.phase === 'scratch_vhs'
    ) {
      this.scene.requestShadowUpdate();
    }
    this.scene.syncBalls(this.balls, dt);

    const cueBall = this.getCueBall();
    const twinCueBall = this.rogue.active ? this.getSecondaryCueBall() : undefined;
    const showCue =
      this.phase === 'aiming' || this.phase === 'charging' || this.phase === 'striking';
    const allowAimGuide = !this.rogue.active || this.rogue.isAimGuideAllowed();
    const preview =
      cueBall &&
      allowAimGuide &&
      this.isMyTurn() &&
      (this.phase === 'aiming' || this.phase === 'charging')
        ? computeShotPreview(
            cueBall,
            this.aimDir,
            this.balls,
            this.table,
            this.rogue.active ? this.rogue.sealedPocketIds : undefined
          )
        : null;

    this.scene.updateCueAndAim(
      cueBall,
      this.aimDir,
      this.power,
      preview,
      showCue,
      strikeProgress,
      twinCueBall
    );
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
