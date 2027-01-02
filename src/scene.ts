import * as THREE from 'three';
import {
  computeTableRimItemSlots,
  createRoguelikeItem3D,
  type RimPickMeta,
} from './artifacts3d';
import type { HandheldCameraSample } from './effects/handheld-camcorder';
import { BALL_RADIUS, offsetPolygon } from './levels';
import {
  buildPoolroomsNatatorium,
  type FloatingPoolProp,
  setPoolroomsCausticsTime,
} from './poolrooms_gen';
import { PostFXPipeline } from './postfx';
import type { ArtifactId, ConsumableId, ShopOffer } from './roguelike';
import {
  formatSeedCode,
  generateLiminalEnvironment,
  type GeneratedEnvironmentPlan,
  type PortalSpec,
  randomSeed,
} from './procgen';
import {
  BALL_COLORS,
  createBallTexture,
  createCueTexture,
  createDrainGrateTexture,
  createEnvTexture,
  createSurfaceTexture,
  createWallTexture,
  WORLD_UV_SCALE,
} from './textures';
import type {
  BallState,
  CameraMode,
  MenuCloseupShot,
  PhysicsEvent,
  ShotPreview,
  TableDef,
  Vec2,
} from './types';

interface Particle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

interface RingWave {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface OccludableMatEntry {
  mat: THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean };
  baseOpacity: number;
}

interface OccludableItem {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  opacity: number;
  mats: OccludableMatEntry[];
}

interface Live3DItemEntry {
  meta: RimPickMeta;
  root: THREE.Group;
  modelGroup: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  baseY: number;
  pulse: number;
}

const FLOOR_Y = -2.4;
const RIM_HEIGHT = 0.8;
const RIM_WIDTH = 0.8;

