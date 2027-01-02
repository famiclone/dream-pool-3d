export interface Vec2 {
  x: number;
  z: number;
}

export type BiomeId =
  | 'poolrooms'
  | 'level0'
  | 'mall'
  | 'parking'
  | 'dreamcore'
  | 'corridor';

export type SurfaceStyle =
  | 'tile_wet'
  | 'tile_dry'
  | 'carpet'
  | 'terrazzo'
  | 'concrete'
  | 'marble'
  | 'meadow';

export interface PocketDef {
  id: string;
  x: number;
  z: number;
  radius: number;
}

export interface WallSegment {
  a: Vec2;
  b: Vec2;
  isInner?: boolean;
}

export interface TableTheme {
  biome: BiomeId;
  surface: SurfaceStyle;
  zoneCode: string;
  surfaceLabel: string;
  felt: string;
  feltGlow: string;
  rail: string;
  railTrim: string;
  innerTrim: string;
  fogColor: string;
  fogDensity: number;
  bgColor: string;
  ambientColor: string;
  lightColor: string;
  lightIntensity: number;
  accentLight: string;
  particleColor: string;
  rippleColor: string;
  railMetalness: number;
  railRoughness: number;
  feltRoughness: number;
  /** Subtle legacy aliases for thumbnails */
  neon: string;
  accent: string;
}

export interface TableDef {
  id: number;
  name: string;
  zoneCode: string;
  subtitle: string;
  defaultFriction: number;
  /** Counter-clockwise outer polygon vertices on the XZ table plane. */
  outer: Vec2[];
  /** Optional inner cutout polygons (holes / void bumpers). */
  holes: Vec2[][];
  /** Pockets positioned on edges, corners, or inside the table. */
  pockets: PocketDef[];
  /** Built rail segments with gaps carved around each pocket opening. */
  walls: WallSegment[];
  /** Initial cue ball position. */
  cueStart: Vec2;
  /** Initial object ball definitions (number + position). */
  balls: { num: number; x: number; z: number }[];
  /** Par shots for perfect/bonus scoring. */
  par: number;
  theme: TableTheme;
  /** Bounds for camera framing & preview thumbnails. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface BallState {
  id: number;
  num: number; // 0 = cue ball
  isCue: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  active: boolean;
  pocketing: boolean;
  pocketId: string | null;
  pocketTimer: number;
  pocketCenter: Vec2 | null;
  spinX: number;
  spinY: number;
  spinZ: number;
  /** Optional Roguelike One-Touch Drain homing target pocket */
  homingPocket?: Vec2 | null;
  /** Rail bounces accumulated during the current shot (for Bank Shot detection) */
  railBounces?: number;
  /** True if another object ball collided with this ball during the current shot (Carom/Combo) */
  caromTouched?: boolean;
  /** Optional bonus flat Chips on special spawned balls (e.g. Glass Marble) */
  bonusChips?: number;
}

export interface ShotPreview {
  hitType: 'ball' | 'wall' | 'pocket' | 'none';
  hitPoint: Vec2;
  cueBounceDir: Vec2 | null;
  targetBallId: number | null;
  targetDir: Vec2 | null;
  distance: number;
}

export type CameraMode = 'orbit' | 'cue' | 'top';

export type GamePhase =
  | 'menu'
  | 'aiming'
  | 'charging'
  | 'striking'
  | 'simulating'
  | 'scratch_vhs'
  | 'roguelike_shop'
  | 'stage_clear'
  | 'game_over';

export interface PhysicsEvent {
  type: 'ball_hit' | 'wall_hit' | 'pocket_drop';
  intensity: number;
  x: number;
  z: number;
  ballNum?: number;
  isCue?: boolean;
  color?: string;
}

export interface ShotOutcome {
  pocketedNumbers: number[];
  scratched: boolean;
  hitAnyBall: boolean;
}

export interface MenuCloseupShot {
  kind: 'ball' | 'beach_ball' | 'swim_ring' | 'drain' | 'stairs' | 'passage';
  camPos: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
  drift: [number, number, number];
  /** Optional index into PoolScene.floatingBeachBalls for live water-bobbing tracking */
  floatingBallIdx?: number;
}