function applyWorldBoxUVs(
  inputGeo: THREE.BufferGeometry,
  scale = WORLD_UV_SCALE
): THREE.BufferGeometry {
  const geo = inputGeo.index ? inputGeo.toNonIndexed() : inputGeo;
  geo.computeVertexNormals();

  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fn = new THREE.Vector3();

  for (let i = 0; i < pos.count; i += 3) {
    v0.fromBufferAttribute(pos, i);
    v1.fromBufferAttribute(pos, i + 1);
    v2.fromBufferAttribute(pos, i + 2);
    e1.subVectors(v1, v0);
    e2.subVectors(v2, v0);
    fn.crossVectors(e1, e2).normalize();

    const ax = Math.abs(fn.x);
    const ay = Math.abs(fn.y);
    const az = Math.abs(fn.z);

    for (let k = 0; k < 3; k++) {
      const idx = i + k;
      const x = pos.getX(idx);
      const y = pos.getY(idx);
      const z = pos.getZ(idx);

      if (ay >= 0.65) {
        uvs[idx * 2] = x * scale;
        uvs[idx * 2 + 1] = z * scale;
      } else if (az >= ax) {
        uvs[idx * 2] = x * scale;
        uvs[idx * 2 + 1] = y * scale;
      } else {
        uvs[idx * 2] = z * scale;
        uvs[idx * 2 + 1] = y * scale;
      }
    }
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

export class PoolScene {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly postfx: PostFXPipeline;

  private envGroup = new THREE.Group();
  private ceilingGroup = new THREE.Group();
  private tableGroup = new THREE.Group();
  private sealedDrainGroup = new THREE.Group();
  private roguelikeGroup = new THREE.Group();
  private ballGroup = new THREE.Group();
  private fxGroup = new THREE.Group();
  private aimGroup = new THREE.Group();

  private live3DItems: Live3DItemEntry[] = [];
  private hoveredRimPick: RimPickMeta | null = null;
  private inRoguelikeShop = false;

  private ballMeshes = new Map<number, THREE.Mesh>();
  private ballShadows = new Map<number, THREE.Mesh>();
  private ballTexCache = new Map<number, THREE.CanvasTexture>();
  private surfaceTexture: THREE.CanvasTexture | null = null;
  private wallTexture: THREE.CanvasTexture | null = null;
  private grateTexture: THREE.CanvasTexture | null = null;
  private envTexture: THREE.Texture | null = null;

  private hemiLight: THREE.HemisphereLight;
  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private accentLight: THREE.PointLight;
  private flickerLamp: THREE.MeshBasicMaterial | null = null;
  private flickerTimer = 0;
  private motes: THREE.Points | null = null;
  private waterMeshes: THREE.Mesh[] = [];
  private floatingBeachBalls: FloatingPoolProp[] = [];
  private envTextures: THREE.Texture[] = [];
  private occludables: OccludableItem[] = [];
  private ceilingMats: OccludableMatEntry[] = [];
  private currentCeilingY = 8.0;
  private ceilingOpacity = 1.0;
  private currentTable: TableDef | null = null;
  private currentTileBaseTint = '#ffffff';
  private isNightEnv = false;
  private tableTileMats: THREE.MeshStandardMaterial[] = [];
  private currentSeed = randomSeed();

  // Cue stick
  private cuePivot = new THREE.Group();
  private cueStick: THREE.Mesh;
  private currentCueTilt = 0.15;
  private currentCuePivotY = BALL_RADIUS + 0.03;

  // Aim guides
  private aimLine: THREE.Line;
  private twinAimLine: THREE.Line;
  private ghostBall: THREE.Mesh;
  private ghostRing: THREE.Mesh;
  private targetLine: THREE.Line;
  private bounceLine: THREE.Line;
  private handPreviewBall: THREE.Mesh;

  // Shared geometries
  private ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 36, 24);
  private shadowGeo = new THREE.CircleGeometry(BALL_RADIUS * 1.28, 24);
  private sparkGeo = new THREE.SphereGeometry(0.048, 8, 6);
  private ringGeo = new THREE.RingGeometry(0.18, 0.24, 32);

  private particles: Particle[] = [];
  private waves: RingWave[] = [];

  private tablePlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -BALL_RADIUS);
  private raycaster = new THREE.Raycaster();
  private ndc = new THREE.Vector2();

  public camMode: CameraMode = 'orbit';
  private orbitYaw = 0.42;
  private orbitPitch = 0.82;
  private orbitDist = 15.2;
  private baseOrbitDist = 15.2;
  private tableSpanX = 12.0;
  private tableSpanZ = 7.2;
  private userOrbitedStage = false;
  private lastWasPortrait = false;
  private baseCamPos = new THREE.Vector3(5, 11.5, 11.5);
  private targetCamPos = new THREE.Vector3(5, 11, 11);
  private targetLookAt = new THREE.Vector3(0, -0.15, 0);
  private currentLookAt = new THREE.Vector3(0, -0.15, 0);
  private topUpBlend = 0;
  private currentCamUp = new THREE.Vector3(0, 1, 0);
  private targetCamUp = new THREE.Vector3(0, 1, 0);
  private shakeIntensity = 0;
  private elapsed = 0;
  private vhsLowRes = true;

  // Main Menu extreme close-up B-roll director state
  private envCloseups: MenuCloseupShot[] = [];
  private menuCloseups: MenuCloseupShot[] = [];
  private activeCloseup: MenuCloseupShot | null = null;
  private lastCloseupKinds: string[] = [];
  private lastCloseupIdx = -1;
  private menuShotTimer = 0;
  private menuShotDuration = 3.8;
  private menuShotElapsed = 0;
  private wasInMenu = false;
  private currentBallsRef: BallState[] = [];
  public onMenuCameraCut: (() => void) | null = null;
  public onCameraMotion:
    | ((dt: number, panX: number, panY: number, zoom: number, roll: number) => void)
    | null = null;

  private prevCamQuat = new THREE.Quaternion();
  private prevFocusDist = 15.2;
  private prevCamFov = 44;
  private suppressMotionFrames = 2;
  private tmpDeltaQuat = new THREE.Quaternion();
  private tmpDeltaEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private tmpAxis = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();
  private lastShadowCueVis = false;
  private lastShadowCueX = NaN;
  private lastShadowCueZ = NaN;
  private lastShadowCueAngle = NaN;
  private lastShadowCuePull = NaN;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'default',
    });
    const initRes = this.computeInternalResolution(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(initRes.rw, initRes.rh, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#b3d2d4');
    this.scene.fog = new THREE.FogExp2('#a6c7c9', 0.015);

    this.camera = new THREE.PerspectiveCamera(
      44,
      window.innerWidth / window.innerHeight,
      0.1,
      200
    );
    this.camera.position.set(5, 11.5, 11.5);

    this.hemiLight = new THREE.HemisphereLight('#d0e8e8', '#4f6b6c', 0.88);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight('#fffdf5', 1.55);
    this.keyLight.position.set(8, 17, 10);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.camera.near = 2.5;
    this.keyLight.shadow.camera.far = 48;
    const d = 13;
    this.keyLight.shadow.camera.left = -d;
    this.keyLight.shadow.camera.right = d;
    this.keyLight.shadow.camera.top = d;
    this.keyLight.shadow.camera.bottom = -d;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.018;
    this.keyLight.shadow.radius = 2.6;
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight('#b9d6d8', 0.38);
    this.fillLight.position.set(-11, 7, -9);
    this.scene.add(this.fillLight);

    this.accentLight = new THREE.PointLight('#58c4cc', 9, 26, 1.8);
    this.accentLight.position.set(0, 4.2, 0);
    this.scene.add(this.accentLight);

    this.scene.add(this.envGroup);
    this.scene.add(this.ceilingGroup);
    this.scene.add(this.tableGroup);
    this.scene.add(this.sealedDrainGroup);
    this.scene.add(this.roguelikeGroup);
    this.scene.add(this.ballGroup);
    this.scene.add(this.fxGroup);
    this.scene.add(this.aimGroup);

    this.cuePivot.rotation.order = 'YXZ';
    const cueGeo = new THREE.CylinderGeometry(0.036, 0.088, 5.4, 20);
    cueGeo.rotateZ(-Math.PI / 2);
    cueGeo.translate(-2.7, 0, 0);
    const cueMat = new THREE.MeshStandardMaterial({
      map: createCueTexture(),
      roughness: 0.34,
      metalness: 0.14,
    });
    this.cueStick = new THREE.Mesh(cueGeo, cueMat);
    this.cueStick.castShadow = true;
    this.cuePivot.add(this.cueStick);
    this.cuePivot.visible = false;
    this.scene.add(this.cuePivot);

    const aimLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(1, 0, 0),
    ]);
    this.aimLine = new THREE.Line(
      aimLineGeo,
      new THREE.LineDashedMaterial({
        color: '#2c3d40',
        dashSize: 0.22,
        gapSize: 0.16,
        transparent: true,
        opacity: 0.85,
      })
    );
    this.aimGroup.add(this.aimLine);

    this.twinAimLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]),
      new THREE.LineDashedMaterial({
        color: '#2c3d40',
        dashSize: 0.18,
        gapSize: 0.16,
        transparent: true,
        opacity: 0.65,
      })
    );
    this.twinAimLine.visible = false;
    this.scene.add(this.twinAimLine);

    this.targetLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]),
      new THREE.LineBasicMaterial({ color: '#b88335', transparent: true, opacity: 0.92 })
    );
    this.aimGroup.add(this.targetLine);

    this.bounceLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(1, 0, 0)]),
      new THREE.LineDashedMaterial({
        color: '#3f595c',
        dashSize: 0.14,
        gapSize: 0.14,
        transparent: true,
        opacity: 0.65,
      })
    );
    this.aimGroup.add(this.bounceLine);

    this.ghostBall = new THREE.Mesh(
      this.ballGeo,
      new THREE.MeshBasicMaterial({
        color: '#ffffff',
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
      })
    );
    this.aimGroup.add(this.ghostBall);

    const gRingGeo = new THREE.RingGeometry(BALL_RADIUS * 0.86, BALL_RADIUS * 1.06, 32);
    gRingGeo.rotateX(-Math.PI / 2);
    this.ghostRing = new THREE.Mesh(
      gRingGeo,
      new THREE.MeshBasicMaterial({
        color: '#2c3d40',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
      })
    );
    this.aimGroup.add(this.ghostRing);
    this.aimGroup.visible = false;

    this.handPreviewBall = new THREE.Mesh(
      this.ballGeo,
      new THREE.MeshBasicMaterial({ color: '#4f9c7e', transparent: true, opacity: 0.6 })
    );
    this.handPreviewBall.visible = false;
    this.scene.add(this.handPreviewBall);

    this.shadowGeo.rotateX(-Math.PI / 2);
    this.ringGeo.rotateX(-Math.PI / 2);

    this.postfx = new PostFXPipeline(
      this.renderer,
      this.scene,
      this.camera,
      initRes.rw,
      initRes.rh
    );
  }

  private computeInternalResolution(viewW: number, viewH: number): { rw: number; rh: number } {
    const shortCss = Math.min(viewW, viewH);
    // Keep DPR=1 on desktop for cool MacBook thermals; boost up to 1.7x on compact mobile/portrait screens
    const dpr = shortCss < 640 ? Math.min(window.devicePixelRatio || 1, 1.7) : 1;
    const effW = Math.max(1, Math.round(viewW * dpr));
    const effH = Math.max(1, Math.round(viewH * dpr));
    if (!this.vhsLowRes) {
      return { rw: effW, rh: effH };
    }
    const scale = dpr > 1.05 ? 0.82 : 0.88;
    let rw = Math.round(effW * scale);
    let rh = Math.round(effH * scale);
    const maxLongEdge = shortCss < 640 ? 1160 : 1440;
    const longEdge = Math.max(rw, rh);
    if (longEdge > maxLongEdge) {
      const k = maxLongEdge / longEdge;
      rw = Math.round(rw * k);
      rh = Math.round(rh * k);
    }
    return { rw: Math.max(260, rw), rh: Math.max(260, rh) };
  }

  private isPortraitViewport(): boolean {
    return this.camera.aspect < 0.92;
  }

  /** World-space vertical span (in meters) visible at the focal plane — drives distance-adaptive VHS blur. */
  public getWorldViewSpan(): number {
    const dist = Math.max(0.5, this.camera.position.distanceTo(this.currentLookAt));
    return 2.0 * dist * Math.tan((this.camera.fov * Math.PI) / 360.0);
  }

  public getFocusTarget(): THREE.Vector3 {
    return this.currentLookAt;
  }

  public toggleVHS(): boolean {
    const enabled = this.postfx.toggleVHS();
    this.vhsLowRes = enabled;
    this.resize();
    return enabled;
  }

  public getSeedCode(): string {
    return formatSeedCode(this.currentSeed);
  }

  public requestShadowUpdate(): void {
    this.renderer.shadowMap.needsUpdate = true;
  }

  public loadTable(table: TableDef, balls: BallState[], seed = randomSeed()): void {
    this.currentTable = table;
    this.currentBallsRef = balls;
    this.currentSeed = seed;
    const theme = table.theme;

    this.disposeGroup(this.tableGroup);
    this.tableTileMats = [];
    this.disposeGroup(this.sealedDrainGroup);
    this.disposeGroup(this.ballGroup);
    this.ballMeshes.clear();
    this.ballShadows.clear();

    for (const tex of [
      this.surfaceTexture,
      this.wallTexture,
      this.grateTexture,
      this.envTexture,
    ]) {
      tex?.dispose();
    }
    this.surfaceTexture = createSurfaceTexture(theme.surface, theme.felt, theme.feltGlow);
    this.wallTexture = createWallTexture(theme);
    this.grateTexture = createDrainGrateTexture(theme.biome);
    this.envTexture = createEnvTexture(this.renderer, theme);

    this.scene.background = new THREE.Color(theme.bgColor);
    this.scene.fog = new THREE.FogExp2(theme.fogColor, theme.fogDensity);
    this.scene.environment = this.envTexture;

    this.hemiLight.color.set(theme.ambientColor);
    this.hemiLight.groundColor.set(
      theme.biome === 'parking' || theme.biome === 'mall' ? '#22272c' : '#586e6e'
    );
    this.hemiLight.intensity =
      theme.biome === 'corridor' ? 0.96 : theme.biome === 'parking' ? 0.72 : 0.86;
    this.keyLight.color.set(theme.lightColor);
    this.keyLight.intensity = theme.lightIntensity;
    this.fillLight.intensity = theme.biome === 'poolrooms' ? 0 : 0.38;
    this.accentLight.color.set(theme.accentLight);
    this.accentLight.intensity =
      theme.biome === 'poolrooms' ? 0 : theme.biome === 'parking' ? 14 : 8;

    const outerRim = offsetPolygon(table.outer, RIM_WIDTH);

    // 1. Procedurally generate surrounding rooms, walls, portals, doors, stairs & lights
    this.regenerateEnvironment(table, seed);

    // 2. Monolithic sunken architectural basin
    this.buildMonolithBasin(table, outerRim);

    // 3. Flush interior water drains / vents / grates
    this.buildFlushDrains(table);

    // 4. Spawn billiard balls
    this.spawnBallMeshes(balls);

    this.syncAimGuideColors(theme.biome);

    const spanX = table.bounds.maxX - table.bounds.minX + RIM_WIDTH * 2;
    const spanZ = table.bounds.maxZ - table.bounds.minZ + RIM_WIDTH * 2;
    this.tableSpanX = spanX;
    this.tableSpanZ = spanZ;
    this.baseOrbitDist = Math.max(12.2, Math.max(spanX * 0.9, spanZ * 1.42) + 3.4);
    this.orbitDist = this.baseOrbitDist;
    this.userOrbitedStage = false;
    const portrait = this.isPortraitViewport();
    this.lastWasPortrait = portrait;
    this.orbitYaw = portrait ? -1.42 : 0.42;
    this.orbitPitch = portrait ? 0.86 : 0.82;

    this.rebuildMenuCloseups(table, balls);
    this.suppressMotionFrames = 2;
    this.requestShadowUpdate();
  }

  private syncAimGuideColors(biome: TableDef['theme']['biome']): void {
    const lightFloor =
      !this.isNightEnv &&
      (biome === 'poolrooms' || biome === 'corridor' || biome === 'dreamcore');
    const guideMain = this.isNightEnv
      ? '#c8f1f7'
      : lightFloor
        ? '#294245'
        : '#f5f0e6';
    const guideTarget = this.isNightEnv
      ? '#ffd48f'
      : lightFloor
        ? '#9e5e24'
        : '#e8cb8e';
    const ghostCol = this.isNightEnv
      ? '#aef0fa'
      : lightFloor
        ? '#41696e'
        : '#f5f0e6';
    (this.aimLine.material as THREE.LineDashedMaterial).color.set(guideMain);
    (this.twinAimLine.material as THREE.LineDashedMaterial).color.set(guideMain);
    (this.bounceLine.material as THREE.LineDashedMaterial).color.set(guideMain);
    (this.targetLine.material as THREE.LineBasicMaterial).color.set(guideTarget);
    (this.ghostRing.material as THREE.MeshBasicMaterial).color.set(guideMain);
    (this.ghostBall.material as THREE.MeshBasicMaterial).color.set(ghostCol);
  }

  public spawnBallMeshes(balls: BallState[]): void {
    for (const b of balls) {
      if (this.ballMeshes.has(b.id)) continue;
      let tex = this.ballTexCache.get(b.num);
      if (!tex) {
        tex = createBallTexture(b.num);
        this.ballTexCache.set(b.num, tex);
      }
      const isGoldBonus = Boolean(b.bonusChips && b.bonusChips > 0);
      const mat = new THREE.MeshPhysicalMaterial({
        map: isGoldBonus ? null : tex,
        color: isGoldBonus ? '#ffd95e' : '#ffffff',
        roughness: isGoldBonus ? 0.11 : 0.13,
        metalness: isGoldBonus ? 0.65 : 0.03,
        clearcoat: 0.95,
        clearcoatRoughness: 0.06,
        reflectivity: 0.95,
      });
      const mesh = new THREE.Mesh(this.ballGeo, mat);
      mesh.position.set(b.x, b.y, b.z);
      if (!b.isCue) {
        mesh.rotation.set(0.35 + (b.num % 3) * 0.22, b.num * 1.15, -0.25);
      }
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.ballGroup.add(mesh);
      this.ballMeshes.set(b.id, mesh);

      const sMesh = new THREE.Mesh(
        this.shadowGeo,
        new THREE.MeshBasicMaterial({
          color: '#0d1414',
          transparent: true,
          opacity: b.isCue ? 0.52 : 0.45,
          depthWrite: false,
        })
      );
      sMesh.position.set(b.x, 0.012, b.z);
      this.ballGroup.add(sMesh);
      this.ballShadows.set(b.id, sMesh);
    }
    this.requestShadowUpdate();
  }

  public replaceBalls(balls: BallState[]): void {
    this.disposeGroup(this.ballGroup);
    this.ballMeshes.clear();
    this.ballShadows.clear();
    this.currentBallsRef = balls;
    this.spawnBallMeshes(balls);
    this.requestShadowUpdate();
  }

  /** Places heavy bolted circular steel cover plates over sealed pockets (`Sealed Drain` Boss Blind). */
  public setSealedPockets(table: TableDef, sealedIds: ReadonlySet<string>): void {
    this.disposeGroup(this.sealedDrainGroup);
    this.requestShadowUpdate();
    if (sealedIds.size === 0) return;

    const plateMat = new THREE.MeshStandardMaterial({
      color: '#5a3b36',
      roughness: 0.42,
      metalness: 0.72,
    });
    const boltMat = new THREE.MeshStandardMaterial({
      color: '#d9b45b',
      roughness: 0.28,
      metalness: 0.85,
    });

    for (const p of table.pockets) {
      if (!sealedIds.has(p.id)) continue;
      const cap = new THREE.Mesh(
        new THREE.CylinderGeometry(p.radius * 1.04, p.radius * 1.06, 0.036, 24),
        plateMat
      );
      cap.position.set(p.x, 0.018, p.z);
      cap.receiveShadow = true;
      this.sealedDrainGroup.add(cap);

      const cross1 = new THREE.Mesh(new THREE.BoxGeometry(p.radius * 1.5, 0.014, 0.06), boltMat);
      cross1.position.set(p.x, 0.04, p.z);
      cross1.rotation.y = Math.PI / 4;
      this.sealedDrainGroup.add(cross1);

      const cross2 = new THREE.Mesh(new THREE.BoxGeometry(p.radius * 1.5, 0.014, 0.06), boltMat);
      cross2.position.set(p.x, 0.04, p.z);
      cross2.rotation.y = -Math.PI / 4;
      this.sealedDrainGroup.add(cross2);
    }
  }

  /**
   * Rebuilds diegetic 3D Artifacts & Consumables physically seated along the North basin rim,
   * plus the 3 foreground 3D Shop Offer items on a dark-slate display tray when `inShop` is active.
   */
  public syncRoguelike3D(
    enabled: boolean,
    artifacts: readonly ArtifactId[],
    consumables: readonly ConsumableId[],
    shopOffers: readonly ShopOffer[],
    inShop: boolean
  ): void {
    this.disposeGroup(this.roguelikeGroup);
    this.live3DItems = [];
    this.inRoguelikeShop = enabled && inShop;
    this.ballGroup.visible = !(enabled && inShop);
    this.requestShadowUpdate();

    if (!enabled || !this.currentTable) return;

    const slots = computeTableRimItemSlots(this.currentTable, RIM_WIDTH);
    const padMat = new THREE.MeshStandardMaterial({
      color: '#182428',
      roughness: 0.55,
      metalness: 0.25,
    });

    // Subtle dark slot coaster pads on the North rim so empty vs occupied capacity (5 + 2) is tangible in 3D
    slots.artifactSlots.forEach((pt) => {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.25, 0.012, 20), padMat);
      pad.position.set(pt.x, RIM_HEIGHT + 0.006, pt.z);
      pad.receiveShadow = true;
      this.roguelikeGroup.add(pad);
    });
    slots.consumableSlots.forEach((pt) => {
      const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.22, 0.012, 18), padMat);
      pad.position.set(pt.x, RIM_HEIGHT + 0.006, pt.z);
      pad.receiveShadow = true;
      this.roguelikeGroup.add(pad);
    });

    // 1. Owned Passive 3D Artifacts on the North rim
    artifacts.forEach((artId, idx) => {
      const pt = slots.artifactSlots[idx];
      if (!pt) return;
      const meta: RimPickMeta = { kind: 'artifact', index: idx, itemId: artId };
      const built = createRoguelikeItem3D(artId, meta, 1.05);
      built.root.position.set(pt.x, RIM_HEIGHT + 0.012, pt.z);
      this.roguelikeGroup.add(built.root);
      this.live3DItems.push({
        meta,
        root: built.root,
        modelGroup: built.modelGroup,
        ringMat: built.ringMat,
        baseY: RIM_HEIGHT + 0.012,
        pulse: 0,
      });
    });

    // 2. Owned Single-Use 3D Consumables on the right North rim
    consumables.forEach((conId, idx) => {
      const pt = slots.consumableSlots[idx];
      if (!pt) return;
      const meta: RimPickMeta = { kind: 'consumable', index: idx, itemId: conId };
      const built = createRoguelikeItem3D(conId, meta, 1.0);
      built.root.position.set(pt.x, RIM_HEIGHT + 0.012, pt.z);
      this.roguelikeGroup.add(built.root);
      this.live3DItems.push({
        meta,
        root: built.root,
        modelGroup: built.modelGroup,
        ringMat: built.ringMat,
        baseY: RIM_HEIGHT + 0.012,
        pulse: 0,
      });
    });

    // 3. Foreground 3D Shop Display Tray + 3 Offered 3D Items when in post-Blind Shop
    if (inShop) {
      const trayY = RIM_HEIGHT + 0.03;
      const trayZ = 0.55;
      const trayBoard = new THREE.Mesh(
        new THREE.BoxGeometry(4.6, 0.055, 1.35),
        new THREE.MeshStandardMaterial({
          color: '#111d24',
          roughness: 0.48,
          metalness: 0.22,
        })
      );
      trayBoard.position.set(0, trayY, trayZ);
      trayBoard.castShadow = true;
      trayBoard.receiveShadow = true;
      this.roguelikeGroup.add(trayBoard);

      const trim = new THREE.Mesh(
        new THREE.BoxGeometry(4.66, 0.035, 1.41),
        new THREE.MeshStandardMaterial({
          color: '#b89449',
          roughness: 0.3,
          metalness: 0.78,
        })
      );
      trim.position.set(0, trayY - 0.012, trayZ);
      this.roguelikeGroup.add(trim);

      const xs = [-1.48, 0, 1.48];
      shopOffers.forEach((offer, idx) => {
        if (offer.sold || idx >= 3) return;
        const meta: RimPickMeta = { kind: 'shop', index: idx, itemId: offer.item.id };
        const built = createRoguelikeItem3D(offer.item.id, meta, 1.42);
        const itemY = trayY + 0.03;
        built.root.position.set(xs[idx], itemY, trayZ);
        this.roguelikeGroup.add(built.root);
        this.live3DItems.push({
          meta,
          root: built.root,
          modelGroup: built.modelGroup,
          ringMat: built.ringMat,
          baseY: itemY,
          pulse: 0.35,
        });
      });
    }
  }

  public pulseRoguelikeArtifact(slotIdx: number): void {
    for (const entry of this.live3DItems) {
      if (entry.meta.kind === 'artifact' && entry.meta.index === slotIdx) {
        entry.pulse = 1.0;
      }
    }
  }

  public setHoveredRoguelikeItem(pick: RimPickMeta | null): void {
    this.hoveredRimPick = pick;
  }

  /** Raycasts against all 3D Rim Artifacts, Consumables, and 3D Shop Offers. */
  public pickRoguelikeItemAt(clientX: number, clientY: number): RimPickMeta | null {
    if (this.live3DItems.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.roguelikeGroup.children, true);
    for (const h of hits) {
      let cur: THREE.Object3D | null = h.object;
      while (cur) {
        if (cur.userData?.rimPick) {
          return cur.userData.rimPick as RimPickMeta;
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  /** Re-generates only the procedural surrounding rooms/walls/doors/stairs without resetting balls or score. */
  public regenerateEnvironment(table: TableDef, seed = randomSeed()): string {
    this.currentSeed = seed;
    this.disposeGroup(this.envGroup);
    this.disposeGroup(this.ceilingGroup);
    for (const t of this.envTextures) t.dispose();
    this.envTextures = [];
    this.occludables = [];
    this.ceilingMats = [];
    this.flickerLamp = null;
    this.motes = null;
    this.waterMeshes = [];
    this.floatingBeachBalls = [];
    this.envCloseups = [];

    const outerRim = offsetPolygon(table.outer, RIM_WIDTH);

    if (table.theme.biome === 'poolrooms' && this.wallTexture) {
      const res = buildPoolroomsNatatorium(
        table,
        seed,
        this.wallTexture,
        this.envGroup,
        this.ceilingGroup,
        (geo) => applyWorldBoxUVs(geo),
        (minX, maxX, minZ, maxZ, mats) =>
          this.registerOccludable(minX, maxX, minZ, maxZ, mats)
      );
      this.waterMeshes = res.waterMeshes;
      this.floatingBeachBalls = res.floatingBalls;
      this.envTextures = res.disposableTextures;
      this.envCloseups = res.closeups;
      this.currentCeilingY = res.ceilY;
      this.currentTileBaseTint = res.tableTileTint;
      for (const m of this.tableTileMats) {
        m.color.set(this.currentTileBaseTint);
      }

      // Apply dynamic sunlit vs aquapark vs vaulted-crypt vs night Poolrooms lighting & fog
      const L = res.lighting;
      this.isNightEnv = Boolean(L.isNight);
      this.scene.environmentIntensity = this.isNightEnv ? 0.36 : 0.88;
      this.syncAimGuideColors(table.theme.biome);
      this.scene.background = new THREE.Color(L.bgColor);
      this.scene.fog = new THREE.FogExp2(L.fogColor, L.fogDensity);
      this.hemiLight.color.set(L.hemiSky);
      this.hemiLight.groundColor.set(L.hemiGround);
      this.hemiLight.intensity = this.isNightEnv ? L.hemiIntensity : L.hemiIntensity + 0.08;
      this.fillLight.intensity = 0;
      this.accentLight.intensity = 0;
      this.keyLight.color.set(L.keyColor);
      this.keyLight.intensity = L.keyIntensity;
      const sd = L.shadowExtent;
      const keyLen = Math.hypot(L.keyPos[0], L.keyPos[1], L.keyPos[2]) || 1;
      const keyDist = Math.max(46, sd + 16);
      const keyScale = keyDist / keyLen;
      this.keyLight.position.set(
        L.keyPos[0] * keyScale,
        L.keyPos[1] * keyScale,
        L.keyPos[2] * keyScale
      );
      this.keyLight.shadow.camera.near = 2.0;
      this.keyLight.shadow.camera.left = -sd;
      this.keyLight.shadow.camera.right = sd;
      this.keyLight.shadow.camera.top = sd;
      this.keyLight.shadow.camera.bottom = -sd;
      this.keyLight.shadow.camera.far = Math.max(105, keyDist * 2.25);
      this.keyLight.shadow.camera.updateProjectionMatrix();

      this.collectCeilingMaterials();
      this.updateCeilingCutaway(1.0, true);
      if (this.currentBallsRef.length > 0) {
        this.rebuildMenuCloseups(table, this.currentBallsRef);
      }
      this.requestShadowUpdate();
      this.suppressMotionFrames = 2;
      return res.seedCode;
    }

    // Reset key light position & tight shadow frustum for non-Poolrooms biomes
    this.isNightEnv = false;
    this.scene.environmentIntensity = 1.0;
    this.syncAimGuideColors(table.theme.biome);
    this.keyLight.position.set(8, 17, 10);
    this.keyLight.shadow.camera.near = 2.5;
    this.keyLight.shadow.camera.left = -13;
    this.keyLight.shadow.camera.right = 13;
    this.keyLight.shadow.camera.top = 13;
    this.keyLight.shadow.camera.bottom = -13;
    this.keyLight.shadow.camera.far = 48;
    this.keyLight.shadow.camera.updateProjectionMatrix();
    const plan = generateLiminalEnvironment(table, seed);
    this.currentCeilingY = FLOOR_Y + plan.wallHeight;
    this.buildProceduralEnvironment(table, outerRim, plan);
    this.envCloseups = this.extractProceduralCloseups(plan);
    this.collectCeilingMaterials();
    this.updateCeilingCutaway(1.0, true);
    if (this.currentBallsRef.length > 0) {
      this.rebuildMenuCloseups(table, this.currentBallsRef);
    }
    this.requestShadowUpdate();
    return plan.seedCode;
  }

  private extractProceduralCloseups(plan: GeneratedEnvironmentPlan): MenuCloseupShot[] {
    const shots: MenuCloseupShot[] = [];

    for (const st of plan.stairs.slice(0, 3)) {
      const dx = st.dir === 2 ? -1 : st.dir === 3 ? 1 : 0;
      const dz = st.dir === 0 ? -1 : st.dir === 1 ? 1 : 0;
      shots.push({
        kind: 'stairs',
        camPos: [st.x - dx * 2.85 + dz * 0.95, FLOOR_Y + 1.45, st.z - dz * 2.85 - dx * 0.95],
        lookAt: [st.x + dx * 1.1, FLOOR_Y + 0.85, st.z + dz * 1.1],
        fov: 35,
        drift: [dx * 0.03, 0.014, dz * 0.03],
      });
    }

    for (const p of plan.portals.filter((pt) => pt.isMainRoomBoundary).slice(0, 4)) {
      const inSign = -p.facingSign;
      const nx = p.axis === 'z' ? inSign : 0;
      const nz = p.axis === 'x' ? inSign : 0;
      const tx = p.axis === 'x' ? 1 : 0;
      const tz = p.axis === 'z' ? 1 : 0;
      const focusY =
        p.kind === 'circle_portal' || p.kind === 'oculus_window'
          ? FLOOR_Y + p.centerY
          : FLOOR_Y + 1.65;
      shots.push({
        kind: 'passage',
        camPos: [p.x + nx * 3.6 + tx * 1.15, focusY + 0.15, p.z + nz * 3.6 + tz * 1.15],
        lookAt: [p.x - nx * 0.65 - tx * 0.45, focusY - 0.05, p.z - nz * 0.65 - tz * 0.45],
        fov: 36,
        drift: [-nx * 0.03, 0.008, -nz * 0.03],
      });
    }

    for (const fd of plan.freestandingDoors.slice(0, 2)) {
      const nx = Math.sin(fd.ry);
      const nz = Math.cos(fd.ry);
      shots.push({
        kind: 'passage',
        camPos: [fd.x + nx * 2.85 + nz * 0.95, FLOOR_Y + 1.48, fd.z + nz * 2.85 - nx * 0.95],
        lookAt: [fd.x - nz * 0.35, FLOOR_Y + 1.25, fd.z + nx * 0.35],
        fov: 34,
        drift: [-nx * 0.025, 0.008, -nz * 0.025],
      });
    }

    return shots;
  }

  private rebuildMenuCloseups(table: TableDef, balls: BallState[]): void {
    const shots: MenuCloseupShot[] = [...this.envCloseups];

    // 1. Close-up of the white porcelain Cue Ball on the tiled basin floor (with rack in background)
    const cue = balls.find((b) => b.isCue);
    if (cue) {
      const toOriginLen = Math.hypot(cue.x, cue.z) || 1;
      const ix = -cue.x / toOriginLen;
      const iz = -cue.z / toOriginLen;
      const ang = 2.45;
      const dx = ix * Math.cos(ang) - iz * Math.sin(ang);
      const dz = ix * Math.sin(ang) + iz * Math.cos(ang);
      const dist = 1.85;
      const camX = cue.x + dx * dist;
      const camZ = cue.z + dz * dist;
      const rx = -(cue.z - camZ);
      const rz = cue.x - camX;
      const rLen = Math.hypot(rx, rz) || 1;
      shots.push({
        kind: 'ball',
        camPos: [camX, 0.72, camZ],
        lookAt: [
          cue.x + (rx / rLen) * 0.34,
          BALL_RADIUS * 0.85,
          cue.z + (rz / rLen) * 0.34,
        ],
        fov: 33,
        drift: [-(dx * 0.025), 0.006, -(dz * 0.025)],
      });
    }

    // 2. Close-ups of the numbered colorful Rack Balls on the tiled basin floor
    const objBalls = balls.filter((b) => !b.isCue);
    if (objBalls.length > 0) {
      let rcx = 0;
      let rcz = 0;
      for (const b of objBalls) {
        rcx += b.x;
        rcz += b.z;
      }
      rcx /= objBalls.length;
      rcz /= objBalls.length;

      const sortedOuter = [...objBalls].sort(
        (a, b) => Math.hypot(b.x - rcx, b.z - rcz) - Math.hypot(a.x - rcx, a.z - rcz)
      );

      sortedOuter.slice(0, 2).forEach((b, idx) => {
        const ox = b.x - rcx;
        const oz = b.z - rcz;
        const oLen = Math.hypot(ox, oz) || 1;
        const rot = idx === 0 ? 0.55 : -0.62;
        const ux = ox / oLen;
        const uz = oz / oLen;
        const dx = ux * Math.cos(rot) - uz * Math.sin(rot);
        const dz = ux * Math.sin(rot) + uz * Math.cos(rot);
        const dist = 2.05;
        const camX = rcx + dx * dist;
        const camZ = rcz + dz * dist;
        const side = idx % 2 === 0 ? 1 : -1;
        const rx = -(rcz - camZ);
        const rz = rcx - camX;
        const rLen = Math.hypot(rx, rz) || 1;
        shots.push({
          kind: 'ball',
          camPos: [camX, 0.88, camZ],
          lookAt: [
            rcx + (rx / rLen) * side * 0.42,
            BALL_RADIUS * 0.85,
            rcz + (rz / rLen) * side * 0.42,
          ],
          fov: 34,
          drift: [(rx / rLen) * side * -0.024, 0.006, (rz / rLen) * side * -0.024],
        });
      });
    }

    // 3. Close-ups of the Flush Metallic Water Drains / Grates & Tiled Basin Corner Rim
    const pocketStep = Math.max(1, Math.floor(table.pockets.length / 3));
    for (let i = 0; i < table.pockets.length && i < pocketStep * 3; i += pocketStep) {
      const p = table.pockets[i];
      const pLen = Math.hypot(p.x, p.z) || 1;
      const ix = -p.x / pLen;
      const iz = -p.z / pLen;
      const rot = (i % 2 === 0 ? 1 : -1) * 0.35;
      const dx = ix * Math.cos(rot) - iz * Math.sin(rot);
      const dz = ix * Math.sin(rot) + iz * Math.cos(rot);
      const dist = 2.25;
      const camX = p.x + dx * dist;
      const camZ = p.z + dz * dist;
      const side = i % 2 === 0 ? 1 : -1;
      const rx = -dz;
      const rz = dx;
      shots.push({
        kind: 'drain',
        camPos: [camX, 1.24, camZ],
        lookAt: [p.x + rx * side * 0.44, -0.08, p.z + rz * side * 0.44],
        fov: 34,
        drift: [-dx * 0.026, -0.01, -dz * 0.026],
      });
    }

    this.menuCloseups = shots;
    this.lastCloseupIdx = -1;
    this.lastCloseupKinds = [];
    this.pickNextMenuCloseup(true);
  }

  private pickNextMenuCloseup(initial: boolean): void {
    if (this.menuCloseups.length === 0) {
      this.activeCloseup = null;
      return;
    }

    // Prefer switching to a completely different object category on every cut
    let poolIdx = this.menuCloseups
      .map((_, i) => i)
      .filter(
        (i) =>
          i !== this.lastCloseupIdx &&
          !this.lastCloseupKinds.includes(this.menuCloseups[i].kind)
      );

    if (poolIdx.length === 0) {
      const prevKind = this.lastCloseupKinds[this.lastCloseupKinds.length - 1];
      poolIdx = this.menuCloseups
        .map((_, i) => i)
        .filter((i) => i !== this.lastCloseupIdx && this.menuCloseups[i].kind !== prevKind);
    }
    if (poolIdx.length === 0) {
      poolIdx = this.menuCloseups.map((_, i) => i).filter((i) => i !== this.lastCloseupIdx);
    }

    const pickedIdx = poolIdx[Math.floor(Math.random() * poolIdx.length)] ?? 0;
    const shot = this.menuCloseups[pickedIdx];

    this.lastCloseupIdx = pickedIdx;
    this.lastCloseupKinds.push(shot.kind);
    if (this.lastCloseupKinds.length > 2) {
      this.lastCloseupKinds.shift();
    }

    this.activeCloseup = shot;
    this.menuShotTimer = 0;
    this.menuShotElapsed = 0;
    this.menuShotDuration = 3.1 + Math.random() * 1.35;
    this.suppressMotionFrames = 2;

    this.baseCamPos.set(shot.camPos[0], shot.camPos[1], shot.camPos[2]);
    this.targetCamPos.copy(this.baseCamPos);
    this.currentLookAt.set(shot.lookAt[0], shot.lookAt[1], shot.lookAt[2]);
    this.targetLookAt.copy(this.currentLookAt);

    if (!initial) {
      this.onMenuCameraCut?.();
    }
  }

  private registerOccludable(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    mats: OccludableMatEntry[]
  ): void {
    this.occludables.push({
      minX,
      maxX,
      minZ,
      maxZ,
      opacity: 1.0,
      mats,
    });
  }

  private buildProceduralEnvironment(
    table: TableDef,
    outerRim: Vec2[],
    plan: GeneratedEnvironmentPlan
  ): void {
    const theme = table.theme;

    // 1. Floor & water planes
    if (theme.biome === 'poolrooms') {
      const floorGeo = applyWorldBoxUVs(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2));
      floorGeo.translate(0, FLOOR_Y, 0);
      const tileFloor = new THREE.Mesh(
        floorGeo,
        new THREE.MeshStandardMaterial({
          map: this.wallTexture,
          roughness: 0.26,
          metalness: 0.05,
        })
      );
      tileFloor.receiveShadow = true;
      this.envGroup.add(tileFloor);

      const waterShape = new THREE.Shape();
      waterShape.moveTo(-100, -100);
      waterShape.lineTo(100, -100);
      waterShape.lineTo(100, 100);
      waterShape.lineTo(-100, 100);
      waterShape.closePath();

      const tubFootprint = offsetPolygon(table.outer, 0.35);
      const tubHole = new THREE.Path();
      tubFootprint.forEach((v, i) =>
        i === 0 ? tubHole.moveTo(v.x, v.z) : tubHole.lineTo(v.x, v.z)
      );
      tubHole.closePath();
      waterShape.holes.push(tubHole);

      const waterGeo = new THREE.ShapeGeometry(waterShape, 12);
      waterGeo.rotateX(Math.PI / 2);

      const mainWater = new THREE.Mesh(
        waterGeo,
        new THREE.MeshPhysicalMaterial({
          color: '#46aeb8',
          transparent: true,
          opacity: 0.56,
          roughness: 0.07,
          metalness: 0.1,
          clearcoat: 1,
          side: THREE.DoubleSide,
        })
      );
      mainWater.position.y = FLOOR_Y + 0.34;
      mainWater.receiveShadow = true;
      this.envGroup.add(mainWater);
      this.waterMeshes.push(mainWater);

      for (const h of table.holes) {
        const wellWaterShape = new THREE.Shape();
        h.forEach((v, i) =>
          i === 0 ? wellWaterShape.moveTo(v.x, v.z) : wellWaterShape.lineTo(v.x, v.z)
        );
        wellWaterShape.closePath();
        const wellGeo = new THREE.ShapeGeometry(wellWaterShape);
        wellGeo.rotateX(Math.PI / 2);
        const wellWater = new THREE.Mesh(
          wellGeo,
          (mainWater.material as THREE.Material).clone()
        );
        wellWater.position.y = FLOOR_Y + 0.34;
        this.envGroup.add(wellWater);
        this.waterMeshes.push(wellWater);
      }

      const waterlinePts = outerRim.map((v) => new THREE.Vector3(v.x, FLOOR_Y + 0.355, v.z));
      waterlinePts.push(waterlinePts[0].clone());
      this.envGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(waterlinePts),
          new THREE.LineBasicMaterial({ color: '#dcfafa', transparent: true, opacity: 0.65 })
        )
      );

      // Secondary tiled pool curbs inside adjoining rooms
      const curbMat = new THREE.MeshStandardMaterial({
        map: this.wallTexture,
        roughness: 0.24,
        metalness: 0.05,
      });
      for (const pb of plan.poolBasins) {
        const cShape = new THREE.Shape();
        const hw = pb.w * 0.5;
        const hd = pb.d * 0.5;
        cShape.moveTo(pb.x - hw, pb.z - hd);
        cShape.lineTo(pb.x + hw, pb.z - hd);
        cShape.lineTo(pb.x + hw, pb.z + hd);
        cShape.lineTo(pb.x - hw, pb.z + hd);
        cShape.closePath();
        const cHole = new THREE.Path();
        const ihw = Math.max(0.4, hw - 0.4);
        const ihd = Math.max(0.4, hd - 0.4);
        cHole.moveTo(pb.x - ihw, pb.z - ihd);
        cHole.lineTo(pb.x + ihw, pb.z - ihd);
        cHole.lineTo(pb.x + ihw, pb.z + ihd);
        cHole.lineTo(pb.x - ihw, pb.z + ihd);
        cHole.closePath();
        cShape.holes.push(cHole);
        const cGeo = new THREE.ExtrudeGeometry(cShape, { depth: 0.65, bevelEnabled: false });
        cGeo.rotateX(Math.PI / 2);
        cGeo.translate(0, FLOOR_Y + 0.65, 0);
        const curbMesh = new THREE.Mesh(applyWorldBoxUVs(cGeo), curbMat);
        curbMesh.receiveShadow = true;
        this.envGroup.add(curbMesh);
      }
    } else if (theme.biome === 'dreamcore') {
      // Wide tiled sky courtyard terrace supporting the generated roofless ruins & stairs
      const floorGeo = applyWorldBoxUVs(new THREE.PlaneGeometry(68, 68).rotateX(-Math.PI / 2));
      floorGeo.translate(0, FLOOR_Y, 0);
      const terraceMesh = new THREE.Mesh(
        floorGeo,
        new THREE.MeshStandardMaterial({ map: this.wallTexture, roughness: 0.32 })
      );
      terraceMesh.receiveShadow = true;
      this.envGroup.add(terraceMesh);

      const skyFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(220, 220).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ color: '#bfd1e3', roughness: 0.92 })
      );
      skyFloor.position.y = FLOOR_Y - 1.8;
      this.envGroup.add(skyFloor);

      // Soft pastel clouds around the floating courtyard
      const cloudMat = new THREE.MeshBasicMaterial({
        color: '#f7f0ec',
        transparent: true,
        opacity: 0.65,
      });
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        const r = 34 + (i % 3) * 7;
        const cloud = new THREE.Mesh(
          new THREE.SphereGeometry(3.4 + (i % 3) * 1.5, 14, 10),
          cloudMat
        );
        cloud.scale.set(2.3, 0.65, 1.3);
        cloud.position.set(Math.cos(a) * r, -0.8 + (i % 4) * 2.2, Math.sin(a) * r);
        this.envGroup.add(cloud);
      }
    } else {
      const floorRoomTex =
        theme.biome === 'level0' ? this.surfaceTexture : this.wallTexture;
      const floorGeo = applyWorldBoxUVs(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2));
      floorGeo.translate(0, FLOOR_Y, 0);
      const floor = new THREE.Mesh(
        floorGeo,
        new THREE.MeshStandardMaterial({
          map: floorRoomTex,
          roughness: theme.biome === 'level0' ? 0.95 : theme.railRoughness,
          metalness: 0.05,
        })
      );
      floor.receiveShadow = true;
      this.envGroup.add(floor);
    }

    // 2. Merged Procedural Room & Corridor Walls (butt-aligned so curved portal bays join seamlessly)
    for (const w of plan.walls) {
      const isX = Math.abs(w.z1 - w.z0) < 1e-4;
      const len = Math.hypot(w.x1 - w.x0, w.z1 - w.z0);
      if (len < 0.05) continue;

      const sizeX = isX ? len : w.thickness;
      const sizeZ = isX ? w.thickness : len;
      const cx = (w.x0 + w.x1) * 0.5;
      const cz = (w.z0 + w.z1) * 0.5;
      const cy = FLOOR_Y + w.yOffset + w.height * 0.5;

      const wallMat = new THREE.MeshStandardMaterial({
        map: this.wallTexture,
        roughness: theme.biome === 'poolrooms' ? 0.24 : theme.railRoughness,
        metalness: 0.05,
      });

      const box = new THREE.BoxGeometry(sizeX, w.height, sizeZ);
      box.translate(cx, cy, cz);
      const mesh = new THREE.Mesh(applyWorldBoxUVs(box), wallMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.envGroup.add(mesh);

      const occMats: OccludableMatEntry[] = [{ mat: wallMat, baseOpacity: 1.0 }];

      // Backrooms Level 0 dark wood baseboard strip on floor-standing walls
      if (theme.biome === 'level0' && w.yOffset === 0) {
        const trimMat = new THREE.MeshStandardMaterial({ color: '#4a3a23', roughness: 0.65 });
        const trim = new THREE.Mesh(
          new THREE.BoxGeometry(sizeX + 0.03, 0.24, sizeZ + 0.03),
          trimMat
        );
        trim.position.set(cx, FLOOR_Y + 0.12, cz);
        this.envGroup.add(trim);
        occMats.push({ mat: trimMat, baseOpacity: 1.0 });
      }

      // Parking B2 yellow hazard band along main room concrete walls
      if (theme.biome === 'parking' && w.yOffset === 0 && w.isMainRoomBoundary) {
        const hazMat = new THREE.MeshStandardMaterial({ color: '#c4a43d', roughness: 0.6 });
        const haz = new THREE.Mesh(
          new THREE.BoxGeometry(sizeX + 0.02, 0.22, sizeZ + 0.02),
          hazMat
        );
        haz.position.set(cx, FLOOR_Y + 1.1, cz);
        this.envGroup.add(haz);
        occMats.push({ mat: hazMat, baseOpacity: 1.0 });
      }

      this.registerOccludable(
        cx - sizeX * 0.5,
        cx + sizeX * 0.5,
        cz - sizeZ * 0.5,
        cz + sizeZ * 0.5,
        occMats
      );
    }

    // 3. Architectural Portals (Archways, Ajar/Closed Doors, Fire Exits, Shopfronts, Windows, EXIT signs)
    for (const p of plan.portals) {
      this.buildPortal(p, theme.biome, theme.railRoughness);
    }

    // 4. Generated Structural Pillars
    for (const pil of plan.pillars) {
      const pilMat = new THREE.MeshStandardMaterial({
        map: this.wallTexture,
        roughness: theme.biome === 'poolrooms' ? 0.24 : theme.railRoughness,
        metalness: 0.05,
      });

      let mesh: THREE.Mesh;
      if (pil.round) {
        const geo = new THREE.CylinderGeometry(pil.sizeX * 0.5, pil.sizeX * 0.54, pil.height, 16);
        mesh = new THREE.Mesh(geo, pilMat);
        mesh.position.set(pil.x, FLOOR_Y + pil.height * 0.5, pil.z);
      } else {
        const geo = new THREE.BoxGeometry(pil.sizeX, pil.height, pil.sizeZ);
        geo.translate(pil.x, FLOOR_Y + pil.height * 0.5, pil.z);
        mesh = new THREE.Mesh(applyWorldBoxUVs(geo), pilMat);
      }
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.envGroup.add(mesh);

      this.registerOccludable(
        pil.x - pil.sizeX * 0.5,
        pil.x + pil.sizeX * 0.5,
        pil.z - pil.sizeZ * 0.5,
        pil.z + pil.sizeZ * 0.5,
        [{ mat: pilMat, baseOpacity: 1.0 }]
      );
    }

    // 5. Generated 3D Staircases ascending into adjoining passages or clouds
    for (const st of plan.stairs) {
      const stepMat = new THREE.MeshStandardMaterial({
        map: this.wallTexture,
        roughness: theme.railRoughness,
        metalness: 0.05,
      });
      const stepDepth = 0.48;
      const stepRise = 0.32;
      const occMats: OccludableMatEntry[] = [{ mat: stepMat, baseOpacity: 1.0 }];

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;

      for (let i = 0; i < st.steps; i++) {
        const h = (i + 1) * stepRise;
        const dist = i * stepDepth;
        const dx = st.dir === 1 ? dist : st.dir === 3 ? -dist : 0;
        const dz = st.dir === 0 ? dist : st.dir === 2 ? -dist : 0;
        const sx = st.dir === 1 || st.dir === 3 ? stepDepth : st.width;
        const sz = st.dir === 0 || st.dir === 2 ? stepDepth : st.width;
        const wx = st.x + dx;
        const wz = st.z + dz;

        const g = new THREE.BoxGeometry(sx, h, sz);
        g.translate(wx, FLOOR_Y + h * 0.5, wz);
        const tread = new THREE.Mesh(applyWorldBoxUVs(g), stepMat);
        tread.castShadow = true;
        tread.receiveShadow = true;
        this.envGroup.add(tread);

        minX = Math.min(minX, wx - sx * 0.5);
        maxX = Math.max(maxX, wx + sx * 0.5);
        minZ = Math.min(minZ, wz - sz * 0.5);
        maxZ = Math.max(maxZ, wz + sz * 0.5);
      }

      if (minX < maxX) {
        this.registerOccludable(minX, maxX, minZ, maxZ, occMats);
      }
    }

    // 6. Solitary Dreamcore Freestanding Doors
    for (const fd of plan.freestandingDoors) {
      const frameMat = new THREE.MeshStandardMaterial({ color: '#f2ece2', roughness: 0.48 });
      const voidMat = new THREE.MeshBasicMaterial({ color: '#86a6c7', side: THREE.DoubleSide });
      const g = new THREE.Group();
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.5, 3.2, 0.24), frameMat);
      const portalVoid = new THREE.Mesh(new THREE.PlaneGeometry(1.16, 2.86), voidMat);
      portalVoid.position.z = 0.13;
      g.add(frame, portalVoid);
      g.position.set(fd.x, FLOOR_Y + 1.6, fd.z);
      g.rotation.y = fd.ry;
      this.envGroup.add(g);

      this.registerOccludable(fd.x - 0.9, fd.x + 0.9, fd.z - 0.9, fd.z + 0.9, [
        { mat: frameMat, baseOpacity: 1.0 },
        { mat: voidMat, baseOpacity: 1.0 },
      ]);
    }

    // 7. Circular Overhead Skylight Oculi + Ceiling Light Fixtures + Adjoining Room PointLights
    for (const oc of plan.ceilingOculi) {
      const drumMat = new THREE.MeshStandardMaterial({
        map: this.wallTexture,
        roughness: 0.28,
        side: THREE.DoubleSide,
      });
      const drum = new THREE.Mesh(
        new THREE.CylinderGeometry(oc.radius, oc.radius, 1.8, 36, 1, true),
        drumMat
      );
      drum.position.set(oc.x, FLOOR_Y + plan.wallHeight + 0.4, oc.z);
      this.ceilingGroup.add(drum);

      const skyDisc = new THREE.Mesh(
        new THREE.CircleGeometry(oc.radius * 0.98, 36).rotateX(Math.PI / 2),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(theme.lightColor).multiplyScalar(1.65),
          side: THREE.DoubleSide,
        })
      );
      skyDisc.position.set(oc.x, FLOOR_Y + plan.wallHeight + 1.25, oc.z);
      this.ceilingGroup.add(skyDisc);
    }

    const frameMat = new THREE.MeshStandardMaterial({ color: '#424745', roughness: 0.7 });
    for (const l of plan.lights) {
      if (l.ceilingFixture) {
        const lampMat = new THREE.MeshBasicMaterial({
          color: new THREE.Color(l.color).multiplyScalar(1.75),
        });
        if (l.flicker) this.flickerLamp = lampMat;

        const frame = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.22, 1.05), frameMat);
        frame.position.set(l.x, FLOOR_Y + plan.wallHeight - 0.05, l.z);
        this.ceilingGroup.add(frame);

        const lamp = new THREE.Mesh(new THREE.BoxGeometry(4.1, 0.16, 0.85), lampMat);
        lamp.position.set(l.x, FLOOR_Y + plan.wallHeight - 0.12, l.z);
        this.ceilingGroup.add(lamp);
      }

      if (l.intensity > 0) {
        const ptLight = new THREE.PointLight(l.color, l.intensity, l.distance, 1.8);
        ptLight.position.set(l.x, FLOOR_Y + l.y, l.z);
        this.envGroup.add(ptLight);
      }
    }

    // 8. Floating atmospheric dust / water vapor motes
    const moteCount = 200;
    const positions = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 32;
      positions[i * 3 + 1] = Math.random() * 9 - 1.8;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 30;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.motes = new THREE.Points(
      moteGeo,
      new THREE.PointsMaterial({
        color: theme.particleColor,
        size: 0.1,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      })
    );
    this.envGroup.add(this.motes);
  }

  private buildPortal(p: PortalSpec, biome: string, wallRoughness: number): void {
    const occMats: OccludableMatEntry[] = [];
    const registerMat = <
      T extends THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean },
    >(
      m: T,
      baseOpacity = 1.0
    ): T => {
      occMats.push({ mat: m, baseOpacity });
      return m;
    };

    const halfW = p.width * 0.5;

    // 1. True smooth ExtrudeGeometry circular tunnel portals, round wall oculi, and Roman semicircular arches!
    if (
      p.kind === 'circle_portal' ||
      p.kind === 'oculus_window' ||
      p.kind === 'roman_arch'
    ) {
      const bayShape = new THREE.Shape();
      bayShape.moveTo(-halfW, 0);
      bayShape.lineTo(halfW, 0);
      bayShape.lineTo(halfW, p.wallHeight);
      bayShape.lineTo(-halfW, p.wallHeight);
      bayShape.closePath();

      const hole = new THREE.Path();
      if (p.kind === 'circle_portal' || p.kind === 'oculus_window') {
        hole.absarc(0, p.centerY, p.radius, 0, Math.PI * 2, true);
      } else {
        // Smooth semicircular Roman arch from floor up to springline + semicircular crown
        const r = p.radius;
        hole.moveTo(-r, 0);
        hole.lineTo(-r, p.centerY);
        hole.absarc(0, p.centerY, r, Math.PI, 0, true);
        hole.lineTo(r, 0);
        hole.closePath();
      }
      bayShape.holes.push(hole);

      const rawGeo = new THREE.ExtrudeGeometry(bayShape, {
        depth: p.barrelDepth,
        bevelEnabled: false,
        curveSegments: 36,
      });

      // Align front face flush with flanking wall face, extruding deep tunnel barrel into adjoining room
      const halfT = p.wallThickness * 0.5;
      const zShift = p.facingSign === 1 ? -halfT : halfT - p.barrelDepth;
      rawGeo.translate(0, 0, zShift);
      if (p.axis === 'z') {
        rawGeo.rotateY(Math.PI / 2);
      }
      rawGeo.translate(p.x, FLOOR_Y, p.z);

      const masonryMat = registerMat(
        new THREE.MeshStandardMaterial({
          map: this.wallTexture,
          roughness: biome === 'poolrooms' ? 0.24 : wallRoughness,
          metalness: 0.05,
        })
      );
      const bayMesh = new THREE.Mesh(applyWorldBoxUVs(rawGeo), masonryMat);
      bayMesh.castShadow = true;
      bayMesh.receiveShadow = true;
      this.envGroup.add(bayMesh);

      // Subtle architectural ceramic/concrete collar trim framing circular openings
      if (p.kind === 'circle_portal' || p.kind === 'oculus_window') {
        const ringColor =
          biome === 'poolrooms'
            ? '#97b5b7'
            : biome === 'parking'
              ? '#4b5054'
              : biome === 'level0'
                ? '#635133'
                : '#b2bcbd';
        const collarMat = registerMat(
          new THREE.MeshStandardMaterial({
            color: ringColor,
            roughness: 0.36,
            metalness: 0.2,
          })
        );
        const collar = new THREE.Mesh(
          new THREE.TorusGeometry(p.radius + 0.03, 0.075, 12, 40),
          collarMat
        );
        const frontOffset = -p.facingSign * (halfT + 0.01);
        if (p.axis === 'x') {
          collar.position.set(p.x, FLOOR_Y + p.centerY, p.z + frontOffset);
        } else {
          collar.rotation.y = Math.PI / 2;
          collar.position.set(p.x + frontOffset, FLOOR_Y + p.centerY, p.z);
        }
        this.envGroup.add(collar);
      }

      const extX = p.axis === 'x' ? halfW : p.barrelDepth;
      const extZ = p.axis === 'z' ? halfW : p.barrelDepth;
      this.registerOccludable(p.x - extX, p.x + extX, p.z - extZ, p.z + extZ, occMats);
      return;
    }

    // 2. Box-framed grand portals (tall doors, wide corridors, shopfronts, interior windows)
    const group = new THREE.Group();
    group.position.set(p.x, FLOOR_Y, p.z);
    if (p.axis === 'z') {
      group.rotation.y = Math.PI / 2;
    }

    const trimColor =
      biome === 'level0'
        ? '#4d3c25'
        : biome === 'parking'
          ? '#363b3f'
          : biome === 'mall'
            ? '#525a66'
            : '#b8c4c4';

    const frameMat = registerMat(
      new THREE.MeshStandardMaterial({
        color: trimColor,
        roughness: 0.5,
        metalness: biome === 'mall' || biome === 'parking' ? 0.45 : 0.12,
      })
    );

    const openH =
      p.kind === 'corridor_open' || p.kind === 'shopfront' || p.kind === 'glass_doors'
        ? Math.min(p.wallHeight - 0.8, 5.6)
        : Math.min(p.wallHeight - 0.8, 4.4);

    const frameDepth = p.wallThickness + 0.08;

    const jambGeo = new THREE.BoxGeometry(0.16, openH, frameDepth);
    const leftJamb = new THREE.Mesh(jambGeo, frameMat);
    leftJamb.position.set(-halfW + 0.08, openH * 0.5, 0);
    const rightJamb = new THREE.Mesh(jambGeo, frameMat);
    rightJamb.position.set(halfW - 0.08, openH * 0.5, 0);
    const header = new THREE.Mesh(
      new THREE.BoxGeometry(p.width, 0.18, frameDepth + 0.04),
      frameMat
    );
    header.position.set(0, openH - 0.09, 0);
    group.add(leftJamb, rightJamb, header);

    if (p.kind === 'door_closed' || p.kind === 'door_ajar' || p.kind === 'fire_door') {
      // Spacious double-leaf or wide monumental doors matching the larger room scale
      const isDouble = p.width >= 3.0;
      const leafCount = isDouble ? 2 : 1;
      const totalDoorW = p.width - 0.28;
      const leafW = totalDoorW / leafCount;
      const doorH = openH - 0.16;
      const doorColor =
        p.kind === 'fire_door'
          ? '#6a3632'
          : biome === 'level0'
            ? '#705333'
            : '#e5e7e3';

      const doorMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: doorColor,
          roughness: p.kind === 'fire_door' ? 0.45 : 0.62,
          metalness: p.kind === 'fire_door' ? 0.5 : 0.08,
        })
      );
      const knobMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: p.kind === 'fire_door' ? '#b8bec2' : '#c7a456',
          roughness: 0.28,
          metalness: 0.82,
        })
      );

      for (let lf = 0; lf < leafCount; lf++) {
        const isRightLeaf = lf === 1;
        const hinge = new THREE.Group();
        hinge.position.set(isRightLeaf ? totalDoorW * 0.5 : -totalDoorW * 0.5, 0, 0);
        if (p.kind === 'door_ajar') {
          const leafAngle = isRightLeaf ? -p.ajarAngle * 0.65 : p.ajarAngle;
          hinge.rotation.y = leafAngle * p.facingSign;
        }

        const dirSign = isRightLeaf ? -1 : 1;
        const slab = new THREE.Mesh(new THREE.BoxGeometry(leafW - 0.02, doorH, 0.1), doorMat);
        slab.position.set(dirSign * (leafW * 0.5), doorH * 0.5, 0);
        slab.castShadow = true;
        hinge.add(slab);

        if (p.kind === 'fire_door') {
          const glassMat = registerMat(
            new THREE.MeshBasicMaterial({
              color: '#9db8b5',
              transparent: true,
              opacity: 0.45,
              depthWrite: false,
            }),
            0.45
          );
          const win = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.72, 0.12), glassMat);
          win.position.set(dirSign * (leafW * 0.65), doorH * 0.65, 0);
          const bar = new THREE.Mesh(new THREE.BoxGeometry(leafW * 0.76, 0.08, 0.16), knobMat);
          bar.position.set(dirSign * (leafW * 0.5), 1.15, 0);
          hinge.add(win, bar);
        } else {
          const handle = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), knobMat);
          handle.scale.set(1, 1, 2.3);
          handle.position.set(dirSign * (leafW - 0.18), 1.15, 0);
          hinge.add(handle);
        }

        group.add(hinge);
      }
    } else if (p.kind === 'glass_doors') {
      const glassMat = registerMat(
        new THREE.MeshPhysicalMaterial({
          color: '#92aeb5',
          transparent: true,
          opacity: 0.3,
          roughness: 0.1,
          metalness: 0.1,
          depthWrite: false,
        }),
        0.3
      );
      const mullion = new THREE.Mesh(
        new THREE.BoxGeometry(0.1, openH - 0.16, 0.16),
        frameMat
      );
      mullion.position.set(0, (openH - 0.16) * 0.5, 0);
      const pane = new THREE.Mesh(
        new THREE.BoxGeometry(p.width - 0.28, openH - 0.22, 0.06),
        glassMat
      );
      pane.position.set(0, (openH - 0.16) * 0.5, 0);
      group.add(mullion, pane);
    } else if (p.kind === 'window') {
      const sill = new THREE.Mesh(
        new THREE.BoxGeometry(p.width, 0.14, frameDepth + 0.08),
        frameMat
      );
      sill.position.set(0, 1.42, 0);
      const glassMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: '#b5c9c7',
          transparent: true,
          opacity: 0.26,
          depthWrite: false,
        }),
        0.26
      );
      const pane = new THREE.Mesh(
        new THREE.BoxGeometry(p.width - 0.28, openH - 1.6, 0.06),
        glassMat
      );
      pane.position.set(0, 1.48 + (openH - 1.6) * 0.5, 0);
      group.add(sill, pane);
    } else if (p.kind === 'shopfront') {
      const shutterMat = registerMat(
        new THREE.MeshStandardMaterial({
          color: '#6b737d',
          roughness: 0.46,
          metalness: 0.62,
        })
      );
      const shutter = new THREE.Mesh(
        new THREE.BoxGeometry(p.width - 0.26, openH * 0.52, 0.12),
        shutterMat
      );
      shutter.position.set(0, openH * 0.72, 0);

      const glassMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: '#1b222c',
          transparent: true,
          opacity: 0.55,
          depthWrite: false,
        }),
        0.55
      );
      const lowerGlass = new THREE.Mesh(
        new THREE.BoxGeometry(p.width - 0.28, openH * 0.46, 0.06),
        glassMat
      );
      lowerGlass.position.set(0, openH * 0.23, -0.05);

      const signMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(p.accentColor).multiplyScalar(1.35),
        })
      );
      const fascia = new THREE.Mesh(
        new THREE.BoxGeometry(p.width * 0.84, 0.54, 0.2),
        signMat
      );
      fascia.position.set(0, openH + 0.44, -p.facingSign * 0.2);
      group.add(shutter, lowerGlass, fascia);
    }

    if (p.hasExitSign) {
      const exitMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(p.accentColor).multiplyScalar(1.6),
        })
      );
      const exitBox = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.34, 0.16), exitMat);
      exitBox.position.set(0, openH + 0.34, -p.facingSign * 0.18);
      group.add(exitBox);
    }

    this.envGroup.add(group);

    const extX = p.axis === 'x' ? halfW + 0.2 : 0.5;
    const extZ = p.axis === 'z' ? halfW + 0.2 : 0.5;
    this.registerOccludable(p.x - extX, p.x + extX, p.z - extZ, p.z + extZ, occMats);
  }

  private collectCeilingMaterials(): void {
    const seen = new Set<THREE.Material>();
    this.ceilingMats = [];
    this.ceilingGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!seen.has(m)) {
            seen.add(m);
            const typed = m as THREE.Material & {
              opacity: number;
              transparent: boolean;
              depthWrite: boolean;
            };
            this.ceilingMats.push({
              mat: typed,
              baseOpacity: typed.transparent ? typed.opacity : 1.0,
            });
          }
        }
      }
    });
  }

  /**
   * Smoothly fades the entire ceiling AND all ceiling light fixtures/skylights
   * whenever the camera rises near or above the ceiling plane (or in Top-Down mode),
   * while keeping them fully visible when looking from inside/below the room.
   */
  private updateCeilingCutaway(dt: number, immediate = false): void {
    let target = 1.0;
    if (this.camMode === 'top') {
      target = 0.0;
    } else {
      // Begin fading 2.4m below the ceiling; become completely transparent 0.3m below ceiling & above
      const camY = immediate ? this.targetCamPos.y : this.camera.position.y;
      const lowY = this.currentCeilingY - 2.4;
      const highY = this.currentCeilingY - 0.3;
      if (camY >= highY) {
        target = 0.0;
      } else if (camY > lowY) {
        target = 1.0 - (camY - lowY) / (highY - lowY);
      }
    }

    if (immediate) {
      this.ceilingOpacity = target;
    } else {
      const speed = 1 - Math.exp(-dt * 14);
      this.ceilingOpacity += (target - this.ceilingOpacity) * speed;
      if (Math.abs(this.ceilingOpacity - target) < 0.003) {
        this.ceilingOpacity = target;
      }
    }

    if (this.ceilingOpacity <= 0.01) {
      this.ceilingGroup.visible = false;
      return;
    }

    this.ceilingGroup.visible = true;
    const isSolid = this.ceilingOpacity >= 0.985;

    const flickerFactor =
      this.flickerTimer > 6.5 && this.flickerTimer % 0.14 < 0.05 ? 0.25 : 1.0;

    for (const entry of this.ceilingMats) {
      const m = entry.mat;
      if (m === this.flickerLamp) {
        m.transparent = !isSolid || flickerFactor < 1.0;
        m.depthWrite = isSolid && flickerFactor >= 1.0;
        m.opacity = this.ceilingOpacity * flickerFactor;
        continue;
      }

      if (entry.baseOpacity < 0.99) {
        m.transparent = true;
        m.depthWrite = false;
        m.opacity = entry.baseOpacity * this.ceilingOpacity;
      } else if (isSolid) {
        if (m.transparent) {
          m.transparent = false;
          m.depthWrite = true;
          m.opacity = 1.0;
          m.needsUpdate = true;
        }
      } else {
        if (!m.transparent) {
          m.transparent = true;
          m.depthWrite = false;
          m.needsUpdate = true;
        }
        m.opacity = this.ceilingOpacity;
      }
    }
  }

  /** Smoothly fades foreground walls positioned between the camera and the pool basin. */
  private updateCameraCutaway(dt: number, forceOpaque = false): void {
    const camX = this.camera.position.x;
    const camZ = this.camera.position.z;
    const focX = this.currentLookAt.x;
    const focZ = this.currentLookAt.z;

    const dx = camX - focX;
    const dz = camZ - focZ;
    const camDist = Math.hypot(dx, dz);
    const bypass = forceOpaque || this.camMode === 'top' || camDist < 0.5;
    const ux = bypass ? 0 : dx / camDist;
    const uz = bypass ? 0 : dz / camDist;

    const corridorHalfW = 5.6;
    const fadeSpeed = 1 - Math.exp(-dt * 12);

    for (const item of this.occludables) {
      let target = 1.0;

      if (!bypass) {
        const cx = (item.minX + item.maxX) * 0.5;
        const cz = (item.minZ + item.maxZ) * 0.5;
        const proj = Math.max(1.2, Math.min(camDist + 0.6, (cx - focX) * ux + (cz - focZ) * uz));
        const rayX = focX + ux * proj;
        const rayZ = focZ + uz * proj;

        const nearX = Math.max(item.minX, Math.min(item.maxX, rayX));
        const nearZ = Math.max(item.minZ, Math.min(item.maxZ, rayZ));

        const along = (nearX - focX) * ux + (nearZ - focZ) * uz;
        const perp = Math.abs(-(nearX - focX) * uz + (nearZ - focZ) * ux);

        if (along > 1.1 && along < camDist + 1.0 && perp < corridorHalfW) {
          target = 0.08;
        }
      }

      if (Math.abs(item.opacity - target) < 0.002) {
        item.opacity = target;
      } else {
        item.opacity += (target - item.opacity) * fadeSpeed;
      }

      const isOpaque = item.opacity >= 0.985;
      for (const entry of item.mats) {
        const m = entry.mat;
        if (entry.baseOpacity < 0.99) {
          m.opacity = entry.baseOpacity * item.opacity;
        } else if (isOpaque) {
          if (m.transparent) {
            m.transparent = false;
            m.depthWrite = true;
            m.opacity = 1.0;
            m.needsUpdate = true;
          }
        } else {
          if (!m.transparent) {
            m.transparent = true;
            m.depthWrite = false;
            m.needsUpdate = true;
          }
          m.opacity = item.opacity;
        }
      }
    }
  }

  private buildMonolithBasin(table: TableDef, outerRim: Vec2[]): void {
    const theme = table.theme;

    const basinFloorMat = new THREE.MeshStandardMaterial({
      map: this.surfaceTexture,
      color: this.currentTileBaseTint,
      roughness: Math.max(0.32, theme.feltRoughness),
      metalness: 0.02,
      envMapIntensity: 0.14,
    });

    const monolithWallMat = new THREE.MeshStandardMaterial({
      map: this.wallTexture,
      color: this.currentTileBaseTint,
      roughness: Math.max(0.28, theme.railRoughness),
      metalness: 0.03,
      envMapIntensity: 0.14,
    });
    this.tableTileMats = [basinFloorMat, monolithWallMat];

    const tuckedOuter = offsetPolygon(table.outer, 0.05);
    const floorShape = new THREE.Shape();
    tuckedOuter.forEach((v, i) => {
      if (i === 0) floorShape.moveTo(v.x, v.z);
      else floorShape.lineTo(v.x, v.z);
    });
    floorShape.closePath();

    for (const hole of table.holes) {
      const holePath = new THREE.Path();
      hole.forEach((v, i) => {
        if (i === 0) holePath.moveTo(v.x, v.z);
        else holePath.lineTo(v.x, v.z);
      });
      holePath.closePath();
      floorShape.holes.push(holePath);
    }

    for (const p of table.pockets) {
      const drainHole = new THREE.Path();
      drainHole.absarc(p.x, p.z, p.radius * 0.92, 0, Math.PI * 2, true);
      floorShape.holes.push(drainHole);
    }

    const rawFloorGeo = new THREE.ExtrudeGeometry(floorShape, {
      depth: Math.abs(FLOOR_Y),
      bevelEnabled: false,
      curveSegments: 28,
    });
    rawFloorGeo.rotateX(Math.PI / 2);
    const basinFloorMesh = new THREE.Mesh(applyWorldBoxUVs(rawFloorGeo), basinFloorMat);
    basinFloorMesh.receiveShadow = true;
    this.tableGroup.add(basinFloorMesh);

    const rimShape = new THREE.Shape();
    outerRim.forEach((v, i) => {
      if (i === 0) rimShape.moveTo(v.x, v.z);
      else rimShape.lineTo(v.x, v.z);
    });
    rimShape.closePath();

    const innerCavPath = new THREE.Path();
    table.outer.forEach((v, i) => {
      if (i === 0) innerCavPath.moveTo(v.x, v.z);
      else innerCavPath.lineTo(v.x, v.z);
    });
    innerCavPath.closePath();
    rimShape.holes.push(innerCavPath);

    const totalMonolithHeight = RIM_HEIGHT - FLOOR_Y;
    const rawRimGeo = new THREE.ExtrudeGeometry(rimShape, {
      depth: totalMonolithHeight,
      bevelEnabled: false,
      curveSegments: 24,
    });
    rawRimGeo.rotateX(Math.PI / 2);
    rawRimGeo.translate(0, RIM_HEIGHT, 0);

    const rimMesh = new THREE.Mesh(applyWorldBoxUVs(rawRimGeo), monolithWallMat);
    rimMesh.castShadow = true;
    rimMesh.receiveShadow = true;
    this.tableGroup.add(rimMesh);

    for (const hole of table.holes) {
      if (theme.biome === 'poolrooms') {
        const shaftOuter = new THREE.Shape();
        hole.forEach((v, i) =>
          i === 0 ? shaftOuter.moveTo(v.x, v.z) : shaftOuter.lineTo(v.x, v.z)
        );
        shaftOuter.closePath();

        const innerWell = offsetPolygon(hole, -0.45);
        const wellPath = new THREE.Path();
        innerWell.forEach((v, i) =>
          i === 0 ? wellPath.moveTo(v.x, v.z) : wellPath.lineTo(v.x, v.z)
        );
        wellPath.closePath();
        shaftOuter.holes.push(wellPath);

        const rawShaftGeo = new THREE.ExtrudeGeometry(shaftOuter, {
          depth: totalMonolithHeight,
          bevelEnabled: false,
        });
        rawShaftGeo.rotateX(Math.PI / 2);
        rawShaftGeo.translate(0, RIM_HEIGHT, 0);
        const shaftMesh = new THREE.Mesh(applyWorldBoxUVs(rawShaftGeo), monolithWallMat);
        shaftMesh.castShadow = true;
        shaftMesh.receiveShadow = true;
        this.tableGroup.add(shaftMesh);
      } else {
        const islandShape = new THREE.Shape();
        hole.forEach((v, i) =>
          i === 0 ? islandShape.moveTo(v.x, v.z) : islandShape.lineTo(v.x, v.z)
        );
        islandShape.closePath();

        const rawIslandGeo = new THREE.ExtrudeGeometry(islandShape, {
          depth: totalMonolithHeight,
          bevelEnabled: false,
        });
        rawIslandGeo.rotateX(Math.PI / 2);
        rawIslandGeo.translate(0, RIM_HEIGHT, 0);
        const islandMesh = new THREE.Mesh(applyWorldBoxUVs(rawIslandGeo), monolithWallMat);
        islandMesh.castShadow = true;
        islandMesh.receiveShadow = true;
        this.tableGroup.add(islandMesh);
      }
    }

    this.addArchitecturalEdgeLines(table.outer, outerRim, theme.feltGlow);
    this.addBaseShadowLoop(table.outer, 0.008, 0.28, 0.26);
    this.addBaseShadowLoop(outerRim, FLOOR_Y + 0.015, 0.45, 0.3);

    if (theme.biome === 'level0') {
      const baseOuter = offsetPolygon(outerRim, 0.04);
      const bShape = new THREE.Shape();
      baseOuter.forEach((v, i) => (i === 0 ? bShape.moveTo(v.x, v.z) : bShape.lineTo(v.x, v.z)));
      bShape.closePath();
      const bHole = new THREE.Path();
      outerRim.forEach((v, i) => (i === 0 ? bHole.moveTo(v.x, v.z) : bHole.lineTo(v.x, v.z)));
      bHole.closePath();
      bShape.holes.push(bHole);

      const bGeo = new THREE.ExtrudeGeometry(bShape, { depth: 0.26, bevelEnabled: false });
      bGeo.rotateX(Math.PI / 2);
      bGeo.translate(0, FLOOR_Y + 0.26, 0);
      this.tableGroup.add(
        new THREE.Mesh(bGeo, new THREE.MeshStandardMaterial({ color: '#4a3a23', roughness: 0.65 }))
      );
    }

    if (theme.biome === 'parking') {
      const bandOuter = offsetPolygon(outerRim, 0.02);
      const hShape = new THREE.Shape();
      bandOuter.forEach((v, i) => (i === 0 ? hShape.moveTo(v.x, v.z) : hShape.lineTo(v.x, v.z)));
      hShape.closePath();
      const hHole = new THREE.Path();
      outerRim.forEach((v, i) => (i === 0 ? hHole.moveTo(v.x, v.z) : hHole.lineTo(v.x, v.z)));
      hHole.closePath();
      hShape.holes.push(hHole);

      const hGeo = new THREE.ExtrudeGeometry(hShape, { depth: 0.16, bevelEnabled: false });
      hGeo.rotateX(Math.PI / 2);
      hGeo.translate(0, RIM_HEIGHT - 0.04, 0);
      this.tableGroup.add(
        new THREE.Mesh(hGeo, new THREE.MeshStandardMaterial({ color: '#c4a43d', roughness: 0.6 }))
      );
    }

    const markerGeo = new THREE.RingGeometry(BALL_RADIUS * 0.92, BALL_RADIUS * 1.14, 28);
    markerGeo.rotateX(-Math.PI / 2);
    const marker = new THREE.Mesh(
      markerGeo,
      new THREE.MeshBasicMaterial({
        color: theme.feltGlow,
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
      })
    );
    marker.position.set(table.cueStart.x, 0.009, table.cueStart.z);
    this.tableGroup.add(marker);
  }

  private addArchitecturalEdgeLines(inner: Vec2[], outer: Vec2[], groutHex: string): void {
    const pts: THREE.Vector3[] = [];
    const addLoop = (poly: Vec2[], y: number) => {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        pts.push(new THREE.Vector3(a.x, y, a.z), new THREE.Vector3(b.x, y, b.z));
      }
    };

    addLoop(inner, RIM_HEIGHT + 0.003);
    addLoop(outer, RIM_HEIGHT + 0.003);
    addLoop(inner, 0.004);

    for (const v of inner) {
      pts.push(new THREE.Vector3(v.x, 0.004, v.z), new THREE.Vector3(v.x, RIM_HEIGHT + 0.003, v.z));
      let best = outer[0];
      let bestD = Infinity;
      for (const o of outer) {
        const d = Math.hypot(o.x - v.x, o.z - v.z);
        if (d < bestD) {
          bestD = d;
          best = o;
        }
      }
      if (bestD < RIM_WIDTH * 2.1) {
        pts.push(
          new THREE.Vector3(v.x, RIM_HEIGHT + 0.003, v.z),
          new THREE.Vector3(best.x, RIM_HEIGHT + 0.003, best.z)
        );
      }
    }

    for (const o of outer) {
      pts.push(
        new THREE.Vector3(o.x, FLOOR_Y + 0.01, o.z),
        new THREE.Vector3(o.x, RIM_HEIGHT + 0.003, o.z)
      );
    }

    this.tableGroup.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: groutHex, transparent: true, opacity: 0.45 })
      )
    );
  }

  private addBaseShadowLoop(
    poly: Vec2[],
    y: number,
    outwardOffset: number,
    opacity: number
  ): void {
    const offsetPoly = offsetPolygon(poly, outwardOffset);
    const n = poly.length;
    if (offsetPoly.length !== n) return;

    const positions: number[] = [];
    const colors: number[] = [];
    for (let i = 0; i < n; i++) {
      const a0 = poly[i];
      const a1 = poly[(i + 1) % n];
      const b0 = offsetPoly[i];
      const b1 = offsetPoly[(i + 1) % n];

      positions.push(
        a0.x, y, a0.z,
        a1.x, y, a1.z,
        b1.x, y, b1.z,
        a0.x, y, a0.z,
        b1.x, y, b1.z,
        b0.x, y, b0.z
      );
      colors.push(
        0, 0, 0, opacity,
        0, 0, 0, opacity,
        0, 0, 0, 0,
        0, 0, 0, opacity,
        0, 0, 0, 0,
        0, 0, 0, 0
      );
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    this.tableGroup.add(
      new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        })
      )
    );
  }

  private buildFlushDrains(table: TableDef): void {
    const theme = table.theme;
    const isWaterDrain =
      theme.biome === 'poolrooms' ||
      theme.biome === 'corridor' ||
      theme.biome === 'dreamcore' ||
      theme.biome === 'mall';

    const flangeColor =
      theme.biome === 'level0'
        ? '#7d663d'
        : theme.biome === 'parking'
          ? '#4b5054'
          : '#a8b7ba';

    const flangeMat = new THREE.MeshStandardMaterial({
      color: flangeColor,
      roughness: isWaterDrain ? 0.24 : 0.55,
      metalness: isWaterDrain ? 0.78 : 0.55,
      side: THREE.DoubleSide,
    });

    const pipeMat = new THREE.MeshStandardMaterial({
      color: theme.biome === 'poolrooms' ? '#24464a' : '#16191a',
      roughness: 0.5,
      metalness: 0.25,
      side: THREE.DoubleSide,
    });

    const grateMat = new THREE.MeshStandardMaterial({
      map: this.grateTexture,
      roughness: 0.36,
      metalness: 0.68,
    });

    for (const p of table.pockets) {
      const bezelGeo = new THREE.RingGeometry(p.radius * 0.86, p.radius * 1.03, 32);
      bezelGeo.rotateX(-Math.PI / 2);
      const bezel = new THREE.Mesh(bezelGeo, flangeMat);
      bezel.position.set(p.x, 0.007, p.z);
      this.tableGroup.add(bezel);

      const funnel = new THREE.Mesh(
        new THREE.CylinderGeometry(p.radius * 0.91, p.radius * 0.76, 0.24, 32, 1, true),
        flangeMat
      );
      funnel.position.set(p.x, -0.115, p.z);
      this.tableGroup.add(funnel);

      const pipe = new THREE.Mesh(
        new THREE.CylinderGeometry(p.radius * 0.76, p.radius * 0.74, 1.45, 28, 1, true),
        pipeMat
      );
      pipe.position.set(p.x, -0.95, p.z);
      this.tableGroup.add(pipe);

      const grateGeo = new THREE.CircleGeometry(p.radius * 0.76, 28);
      grateGeo.rotateX(-Math.PI / 2);
      const grate = new THREE.Mesh(grateGeo, grateMat);
      grate.position.set(p.x, -0.68, p.z);
      this.tableGroup.add(grate);
    }
  }

  public syncBalls(balls: BallState[], dt: number): void {
    for (const b of balls) {
      const mesh = this.ballMeshes.get(b.id);
      const shadow = this.ballShadows.get(b.id);
      if (!mesh || !shadow) continue;

      mesh.visible = b.active;
      const inDrain = b.pocketing || b.y < BALL_RADIUS - 0.03;
      shadow.visible = b.active && !inDrain;
      if (!b.active) continue;

      mesh.position.set(b.x, b.y, b.z);
      shadow.position.set(b.x, 0.012, b.z);
      if (b.pocketing) {
        const s = Math.max(0.55, 1 - b.pocketTimer * 1.1);
        mesh.scale.setScalar(s);
      } else if (b.y < BALL_RADIUS - 0.02) {
        const s = THREE.MathUtils.clamp(1 + (b.y - BALL_RADIUS) * 0.65, 0.58, 1);
        mesh.scale.setScalar(s);
      } else {
        mesh.scale.setScalar(1);
      }

      const spd = Math.hypot(b.spinX, b.spinZ);
      if (spd > 0.01 && dt > 0) {
        const angle = (spd * dt) / BALL_RADIUS;
        this.tmpAxis.set(b.spinZ / spd, 0, -b.spinX / spd);
        this.tmpQuat.setFromAxisAngle(this.tmpAxis, angle);
        mesh.quaternion.premultiply(this.tmpQuat);
      }
    }
  }

  private computeCueBridgeClearance(
    cueBall: BallState,
    aimDir: Vec2
  ): { tilt: number; pivotY: number } {
    let minHit = 10;
    const ox = cueBall.x;
    const oz = cueBall.z;
    const rx = -aimDir.x;
    const rz = -aimDir.z;

    if (this.currentTable) {
      for (const w of this.currentTable.walls) {
        const sx = w.b.x - w.a.x;
        const sz = w.b.z - w.a.z;
        const denom = rx * sz - rz * sx;
        if (Math.abs(denom) < 1e-6) continue;
        const qx = w.a.x - ox;
        const qz = w.a.z - oz;
        const t = (qx * sz - qz * sx) / denom;
        const u = (qx * rz - qz * rx) / denom;
        if (t > 0.05 && t < minHit && u >= -0.02 && u <= 1.02) {
          minHit = t;
        }
      }
    }

    if (minHit > 4.2) {
      return { tilt: 0.14, pivotY: BALL_RADIUS + 0.03 };
    }

    const nearFactor = Math.max(0, Math.min(1, (1.6 - minHit) / 1.32));
    const pivotY = BALL_RADIUS + 0.03 + nearFactor * 0.16;
    const neededRise = RIM_HEIGHT + 0.09 - pivotY;
    const safeDist = Math.max(0.27, minHit - 0.04);
    const tilt = Math.max(0.14, Math.min(0.88, Math.atan2(neededRise, safeDist)));
    return { tilt, pivotY };
  }

  public updateCueAndAim(
    cueBall: BallState | undefined,
    aimDir: Vec2,
    power: number,
    preview: ShotPreview | null,
    showCue: boolean,
    strikeProgress: number | null,
    twinCueBall?: BallState
  ): void {
    if (!cueBall || !cueBall.active || cueBall.pocketing || !showCue) {
      if (this.lastShadowCueVis) {
        this.lastShadowCueVis = false;
        this.requestShadowUpdate();
      }
      this.cuePivot.visible = false;
      this.aimGroup.visible = false;
      this.twinAimLine.visible = false;
      return;
    }

    if (
      twinCueBall &&
      twinCueBall.active &&
      !twinCueBall.pocketing &&
      preview &&
      strikeProgress === null
    ) {
      const tStart = new THREE.Vector3(twinCueBall.x, BALL_RADIUS, twinCueBall.z);
      const tEnd = new THREE.Vector3(
        twinCueBall.x + aimDir.x * Math.min(3.5, preview.distance),
        BALL_RADIUS,
        twinCueBall.z + aimDir.z * Math.min(3.5, preview.distance)
      );
      this.setLinePoints(this.twinAimLine, tStart, tEnd);
      this.twinAimLine.computeLineDistances();
      this.twinAimLine.visible = true;
    } else {
      this.twinAimLine.visible = false;
    }

    const angle = Math.atan2(aimDir.z, aimDir.x);
    const { tilt, pivotY } = this.computeCueBridgeClearance(cueBall, aimDir);
    this.currentCueTilt = THREE.MathUtils.lerp(this.currentCueTilt, tilt, 0.28);
    this.currentCuePivotY = THREE.MathUtils.lerp(this.currentCuePivotY, pivotY, 0.28);

    this.cuePivot.visible = true;
    this.cuePivot.position.set(cueBall.x, this.currentCuePivotY, cueBall.z);
    this.cuePivot.rotation.y = -angle;
    this.cuePivot.rotation.z = -this.currentCueTilt;

    let pullGap = BALL_RADIUS + 0.14 + power * 1.45;
    if (strikeProgress !== null) {
      pullGap = THREE.MathUtils.lerp(
        BALL_RADIUS + 0.14 + power * 1.45,
        BALL_RADIUS + 0.01,
        strikeProgress
      );
    }
    this.cueStick.position.set(-pullGap, 0, 0);

    if (
      !this.lastShadowCueVis ||
      Math.abs(cueBall.x - this.lastShadowCueX) > 0.001 ||
      Math.abs(cueBall.z - this.lastShadowCueZ) > 0.001 ||
      Math.abs(angle - this.lastShadowCueAngle) > 0.0015 ||
      Math.abs(pullGap - this.lastShadowCuePull) > 0.0015
    ) {
      this.lastShadowCueVis = true;
      this.lastShadowCueX = cueBall.x;
      this.lastShadowCueZ = cueBall.z;
      this.lastShadowCueAngle = angle;
      this.lastShadowCuePull = pullGap;
      this.requestShadowUpdate();
    }

    if (!preview || strikeProgress !== null) {
      this.aimGroup.visible = false;
      return;
    }

    this.aimGroup.visible = true;
    const start = new THREE.Vector3(cueBall.x, BALL_RADIUS, cueBall.z);
    const end = new THREE.Vector3(preview.hitPoint.x, BALL_RADIUS, preview.hitPoint.z);
    this.setLinePoints(this.aimLine, start, end);
    this.aimLine.computeLineDistances();

    this.ghostBall.position.set(preview.hitPoint.x, BALL_RADIUS, preview.hitPoint.z);
    this.ghostRing.position.set(preview.hitPoint.x, 0.02, preview.hitPoint.z);
    this.ghostBall.visible = preview.hitType === 'ball';
    this.ghostRing.visible = preview.hitType !== 'none';

    if (preview.hitType === 'ball' && preview.targetDir) {
      const tEnd = new THREE.Vector3(
        preview.hitPoint.x + preview.targetDir.x * 2.1,
        BALL_RADIUS,
        preview.hitPoint.z + preview.targetDir.z * 2.1
      );
      this.setLinePoints(this.targetLine, end, tEnd);
      this.targetLine.visible = true;
    } else {
      this.targetLine.visible = false;
    }

    if (preview.cueBounceDir) {
      const len = preview.hitType === 'wall' ? 2.6 : 1.35;
      const bEnd = new THREE.Vector3(
        preview.hitPoint.x + preview.cueBounceDir.x * len,
        BALL_RADIUS,
        preview.hitPoint.z + preview.cueBounceDir.z * len
      );
      this.setLinePoints(this.bounceLine, end, bEnd);
      this.bounceLine.computeLineDistances();
      this.bounceLine.visible = true;
    } else {
      this.bounceLine.visible = false;
    }
  }

  public updateBallInHandPreview(pos: Vec2 | null, valid: boolean): void {
    if (!pos) {
      this.handPreviewBall.visible = false;
      return;
    }
    this.handPreviewBall.visible = true;
    this.handPreviewBall.position.set(pos.x, BALL_RADIUS, pos.z);
    (this.handPreviewBall.material as THREE.MeshBasicMaterial).color.set(
      valid ? '#589c7f' : '#b85650'
    );
  }

  public emitPhysicsEvents(
    events: PhysicsEvent[],
    particleColor: string,
    rippleColor: string
  ): void {
    for (const ev of events) {
      if (ev.type === 'ball_hit') {
        const count = Math.round(2 + ev.intensity * 4);
        this.spawnPuffs(ev.x, BALL_RADIUS, ev.z, particleColor, count, 1.4 + ev.intensity * 2.2);
        this.spawnRing(ev.x, 0.03, ev.z, rippleColor, 0.42, 1.15 + ev.intensity * 0.85);
        if (ev.intensity > 0.5) {
          this.shakeIntensity = Math.max(this.shakeIntensity, ev.intensity * 0.09);
        }
      } else if (ev.type === 'wall_hit') {
        this.spawnPuffs(
          ev.x,
          BALL_RADIUS,
          ev.z,
          particleColor,
          Math.round(2 + ev.intensity * 3),
          1.1 + ev.intensity * 1.8
        );
      } else if (ev.type === 'pocket_drop') {
        const col = ev.isCue ? '#b85650' : BALL_COLORS[ev.ballNum ?? 1] ?? rippleColor;
        this.spawnPuffs(ev.x, 0.14, ev.z, particleColor, 12, 2.8);
        this.spawnRing(ev.x, 0.04, ev.z, col, 0.68, 2.4);
        this.shakeIntensity = Math.max(this.shakeIntensity, 0.11);
      }
    }
  }

  private spawnPuffs(
    x: number,
    y: number,
    z: number,
    color: string,
    count: number,
    speed: number
  ): void {
    const isWater = false;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: isWater ? 0.78 : 0.48,
      });
      const mesh = new THREE.Mesh(this.sparkGeo, mat);
      mesh.position.set(x, y, z);
      const a = Math.random() * Math.PI * 2;
      const sp = (0.3 + Math.random() * 0.7) * speed;
      this.fxGroup.add(mesh);
      this.particles.push({
        mesh,
        vx: Math.cos(a) * sp,
        vy: isWater ? 1.9 + Math.random() * 2.3 : 0.4 + Math.random() * 1.1,
        vz: Math.sin(a) * sp,
        life: 0,
        maxLife: isWater ? 0.35 + Math.random() * 0.25 : 0.55 + Math.random() * 0.35,
      });
    }
  }

  private spawnRing(
    x: number,
    y: number,
    z: number,
    color: string,
    maxLife: number,
    maxScale: number
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.set(x, y, z);
    this.fxGroup.add(mesh);
    this.waves.push({ mesh, life: 0, maxLife, maxScale });
  }

  public addCameraOrbit(dx: number, dy: number): void {
    this.userOrbitedStage = true;
    this.orbitYaw -= dx * 0.0065;
    this.orbitPitch = Math.max(0.26, Math.min(1.48, this.orbitPitch + dy * 0.006));
  }

  public addCameraZoom(deltaY: number): void {
    this.orbitDist = Math.max(6.4, Math.min(34, this.orbitDist + deltaY * 0.008));
  }

  public setCameraMode(mode: CameraMode): void {
    this.camMode = mode;
  }

  public update(
    dt: number,
    inMenu: boolean,
    cueBall: BallState | undefined,
    aimDir: Vec2,
    camSample?: HandheldCameraSample
  ): void {
    this.elapsed += dt;
    setPoolroomsCausticsTime(this.elapsed);

    if (this.motes) {
      this.motes.rotation.y += dt * 0.015;
      this.motes.position.y = Math.sin(this.elapsed * 0.35) * 0.22;
    }

    // Water surface remains still; floating beach balls & pink swim rings keep gentle buoyancy drift
    for (const fb of this.floatingBeachBalls) {
      const bobAmp = fb.isRing ? 0.055 : 0.075;
      fb.mesh.position.y = fb.baseY + Math.sin(this.elapsed * 1.15 + fb.phase) * bobAmp;
      fb.mesh.position.x = fb.baseX + Math.cos(this.elapsed * 0.4 + fb.phase) * 0.14;
      fb.mesh.position.z = fb.baseZ + Math.sin(this.elapsed * 0.36 + fb.phase) * 0.14;
      if (fb.isRing) {
        fb.mesh.rotation.y += dt * 0.09;
        fb.mesh.rotation.x = Math.sin(this.elapsed * 0.8 + fb.phase) * 0.038;
        fb.mesh.rotation.z = Math.cos(this.elapsed * 0.72 + fb.phase) * 0.038;
      } else {
        fb.mesh.rotation.y += dt * 0.14;
      }
    }

    if (this.flickerLamp) {
      this.flickerTimer += dt;
      if (this.flickerTimer > 6.5) {
        const phase = this.flickerTimer % 0.14;
        this.flickerLamp.opacity = phase < 0.05 ? 0.25 : 1.0;
        this.flickerLamp.transparent = true;
        if (this.flickerTimer > 7.2) {
          this.flickerTimer = 0;
          this.flickerLamp.opacity = 1.0;
        }
      }
    }

    const isWater = false;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.fxGroup.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.particles.splice(i, 1);
        continue;
      }
      const k = 1 - p.life / p.maxLife;
      p.vy -= (isWater ? 8.5 : 0.8) * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.scale.setScalar(isWater ? 0.65 * k + 0.3 : 0.7 + (1 - k) * 1.4);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = k * (isWater ? 0.78 : 0.44);
    }

    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.life += dt;
      if (w.life >= w.maxLife) {
        this.fxGroup.remove(w.mesh);
        (w.mesh.material as THREE.Material).dispose();
        this.waves.splice(i, 1);
        continue;
      }
      const t = w.life / w.maxLife;
      w.mesh.scale.setScalar(0.65 + t * w.maxScale);
      (w.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.65;
    }

    // Animate 3D Rim Artifacts, Consumables & 3D Shop items (hover lift, shop spin, trigger hop)
    for (const item of this.live3DItems) {
      const isHovered =
        this.hoveredRimPick !== null &&
        this.hoveredRimPick.kind === item.meta.kind &&
        this.hoveredRimPick.index === item.meta.index;
      if (item.pulse > 0) {
        item.pulse = Math.max(0, item.pulse - dt * 2.4);
      }
      const hop = Math.sin(item.pulse * Math.PI) * 0.14;
      const hoverLift = isHovered ? 0.065 : 0;
      const targetY = item.baseY + hop + hoverLift;
      if (item.meta.kind !== 'shop' && Math.abs(targetY - item.root.position.y) > 0.0015) {
        this.requestShadowUpdate();
      }
      item.root.position.y += (targetY - item.root.position.y) * Math.min(1, dt * 16);

      if (item.meta.kind === 'shop') {
        item.modelGroup.rotation.y += dt * (isHovered ? 1.1 : 0.45);
      } else if (isHovered) {
        item.modelGroup.rotation.y += dt * 0.9;
      }

      const targetRingAlpha = isHovered ? 0.96 : item.pulse > 0.05 ? 0.92 : 0.5;
      item.ringMat.opacity += (targetRingAlpha - item.ringMat.opacity) * Math.min(1, dt * 14);
    }

    const aspect = Math.max(0.32, this.camera.aspect);
    const portrait = this.isPortraitViewport();
    const portraitFovScale =
      aspect < 1.0 ? THREE.MathUtils.clamp(1.0 + (1.0 - aspect) * 0.3, 1.0, 1.2) : 1.0;
    const refHalfVFov = ((45 * portraitFovScale) * Math.PI) / 360;
    const tanHalfVFov = Math.tan(refHalfVFov);
    const tanHalfHFov = Math.max(0.16, tanHalfVFov * aspect);
    const zoomRatio = this.orbitDist / Math.max(1, this.baseOrbitDist);

    if (inMenu) {
      if (!this.wasInMenu || !this.activeCloseup) {
        this.wasInMenu = true;
        this.pickNextMenuCloseup(true);
      }
      this.menuShotTimer += dt;
      this.menuShotElapsed += dt;
      if (this.menuShotTimer >= this.menuShotDuration) {
        this.pickNextMenuCloseup(false);
      }

      const shot = this.activeCloseup;
      if (shot) {
        const t = this.menuShotElapsed;
        this.baseCamPos.set(
          shot.camPos[0] + shot.drift[0] * t,
          shot.camPos[1] + shot.drift[1] * t,
          shot.camPos[2] + shot.drift[2] * t
        );

        let lx = shot.lookAt[0];
        let ly = shot.lookAt[1];
        let lz = shot.lookAt[2];
        if (
          shot.floatingBallIdx !== undefined &&
          this.floatingBeachBalls[shot.floatingBallIdx]
        ) {
          const fb = this.floatingBeachBalls[shot.floatingBallIdx];
          lx += fb.mesh.position.x - fb.baseX;
          ly += (fb.mesh.position.y - fb.baseY) * 0.85;
          lz += fb.mesh.position.z - fb.baseZ;
        }
        this.currentLookAt.set(lx, ly, lz);
      }
      this.topUpBlend = 0;
    } else {
      if (this.inRoguelikeShop) {
        const shopFit =
          aspect < 1.1 ? THREE.MathUtils.clamp(1.08 / Math.max(0.4, aspect), 1.0, 2.35) : 1.0;
        const backRimZ = this.currentTable ? this.currentTable.bounds.minZ * 0.35 : -0.9;
        this.targetCamPos.set(0, 3.25 * (0.35 + 0.65 * shopFit), 4.15 * shopFit);
        this.targetLookAt.set(0, RIM_HEIGHT + 0.16, Math.min(-0.45, backRimZ));
      } else if (this.camMode === 'top') {
        // On portrait screens, camera.up=(1,0,0) aligns table length X vertically (cue bottom, rack top)
        const horizSpan = portrait ? this.tableSpanZ : this.tableSpanX;
        const vertSpan = portrait ? this.tableSpanX : this.tableSpanZ;
        const fitTopDist = Math.max(
          (horizSpan * 0.62) / tanHalfHFov,
          (vertSpan * 0.58) / tanHalfVFov
        );
        const effTopDist = Math.max(this.orbitDist * 1.15, fitTopDist * zoomRatio);
        this.targetCamPos.set(0, effTopDist, 0);
        this.targetLookAt.set(0, 0, 0);
      } else if (this.camMode === 'cue' && cueBall && cueBall.active && !cueBall.pocketing) {
        const dist = aspect < 1.0 ? 5.35 : 4.6;
        this.targetCamPos.set(
          cueBall.x - aimDir.x * dist,
          aspect < 1.0 ? 2.85 : 2.55,
          cueBall.z - aimDir.z * dist
        );
        this.targetLookAt.set(
          cueBall.x + aimDir.x * 2.8,
          BALL_RADIUS * 0.6,
          cueBall.z + aimDir.z * 2.8
        );
      } else {
        const projHorizSpan =
          Math.abs(Math.cos(this.orbitYaw)) * this.tableSpanX +
          Math.abs(Math.sin(this.orbitYaw)) * this.tableSpanZ;
        const minHorizDist = (projHorizSpan * 0.6) / tanHalfHFov;
        const effDist = Math.max(this.orbitDist, minHorizDist * zoomRatio);
        const horiz = Math.cos(this.orbitPitch) * effDist;
        const y = Math.sin(this.orbitPitch) * effDist;
        this.targetCamPos.set(
          Math.sin(this.orbitYaw) * horiz,
          y,
          Math.cos(this.orbitYaw) * horiz
        );
        this.targetLookAt.set(0, -0.2, 0);
      }

      const targetTopBlend = this.camMode === 'top' ? 1 : 0;
      if (this.wasInMenu) {
        // Clean VCR cut from close-up B-roll back to gameplay camera without flying through walls
        this.wasInMenu = false;
        this.baseCamPos.copy(this.targetCamPos);
        this.currentLookAt.copy(this.targetLookAt);
        this.topUpBlend = targetTopBlend;
        this.suppressMotionFrames = 2;
      } else {
        const lerpRate = 1 - Math.exp(-dt * (this.camMode === 'cue' ? 7 : 6));
        this.baseCamPos.lerp(this.targetCamPos, lerpRate);
        this.currentLookAt.lerp(this.targetLookAt, lerpRate);
        this.topUpBlend += (targetTopBlend - this.topUpBlend) * lerpRate;
        if (Math.abs(this.topUpBlend - targetTopBlend) < 0.001) {
          this.topUpBlend = targetTopBlend;
        }
      }
    }

    if (inMenu && this.activeCloseup) {
      if (camSample) {
        this.camera.position
          .copy(this.baseCamPos)
          .addScaledVector(camSample.posOffset, 0.22);
      } else {
        this.camera.position.copy(this.baseCamPos);
      }
      const targetFov = Math.min(72, this.activeCloseup.fov * portraitFovScale);
      if (Math.abs(this.camera.fov - targetFov) > 0.005) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
    } else if (camSample) {
      this.camera.position.copy(this.baseCamPos).add(camSample.posOffset);
      const targetFov = Math.min(78, camSample.fov * portraitFovScale);
      if (Math.abs(this.camera.fov - targetFov) > 0.005) {
        this.camera.fov = targetFov;
        this.camera.updateProjectionMatrix();
      }
    } else {
      this.camera.position.copy(this.baseCamPos);
    }

    // Update foreground wall & overhead ceiling/lights transparency cutaway based on live camera position
    this.updateCameraCutaway(dt, inMenu);
    this.updateCeilingCutaway(dt);

    let sx = 0;
    let sy = 0;
    if (this.shakeIntensity > 0.002) {
      sx = (Math.random() - 0.5) * this.shakeIntensity;
      sy = (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-14 * dt);
    } else {
      this.shakeIntensity = 0;
    }

    if (this.camMode === 'top' && !inMenu && !this.inRoguelikeShop) {
      if (portrait) {
        this.targetCamUp.set(1, 0, 0);
      } else {
        this.targetCamUp.set(0, 0, -1);
      }
    } else {
      this.targetCamUp.set(0, 1, 0);
    }
    const upRate = 1 - Math.exp(-dt * 8);
    this.currentCamUp.lerp(this.targetCamUp, this.wasInMenu ? 1 : upRate);
    if (this.currentCamUp.lengthSq() < 0.01) {
      this.currentCamUp.set(0.18, 0.96, -0.18);
    }
    this.camera.up.copy(this.currentCamUp).normalize();

    this.camera.lookAt(
      this.currentLookAt.x + sx,
      this.currentLookAt.y + sy,
      this.currentLookAt.z
    );

    if (camSample && inMenu) {
      // Subtle telephoto handheld breathing during extreme macro close-ups
      this.camera.rotateY(camSample.yawOffset * 0.36);
      this.camera.rotateX(camSample.pitchOffset * 0.36);
      this.camera.rotateZ(camSample.rollOffset * 0.5);
    } else if (camSample && this.camMode !== 'top') {
      this.camera.rotateY(camSample.yawOffset);
      this.camera.rotateX(camSample.pitchOffset);
      this.camera.rotateZ(camSample.rollOffset);
    } else if (camSample && this.camMode === 'top') {
      // Subtle lateral roll even in overhead handheld shot
      this.camera.rotateZ(camSample.rollOffset * 0.45);
    }

    // Measure live screen-space angular pan, zoom & roll velocity for VHS 1/60s whip-pan shutter blur
    const focusDist = Math.max(1.0, this.camera.position.distanceTo(this.currentLookAt));
    if (this.suppressMotionFrames > 0) {
      this.suppressMotionFrames--;
      this.prevCamQuat.copy(this.camera.quaternion);
      this.prevFocusDist = focusDist;
      this.prevCamFov = this.camera.fov;
      this.onCameraMotion?.(dt, 0, 0, 0, 0);
    } else if (this.onCameraMotion) {
      this.tmpDeltaQuat.copy(this.prevCamQuat).invert().multiply(this.camera.quaternion);
      this.tmpDeltaEuler.setFromQuaternion(this.tmpDeltaQuat, 'YXZ');

      const vFovRad = Math.max(0.25, (this.camera.fov * Math.PI) / 180);
      const hFovRad = Math.max(0.25, 2 * Math.atan(Math.tan(vFovRad * 0.5) * aspect));
      const shutterGain = 0.34;

      const rawPanX = (this.tmpDeltaEuler.y / hFovRad) * shutterGain;
      const rawPanY = (-this.tmpDeltaEuler.x / vFovRad) * shutterGain;
      const rawZoom =
        (-(this.camera.fov - this.prevCamFov) / Math.max(15, this.camera.fov) -
          (focusDist - this.prevFocusDist) / (focusDist * 2.1)) *
        0.52;
      const rawRoll = -this.tmpDeltaEuler.z * shutterGain;

      this.prevCamQuat.copy(this.camera.quaternion);
      this.prevFocusDist = focusDist;
      this.prevCamFov = this.camera.fov;
      this.onCameraMotion(dt, rawPanX, rawPanY, rawZoom, rawRoll);
    }

    this.postfx.render(this.elapsed, dt);
  }

  public screenToTable(clientX: number, clientY: number): Vec2 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const out = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.tablePlane, out)) return null;
    return { x: out.x, z: out.z };
  }

  public resize(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    const nowPortrait = this.isPortraitViewport();
    if (nowPortrait !== this.lastWasPortrait) {
      this.lastWasPortrait = nowPortrait;
      if (!this.userOrbitedStage) {
        this.orbitYaw = nowPortrait ? -1.42 : 0.42;
        this.orbitPitch = nowPortrait ? 0.86 : 0.82;
      }
    }

    const { rw, rh } = this.computeInternalResolution(w, h);
    this.suppressMotionFrames = 2;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(rw, rh, false);
    this.postfx.resize(rw, rh);
  }

  private setLinePoints(line: THREE.Line, a: THREE.Vector3, b: THREE.Vector3): void {
    const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.setXYZ(0, a.x, a.y, a.z);
    attr.setXYZ(1, b.x, b.y, b.z);
    attr.needsUpdate = true;
  }

  private disposeGroup(group: THREE.Group): void {
    const disposeNode = (obj: THREE.Object3D) => {
      for (let i = obj.children.length - 1; i >= 0; i--) {
        disposeNode(obj.children[i]);
      }
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.Line ||
        obj instanceof THREE.LineSegments ||
        obj instanceof THREE.Points
      ) {
        if (
          obj.geometry !== this.ballGeo &&
          obj.geometry !== this.shadowGeo &&
          obj.geometry !== this.sparkGeo &&
          obj.geometry !== this.ringGeo
        ) {
          obj.geometry.dispose();
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          m.dispose();
        }
      }
    };

    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeNode(child);
    }
  }
}
