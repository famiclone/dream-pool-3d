import * as THREE from 'three';
import { offsetPolygon, pointInPolygon } from './levels';
import { createRng, formatSeedCode } from './procgen';
import {
  createBeachBallTexture,
  createPinkSwimRingTexture,
  getUnderwaterCausticsTexture,
  WORLD_UV_SCALE,
} from './textures';
import type { MenuCloseupShot, TableDef } from './types';

export interface FloatingPoolProp {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  baseZ: number;
  phase: number;
  isRing?: boolean;
}

export interface PoolroomsOccludableEntry {
  mat: THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean };
  baseOpacity: number;
}

export type RegisterOccludableFn = (
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  mats: PoolroomsOccludableEntry[]
) => void;

export interface PoolroomsBuildResult {
  seedCode: string;
  ceilY: number;
  waterMeshes: THREE.Mesh[];
  floatingBalls: FloatingPoolProp[];
  disposableTextures: THREE.Texture[];
  closeups: MenuCloseupShot[];
  /** Shared tile color tint matching room walls, deck, columns, and ceiling */
  tileBaseTint: string;
  /** Playable table monolith tile tint (kept readable at night while room walls stay dark) */
  tableTileTint: string;
  /** Mood overrides for scene lighting & fog so sunlit vs aquapark vs night seeds look authentic */
  lighting: {
    isNight?: boolean;
    bgColor: string;
    fogColor: string;
    fogDensity: number;
    hemiSky: string;
    hemiGround: string;
    hemiIntensity: number;
    keyColor: string;
    keyIntensity: number;
    keyPos: [number, number, number];
    shadowExtent: number;
  };
}

const DECK_Y = -2.4;
const WATER_Y = -2.68;
const POOL_BOTTOM_Y = -3.84;

/** Shared deep abyssal void color in linear RGB so faded passages & end-caps match to 0.0000 RGB. */
const PASSAGE_VOID_LINEAR = new THREE.Color().setRGB(
  0.0012,
  0.0038,
  0.0044,
  THREE.LinearSRGBColorSpace
);

/**
 * Injects a per-pixel world-space depth attenuation into a Three.js PBR material so
 * total outgoing radiance (diffuse + grazing Fresnel envMap IBL + direct specular + clearcoat)
 * AND scene fog decay smoothly to `PASSAGE_VOID_LINEAR` inside recessed architectural passages.
 */
function attachPassageDarknessShader<T extends THREE.Material>(
  mat: T,
  planeOrigin: THREE.Vector3,
  outDir: THREE.Vector3,
  fadeDist: number,
  expRate = 3.25
): T {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPassOrigin = { value: planeOrigin };
    shader.uniforms.uPassDir = { value: outDir };
    shader.uniforms.uPassFadeDist = { value: fadeDist };
    shader.uniforms.uPassExp = { value: expRate };
    shader.uniforms.uPassVoidColor = { value: PASSAGE_VOID_LINEAR };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPassageWorldPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPassageWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        [
          '#include <common>',
          'varying vec3 vPassageWorldPos;',
          'uniform vec3 uPassOrigin;',
          'uniform vec3 uPassDir;',
          'uniform float uPassFadeDist;',
          'uniform float uPassExp;',
          'uniform vec3 uPassVoidColor;',
        ].join('\n')
      )
      .replace(
        '#include <tonemapping_fragment>',
        [
          'float passDepth = max(0.0, dot(vPassageWorldPos - uPassOrigin, uPassDir));',
          'float passT = clamp(passDepth / max(0.25, uPassFadeDist), 0.0, 1.0);',
          'float passSmooth = 1.0 - passT;',
          'float passKeep = exp(-uPassExp * passT) * passSmooth * passSmooth * passSmooth;',
          'gl_FragColor.rgb = mix(uPassVoidColor, gl_FragColor.rgb, passKeep);',
          '#include <tonemapping_fragment>',
        ].join('\n')
      )
      .replace(
        '#include <fog_fragment>',
        [
          'vec3 passPreFog = gl_FragColor.rgb;',
          '#include <fog_fragment>',
          'gl_FragColor.rgb = mix(passPreFog, gl_FragColor.rgb, passKeep * passKeep);',
        ].join('\n')
      );
  };
  mat.customProgramCacheKey = () => 'poolrooms-passage-plane-v1';
  return mat;
}

/**
 * Attenuates full PBR radiance, reflections, and fog on room-spanning surfaces (water & pool floor)
 * wherever they extend past the 4 inner perimeter walls into submerged tunnels or vaulted arcades.
 */
function attachRoomBoundsDarknessShader<T extends THREE.Material>(
  mat: T,
  roomHalf: THREE.Vector2,
  sideFadeNSEW: THREE.Vector4,
  solidifyAlpha = false
): T {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRoomHalf = { value: roomHalf };
    shader.uniforms.uSideFade = { value: sideFadeNSEW };
    shader.uniforms.uPassVoidColor = { value: PASSAGE_VOID_LINEAR };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPassageWorldPos;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPassageWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        [
          '#include <common>',
          'varying vec3 vPassageWorldPos;',
          'uniform vec2 uRoomHalf;',
          'uniform vec4 uSideFade;',
          'uniform vec3 uPassVoidColor;',
        ].join('\n')
      )
      .replace(
        '#include <tonemapping_fragment>',
        [
          'float passTN = clamp((-vPassageWorldPos.z - uRoomHalf.y) / max(0.25, uSideFade.x), 0.0, 1.0);',
          'float passTS = clamp(( vPassageWorldPos.z - uRoomHalf.y) / max(0.25, uSideFade.y), 0.0, 1.0);',
          'float passTW = clamp((-vPassageWorldPos.x - uRoomHalf.x) / max(0.25, uSideFade.z), 0.0, 1.0);',
          'float passTE = clamp(( vPassageWorldPos.x - uRoomHalf.x) / max(0.25, uSideFade.w), 0.0, 1.0);',
          'float passT = max(max(passTN, passTS), max(passTW, passTE));',
          'float passSmooth = 1.0 - passT;',
          'float passKeep = exp(-3.25 * passT) * passSmooth * passSmooth * passSmooth;',
          'gl_FragColor.rgb = mix(uPassVoidColor, gl_FragColor.rgb, passKeep);',
          solidifyAlpha
            ? [
                'float waterNdotV = abs(dot(normalize(normal), normalize(vViewPosition)));',
                'float waterFresnel = pow(1.0 - clamp(waterNdotV, 0.0, 1.0), 2.4);',
                'float clearWaterAlpha = mix(0.24, 0.78, waterFresnel);',
                'gl_FragColor.a = mix(1.0, clearWaterAlpha, passKeep);',
              ].join('\n')
            : '',
          '#include <tonemapping_fragment>',
        ].join('\n')
      )
      .replace(
        '#include <fog_fragment>',
        [
          'vec3 passPreFog = gl_FragColor.rgb;',
          '#include <fog_fragment>',
          'gl_FragColor.rgb = mix(passPreFog, gl_FragColor.rgb, passKeep * passKeep);',
        ].join('\n')
      );
  };
  mat.customProgramCacheKey = () =>
    solidifyAlpha ? 'poolrooms-bounds-alpha-v2' : 'poolrooms-bounds-opaque-v2';
  return mat;
}

const NIGHT_LAMP_SLOTS = 16;

interface UnderwaterOpticsParams {
  causticsTex: THREE.Texture;
  sunSlope: THREE.Vector2;
  absorbCoeff: THREE.Vector3;
  causticTint: THREE.Color;
  nightGlow?: number;
  nightLamps?: THREE.Vector2[];
  roomBoundsFade?: {
    roomHalf: THREE.Vector2;
    sideFadeNSEW: THREE.Vector4;
  };
  passageFade?: {
    origin: THREE.Vector3;
    dir: THREE.Vector3;
    fadeDist: number;
    expRate?: number;
  };
}

/** Shared time uniform driving gentle dual-layer animated underwater caustics & refraction. */
const sharedCausticsTimeUniform = { value: 0 };

export function setPoolroomsCausticsTime(elapsedSec: number): void {
  sharedCausticsTimeUniform.value = elapsedSec;
}

/**
 * Attaches lightweight animated underwater optics to tiled floor, submerged steps, deck walls,
 * perimeter walls, and columns (2 texture taps total, 0 extra render passes):
 * - refracts crisp tile UVs and directional shadow-map edges by the dual-scrolling wave-slope field
 * - applies Beer-Lambert emerald-turquoise depth absorption + waterline meniscus
 * - projects physical ray-splatted caustics with prismatic fringes strictly outside cast shadows
 * - during `night`, illuminates submerged tiles & caustics from underwater pool fixtures and casts
 *   an eerie turquoise-cyan upward water bounce onto lower walls, arches, and columns above `WATER_Y`
 */
function attachSubmergedTileOpticsShader<T extends THREE.Material>(
  mat: T,
  params: UnderwaterOpticsParams
): T {
  const hasBounds = Boolean(params.roomBoundsFade);
  const hasPassage = !hasBounds && Boolean(params.passageFade);
  const fallbackNightLamps = Array.from(
    { length: NIGHT_LAMP_SLOTS },
    () => new THREE.Vector2(9999, 9999)
  );

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uUwCaustics = { value: params.causticsTex };
    shader.uniforms.uUwTime = sharedCausticsTimeUniform;
    shader.uniforms.uUwWaterY = { value: WATER_Y };
    shader.uniforms.uUwSunSlope = { value: params.sunSlope };
    shader.uniforms.uUwAbsorb = { value: params.absorbCoeff };
    shader.uniforms.uUwCausticTint = { value: params.causticTint };
    shader.uniforms.uUwNightGlow = { value: params.nightGlow ?? 0 };
    shader.uniforms.uNightLamps = { value: params.nightLamps ?? fallbackNightLamps };

    if (params.roomBoundsFade) {
      shader.uniforms.uRoomHalf = { value: params.roomBoundsFade.roomHalf };
      shader.uniforms.uSideFade = { value: params.roomBoundsFade.sideFadeNSEW };
      shader.uniforms.uPassVoidColor = { value: PASSAGE_VOID_LINEAR };
    } else if (params.passageFade) {
      shader.uniforms.uPassOrigin = { value: params.passageFade.origin };
      shader.uniforms.uPassDir = { value: params.passageFade.dir };
      shader.uniforms.uPassFadeDist = { value: params.passageFade.fadeDist };
      shader.uniforms.uPassExp = { value: params.passageFade.expRate ?? 3.25 };
      shader.uniforms.uPassVoidColor = { value: PASSAGE_VOID_LINEAR };
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vPassageWorldPos;\nvarying vec3 vPassageWorldNormal;'
      )
      .replace(
        '#include <beginnormal_vertex>',
        [
          '#include <beginnormal_vertex>',
          'vec3 uwRawWorldN = mat3( modelMatrix ) * objectNormal;',
          'vPassageWorldNormal = uwRawWorldN / max(1e-5, length(uwRawWorldN));',
        ].join('\n')
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPassageWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    const mapChunk = THREE.ShaderChunk.map_fragment.includes('texture2D( map, vMapUv )')
      ? THREE.ShaderChunk.map_fragment.replace(
          'texture2D( map, vMapUv )',
          'texture2D( map, vMapUv + uwRefract * 0.025 )'
        )
      : '#include <map_fragment>';

    const lightsBeginChunk = THREE.ShaderChunk.lights_fragment_begin.includes(
      'vDirectionalShadowCoord[ i ]'
    )
      ? THREE.ShaderChunk.lights_fragment_begin.replaceAll(
          'vDirectionalShadowCoord[ i ]',
          '(vDirectionalShadowCoord[ i ] + vec4(uwRefract * 0.0044, 0.0, 0.0))'
        )
      : '#include <lights_fragment_begin>';

    let frag = shader.fragmentShader
      .replace(
        '#include <common>',
        [
          '#include <common>',
          'varying vec3 vPassageWorldPos;',
          'varying vec3 vPassageWorldNormal;',
          'uniform sampler2D uUwCaustics;',
          'uniform float uUwTime;',
          'uniform float uUwWaterY;',
          'uniform vec2 uUwSunSlope;',
          'uniform vec3 uUwAbsorb;',
          'uniform vec3 uUwCausticTint;',
          'uniform float uUwNightGlow;',
          `uniform vec2 uNightLamps[${NIGHT_LAMP_SLOTS}];`,
          hasBounds
            ? 'uniform vec2 uRoomHalf;\nuniform vec4 uSideFade;\nuniform vec3 uPassVoidColor;'
            : hasPassage
              ? 'uniform vec3 uPassOrigin;\nuniform vec3 uPassDir;\nuniform float uPassFadeDist;\nuniform float uPassExp;\nuniform vec3 uPassVoidColor;'
              : '',
        ].join('\n')
      )
      .replace(
        '#include <map_fragment>',
        [
          'float uwDepth = max(0.0, uUwWaterY - vPassageWorldPos.y);',
          'float uwSubMask = smoothstep(0.0, 0.032, uwDepth);',
          'vec2 uwSurfXZ = vPassageWorldPos.xz + uUwSunSlope * uwDepth;',
          'vec2 uwDriftA = vec2(uUwTime * 0.018, uUwTime * 0.011);',
          'vec2 uwDriftB = vec2(-uUwTime * 0.015, uUwTime * 0.021);',
          'vec4 uwCausticA = texture2D(uUwCaustics, uwSurfXZ * 0.135 + uwDriftA);',
          'vec4 uwCausticB = texture2D(uUwCaustics, uwSurfXZ * 0.29 + vec2(0.37, 0.61) + uwDriftB);',
          'vec2 uwRefract = ((uwCausticA.gb - 0.5) * 1.45 + (uwCausticB.gb - 0.5) * 0.55) * min(1.15, uwDepth * 1.25) * uwSubMask;',
          mapChunk,
        ].join('\n')
      )
      .replace('#include <lights_fragment_begin>', lightsBeginChunk)
      .replace(
        '#include <lights_fragment_end>',
        [
          '#include <lights_fragment_end>',
          'float nightLampHotspot = 0.0;',
          'float nightWallPlume = 0.0;',
          'if (uUwNightGlow > 0.001) {',
          `  for (int k = 0; k < ${NIGHT_LAMP_SLOTS}; k++) {`,
          '    vec2 dp = vPassageWorldPos.xz - uNightLamps[k];',
          '    float d2 = dot(dp, dp);',
          '    nightLampHotspot += exp(-d2 * 0.24) * 1.05 + 0.34 / (1.0 + d2 * 0.30);',
          '    nightWallPlume += exp(-d2 * 0.32);',
          '  }',
          '}',
          'if (uwSubMask > 0.001) {',
          '  float uwMeniscus = 1.0 - 0.24 * exp(-pow((uwDepth - 0.016) / 0.018, 2.0));',
          '  vec3 uwAbsorb = exp(-uUwAbsorb * (0.26 + uwDepth * 0.95)) * uwMeniscus;',
          '  float uwBaseLuma = max(0.05, dot(diffuseColor.rgb, vec3(0.3333)));',
          '  float uwSunVis = clamp(dot(reflectedLight.directDiffuse, vec3(0.3333)) / (uwBaseLuma * 0.72), 0.0, 1.15);',
          '  float cMain = uwCausticA.r;',
          '  float cDisp = uwCausticA.a;',
          '  float cFine = uwCausticB.r;',
          '  float cWeb = cMain * 0.72 + cFine * 0.34 + (cMain * cFine) * 0.65;',
          '  float cPeak = pow(max(0.0, cWeb), 1.35);',
          '  float cSplit = (cMain - cDisp) * 0.65;',
          '  float cHollow = mix(1.0, clamp(0.68 + cWeb * 0.70, 0.66, 1.16), uwSunVis * uwSubMask);',
          '  reflectedLight.directDiffuse *= mix(vec3(1.0), uwAbsorb, uwSubMask) * cHollow;',
          '  reflectedLight.indirectDiffuse *= mix(vec3(1.0), uwAbsorb * vec3(0.54, 0.77, 0.86), uwSubMask);',
          '  reflectedLight.indirectSpecular *= mix(1.0, 0.14, uwSubMask);',
          '  reflectedLight.directSpecular *= mix(1.0, 0.28, uwSubMask);',
          '  vec3 cPrism = vec3(',
          '    cPeak * 1.08 + max(0.0, cSplit) * 0.46,',
          '    cPeak * 1.05,',
          '    cPeak * 0.92 + max(0.0, -cSplit) * 0.52',
          '  );',
          '  float cGate = (uwSunVis * 0.96 + 0.04) * uwSubMask * smoothstep(0.0, 0.14, uwDepth);',
          '  reflectedLight.directDiffuse += diffuseColor.rgb * uUwCausticTint * cPrism * cGate * 1.62;',
          '  if (uUwNightGlow > 0.001) {',
          '    float hotspot = min(2.35, nightLampHotspot);',
          '    vec3 uwLitAlbedo = diffuseColor.rgb * 2.55;',
          '    vec3 poolBaseGlow = vec3(0.19, 0.72, 0.86) * exp(-uwDepth * 0.20) * uwMeniscus;',
          '    vec3 lampCoreGlow = mix(vec3(0.28, 0.88, 0.99), vec3(0.92, 0.99, 1.0), clamp(hotspot * 0.46, 0.0, 1.0)) * hotspot * 0.98;',
          '    float nightCausticMask = smoothstep(0.0, 0.12, uwDepth) * (0.58 + min(0.98, hotspot * 0.52));',
          '    vec3 nightUwLight = poolBaseGlow + lampCoreGlow + uUwCausticTint * cPrism * nightCausticMask * 1.25;',
          '    reflectedLight.indirectDiffuse += uwLitAlbedo * nightUwLight * uwSubMask * uUwNightGlow;',
          '  }',
          '}',
          'if (uUwNightGlow > 0.001 && uwSubMask < 0.999) {',
          '  float hAbove = max(0.0, vPassageWorldPos.y - uUwWaterY);',
          '  vec3 uwWorldN = (vPassageWorldNormal / max(1e-5, length(vPassageWorldNormal))) * (gl_FrontFacing ? 1.0 : -1.0);',
          '  float upOrient = clamp(0.84 - uwWorldN.y * 0.78, 0.05, 1.30);',
          '  float heightBounce = exp(-hAbove * 0.44) * smoothstep(7.6, 0.0, hAbove);',
          '  float plume = min(1.75, nightWallPlume) * exp(-hAbove * 0.66);',
          '  float shimmer = 0.88 + 0.22 * uwCausticA.r;',
          '  vec3 upBounceLight = (vec3(0.12, 0.48, 0.58) * heightBounce + vec3(0.36, 0.92, 1.0) * plume * 0.88) * upOrient * shimmer;',
          '  vec3 wallLitAlbedo = diffuseColor.rgb * 2.25;',
          '  reflectedLight.indirectDiffuse += wallLitAlbedo * upBounceLight * (1.0 - uwSubMask) * uUwNightGlow;',
          '}',
        ].join('\n')
      );

    if (hasBounds) {
      frag = frag
        .replace(
          '#include <tonemapping_fragment>',
          [
            'float passTN = clamp((-vPassageWorldPos.z - uRoomHalf.y) / max(0.25, uSideFade.x), 0.0, 1.0);',
            'float passTS = clamp(( vPassageWorldPos.z - uRoomHalf.y) / max(0.25, uSideFade.y), 0.0, 1.0);',
            'float passTW = clamp((-vPassageWorldPos.x - uRoomHalf.x) / max(0.25, uSideFade.z), 0.0, 1.0);',
            'float passTE = clamp(( vPassageWorldPos.x - uRoomHalf.x) / max(0.25, uSideFade.w), 0.0, 1.0);',
            'float passT = max(max(passTN, passTS), max(passTW, passTE));',
            'float passSmooth = 1.0 - passT;',
            'float passKeep = exp(-3.25 * passT) * passSmooth * passSmooth * passSmooth;',
            'gl_FragColor.rgb = mix(uPassVoidColor, gl_FragColor.rgb, passKeep);',
            '#include <tonemapping_fragment>',
          ].join('\n')
        )
        .replace(
          '#include <fog_fragment>',
          [
            'vec3 passPreFog = gl_FragColor.rgb;',
            '#include <fog_fragment>',
            'gl_FragColor.rgb = mix(passPreFog, gl_FragColor.rgb, passKeep * passKeep);',
          ].join('\n')
        );
    } else if (hasPassage) {
      frag = frag
        .replace(
          '#include <tonemapping_fragment>',
          [
            'float passDepth = max(0.0, dot(vPassageWorldPos - uPassOrigin, uPassDir));',
            'float passT = clamp(passDepth / max(0.25, uPassFadeDist), 0.0, 1.0);',
            'float passSmooth = 1.0 - passT;',
            'float passKeep = exp(-uPassExp * passT) * passSmooth * passSmooth * passSmooth;',
            'gl_FragColor.rgb = mix(uPassVoidColor, gl_FragColor.rgb, passKeep);',
            '#include <tonemapping_fragment>',
          ].join('\n')
        )
        .replace(
          '#include <fog_fragment>',
          [
            'vec3 passPreFog = gl_FragColor.rgb;',
            '#include <fog_fragment>',
            'gl_FragColor.rgb = mix(passPreFog, gl_FragColor.rgb, passKeep * passKeep);',
          ].join('\n')
        );
    }

    shader.fragmentShader = frag;
  };

  mat.customProgramCacheKey = () =>
    hasBounds
      ? 'poolrooms-uw-bounds-v3'
      : hasPassage
        ? 'poolrooms-uw-passage-v3'
        : 'poolrooms-uw-tiles-v3';
  return mat;
}

/** Applies seamless 0.80m square-tile UVs to cylindrical columns so tiles never stretch. */
function applyCylinderTileUVs(geo: THREE.BufferGeometry, radius: number, height: number, centerY: number): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const tilesAround = Math.max(8, Math.round((2 * Math.PI * radius) / 0.8));
  const uRepeats = tilesAround / 8; // 8 tiles per texture repeat (6.4m)

  for (let i = 0; i < uv.count; i++) {
    const py = pos.getY(i) + centerY;
    const ny = Math.abs(pos.getY(i)) > height * 0.499;
    if (ny) {
      uv.setXY(i, pos.getX(i) * WORLD_UV_SCALE, pos.getZ(i) * WORLD_UV_SCALE);
    } else {
      uv.setXY(i, uv.getX(i) * uRepeats, py * WORLD_UV_SCALE);
    }
  }
  uv.needsUpdate = true;
  return geo;
}

export function buildPoolroomsNatatorium(
  table: TableDef,
  seed: number,
  wallTexture: THREE.CanvasTexture,
  envGroup: THREE.Group,
  ceilingGroup: THREE.Group,
  applyWorldBoxUVs: (geo: THREE.BufferGeometry) => THREE.BufferGeometry,
  registerOccludable: RegisterOccludableFn
): PoolroomsBuildResult {
  const rng = createRng(seed ^ (table.id * 0x85ebca6b));
  const chance = (p: number) => rng() < p;
  const randRange = (a: number, b: number) => a + rng() * (b - a);
  const pick = <T>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

  // Choose sub-mood:
  // - 'sunlit': Warm golden sunbeams + crisp white/cream tiles + emerald water (Images 1, 2, 6, 7)
  // - 'aquapark': Cool jade-mint subterranean hall + ceiling panel grid + waterslides (Images 3, 4)
  // - 'crypt': Deep moody teal groin-vaulted natatorium + dramatic contrast (Image 5, 7)
  const defaultMood =
    table.id === 2 ? 'aquapark' : table.id === 6 ? 'crypt' : 'sunlit';
  const mood = chance(0.68) ? defaultMood : pick(['sunlit', 'aquapark', 'crypt'] as const);

  // Static per-level time-of-day lighting preset (equal 25% distribution across all 4 moods)
  type TimeOfDay = 'day' | 'morning' | 'sunset' | 'night';
  const todRoll = rng();
  const timeOfDay: TimeOfDay =
    todRoll < 0.25
      ? 'day'
      : todRoll < 0.5
        ? 'morning'
        : todRoll < 0.75
          ? 'sunset'
          : 'night';
  const isNight = timeOfDay === 'night';

  const causticsTex = getUnderwaterCausticsTexture();
  const beachBallTex = createBeachBallTexture();
  const swimRingTex = createPinkSwimRingTexture();

  const disposableTextures: THREE.Texture[] = [beachBallTex, swimRingTex];
  const closeups: MenuCloseupShot[] = [];

  // Room dimensions snapped to 1.60m (2 tiles) with varied architectural proportions per seed
  const snap = (v: number) => Math.round(v / 1.6) * 1.6;
  type RoomScaleProfile = 'compact' | 'long_hall' | 'deep_hall' | 'grand_cathedral' | 'standard';
  const profRoll = rng();
  const roomProfile: RoomScaleProfile =
    profRoll < 0.22
      ? 'compact'
      : profRoll < 0.44
        ? 'long_hall'
        : profRoll < 0.64
          ? 'deep_hall'
          : profRoll < 0.82
            ? 'grand_cathedral'
            : 'standard';

  // Pick which 4 perimeter sides get which signature Poolrooms architectural set-pieces first
  // so rooms with large helical or multi-pipe slides automatically scale up for generous open water!
  // Sides: 0 = North (-Z), 1 = South (+Z), 2 = West (-X), 3 = East (+X)
  type SideFeature =
    | 'slides'
    | 'vault_arcade'
    | 'sun_windows'
    | 'water_tunnels'
    | 'adjacent_room';
  const hasAdjacentRoom = chance(0.75);
  const hasSecondAdjacent =
    hasAdjacentRoom &&
    (roomProfile === 'grand_cathedral' || roomProfile === 'long_hall' || roomProfile === 'deep_hall') &&
    chance(0.28);
  const sidePool: SideFeature[] =
    mood === 'aquapark'
      ? [
          'slides',
          hasAdjacentRoom ? 'adjacent_room' : 'water_tunnels',
          hasSecondAdjacent ? 'adjacent_room' : 'vault_arcade',
          'water_tunnels',
        ]
      : mood === 'crypt'
        ? [
            'vault_arcade',
            hasAdjacentRoom ? 'adjacent_room' : 'water_tunnels',
            'sun_windows',
            'slides',
          ]
        : [
            'sun_windows',
            hasAdjacentRoom ? 'adjacent_room' : 'water_tunnels',
            hasSecondAdjacent ? 'adjacent_room' : 'vault_arcade',
            'slides',
          ];

  // Deterministic shuffle of the 4 sides
  for (let i = sidePool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [sidePool[i], sidePool[j]] = [sidePool[j], sidePool[i]];
  }

  const slidesSide = sidePool.indexOf('slides');
  const preSlideRoll = rng();
  const preselectedSlideStyle: 'helical' | 'rainbow_pipes' | 'low_tunnels' =
    preSlideRoll < 0.44
      ? 'helical'
      : preSlideRoll < 0.76
        ? 'rainbow_pipes'
        : 'low_tunnels';
  const slidesOnNS = slidesSide === 0 || slidesSide === 1;
  const slidesOnEW = slidesSide === 2 || slidesSide === 3;

  let baseHalfW =
    roomProfile === 'compact'
      ? Math.max(12.8, table.bounds.maxX + randRange(6.4, 8.2))
      : roomProfile === 'long_hall'
        ? Math.max(22.4, table.bounds.maxX + randRange(15.2, 20.8))
        : roomProfile === 'deep_hall'
          ? Math.max(14.4, table.bounds.maxX + randRange(7.4, 9.8))
          : roomProfile === 'grand_cathedral'
            ? Math.max(22.4, table.bounds.maxX + randRange(14.4, 18.4))
            : Math.max(17.6, table.bounds.maxX + randRange(10.4, 13.6));
  let baseHalfD =
    roomProfile === 'compact'
      ? Math.max(11.2, table.bounds.maxZ + randRange(6.0, 7.8))
      : roomProfile === 'long_hall'
        ? Math.max(12.8, table.bounds.maxZ + randRange(7.0, 9.2))
        : roomProfile === 'deep_hall'
          ? Math.max(20.8, table.bounds.maxZ + randRange(14.4, 19.2))
          : roomProfile === 'grand_cathedral'
            ? Math.max(20.8, table.bounds.maxZ + randRange(13.6, 17.6))
            : Math.max(16.0, table.bounds.maxZ + randRange(9.6, 12.8));
  let baseRoomH =
    roomProfile === 'compact'
      ? randRange(7.8, 8.8)
      : roomProfile === 'grand_cathedral'
        ? randRange(11.6, 13.4)
        : mood === 'aquapark'
          ? 9.6
          : 10.4;

  // Expand room footprint & ceiling height whenever large helical or multi-pipe slides are present
  if (slidesSide !== -1 && preselectedSlideStyle === 'helical') {
    if (slidesOnEW) {
      baseHalfW = Math.max(baseHalfW, 24.0, table.bounds.maxX + randRange(18.0, 21.8));
      baseHalfD = Math.max(baseHalfD, 20.8, table.bounds.maxZ + randRange(13.6, 17.2));
    } else if (slidesOnNS) {
      baseHalfD = Math.max(baseHalfD, 24.0, table.bounds.maxZ + randRange(18.0, 21.8));
      baseHalfW = Math.max(baseHalfW, 20.8, table.bounds.maxX + randRange(13.6, 17.2));
    }
    baseRoomH = Math.max(baseRoomH, randRange(11.2, 12.8));
  } else if (slidesSide !== -1 && preselectedSlideStyle === 'rainbow_pipes') {
    if (slidesOnEW) {
      baseHalfW = Math.max(baseHalfW, 20.8, table.bounds.maxX + randRange(15.2, 18.4));
      baseHalfD = Math.max(baseHalfD, 19.2, table.bounds.maxZ + randRange(12.4, 15.6));
    } else if (slidesOnNS) {
      baseHalfD = Math.max(baseHalfD, 20.8, table.bounds.maxZ + randRange(15.2, 18.4));
      baseHalfW = Math.max(baseHalfW, 19.2, table.bounds.maxX + randRange(12.4, 15.6));
    }
    baseRoomH = Math.max(baseRoomH, randRange(10.4, 12.0));
  }

  const halfW = snap(baseHalfW);
  const halfD = snap(baseHalfD);
  const roomH = snap(baseRoomH);
  const ceilY = DECK_Y + roomH;

  const tileBaseTint =
    timeOfDay === 'sunset'
      ? '#c9a6b0'
      : timeOfDay === 'night'
        ? '#425861'
        : timeOfDay === 'morning'
          ? '#efe6df'
          : mood === 'aquapark'
            ? '#b7ded6'
            : mood === 'crypt'
              ? '#c5d6d6'
              : '#f0eee6';
  const tableTileTint = isNight ? '#7697a1' : tileBaseTint;

  const makeTileMat = () =>
    new THREE.MeshStandardMaterial({
      map: wallTexture,
      color: tileBaseTint,
      roughness: 0.28,
      metalness: 0.04,
      envMapIntensity: isNight ? 0.04 : 0.14,
    });

  const roomHalfVec = new THREE.Vector2(halfW, halfD);
  const sideFadeNSEW = new THREE.Vector4(8.0, 8.0, 8.0, 8.0);
  const sunSlopeVec = new THREE.Vector2(0.28, 0.31);
  const uwAbsorbVec =
    timeOfDay === 'sunset'
      ? new THREE.Vector3(0.95, 0.36, 0.28)
      : timeOfDay === 'night'
        ? new THREE.Vector3(1.58, 0.34, 0.22)
        : timeOfDay === 'morning'
          ? new THREE.Vector3(1.02, 0.34, 0.32)
          : mood === 'crypt'
            ? new THREE.Vector3(1.52, 0.44, 0.42)
            : mood === 'aquapark'
              ? new THREE.Vector3(1.22, 0.26, 0.28)
              : new THREE.Vector3(1.16, 0.24, 0.26);
  const uwCausticTint = new THREE.Color(
    timeOfDay === 'sunset'
      ? '#ffd18a'
      : timeOfDay === 'night'
        ? '#9df4ff'
        : timeOfDay === 'morning'
          ? '#ffeed9'
          : mood === 'aquapark'
            ? '#d4fff8'
            : mood === 'crypt'
              ? '#c8f5ee'
              : '#fff6dc'
  );

  const nightGlowVal = isNight ? 1.0 : 0.0;
  const nightLampVecs = Array.from(
    { length: NIGHT_LAMP_SLOTS },
    () => new THREE.Vector2(9999, 9999)
  );

  const makeSubmergedCapableTileMat = (opts?: {
    side?: THREE.Side;
    roughness?: number;
    passageFade?: UnderwaterOpticsParams['passageFade'];
  }) => {
    const m = makeTileMat();
    if (opts?.side !== undefined) m.side = opts.side;
    if (opts?.roughness !== undefined) m.roughness = opts.roughness;
    return attachSubmergedTileOpticsShader(m, {
      causticsTex,
      sunSlope: sunSlopeVec,
      absorbCoeff: uwAbsorbVec,
      causticTint: uwCausticTint,
      nightGlow: nightGlowVal,
      nightLamps: nightLampVecs,
      passageFade: opts?.passageFade,
    });
  };

  const propEnvIntensity = isNight ? 0.03 : 0.12;
  const propMoodTint = new THREE.Color(
    timeOfDay === 'sunset'
      ? '#ead0d4'
      : isNight
        ? '#688791'
        : timeOfDay === 'morning'
          ? '#f7efe8'
          : '#ffffff'
  );
  const tintPropColor = (hex: string): THREE.Color =>
    new THREE.Color(hex).multiply(propMoodTint);

  const sharedDeckMat = makeSubmergedCapableTileMat();
  const darkVoidMat = new THREE.MeshBasicMaterial({
    color: PASSAGE_VOID_LINEAR,
    side: THREE.DoubleSide,
    fog: false,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: tintPropColor('#c8d4d6'),
    roughness: 0.22,
    metalness: 0.82,
    envMapIntensity: isNight ? 0.06 : 0.22,
  });

  // 1. Deep Sunken Underwater Pool Floor (crisp refracted porcelain tiles + shadow-coupled ray-traced caustics!)
  const poolFloorGeo = applyWorldBoxUVs(
    new THREE.PlaneGeometry(halfW * 2 + 56, halfD * 2 + 56, 16, 16).rotateX(-Math.PI / 2)
  );
  poolFloorGeo.translate(0, POOL_BOTTOM_Y, 0);
  const poolFloorMat = attachSubmergedTileOpticsShader(
    new THREE.MeshStandardMaterial({
      map: wallTexture,
      color: tileBaseTint,
      roughness: 0.34,
      metalness: 0.02,
      envMapIntensity: isNight ? 0.04 : 0.1,
    }),
    {
      causticsTex,
      sunSlope: sunSlopeVec,
      absorbCoeff: uwAbsorbVec,
      causticTint: uwCausticTint,
      nightGlow: nightGlowVal,
      nightLamps: nightLampVecs,
      roomBoundsFade: {
        roomHalf: roomHalfVec,
        sideFadeNSEW,
      },
    }
  );
  const poolFloor = new THREE.Mesh(poolFloorGeo, poolFloorMat);
  poolFloor.receiveShadow = true;
  envGroup.add(poolFloor);

  // 2. Sculpted Multi-Level Tiled Deck Island + Catwalks + Serpentine Curved Walkways (Images 2, 6, 7)
  // Central tiled promenade platform supporting the monolithic pool-table basin
  const outerRim = offsetPolygon(table.outer, 0.8);
  const islandMargin =
    roomProfile === 'compact'
      ? randRange(1.75, 2.25)
      : roomProfile === 'grand_cathedral'
        ? randRange(2.4, 3.3)
        : randRange(2.1, 3.0);
  const centralDeckPoly = offsetPolygon(outerRim, islandMargin);

  const extrudeDeckShape = (
    shape: THREE.Shape,
    topY = DECK_Y,
    depth = topY - (POOL_BOTTOM_Y - 0.3)
  ) => {
    const raw = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: false,
      curveSegments: 28,
    });
    raw.rotateX(Math.PI / 2);
    raw.translate(0, topY, 0);
    const mesh = new THREE.Mesh(applyWorldBoxUVs(raw), sharedDeckMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    envGroup.add(mesh);
  };

  const islandShape = new THREE.Shape();
  centralDeckPoly.forEach((v, i) =>
    i === 0 ? islandShape.moveTo(v.x, v.z) : islandShape.lineTo(v.x, v.z)
  );
  islandShape.closePath();
  // Carve Stage 6 central overflow hole through the island deck so water stays visible inside!
  for (const h of table.holes) {
    const hp = new THREE.Path();
    h.forEach((v, i) => (i === 0 ? hp.moveTo(v.x, v.z) : hp.lineTo(v.x, v.z)));
    hp.closePath();
    islandShape.holes.push(hp);
  }
  extrudeDeckShape(islandShape);

  const fadeDistForFeature = (f: SideFeature): number =>
    f === 'adjacent_room'
      ? 22.5
      : f === 'vault_arcade'
        ? 12.6
        : f === 'slides'
          ? 8.0
          : f === 'water_tunnels'
            ? 6.6
            : 8.5;
  sideFadeNSEW.set(
    fadeDistForFeature(sidePool[0]),
    fadeDistForFeature(sidePool[1]),
    fadeDistForFeature(sidePool[2]),
    fadeDistForFeature(sidePool[3])
  );

  // Align directional key light & Snell-refracted underwater caustic projection with `sun_windows` wall
  const sunIdx = sidePool.indexOf('sun_windows');
  const keyPos: [number, number, number] =
    sunIdx === 0
      ? [4, 15, -14]
      : sunIdx === 1
        ? [4, 15, 14]
        : sunIdx === 2
          ? [-14, 15, 4]
          : sunIdx === 3
            ? [14, 15, 4]
            : [9, 16, 10];
  {
    const kLen = Math.hypot(keyPos[0], keyPos[1], keyPos[2]) || 1;
    const lx = (keyPos[0] / kLen) * 0.75; // Snell IOR air/water = 1 / 1.333 = 0.75
    const lz = (keyPos[2] / kLen) * 0.75;
    const ly = Math.sqrt(Math.max(0.15, 1 - lx * lx - lz * lz));
    sunSlopeVec.set(lx / ly, lz / ly);
  }

  // Build 2 straight tiled catwalks / promenades connecting the central tub island to 2 walls (Image 7)
  const catwalkW = 2.4;
  const catwalkBoxes: { minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  const catwalkSides = [0, 1, 2, 3].filter(
    (s) =>
      sidePool[s] !== 'slides' &&
      sidePool[s] !== 'vault_arcade' &&
      sidePool[s] !== 'adjacent_room'
  );
  for (const cs of catwalkSides.slice(0, 2)) {
    const cwShape = new THREE.Shape();
    if (cs === 0 || cs === 1) {
      const zStart = cs === 0 ? table.bounds.minZ - 1.2 : table.bounds.maxZ + 1.2;
      const zEnd = cs === 0 ? -halfD : halfD;
      const xOff = snap((rng() - 0.5) * 4.8);
      const z0 = Math.min(zStart, zEnd);
      const z1 = Math.max(zStart, zEnd);
      cwShape.moveTo(xOff - catwalkW * 0.5, z0);
      cwShape.lineTo(xOff + catwalkW * 0.5, z0);
      cwShape.lineTo(xOff + catwalkW * 0.5, z1);
      cwShape.lineTo(xOff - catwalkW * 0.5, z1);
      catwalkBoxes.push({
        minX: xOff - catwalkW * 0.5 - 1.35,
        maxX: xOff + catwalkW * 0.5 + 1.35,
        minZ: z0 - 1.35,
        maxZ: z1 + 1.35,
      });
    } else {
      const xStart = cs === 2 ? table.bounds.minX - 1.2 : table.bounds.maxX + 1.2;
      const xEnd = cs === 2 ? -halfW : halfW;
      const zOff = snap((rng() - 0.5) * 3.2);
      const x0 = Math.min(xStart, xEnd);
      const x1 = Math.max(xStart, xEnd);
      cwShape.moveTo(x0, zOff - catwalkW * 0.5);
      cwShape.lineTo(x1, zOff - catwalkW * 0.5);
      cwShape.lineTo(x1, zOff + catwalkW * 0.5);
      cwShape.lineTo(x0, zOff + catwalkW * 0.5);
      catwalkBoxes.push({
        minX: x0 - 1.35,
        maxX: x1 + 1.35,
        minZ: zOff - catwalkW * 0.5 - 1.35,
        maxZ: zOff + catwalkW * 0.5 + 1.35,
      });
    }
    cwShape.closePath();
    extrudeDeckShape(cwShape, DECK_Y - 0.003);
  }

  // Serpentine wavy tiled perimeter promenade + submerged underwater wavy shelf along one side (never on a slide wall!)
  const serpSide =
    sidePool[2] === 'slides'
      ? 1
      : sidePool[3] === 'slides'
        ? -1
        : chance(0.5)
          ? -1
          : 1;
  const serpShape = new THREE.Shape();
  const serpBaseX = serpSide * halfW;
  const serpInward = -serpSide;
  serpShape.moveTo(serpBaseX, -halfD);
  const wavePts: THREE.Vector2[] = [];
  const waveSteps = 10;
  const serpCompact = halfW < table.bounds.maxX + 9.4;
  const serpBaseWave = serpCompact ? 1.9 : 3.2;
  const serpAmpWave = serpCompact ? 0.78 : 1.45;
  for (let i = 0; i <= waveSteps; i++) {
    const t = i / waveSteps;
    const z = -halfD + t * (halfD * 2);
    const wave = serpBaseWave + Math.sin(t * Math.PI * 3 + rng() * 1.5) * serpAmpWave;
    wavePts.push(new THREE.Vector2(serpBaseX + serpInward * wave, z));
  }
  serpShape.lineTo(wavePts[0].x, wavePts[0].y);
  serpShape.splineThru(wavePts.slice(1));
  serpShape.lineTo(serpBaseX, halfD);
  serpShape.closePath();
  extrudeDeckShape(serpShape);

  // Submerged underwater curved step shelf extending slightly further into the emerald water (Image 2!)
  const subShelfShape = new THREE.Shape();
  subShelfShape.moveTo(serpBaseX, -halfD * 0.75);
  const subPts = wavePts.slice(1, -1).map(
    (p, idx) =>
      new THREE.Vector2(p.x + serpInward * (1.1 + (idx % 2) * 0.55), p.y)
  );
  subShelfShape.lineTo(subPts[0].x, subPts[0].y);
  subShelfShape.splineThru(subPts.slice(1));
  subShelfShape.lineTo(serpBaseX, halfD * 0.75);
  subShelfShape.closePath();
  extrudeDeckShape(subShelfShape, WATER_Y - 0.28);

  // Curved tubular stainless-steel safety guardrail along part of the deck overlook (Image 6!)
  if (wavePts.length >= 5) {
    const railCurvePts = wavePts
      .slice(2, 6)
      .map((p) => new THREE.Vector3(p.x - serpInward * 0.25, DECK_Y + 0.92, p.y));
    const curve3 = new THREE.CatmullRomCurve3(railCurvePts);
    const topBar = new THREE.Mesh(new THREE.TubeGeometry(curve3, 28, 0.035, 10, false), chromeMat);
    envGroup.add(topBar);

    const midCurve = new THREE.CatmullRomCurve3(
      railCurvePts.map((v) => new THREE.Vector3(v.x, DECK_Y + 0.48, v.z))
    );
    envGroup.add(new THREE.Mesh(new THREE.TubeGeometry(midCurve, 28, 0.024, 8, false), chromeMat));

    const postGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.94, 10);
    for (const rp of railCurvePts) {
      const post = new THREE.Mesh(postGeo, chromeMat);
      post.position.set(rp.x, DECK_Y + 0.47, rp.z);
      envGroup.add(post);
    }
  }

  // 3. Tiled Pool Steps Descending Under the Emerald Water + Twin Curved Pool Entry Handrails (Images 1, 3, 6)
  const buildSubmergedSteps = (x: number, z: number, dirX: number, dirZ: number, width = 3.2) => {
    const steps = 4;
    const stepD = 0.52;
    const totalDrop = DECK_Y - POOL_BOTTOM_Y;
    const stepDrop = totalDrop / steps;
    for (let i = 0; i < steps; i++) {
      const top = DECK_Y - (i + 1) * stepDrop;
      if (top - POOL_BOTTOM_Y <= 0.04) continue;
      const baseBot = POOL_BOTTOM_Y - 0.25;
      const h = top - baseBot;
      const sx = Math.abs(dirX) > 0.5 ? stepD : width;
      const sz = Math.abs(dirZ) > 0.5 ? stepD : width;
      const cx = x + dirX * (i + 0.5) * stepD;
      const cz = z + dirZ * (i + 0.5) * stepD;
      const g = new THREE.BoxGeometry(sx, h, sz);
      g.translate(cx, baseBot + h * 0.5, cz);
      const stepMesh = new THREE.Mesh(applyWorldBoxUVs(g), sharedDeckMat);
      stepMesh.receiveShadow = true;
      envGroup.add(stepMesh);
    }

    // Twin U-bent chrome pool entry handrails arching into the water (Image 3!)
    for (const sideOff of [-0.42, 0.42]) {
      const px = x + (Math.abs(dirZ) > 0.5 ? sideOff : 0);
      const pz = z + (Math.abs(dirX) > 0.5 ? sideOff : 0);
      const pts = [
        new THREE.Vector3(px - dirX * 0.45, DECK_Y, pz - dirZ * 0.45),
        new THREE.Vector3(px - dirX * 0.42, DECK_Y + 0.78, pz - dirZ * 0.42),
        new THREE.Vector3(px + dirX * 0.25, DECK_Y + 0.72, pz + dirZ * 0.25),
        new THREE.Vector3(px + dirX * 0.78, WATER_Y + 0.12, pz + dirZ * 0.78),
        new THREE.Vector3(px + dirX * 0.82, WATER_Y - 0.55, pz + dirZ * 0.82),
      ];
      const railTube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.032, 10, false),
        chromeMat
      );
      envGroup.add(railTube);
    }
  };

  // Place submerged tiled steps & handrails off one edge of the central island
  const subStepZ = table.bounds.maxZ + islandMargin + 0.75;
  buildSubmergedSteps(0, subStepZ, 0, 1, 3.2);
  closeups.push({
    kind: 'stairs',
    camPos: [2.45, DECK_Y + 1.25, subStepZ - 1.35],
    lookAt: [-0.45, WATER_Y + 0.18, subStepZ + 0.55],
    fov: 35,
    drift: [-0.04, 0.01, 0.03],
  });

  // Track ceiling circular cutouts (`spiral stair oculus` & `hanging ladder manhole`)
  const ceilingHoles: { x: number; z: number; r: number }[] = [];
  const columnObstacles: { x: number; z: number; r: number }[] = [];

  // 5. Helical Tiled Spiral Staircase Wrapped Around Thick Round Column + Ceiling Oculus (Image 1!)
  if (halfW >= table.bounds.maxX + 9.8 && halfD >= 10.8) {
    const colQuadrantX = -serpSide;
    const colX = snap(colQuadrantX * randRange(table.bounds.maxX + 4.6, halfW - 4.8));
    const colZ = snap((chance(0.5) ? -1 : 1) * randRange(4.8, halfD - 5.2));
    const colR = 1.28; // Circumference ~8.04m = 10 exact 0.80m tiles!
    const oculusR = 3.55;
    ceilingHoles.push({ x: colX, z: colZ, r: oculusR });
    columnObstacles.push({ x: colX, z: colZ, r: oculusR + 0.35 });

    const colMat = makeSubmergedCapableTileMat();
    const colBot = POOL_BOTTOM_Y - 0.3;
    const colH = ceilY - colBot;
    const colCenterY = colBot + colH * 0.5;
    const colGeo = applyCylinderTileUVs(
      new THREE.CylinderGeometry(colR, colR, colH, 32),
      colR,
      colH,
      colCenterY
    );
    const colMesh = new THREE.Mesh(colGeo, colMat);
    colMesh.position.set(colX, colCenterY, colZ);
    colMesh.castShadow = true;
    colMesh.receiveShadow = true;
    envGroup.add(colMesh);

    const occMats: PoolroomsOccludableEntry[] = [{ mat: colMat, baseOpacity: 1.0 }];

    // Cantilevered tiled spiral treads matching room lighting, shadows, underwater optics & night bounce!
    const stepMat = makeSubmergedCapableTileMat();
    occMats.push({ mat: stepMat, baseOpacity: 1.0 });

    const totalSteps = 21;
    const startY = WATER_Y - 0.52; // Bottom 3 steps visibly submerged underwater!
    const endY = ceilY - 0.12;
    const startAngle = rng() * Math.PI * 2;
    const spinDir = chance(0.5) ? 1 : -1;

    // Reusable wedge tread geometry with 0.80m world-scale porcelain tile UVs
    const treadShape = new THREE.Shape();
    const innerR = colR - 0.08;
    const outerR = oculusR - 0.22;
    const halfAng = 0.145;
    treadShape.moveTo(Math.cos(-halfAng) * innerR, Math.sin(-halfAng) * innerR);
    treadShape.lineTo(Math.cos(-halfAng) * outerR, Math.sin(-halfAng) * outerR);
    treadShape.absarc(0, 0, outerR, -halfAng, halfAng, false);
    treadShape.lineTo(Math.cos(halfAng) * innerR, Math.sin(halfAng) * innerR);
    treadShape.closePath();

    const rawTreadGeo = new THREE.ExtrudeGeometry(treadShape, {
      depth: 0.22,
      bevelEnabled: false,
      curveSegments: 8,
    });
    rawTreadGeo.rotateX(Math.PI / 2);
    const treadGeo = applyWorldBoxUVs(rawTreadGeo);

    for (let s = 0; s < totalSteps; s++) {
      const frac = s / (totalSteps - 1);
      const sy = startY + frac * (endY - startY);
      const ang = startAngle + spinDir * s * 0.23;
      const stepMesh = new THREE.Mesh(treadGeo, stepMat);
      stepMesh.position.set(colX, sy, colZ);
      stepMesh.rotation.y = ang;
      stepMesh.castShadow = true;
      stepMesh.receiveShadow = true;
      envGroup.add(stepMesh);
    }

    // Close-up #1: Spiral staircase column & 8+ cantilevered steps rising out of the turquoise water
    {
      const angTarget = startAngle + spinDir * 4 * 0.23;
      const angCam = angTarget - spinDir * 0.95;
      const tx = colX + Math.cos(angTarget) * 1.15;
      const tz = colZ - Math.sin(angTarget) * 1.15;
      const cx = colX + Math.cos(angCam) * 4.85;
      const cz = colZ - Math.sin(angCam) * 4.85;
      closeups.push({
        kind: 'stairs',
        camPos: [cx, WATER_Y + 1.65, cz],
        lookAt: [tx, WATER_Y + 0.75, tz],
        fov: 36,
        drift: [(tx - cx) * 0.016, 0.02, (tz - cz) * 0.016],
      });
    }

    // Close-up #2: Upper spiral staircase wrapping into the tiled ceiling oculus
    {
      const sIdx = 12;
      const sy12 = startY + (sIdx / (totalSteps - 1)) * (endY - startY);
      const angTarget = startAngle + spinDir * sIdx * 0.23;
      const angCam = angTarget - spinDir * 0.92;
      const tx = colX + Math.cos(angTarget) * 1.1;
      const tz = colZ - Math.sin(angTarget) * 1.1;
      const cx = colX + Math.cos(angCam) * 4.75;
      const cz = colZ - Math.sin(angCam) * 4.75;
      closeups.push({
        kind: 'stairs',
        camPos: [cx, sy12 - 1.1, cz],
        lookAt: [tx, sy12 + 0.35, tz],
        fov: 36,
        drift: [0, 0.035, 0],
      });
    }

    // Cylindrical tiled light-well shaft rising above the ceiling oculus (Image 1!)
    const drumH = 4.4;
    const drumCenterY = ceilY + drumH * 0.5;
    const drumMat = makeTileMat();
    drumMat.side = THREE.BackSide;
    const drumGeo = applyCylinderTileUVs(
      new THREE.CylinderGeometry(oculusR, oculusR, drumH, 36, 1, true),
      oculusR,
      drumH,
      drumCenterY
    );
    const drum = new THREE.Mesh(drumGeo, drumMat);
    drum.position.set(colX, drumCenterY, colZ);
    ceilingGroup.add(drum);

    const oculusCap = new THREE.Mesh(
      new THREE.CircleGeometry(oculusR + 0.1, 36).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color:
          timeOfDay === 'sunset'
            ? '#ffb87a'
            : timeOfDay === 'night'
              ? '#061218'
              : mood === 'crypt'
                ? '#102426'
                : '#fff9e8',
      })
    );
    oculusCap.position.set(colX, ceilY + drumH - 0.1, colZ);
    ceilingGroup.add(oculusCap);

    registerOccludable(
      colX - oculusR,
      colX + oculusR,
      colZ - oculusR,
      colZ + oculusR,
      occMats
    );
  }

  // 6. Round Tiled Natatorium Columns (Images 2 & 7)
  const colMinX = table.bounds.maxX + 4.8;
  const colMaxX = halfW - 3.6;
  const roundColCount =
    colMaxX > colMinX + 0.4
      ? (roomProfile === 'long_hall' || roomProfile === 'grand_cathedral' ? 3 : 2) +
        Math.floor(rng() * 2)
      : 0;
  for (let i = 0; i < roundColCount; i++) {
    const cx = snap((i % 2 === 0 ? 1 : -1) * randRange(colMinX, colMaxX));
    const cz = snap(randRange(-halfD + 4.0, halfD - 4.0));
    const r = 0.9; // ~7 tiles around
    const colBot = POOL_BOTTOM_Y - 0.3;
    const h = ceilY - colBot;
    const cy = colBot + h * 0.5;
    const cMat = makeSubmergedCapableTileMat();
    const cGeo = applyCylinderTileUVs(new THREE.CylinderGeometry(r, r, h, 28), r, h, cy);
    const col = new THREE.Mesh(cGeo, cMat);
    col.position.set(cx, cy, cz);
    col.castShadow = true;
    col.receiveShadow = true;
    envGroup.add(col);
    columnObstacles.push({ x: cx, z: cz, r: r + 0.45 });
    registerOccludable(cx - r, cx + r, cz - r, cz + r, [{ mat: cMat, baseOpacity: 1.0 }]);
  }

  // 6b. Full-Scale Municipal Pool Diving Springboard (`трамплін`) along the FAR Room Perimeter (never near the table!)
  if (chance(0.82)) {
    const islandReachSide = (s: number): number =>
      (s === 0
        ? Math.abs(table.bounds.minZ)
        : s === 1
          ? table.bounds.maxZ
          : s === 2
            ? Math.abs(table.bounds.minX)
            : table.bounds.maxX) +
      0.8 +
      islandMargin;

    // Only consider far perimeter walls with >= 12.2 units of open water from the central table island
    // and without slides, vaulted arcades, or adjacent-room portals
    const perimSides = [0, 1, 2, 3]
      .filter((s) => {
        const feat = sidePool[s];
        if (feat === 'slides' || feat === 'vault_arcade' || feat === 'adjacent_room') return false;
        const wallDist = s === 0 || s === 1 ? halfD : halfW;
        return wallDist - islandReachSide(s) >= 12.2;
      })
      .sort((a, b) => {
        const da = (a === 0 || a === 1 ? halfD : halfW) - islandReachSide(a);
        const db = (b === 0 || b === 1 ? halfD : halfW) - islandReachSide(b);
        return db - da;
      });

    for (const pSide of perimSides) {
      const isNS = pSide === 0 || pSide === 1;
      const spanLen = isNS ? halfW * 2 : halfD * 2;
      const wallPos = pSide === 2 ? -halfW : pSide === 3 ? halfW : pSide === 0 ? -halfD : halfD;
      // Inward direction from perimeter wall toward deep pool water
      const dirX = pSide === 2 ? 1 : pSide === 3 ? -1 : 0;
      const dirZ = pSide === 0 ? 1 : pSide === 1 ? -1 : 0;
      const feat = sidePool[pSide];

      // Candidate lateral offsets along the far wall (preferring off-center pool wings away from wall tunnels/windows)
      const maxLat = Math.max(0, spanLen * 0.5 - 5.6);
      const uCandidates = [
        snap(maxLat * 0.72),
        snap(-maxLat * 0.72),
        0,
        snap(maxLat * 0.4),
        snap(-maxLat * 0.4),
      ];

      let placed = false;
      for (const latU of uCandidates) {
        if (Math.abs(latU) > maxLat + 0.1) continue;
        // Avoid low water tunnel (-0.22 * spanLen) and circular portal (+0.20 * spanLen) on water_tunnels walls
        if (feat === 'water_tunnels') {
          if (Math.abs(latU - -spanLen * 0.22) < 5.6) continue;
          if (Math.abs(latU - spanLen * 0.2) < 5.6) continue;
        }
        // Avoid arched sun windows (at ±4.2) so the diving stand sits beside the windows, not blocking them
        if (feat === 'sun_windows') {
          if (Math.abs(latU - -4.2) < 3.6 || Math.abs(latU - 4.2) < 3.6) continue;
        }

        // Anchor the tower base on a perimeter tiled pier 3.1 units inward from the far room wall
        const anchorX = isNS ? latU : wallPos + dirX * 3.1;
        const anchorZ = isNS ? wallPos + dirZ * 3.1 : latU;

        const S = 2.38; // Proportional architectural scale matching the 5.4-unit cue stick & 3.2-unit table!
        const boardLen = 3.65 * S; // ~8.69 units cantilevered springboard
        const boardZ = 1.18 * S;
        const tipReach = boardZ + boardLen * 0.5; // ~7.15 units forward from anchor
        const tipX = anchorX + dirX * tipReach;
        const tipZ = anchorZ + dirZ * tipReach;
        const rearX = anchorX - dirX * 3.1;
        const rearZ = anchorZ - dirZ * 3.1;

        const boxMinX = Math.min(rearX, tipX) - 3.1;
        const boxMaxX = Math.max(rearX, tipX) + 3.1;
        const boxMinZ = Math.min(rearZ, tipZ) - 3.1;
        const boxMaxZ = Math.max(rearZ, tipZ) + 3.1;

        // Guarantee at least 3.5 units of open water between diving board tip and central table island / steps
        if (
          Math.abs(tipX) < table.bounds.maxX + 0.8 + islandMargin + 3.2 &&
          Math.abs(tipZ) < table.bounds.maxZ + 0.8 + islandMargin + 3.2
        ) {
          continue;
        }
        if (Math.abs(tipX) < 4.5 && tipZ > subStepZ - 2.0 && tipZ < subStepZ + 4.5) continue;

        let hitsObstacle = false;
        for (const cb of catwalkBoxes) {
          if (boxMaxX >= cb.minX && boxMinX <= cb.maxX && boxMaxZ >= cb.minZ && boxMinZ <= cb.maxZ) {
            hitsObstacle = true;
            break;
          }
        }
        if (hitsObstacle) continue;

        for (const col of columnObstacles) {
          if (
            col.x + col.r >= boxMinX &&
            col.x - col.r <= boxMaxX &&
            col.z + col.r >= boxMinZ &&
            col.z - col.r <= boxMaxZ
          ) {
            hitsObstacle = true;
            break;
          }
        }
        if (hitsObstacle) continue;

        // Extrude a dedicated tiled perimeter diving platform flush with the far room wall at DECK_Y
        const pierW = 5.6;
        const pierD = 5.4;
        const pierCx = isNS ? latU : wallPos + dirX * (pierD * 0.5);
        const pierCz = isNS ? wallPos + dirZ * (pierD * 0.5) : latU;
        const pierH = DECK_Y - (POOL_BOTTOM_Y - 0.3);
        const pierGeo = new THREE.BoxGeometry(isNS ? pierW : pierD, pierH, isNS ? pierD : pierW);
        pierGeo.translate(pierCx, POOL_BOTTOM_Y - 0.3 + pierH * 0.5, pierCz);
        const pierMesh = new THREE.Mesh(applyWorldBoxUVs(pierGeo), sharedDeckMat);
        pierMesh.castShadow = true;
        pierMesh.receiveShadow = true;
        envGroup.add(pierMesh);

        const divGroup = new THREE.Group();
        divGroup.position.set(anchorX, DECK_Y, anchorZ);
        divGroup.rotation.y = Math.atan2(dirX, dirZ);

        const standH = (chance(0.68) ? 1.62 : 1.08) * S; // ~3.86 or ~2.57 units above DECK_Y
        const frameMat = new THREE.MeshStandardMaterial({
          color: tintPropColor('#293c3e'),
          roughness: 0.44,
          metalness: 0.62,
          envMapIntensity: propEnvIntensity,
        });
        const plinthMat = new THREE.MeshStandardMaterial({
          color: tileBaseTint,
          map: wallTexture,
          roughness: 0.35,
          metalness: 0.05,
          envMapIntensity: propEnvIntensity,
        });
        const boardMat = new THREE.MeshStandardMaterial({
          color: tintPropColor('#e6eae4'),
          roughness: 0.38,
          metalness: 0.06,
          envMapIntensity: propEnvIntensity,
        });
        const gripMat = new THREE.MeshStandardMaterial({
          color: tintPropColor('#344749'),
          roughness: 0.78,
          metalness: 0.08,
          envMapIntensity: propEnvIntensity,
        });
        const divChromeMat = chromeMat.clone();

        // Heavy concrete/tiled mounting plinth
        const plinthGeo = applyWorldBoxUVs(new THREE.BoxGeometry(1.42 * S, 0.38 * S, 1.92 * S));
        const plinth = new THREE.Mesh(plinthGeo, plinthMat);
        plinth.position.set(0, 0.19 * S, -0.15 * S);
        plinth.castShadow = true;
        plinth.receiveShadow = true;
        divGroup.add(plinth);

        // 4 raked A-frame tubular steel legs
        const legR = 0.062 * S;
        const legOffsets: [number, number, number, number][] = [
          [-0.52 * S, -0.78 * S, -0.48 * S, -0.62 * S],
          [0.52 * S, -0.78 * S, 0.48 * S, -0.62 * S],
          [-0.52 * S, 0.52 * S, -0.48 * S, 0.76 * S],
          [0.52 * S, 0.52 * S, 0.48 * S, 0.76 * S],
        ];
        for (const [bx, bz, tx, tz] of legOffsets) {
          const p0 = new THREE.Vector3(bx, 0.36 * S, bz);
          const p1 = new THREE.Vector3(tx, standH - 0.06 * S, tz);
          const leg = new THREE.Mesh(
            new THREE.TubeGeometry(new THREE.LineCurve3(p0, p1), 4, legR, 10, false),
            frameMat
          );
          leg.castShadow = true;
          divGroup.add(leg);
        }

        // Upper steel carriage frame, cross-brace & adjustable chrome fulcrum roller
        const carriage = new THREE.Mesh(new THREE.BoxGeometry(1.16 * S, 0.1 * S, 1.72 * S), frameMat);
        carriage.position.set(0, standH - 0.05 * S, 0.1 * S);
        carriage.castShadow = true;
        divGroup.add(carriage);

        const midBrace = new THREE.Mesh(new THREE.BoxGeometry(1.06 * S, 0.07 * S, 0.08 * S), frameMat);
        midBrace.position.set(0, standH * 0.56, 0.66 * S);
        divGroup.add(midBrace);

        const fulcrum = new THREE.Mesh(
          new THREE.CylinderGeometry(0.078 * S, 0.078 * S, 0.86 * S, 16).rotateZ(Math.PI / 2),
          divChromeMat
        );
        fulcrum.position.set(0, standH + 0.035 * S, 0.82 * S);
        divGroup.add(fulcrum);

        // Rear inclined access ladder climbing up to the platform
        const ladBotZ = -1.22 * S;
        const ladTopZ = -0.72 * S;
        for (const lx of [-0.3 * S, 0.3 * S]) {
          const railCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(lx, 0.02 * S, ladBotZ),
            new THREE.Vector3(lx, standH * 0.6, (ladBotZ + ladTopZ) * 0.5),
            new THREE.Vector3(lx, standH, ladTopZ),
            new THREE.Vector3(lx, standH + 0.42 * S, ladTopZ + 0.08 * S),
          ]);
          const lRail = new THREE.Mesh(
            new THREE.TubeGeometry(railCurve, 14, 0.026 * S, 8, false),
            divChromeMat
          );
          divGroup.add(lRail);
        }
        const stepRungs = standH > 3.0 ? 6 : 4;
        for (let r = 0; r < stepRungs; r++) {
          const f = (r + 0.7) / (stepRungs + 0.4);
          const tread = new THREE.Mesh(new THREE.BoxGeometry(0.58 * S, 0.032 * S, 0.13 * S), frameMat);
          tread.position.set(0, f * standH, ladBotZ + f * (ladTopZ - ladBotZ));
          divGroup.add(tread);
        }

        // Twin tubular chrome side safety guardrails (Reference Image 3 silhouette!)
        const railH = 0.86 * S;
        for (const sx of [-0.54 * S, 0.54 * S]) {
          const hoopPts = [
            new THREE.Vector3(sx, standH, -0.7 * S),
            new THREE.Vector3(sx, standH + railH, -0.68 * S),
            new THREE.Vector3(sx, standH + railH, 0.92 * S),
            new THREE.Vector3(sx, standH, 0.96 * S),
          ];
          const hoop = new THREE.Mesh(
            new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoopPts), 20, 0.028 * S, 10, false),
            divChromeMat
          );
          hoop.castShadow = true;
          divGroup.add(hoop);

          const midRail = new THREE.Mesh(
            new THREE.CylinderGeometry(0.02 * S, 0.02 * S, 1.62 * S, 8).rotateX(Math.PI / 2),
            divChromeMat
          );
          midRail.position.set(sx, standH + railH * 0.52, 0.12 * S);
          divGroup.add(midRail);
        }

        // Full-scale cantilevered flexible fiberglass diving plank overhanging the deep pool water
        const plank = new THREE.Mesh(new THREE.BoxGeometry(0.54 * S, 0.062 * S, boardLen), boardMat);
        plank.position.set(0, standH + 0.095 * S, boardZ);
        plank.castShadow = true;
        plank.receiveShadow = true;
        divGroup.add(plank);

        const tipPad = new THREE.Mesh(new THREE.BoxGeometry(0.56 * S, 0.07 * S, 0.24 * S), gripMat);
        tipPad.position.set(0, standH + 0.096 * S, boardZ + boardLen * 0.5 - 0.12 * S);
        divGroup.add(tipPad);

        envGroup.add(divGroup);

        catwalkBoxes.push({
          minX: boxMinX,
          maxX: boxMaxX,
          minZ: boxMinZ,
          maxZ: boxMaxZ,
        });

        registerOccludable(boxMinX, boxMaxX, boxMinZ, boxMaxZ, [
          { mat: frameMat, baseOpacity: 1.0 },
          { mat: plinthMat, baseOpacity: 1.0 },
          { mat: boardMat, baseOpacity: 1.0 },
          { mat: gripMat, baseOpacity: 1.0 },
          { mat: divChromeMat, baseOpacity: 1.0 },
        ]);

        // Main Menu B-roll close-up of the full-scale perimeter diving springboard over the water
        const sideX = -dirZ;
        const sideZ = dirX;
        const sideSign = latU > 0 ? -1 : 1;
        closeups.push({
          kind: 'stairs',
          camPos: [
            anchorX + dirX * 3.4 + sideX * sideSign * 7.6,
            DECK_Y + standH * 0.78 + 0.65,
            anchorZ + dirZ * 3.4 + sideZ * sideSign * 7.6,
          ],
          lookAt: [
            anchorX + dirX * 3.8 - sideX * sideSign * 0.75,
            DECK_Y + standH + 0.25,
            anchorZ + dirZ * 3.8 - sideZ * sideSign * 0.75,
          ],
          fov: 37,
          drift: [dirX * 0.035, 0.016, dirZ * 0.035],
        });

        placed = true;
        break;
      }
      if (placed) break;
    }
  }

  const floatingBalls: FloatingPoolProp[] = [];

  const beachBallMat = new THREE.MeshPhysicalMaterial({
    map: beachBallTex,
    color: propMoodTint,
    emissive: isNight ? '#0a2d36' : '#000000',
    emissiveIntensity: isNight ? 0.24 : 0.0,
    roughness: 0.22,
    clearcoat: isNight ? 0.35 : 0.65,
    clearcoatRoughness: 0.18,
    envMapIntensity: propEnvIntensity,
  });
  // Scaled proportionally to the 5.4-unit cue stick & 3.2-unit table monolith (~2.44 units diameter)
  const beachBallGeo = new THREE.SphereGeometry(1.22, 26, 20);

  const pinkRingMat = new THREE.MeshPhysicalMaterial({
    map: swimRingTex,
    color: propMoodTint,
    emissive: isNight ? '#122c34' : '#000000',
    emissiveIntensity: isNight ? 0.22 : 0.0,
    roughness: 0.2,
    metalness: 0.02,
    clearcoat: isNight ? 0.35 : 0.68,
    clearcoatRoughness: 0.18,
    envMapIntensity: propEnvIntensity,
  });
  // Adult pool inner-tube scale (~4.08 units outer diameter, ~2.00 units inner opening)
  const pinkRingGeo = new THREE.TorusGeometry(1.52, 0.52, 24, 48);
  pinkRingGeo.rotateX(Math.PI / 2);

  const distToPolyEdges = (
    px: number,
    pz: number,
    poly: { x: number; z: number }[]
  ): number => {
    let minD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz;
      const t =
        lenSq > 1e-6
          ? Math.max(0, Math.min(1, ((px - a.x) * abx + (pz - a.z) * abz) / lenSq))
          : 0;
      const d = Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t));
      if (d < minD) minD = d;
    }
    return minD;
  };

  const isOpenWaterForFloatie = (wx: number, wz: number, propRadius: number): boolean => {
    const wallMargin = 1.9 + propRadius;
    if (Math.abs(wx) > halfW - wallMargin || Math.abs(wz) > halfD - wallMargin) return false;
    // Stay clear of serpentine promenade + submerged underwater curved step shelf
    const serpClearance = serpBaseWave + serpAmpWave + 1.95 + propRadius;
    if (serpSide > 0 && wx > halfW - serpClearance) return false;
    if (serpSide < 0 && wx < -halfW + serpClearance) return false;
    // Stay clear of central island deck (including concave notches & chamfered corners) and submerged entry steps
    const minTableOuterClearance = (0.8 + islandMargin) * 1.34 + propRadius + 0.45;
    if (pointInPolygon(wx, wz, table.outer)) return false;
    if (distToPolyEdges(wx, wz, table.outer) < minTableOuterClearance) return false;
    if (pointInPolygon(wx, wz, centralDeckPoly)) return false;
    if (distToPolyEdges(wx, wz, centralDeckPoly) < propRadius + 0.5) return false;
    if (
      Math.abs(wx) < 2.2 + propRadius &&
      wz > subStepZ - 1.1 - propRadius &&
      wz < subStepZ + 2.9 + propRadius
    ) {
      return false;
    }
    for (const cb of catwalkBoxes) {
      if (
        wx >= cb.minX - propRadius &&
        wx <= cb.maxX + propRadius &&
        wz >= cb.minZ - propRadius &&
        wz <= cb.maxZ + propRadius
      ) {
        return false;
      }
    }
    for (const col of columnObstacles) {
      if (Math.hypot(wx - col.x, wz - col.z) < col.r + propRadius + 0.35) return false;
    }
    for (const fb of floatingBalls) {
      const otherR = fb.isRing ? 2.2 : 1.38;
      if (Math.hypot(wx - fb.baseX, wz - fb.baseZ) < propRadius + otherR + 0.75) return false;
    }
    return true;
  };

  const spawnFloatingPoolProp = (
    wx: number,
    wz: number,
    kind: 'ball' | 'ring',
    addCloseup = true
  ): boolean => {
    const isRing = kind === 'ring';
    const propRadius = isRing ? 2.2 : 1.38;
    if (!isOpenWaterForFloatie(wx, wz, propRadius)) return false;
    const baseY = isRing ? WATER_Y + 0.19 : WATER_Y + 0.8;
    const mesh = new THREE.Mesh(
      isRing ? pinkRingGeo : beachBallGeo,
      isRing ? pinkRingMat : beachBallMat
    );
    mesh.position.set(wx, baseY, wz);
    if (isRing) {
      mesh.rotation.set(0, rng() * Math.PI * 2, 0);
    } else {
      mesh.rotation.set(rng() * 0.5, rng() * Math.PI, rng() * 0.4);
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    envGroup.add(mesh);

    const phase = rng() * Math.PI * 2;
    floatingBalls.push({ mesh, baseX: wx, baseY, baseZ: wz, phase, isRing });

    if (addCloseup) {
      const fbIdx = floatingBalls.length - 1;
      const toCenterLen = Math.hypot(wx, wz) || 1;
      const dirX = -wx / toCenterLen;
      const dirZ = -wz / toCenterLen;
      const sideSign = fbIdx % 2 === 0 ? 1 : -1;
      const rotAng = sideSign * 0.55;
      const rx = dirX * Math.cos(rotAng) - dirZ * Math.sin(rotAng);
      const rz = dirX * Math.sin(rotAng) + dirZ * Math.cos(rotAng);
      const dist = isRing ? 6.6 : 5.3;
      const rightX = -rz;
      const rightZ = rx;
      closeups.push({
        kind: isRing ? 'swim_ring' : 'beach_ball',
        camPos: [wx + rx * dist, WATER_Y + (isRing ? 2.75 : 2.35), wz + rz * dist],
        lookAt: [
          wx + rightX * sideSign * (isRing ? 1.25 : 0.95),
          WATER_Y + (isRing ? 0.24 : 0.62),
          wz + rightZ * sideSign * (isRing ? 1.25 : 0.95),
        ],
        fov: 35,
        drift: [-rx * 0.045, 0.008, -rz * 0.045],
        floatingBallIdx: fbIdx,
      });
    }
    return true;
  };

  // 7. Build the 4 Perimeter Architectural Walls Using the 7 Reference Set-Pieces!
  const buildPerimeterSide = (sideIdx: number, feature: SideFeature) => {
    const isNS = sideIdx === 0 || sideIdx === 1;
    const spanLen = isNS ? halfW * 2 : halfD * 2;
    const wallX = sideIdx === 2 ? -halfW : sideIdx === 3 ? halfW : 0;
    const wallZ = sideIdx === 0 ? -halfD : sideIdx === 1 ? halfD : 0;
    // Inward normal pointing toward (0, 0)
    const inX = sideIdx === 2 ? 1 : sideIdx === 3 ? -1 : 0;
    const inZ = sideIdx === 0 ? 1 : sideIdx === 1 ? -1 : 0;
    const wallRotY = sideIdx === 0 ? 0 : sideIdx === 1 ? Math.PI : sideIdx === 2 ? Math.PI / 2 : -Math.PI / 2;
    const cosR = Math.cos(wallRotY);
    const sinR = Math.sin(wallRotY);
    const wallToWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
      wallX + lx * cosR + lz * sinR,
      ly,
      wallZ - lx * sinR + lz * cosR,
    ];

    const sideFadeDist = fadeDistForFeature(feature);
    const wallOrigin = new THREE.Vector3(wallX, 0, wallZ);
    const wallOutDir = new THREE.Vector3(-inX, 0, -inZ);

    const wallMat = makeSubmergedCapableTileMat();
    const fadeWallMat = makeSubmergedCapableTileMat({
      roughness: 0.22,
      passageFade: {
        origin: wallOrigin,
        dir: wallOutDir,
        fadeDist: sideFadeDist,
      },
    });
    const fadeWallBackMat = makeSubmergedCapableTileMat({
      side: THREE.BackSide,
      roughness: 0.24,
      passageFade: {
        origin: wallOrigin,
        dir: wallOutDir,
        fadeDist: sideFadeDist,
      },
    });
    const occMats: PoolroomsOccludableEntry[] = [
      { mat: wallMat, baseOpacity: 1.0 },
      { mat: fadeWallMat, baseOpacity: 1.0 },
      { mat: fadeWallBackMat, baseOpacity: 1.0 },
    ];
    const registerMat = <
      T extends THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean },
    >(
      m: T,
      baseOpacity = 1.0
    ): T => {
      occMats.push({ mat: m, baseOpacity });
      return m;
    };
    const wallVoidMat = registerMat(darkVoidMat.clone());

    /** Transforms a local wall-space geometry into world space, applies 0.80m tile UVs, and fades full radiance into darkness. */
    const addFadedTiledWorldMesh = (
      localGeo: THREE.BufferGeometry,
      useBackSide = false
    ) => {
      localGeo.rotateY(wallRotY);
      localGeo.translate(wallX, 0, wallZ);
      const tiled = applyWorldBoxUVs(localGeo);
      const m = new THREE.Mesh(tiled, useBackSide ? fadeWallBackMat : fadeWallMat);
      m.receiveShadow = true;
      envGroup.add(m);
    };

    // Sink wall foundation 0.55m below poolFloor so bottom wall & arch-hole sills never Z-fight with poolFloor
    const wallBottom = POOL_BOTTOM_Y - 0.55;
    const totalWallH = ceilY - wallBottom;
    const wallThick = 0.64;

    // Helper transforming local wall-plane ExtrudeGeometry into world space.
    // On passage walls, uses `fadeWallMat` so carved hole reveals begin smooth darkness attenuation right at depth = 0!
    const placeWallShape = (
      shape: THREE.Shape,
      depth = wallThick,
      zLocalShift = -depth,
      usePassageFade = feature !== 'sun_windows'
    ) => {
      const raw = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: false,
        curveSegments: 32,
      });
      raw.translate(0, wallBottom, zLocalShift);
      raw.rotateY(wallRotY);
      raw.translate(wallX, 0, wallZ);
      const mesh = new THREE.Mesh(
        applyWorldBoxUVs(raw),
        usePassageFade ? fadeWallMat : wallMat
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      envGroup.add(mesh);
    };

    const baseRectShape = () => {
      const s = new THREE.Shape();
      s.moveTo(-spanLen * 0.5, 0);
      s.lineTo(spanLen * 0.5, 0);
      s.lineTo(spanLen * 0.5, totalWallH);
      s.lineTo(-spanLen * 0.5, totalWallH);
      s.closePath();
      return s;
    };

    if (feature === 'slides') {
      // Waterpark Fiberglass Slides (3 styles: Helical Coiled Tube, 5 Angular-Elbow Pipes, or 3 Low Tunnel Mouths) + Recessed Stairwell!
      const slideStyle: 'helical' | 'rainbow_pipes' | 'low_tunnels' =
        spanLen >= 20.5 ? preselectedSlideStyle : 'low_tunnels';

      const slideCount =
        slideStyle === 'helical'
          ? 1
          : slideStyle === 'rainbow_pipes'
            ? spanLen < 25 ? 4 : 5
            : 3;
      const slideSpacing = slideStyle === 'rainbow_pipes' ? 1.85 : 2.15;
      const slideGroupOffset = -spanLen * 0.16;
      const tubeR =
        slideStyle === 'helical' ? 0.84 : slideStyle === 'rainbow_pipes' ? 0.74 : 0.92;

      const s = baseRectShape();
      const holeY =
        slideStyle === 'helical'
          ? Math.min(totalWallH - 2.1, WATER_Y - wallBottom + 5.9)
          : slideStyle === 'rainbow_pipes'
            ? Math.min(totalWallH - 2.1, WATER_Y - wallBottom + 5.1)
            : WATER_Y - wallBottom + 1.45;

      // Carve wall exit sockets for the slide tubes + rectangular stairwell opening on the right!
      if (slideStyle === 'helical') {
        // Dark square recessed exit bay in the upper wall (matching Reference Image 2!)
        const boxHalf = tubeR * 1.16;
        const h = new THREE.Path();
        h.moveTo(slideGroupOffset - boxHalf, holeY - boxHalf);
        h.lineTo(slideGroupOffset - boxHalf, holeY + boxHalf);
        h.lineTo(slideGroupOffset + boxHalf, holeY + boxHalf);
        h.lineTo(slideGroupOffset + boxHalf, holeY - boxHalf);
        h.closePath();
        s.holes.push(h);
      } else {
        for (let i = 0; i < slideCount; i++) {
          const u = slideGroupOffset + (i - (slideCount - 1) / 2) * slideSpacing;
          const h = new THREE.Path();
          h.absarc(u, holeY, tubeR * 0.98, 0, Math.PI * 2, true);
          s.holes.push(h);
        }
      }

      const stairU = spanLen * 0.27;
      const stairW = 4.4;
      const stairOpenH = Math.min(5.4, totalWallH - (DECK_Y - wallBottom) - 1.2);
      const stairFloorLocal = DECK_Y - wallBottom;
      if (stairU + stairW * 0.5 < spanLen * 0.46 && stairOpenH >= 3.6) {
        const sh = new THREE.Path();
        sh.moveTo(stairU - stairW * 0.5, stairFloorLocal);
        sh.lineTo(stairU - stairW * 0.5, stairFloorLocal + stairOpenH);
        sh.lineTo(stairU + stairW * 0.5, stairFloorLocal + stairOpenH);
        sh.lineTo(stairU + stairW * 0.5, stairFloorLocal);
        sh.closePath();
        s.holes.push(sh);

        // Build enclosed tiled stairwell shaft + upper hallway fading smoothly into darkness
        const shaftDepth = 13.6;
        const stepCount = 13;
        const stepRise = 0.3;
        const stepRun = 0.48;
        const topLandingY = DECK_Y + stepCount * stepRise;
        const shaftCeilY = Math.max(DECK_Y + stairOpenH + 0.2, topLandingY + 2.4);
        const shaftH = shaftCeilY - (DECK_Y - 0.2);

        const shaftBox = new THREE.BoxGeometry(
          stairW + 0.04,
          shaftH,
          shaftDepth,
          2,
          4,
          12
        );
        shaftBox.translate(stairU, DECK_Y - 0.2 + shaftH * 0.5, -wallThick + 0.03 - shaftDepth * 0.5);
        addFadedTiledWorldMesh(shaftBox, true);

        for (let st = 0; st < stepCount; st++) {
          const topY = DECK_Y + (st + 1) * stepRise;
          const stepH = topY - (DECK_Y - 0.12);
          const stepGeo = new THREE.BoxGeometry(stairW + 0.06, stepH, stepRun + 0.06);
          stepGeo.translate(
            stairU,
            DECK_Y - 0.12 + stepH * 0.5,
            -wallThick + 0.1 - st * stepRun
          );
          addFadedTiledWorldMesh(stepGeo, false);
        }

        const landStart = -wallThick + 0.1 - (stepCount - 0.5) * stepRun;
        const landLen = Math.max(4.0, shaftDepth + wallThick + landStart);
        const landGeo = new THREE.BoxGeometry(stairW + 0.06, 0.4, landLen, 2, 1, 6);
        landGeo.translate(stairU, topLandingY - 0.204, landStart - landLen * 0.5);
        addFadedTiledWorldMesh(landGeo, false);

        const stairGroup = new THREE.Group();
        stairGroup.position.set(wallX, 0, wallZ);
        stairGroup.rotation.y = wallRotY;
        const signMat = registerMat(
          new THREE.MeshStandardMaterial({ color: '#1b4178', roughness: 0.4 })
        );
        const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.72, 0.05), signMat);
        plaque.position.set(stairU - stairW * 0.5 - 0.65, DECK_Y + 2.1, 0.03);
        stairGroup.add(plaque);
        envGroup.add(stairGroup);

        const stCam = wallToWorld(stairU - 1.35, DECK_Y + 1.55, 3.85);
        const stLook = wallToWorld(stairU + 0.45, DECK_Y + 1.45, -1.35);
        closeups.push({
          kind: 'stairs',
          camPos: stCam,
          lookAt: stLook,
          fov: 36,
          drift: [(stLook[0] - stCam[0]) * 0.016, 0.012, (stLook[2] - stCam[2]) * 0.016],
        });
      }

      placeWallShape(s, wallThick);

      const slideGroup = new THREE.Group();
      slideGroup.position.set(wallX, 0, wallZ);
      slideGroup.rotation.y = wallRotY;

      const worldHoleY = wallBottom + holeY;
      const zAxis = new THREE.Vector3(0, 0, 1);

      const addFlangeRingAt = (
        pos: THREE.Vector3,
        tangent: THREE.Vector3,
        radius: number,
        mat: THREE.Material
      ) => {
        const flange = new THREE.Mesh(
          new THREE.TorusGeometry(radius * 1.07, 0.055, 10, 26),
          mat
        );
        flange.position.copy(pos);
        flange.quaternion.setFromUnitVectors(zAxis, tangent.clone().normalize());
        flange.castShadow = true;
        flange.receiveShadow = true;
        slideGroup.add(flange);
      };

      if (slideStyle === 'helical') {
        // REFERENCE IMAGE 2: Coiled 360° Corkscrew Fiberglass Waterslide around Central Support Pillar!
        const helicalColors = ['#dfd089', '#66c7b8', '#e09182', '#95c97e'];
        const slideColor = tintPropColor(pick(helicalColors));
        const slideMat = registerMat(
          new THREE.MeshPhysicalMaterial({
            color: slideColor,
            roughness: 0.24,
            metalness: 0.03,
            clearcoat: isNight ? 0.28 : 0.55,
            clearcoatRoughness: 0.22,
            envMapIntensity: propEnvIntensity,
            side: THREE.DoubleSide,
          })
        );
        const darkInnerMat = registerMat(
          new THREE.MeshStandardMaterial({
            color: '#101414',
            roughness: 0.72,
            envMapIntensity: 0.02,
            side: THREE.BackSide,
          })
        );
        const pillarMat = registerMat(
          new THREE.MeshStandardMaterial({
            color: tintPropColor('#d4d6d2'),
            roughness: 0.38,
            metalness: 0.12,
            envMapIntensity: propEnvIntensity,
          })
        );
        const bracketMat = registerMat(
          new THREE.MeshStandardMaterial({
            color: tintPropColor('#5a6366'),
            roughness: 0.46,
            metalness: 0.58,
            envMapIntensity: propEnvIntensity,
          })
        );

        // Dark recessed square wall box behind the emerging horizontal pipe
        const boxW = tubeR * 2.36;
        const recessDepth = 3.8;
        const recessBox = new THREE.BoxGeometry(boxW, boxW, recessDepth, 2, 2, 6);
        recessBox.translate(slideGroupOffset, worldHoleY, -recessDepth * 0.5);
        addFadedTiledWorldMesh(recessBox, true);
        const recessCap = new THREE.Mesh(new THREE.PlaneGeometry(boxW + 0.2, boxW + 0.2), wallVoidMat);
        recessCap.position.set(slideGroupOffset, worldHoleY, -recessDepth + 0.05);
        slideGroup.add(recessCap);

        // Compute smooth helical trajectory emerging horizontally from wall hole & coiling around pillar
        const spinSign = slideGroupOffset < 0 ? 1 : -1;
        const helixR = 2.42;
        const centerU = slideGroupOffset + spinSign * helixR;
        const centerZ = 3.48;

        // Central cylindrical support pillar + base collar (registered as water obstacle)
        const pilTopY = worldHoleY - 0.35;
        const pilH = pilTopY - (POOL_BOTTOM_Y - 0.25);
        const pillar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.32, 0.36, pilH, 22),
          pillarMat
        );
        pillar.position.set(centerU, POOL_BOTTOM_Y - 0.25 + pilH * 0.5, centerZ);
        pillar.castShadow = true;
        pillar.receiveShadow = true;
        slideGroup.add(pillar);

        const pilBase = new THREE.Mesh(
          new THREE.CylinderGeometry(0.46, 0.5, 0.38, 22),
          pillarMat
        );
        pilBase.position.set(centerU, WATER_Y + 0.06, centerZ);
        pilBase.castShadow = true;
        pilBase.receiveShadow = true;
        slideGroup.add(pilBase);

        const pilWorld = wallToWorld(centerU, WATER_Y, centerZ);
        columnObstacles.push({ x: pilWorld[0], z: pilWorld[2], r: helixR + tubeR + 1.1 });

        // Build smooth horizontal-exit -> 375° corkscrew -> water-level exit curve
        const helixPts: THREE.Vector3[] = [
          new THREE.Vector3(slideGroupOffset, worldHoleY, -2.2),
          new THREE.Vector3(slideGroupOffset, worldHoleY, -0.3),
          new THREE.Vector3(slideGroupOffset, worldHoleY - 0.05, 1.05),
          new THREE.Vector3(slideGroupOffset + spinSign * 0.14, worldHoleY - 0.22, 2.25),
        ];

        const startTheta = spinSign > 0 ? Math.PI : 0;
        const totalSweep = -spinSign * Math.PI * 2.08; // ~375 degrees smooth spiral loop
        const loopSteps = 20;
        const topLoopY = worldHoleY - 0.45;
        const botLoopY = WATER_Y + 1.02;

        for (let k = 0; k <= loopSteps; k++) {
          const f = k / loopSteps;
          const th = startTheta + f * totalSweep;
          const hu = centerU + Math.cos(th) * helixR;
          const hz = centerZ + Math.sin(th) * helixR;
          const hy = topLoopY - Math.pow(f, 0.94) * (topLoopY - botLoopY);
          helixPts.push(new THREE.Vector3(hu, hy, hz));
        }

        const helixCurve = new THREE.CatmullRomCurve3(helixPts);
        const tubeGeo = new THREE.TubeGeometry(helixCurve, 76, tubeR, 24, false);
        const tubeMesh = new THREE.Mesh(tubeGeo, slideMat);
        tubeMesh.castShadow = true;
        tubeMesh.receiveShadow = true;
        slideGroup.add(tubeMesh);

        // Dark inner lining near the bottom exit so looking into the mouth shows deep hollow interior
        const endPt = helixCurve.getPointAt(1.0);
        const endTan = helixCurve.getTangentAt(1.0).normalize();
        const innerPlug = new THREE.Mesh(
          new THREE.CircleGeometry(tubeR * 0.95, 22),
          wallVoidMat
        );
        innerPlug.position.copy(endPt).addScaledVector(endTan, -1.25);
        innerPlug.quaternion.setFromUnitVectors(zAxis, endTan);
        slideGroup.add(innerPlug);

        const innerSleeve = new THREE.Mesh(
          new THREE.CylinderGeometry(tubeR * 0.97, tubeR * 0.97, 1.3, 22, 1, true).rotateX(
            Math.PI / 2
          ),
          darkInnerMat
        );
        innerSleeve.position.copy(endPt).addScaledVector(endTan, -0.62);
        innerSleeve.quaternion.setFromUnitVectors(zAxis, endTan);
        slideGroup.add(innerSleeve);

        // Extended open U-trough splash chute lip overhanging the pool water (exact match to Image 2!)
        const lipLen = 1.65;
        const lipGeo = new THREE.CylinderGeometry(
          tubeR * 1.01,
          tubeR * 0.96,
          lipLen,
          24,
          1,
          true,
          Math.PI * 0.46,
          Math.PI * 1.08
        );
        // Align Cylinder Y-axis -> +Z along endTan, with open trough facing +Y upward
        lipGeo.rotateX(Math.PI / 2);
        lipGeo.rotateZ(Math.PI);
        const lipMesh = new THREE.Mesh(lipGeo, slideMat);
        const flatTan = new THREE.Vector3(endTan.x, Math.max(-0.22, endTan.y * 0.55), endTan.z).normalize();
        lipMesh.position.copy(endPt).addScaledVector(flatTan, lipLen * 0.46);
        // Build clean upright orthonormal basis so trough opening always faces skyward (+Y)
        const upRef = new THREE.Vector3(0, 1, 0);
        const rightAxis = new THREE.Vector3().crossVectors(upRef, flatTan).normalize();
        const trueUp = new THREE.Vector3().crossVectors(flatTan, rightAxis).normalize();
        const rotMat = new THREE.Matrix4().makeBasis(rightAxis, trueUp, flatTan);
        lipMesh.quaternion.setFromRotationMatrix(rotMat);
        lipMesh.castShadow = true;
        lipMesh.receiveShadow = true;
        slideGroup.add(lipMesh);

        // Raised circular pipe-segment joint flanges + radial steel brackets tied to central pillar!
        const flangeFracs = [0.11, 0.21, 0.32, 0.44, 0.56, 0.68, 0.8, 0.91, 0.995];
        for (const ff of flangeFracs) {
          const fp = helixCurve.getPointAt(ff);
          const ft = helixCurve.getTangentAt(ff);
          addFlangeRingAt(fp, ft, tubeR, slideMat);

          if (ff >= 0.28 && ff <= 0.92) {
            const pAttach = new THREE.Vector3(centerU, fp.y - 0.16, centerZ);
            const tAttach = new THREE.Vector3(fp.x, fp.y - tubeR * 0.82, fp.z);
            const strutCurve = new THREE.LineCurve3(pAttach, tAttach);
            const strut = new THREE.Mesh(
              new THREE.TubeGeometry(strutCurve, 2, 0.048, 8, false),
              bracketMat
            );
            strut.castShadow = true;
            strut.receiveShadow = true;
            slideGroup.add(strut);
          }
        }

        const slCam = wallToWorld(centerU + spinSign * 2.2, WATER_Y + 2.25, centerZ + 6.2);
        const slLook = wallToWorld(centerU - spinSign * 0.3, WATER_Y + 2.15, centerZ - 0.2);
        closeups.push({
          kind: 'passage',
          camPos: slCam,
          lookAt: slLook,
          fov: 38,
          drift: [(slLook[0] - slCam[0]) * 0.014, 0.012, (slLook[2] - slCam[2]) * 0.014],
        });
      } else {
        const rainbowColors = ['#2d4a28', '#1fa85d', '#b8cf6e', '#3abcc4', '#464a8c'];
        for (let i = 0; i < slideCount; i++) {
          const u = slideGroupOffset + (i - (slideCount - 1) / 2) * slideSpacing;
          const slideColor = tintPropColor(
            slideStyle === 'rainbow_pipes'
              ? rainbowColors[i % rainbowColors.length]
              : '#17b3bc'
          );
          const slideMat = registerMat(
            new THREE.MeshPhysicalMaterial({
              color: slideColor,
              roughness: 0.24,
              metalness: 0.03,
              clearcoat: isNight ? 0.28 : 0.55,
              clearcoatRoughness: 0.22,
              envMapIntensity: propEnvIntensity,
              side: THREE.DoubleSide,
            })
          );

          if (slideStyle === 'low_tunnels') {
            // 3 Giant Cyan Cylindrical Slide Mouths curving deep back into smooth full-radiance darkness
            const curve = new THREE.CatmullRomCurve3([
              new THREE.Vector3(u, worldHoleY + 1.85, -5.8),
              new THREE.Vector3(u, worldHoleY + 0.95, -2.8),
              new THREE.Vector3(u, worldHoleY + 0.28, -0.5),
              new THREE.Vector3(u, WATER_Y + 1.05, 1.45),
            ]);
            const tubeGeo = new THREE.TubeGeometry(curve, 36, tubeR, 24, false);
            const fadeSlideMat = registerMat(
              attachPassageDarknessShader(
                new THREE.MeshPhysicalMaterial({
                  color: slideColor,
                  roughness: 0.24,
                  metalness: 0.03,
                  clearcoat: isNight ? 0.28 : 0.55,
                  clearcoatRoughness: 0.22,
                  envMapIntensity: propEnvIntensity,
                  side: THREE.DoubleSide,
                }),
                wallOrigin,
                wallOutDir,
                4.2
              )
            );
            const tube = new THREE.Mesh(tubeGeo, fadeSlideMat);
            tube.castShadow = true;
            tube.receiveShadow = true;
            slideGroup.add(tube);

            const lipGeo = new THREE.CylinderGeometry(
              tubeR,
              tubeR * 0.96,
              1.1,
              20,
              1,
              true,
              Math.PI * 0.55,
              Math.PI * 0.9
            );
            lipGeo.rotateZ(Math.PI / 2);
            lipGeo.rotateY(Math.PI / 2);
            lipGeo.rotateX(0.22);
            const lip = new THREE.Mesh(lipGeo, slideMat);
            lip.position.set(u, WATER_Y + 0.92, 1.85);
            lip.castShadow = true;
            lip.receiveShadow = true;
            slideGroup.add(lip);

            const throatCap = new THREE.Mesh(
              new THREE.CircleGeometry(tubeR * 1.02, 20),
              wallVoidMat
            );
            throatCap.position.set(u, worldHoleY + 1.85, -5.75);
            slideGroup.add(throatCap);
          } else {
            // 5 Parallel Multi-Colored Pipes with Seamless Horizontal-to-Slope Angular Elbow Joints!
            // 1. Flush wall collar ring socketed directly onto the circular tiled wall hole
            const wallCollar = new THREE.Mesh(
              new THREE.TorusGeometry(tubeR * 1.03, 0.095, 12, 26),
              slideMat
            );
            wallCollar.position.set(u, worldHoleY, 0.04);
            wallCollar.castShadow = true;
            wallCollar.receiveShadow = true;
            slideGroup.add(wallCollar);

            // 2. Deep dark interior pipe barrel behind the wall hole
            const tunnelLen = 5.6;
            const tunGeo = new THREE.CylinderGeometry(
              tubeR * 0.95,
              tubeR * 0.95,
              tunnelLen,
              22,
              8,
              true
            );
            tunGeo.rotateX(Math.PI / 2);
            tunGeo.translate(u, worldHoleY, -tunnelLen * 0.5);
            const fadeTunMat = registerMat(
              attachPassageDarknessShader(
                new THREE.MeshStandardMaterial({
                  color: slideColor,
                  roughness: 0.28,
                  envMapIntensity: propEnvIntensity,
                  side: THREE.BackSide,
                }),
                wallOrigin,
                wallOutDir,
                4.2
              )
            );
            slideGroup.add(new THREE.Mesh(tunGeo, fadeTunMat));

            const throatCap = new THREE.Mesh(
              new THREE.CircleGeometry(tubeR * 0.97, 20),
              wallVoidMat
            );
            throatCap.position.set(u, worldHoleY, -tunnelLen + 0.05);
            slideGroup.add(throatCap);

            // 3. Continuous enclosed pipe emerging horizontally from the wall hole, bending through
            //    a 48-degree flanged angular elbow joint, and plunging straight into the pool water!
            const dropTotal = worldHoleY - (WATER_Y - 0.55);
            const elbowCurve = new THREE.CatmullRomCurve3([
              new THREE.Vector3(u, worldHoleY, -0.55),
              new THREE.Vector3(u, worldHoleY, 0.08),
              new THREE.Vector3(u, worldHoleY - 0.06, 0.68),
              new THREE.Vector3(u, worldHoleY - 0.46, 1.34),
              new THREE.Vector3(u, worldHoleY - 1.35, 2.22),
              new THREE.Vector3(u, worldHoleY - dropTotal * 0.68, 4.12),
              new THREE.Vector3(u, WATER_Y - 0.55, 5.65),
            ]);
            const pipeGeo = new THREE.TubeGeometry(elbowCurve, 40, tubeR * 0.96, 22, false);
            const pipeMesh = new THREE.Mesh(pipeGeo, slideMat);
            pipeMesh.castShadow = true;
            pipeMesh.receiveShadow = true;
            slideGroup.add(pipeMesh);

            // Bolted fiberglass joint flange rings before elbow, after elbow, and mid-slope
            for (const ef of [0.19, 0.36, 0.68]) {
              addFlangeRingAt(
                elbowCurve.getPointAt(ef),
                elbowCurve.getTangentAt(ef),
                tubeR * 0.96,
                slideMat
              );
            }
          }
        }

        if (slideStyle === 'low_tunnels') {
          const slCam = wallToWorld(slideGroupOffset + 1.65, WATER_Y + 1.75, 5.4);
          const slLook = wallToWorld(slideGroupOffset - 0.55, WATER_Y + 1.15, 0.8);
          closeups.push({
            kind: 'passage',
            camPos: slCam,
            lookAt: slLook,
            fov: 36,
            drift: [(slLook[0] - slCam[0]) * 0.015, 0.008, (slLook[2] - slCam[2]) * 0.015],
          });
        } else {
          const slCam = wallToWorld(slideGroupOffset + 2.2, WATER_Y + 2.35, 8.4);
          const slLook = wallToWorld(slideGroupOffset - 0.5, WATER_Y + 2.15, 2.1);
          closeups.push({
            kind: 'passage',
            camPos: slCam,
            lookAt: slLook,
            fov: 36,
            drift: [0, 0.025, 0],
          });
        }
      }

      envGroup.add(slideGroup);

      // Floating striped beach balls & glossy pink inflatable swim rings near the slide splash zone
      for (let b = 0; b < 2; b++) {
        const localU = slideGroupOffset + (b === 0 ? -3.4 : 3.8);
        const localZ = slideStyle === 'helical' ? 8.2 + b * 2.4 : 5.6 + b * 2.2;
        const wx = wallX + inX * localZ + (isNS ? localU : 0);
        const wz = wallZ + inZ * localZ + (!isNS ? localU : 0);
        const kind: 'ball' | 'ring' = chance(0.5) ? 'ring' : 'ball';
        spawnFloatingPoolProp(wx, wz, kind, true);
      }
    } else if (feature === 'adjacent_room') {
      // GIANT ARCHITECTURAL WALL BREACH / COLONNADE PORTAL REVEALING A SECOND LIT POOLROOMS CHAMBER!
      const s = baseRectShape();
      const openW = snap(Math.min(spanLen - 4.8, Math.max(9.6, spanLen * 0.62)));
      const lintelWorldY = Math.max(DECK_Y + 5.2, ceilY - 1.6);
      const openTopLocal = lintelWorldY - wallBottom;

      // Carve massive floor-to-lintel opening so pool water & caustic floor flow seamlessly into Room 2!
      const breach = new THREE.Path();
      breach.moveTo(-openW * 0.5, 0.05);
      breach.lineTo(-openW * 0.5, openTopLocal);
      breach.lineTo(openW * 0.5, openTopLocal);
      breach.lineTo(openW * 0.5, 0.05);
      breach.closePath();
      s.holes.push(breach);

      const portalThick = 1.28;
      placeWallShape(s, portalThick, -portalThick, false);

      // Square tiled structural piers dividing the wide breach into 2 or 3 monumental open bays
      const pierW = 1.28;
      const pierH = lintelWorldY - (POOL_BOTTOM_Y - 0.3);
      const pierUs = openW >= 14.0 ? [-openW * 0.18, openW * 0.18] : [0];
      const submergedWallMat = registerMat(makeSubmergedCapableTileMat());

      const addLitChamberBox = (
        w: number,
        h: number,
        d: number,
        lx: number,
        ly: number,
        lz: number,
        submergedCapable = true
      ) => {
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(lx, ly, lz);
        g.rotateY(wallRotY);
        g.translate(wallX, 0, wallZ);
        const m = new THREE.Mesh(
          applyWorldBoxUVs(g),
          submergedCapable ? submergedWallMat : wallMat
        );
        m.castShadow = true;
        m.receiveShadow = true;
        envGroup.add(m);
      };

      for (const pu of pierUs) {
        addLitChamberBox(
          pierW,
          pierH,
          portalThick,
          pu,
          POOL_BOTTOM_Y - 0.3 + pierH * 0.5,
          -portalThick * 0.5,
          true
        );
      }

      // Second Illuminated Poolrooms Chamber behind the portal!
      const adjDepth = 13.6;
      const adjW = Math.min(spanLen - 1.6, openW + 4.8);
      const adjCeilY = ceilY - 0.4;
      const adjWallH = adjCeilY - wallBottom;
      const adjWallThick = 0.64;

      // Left & Right tiled side walls of the adjacent chamber
      for (const sideSign of [-1, 1]) {
        addLitChamberBox(
          adjWallThick,
          adjWallH,
          adjDepth + 0.4,
          sideSign * (adjW * 0.5 + adjWallThick * 0.5),
          wallBottom + adjWallH * 0.5,
          -portalThick - adjDepth * 0.5,
          true
        );
      }

      // Raised tiled promenade ledge + submerged steps visible inside the adjacent chamber
      const ledgeW = 2.6;
      const ledgeSide = chance(0.5) ? -1 : 1;
      const ledgeH = DECK_Y - (POOL_BOTTOM_Y - 0.25);
      addLitChamberBox(
        ledgeW,
        ledgeH,
        adjDepth - 1.2,
        ledgeSide * (adjW * 0.5 - ledgeW * 0.5),
        POOL_BOTTOM_Y - 0.25 + ledgeH * 0.5,
        -portalThick - adjDepth * 0.5,
        true
      );
      // Back promenade walkway across the far end of the second room
      const backWalkD = 2.4;
      addLitChamberBox(
        adjW,
        ledgeH,
        backWalkD,
        0,
        POOL_BOTTOM_Y - 0.25 + ledgeH * 0.5,
        -portalThick - adjDepth + backWalkD * 0.5,
        true
      );

      // 2 Round tiled columns standing in the adjacent room's pool water (spaced wide for full-scale floaties)
      const adjColH = adjCeilY - (POOL_BOTTOM_Y - 0.25);
      const adjColCY = POOL_BOTTOM_Y - 0.25 + adjColH * 0.5;
      const adjColOffset = adjW * 0.28;
      for (const cu of [-adjColOffset, adjColOffset]) {
        if (Math.abs(cu - ledgeSide * (adjW * 0.5 - ledgeW * 0.5)) < 2.3) continue;
        const cPos = wallToWorld(cu, adjColCY, -portalThick - adjDepth * 0.48);
        const cGeo = applyCylinderTileUVs(
          new THREE.CylinderGeometry(0.82, 0.82, adjColH, 24),
          0.82,
          adjColH,
          adjColCY
        );
        const cMesh = new THREE.Mesh(cGeo, submergedWallMat);
        cMesh.position.set(cPos[0], cPos[1], cPos[2]);
        cMesh.castShadow = true;
        cMesh.receiveShadow = true;
        envGroup.add(cMesh);
      }

      // Far Back Wall of the second room with 2 dark receding corridors leading even deeper!
      const farBackZ = -portalThick - adjDepth;
      const backShape = new THREE.Shape();
      backShape.moveTo(-adjW * 0.5 - 0.4, 0);
      backShape.lineTo(adjW * 0.5 + 0.4, 0);
      backShape.lineTo(adjW * 0.5 + 0.4, adjWallH + 0.5);
      backShape.lineTo(-adjW * 0.5 - 0.4, adjWallH + 0.5);
      backShape.closePath();

      const doorFloorLocal = DECK_Y - wallBottom;
      const doorW = 2.6;
      const doorH = 4.2;
      const doorUs = [-adjW * 0.24, adjW * 0.24];
      const farOriginWorld = new THREE.Vector3(
        wallX - inX * (portalThick + adjDepth),
        0,
        wallZ - inZ * (portalThick + adjDepth)
      );
      const farCorridorMat = registerMat(
        attachPassageDarknessShader(
          new THREE.MeshStandardMaterial({
            map: wallTexture,
            color: tileBaseTint,
            roughness: 0.24,
            metalness: 0.05,
            side: THREE.BackSide,
          }),
          farOriginWorld,
          wallOutDir,
          6.4
        )
      );

      for (const du of doorUs) {
        const dh = new THREE.Path();
        dh.moveTo(du - doorW * 0.5, doorFloorLocal);
        dh.lineTo(du - doorW * 0.5, doorFloorLocal + doorH);
        dh.lineTo(du + doorW * 0.5, doorFloorLocal + doorH);
        dh.lineTo(du + doorW * 0.5, doorFloorLocal);
        dh.closePath();
        backShape.holes.push(dh);

        const corDepth = 7.6;
        const corBox = new THREE.BoxGeometry(doorW + 0.04, doorH + 0.06, corDepth, 2, 2, 8);
        corBox.translate(du, DECK_Y + doorH * 0.5, farBackZ - adjWallThick - corDepth * 0.5 + 0.05);
        corBox.rotateY(wallRotY);
        corBox.translate(wallX, 0, wallZ);
        const corMesh = new THREE.Mesh(applyWorldBoxUVs(corBox), farCorridorMat);
        envGroup.add(corMesh);

        const capWorld = wallToWorld(du, DECK_Y + doorH * 0.5, farBackZ - adjWallThick - corDepth + 0.1);
        const capMesh = new THREE.Mesh(new THREE.PlaneGeometry(doorW + 0.4, doorH + 0.4), wallVoidMat);
        capMesh.position.set(capWorld[0], capWorld[1], capWorld[2]);
        capMesh.rotation.y = wallRotY;
        envGroup.add(capMesh);
      }

      const rawBack = new THREE.ExtrudeGeometry(backShape, {
        depth: adjWallThick,
        bevelEnabled: false,
      });
      rawBack.translate(0, wallBottom, farBackZ - adjWallThick);
      rawBack.rotateY(wallRotY);
      rawBack.translate(wallX, 0, wallZ);
      const backMesh = new THREE.Mesh(applyWorldBoxUVs(rawBack), submergedWallMat);
      backMesh.receiveShadow = true;
      envGroup.add(backMesh);

      // Tiled Ceiling + Glowing Ceiling Panel Lights inside the Adjacent Chamber (added to ceilingGroup)
      const adjCeilGeo = new THREE.BoxGeometry(adjW + 1.2, 0.4, adjDepth + 1.2);
      adjCeilGeo.translate(0, adjCeilY + 0.2, -portalThick - adjDepth * 0.5);
      adjCeilGeo.rotateY(wallRotY);
      adjCeilGeo.translate(wallX, 0, wallZ);
      ceilingGroup.add(new THREE.Mesh(applyWorldBoxUVs(adjCeilGeo), makeTileMat()));

      const adjPanelMat = isNight
        ? new THREE.MeshStandardMaterial({
            color: '#1b282e',
            roughness: 0.44,
            metalness: 0.08,
          })
        : new THREE.MeshBasicMaterial({
            color: new THREE.Color(
              timeOfDay === 'sunset'
                ? '#ffd39e'
                : timeOfDay === 'morning'
                  ? '#fff0de'
                  : mood === 'aquapark'
                    ? '#e6fffb'
                    : '#fff9ea'
            ).multiplyScalar(1.85),
          });
      for (const pu of [-adjW * 0.24, adjW * 0.24]) {
        for (const pz of [-portalThick - adjDepth * 0.32, -portalThick - adjDepth * 0.7]) {
          const pWorld = wallToWorld(pu, adjCeilY - 0.02, pz);
          const panel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 1.6), adjPanelMat);
          panel.position.set(pWorld[0], pWorld[1], pWorld[2]);
          ceilingGroup.add(panel);
        }
      }

      // Float a pink inflatable swim ring or beach ball in guaranteed open water inside the second room!
      if (adjW >= 14.5 && adjDepth >= 12.5) {
        const isRing = chance(0.65);
        const propR = isRing ? 2.2 : 1.38;
        const floatU = 0;
        const floatLocalZ = -portalThick - adjDepth * 0.34;
        const clearOfLedge = adjW * 0.5 - ledgeW - Math.abs(floatU) >= propR + 0.45;
        const clearOfBackWalk =
          Math.abs(floatLocalZ - (-portalThick - adjDepth + backWalkD)) >= propR + 0.45;
        const clearOfPortal = Math.abs(floatLocalZ - -portalThick) >= propR + 0.55;
        const clearOfAdjCols = [-adjColOffset, adjColOffset].every(
          (cu) =>
            Math.hypot(floatU - cu, floatLocalZ - (-portalThick - adjDepth * 0.48)) >=
            0.82 + propR + 0.45
        );
        if (clearOfLedge && clearOfBackWalk && clearOfPortal && clearOfAdjCols) {
          const floatWorld = wallToWorld(floatU, WATER_Y, floatLocalZ);
          const baseY = isRing ? WATER_Y + 0.19 : WATER_Y + 0.8;
          const fMesh = new THREE.Mesh(
            isRing ? pinkRingGeo : beachBallGeo,
            isRing ? pinkRingMat : beachBallMat
          );
          fMesh.position.set(floatWorld[0], baseY, floatWorld[2]);
          if (isRing) fMesh.rotation.set(0, rng() * Math.PI * 2, 0);
          else fMesh.rotation.set(rng() * 0.4, rng() * Math.PI, rng() * 0.4);
          fMesh.castShadow = true;
          envGroup.add(fMesh);
          floatingBalls.push({
            mesh: fMesh,
            baseX: floatWorld[0],
            baseY,
            baseZ: floatWorld[2],
            phase: rng() * Math.PI * 2,
            isRing,
          });
        }
      }

      // Main Menu B-Roll close-up looking through the giant pillared wall breach into the second room
      const adjCam = wallToWorld(openW * 0.14, WATER_Y + 1.95, 4.6);
      const adjLook = wallToWorld(-openW * 0.08, WATER_Y + 1.55, -portalThick - adjDepth * 0.55);
      closeups.push({
        kind: 'passage',
        camPos: adjCam,
        lookAt: adjLook,
        fov: 38,
        drift: [(adjLook[0] - adjCam[0]) * 0.014, 0.008, (adjLook[2] - adjCam[2]) * 0.014],
      });
    } else if (feature === 'vault_arcade') {
      // IMAGE 5: Deep Dark Groin-Vaulted Tiled Arcade + Ceiling Manhole with Hanging Steel Ladder!
      const bayCount = 3;
      const bayW = 5.2;
      const arcadeTotalW = bayCount * bayW;

      // Flanking solid wall wings left & right of the open vaulted arcade
      const s = baseRectShape();
      const archR = bayW * 0.43;
      const springLocal = WATER_Y - wallBottom + 3.4;

      const holeBot = 0.1; // strictly > 0 inside outer shape, 0.45m underground below poolFloor
      for (let i = 0; i < bayCount; i++) {
        const u = (i - (bayCount - 1) / 2) * bayW;
        const h = new THREE.Path();
        h.moveTo(u - archR, holeBot);
        h.lineTo(u - archR, springLocal);
        h.absarc(u, springLocal, archR, Math.PI, 0, true);
        h.lineTo(u + archR, holeBot);
        h.closePath();
        s.holes.push(h);
      }

      // Build 5 receding rows of arched tiled vault ribs + tiled enclosure fading smoothly to 0.000 darkness!
      const arcadeDepth = 19.2;
      for (let row = 0; row < 5; row++) {
        const rawRib = new THREE.ExtrudeGeometry(s, {
          depth: 0.9,
          bevelEnabled: false,
          curveSegments: 32,
        });
        rawRib.translate(0, wallBottom, -0.9 - row * 3.6);
        addFadedTiledWorldMesh(rawRib, false);
      }

      // Tiled arcade side walls, back wall & ceiling dissolving completely to PASSAGE_VOID_LINEAR by 12.6m
      const arcadeShellH = ceilY - 0.05 - (wallBottom - 0.65);
      const arcadeShell = new THREE.BoxGeometry(
        arcadeTotalW + 2.4,
        arcadeShellH,
        arcadeDepth,
        4,
        4,
        12
      );
      arcadeShell.translate(0, wallBottom - 0.65 + arcadeShellH * 0.5, -arcadeDepth * 0.5 - 0.2);
      addFadedTiledWorldMesh(arcadeShell, true);

      const abyssGroup = new THREE.Group();
      abyssGroup.position.set(wallX, 0, wallZ);
      abyssGroup.rotation.y = wallRotY;

      // Recessed cylindrical tiled manhole shaft rising into full-radiance darkness above the steel ladder
      const ladderZ = -2.6;
      const shaftH = 3.4;
      const mhCenterY = ceilY - 0.05 + shaftH * 0.5;
      const mhShaftGeo = applyCylinderTileUVs(
        new THREE.CylinderGeometry(1.15, 1.15, shaftH, 28, 6, true),
        1.15,
        shaftH,
        mhCenterY
      );
      const mhShaftMat = registerMat(
        attachPassageDarknessShader(
          new THREE.MeshStandardMaterial({
            map: wallTexture,
            color: tileBaseTint,
            roughness: 0.25,
            metalness: 0.05,
            side: THREE.BackSide,
          }),
          new THREE.Vector3(wallX, ceilY - 0.05, wallZ),
          new THREE.Vector3(0, 1, 0),
          2.2
        )
      );
      const mhShaft = new THREE.Mesh(mhShaftGeo, mhShaftMat);
      mhShaft.position.set(bayW * 0.5, mhCenterY, ladderZ);
      abyssGroup.add(mhShaft);

      const manholeCap = new THREE.Mesh(
        new THREE.CircleGeometry(1.16, 28).rotateX(Math.PI / 2),
        wallVoidMat
      );
      manholeCap.position.set(bayW * 0.5, ceilY - 0.05 + shaftH - 0.02, ladderZ);
      abyssGroup.add(manholeCap);

      const ladderTop = ceilY - 0.06;
      const ladderBot = WATER_Y + 3.4;
      const ladderH = ladderTop - ladderBot;
      for (const lx of [-0.26, 0.26]) {
        const rail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.025, 0.025, ladderH, 8),
          chromeMat
        );
        rail.position.set(bayW * 0.5 + lx, ladderBot + ladderH * 0.5, ladderZ);
        abyssGroup.add(rail);
      }
      const rungs = 9;
      for (let r = 0; r < rungs; r++) {
        const rung = new THREE.Mesh(
          new THREE.CylinderGeometry(0.02, 0.02, 0.52, 8).rotateZ(Math.PI / 2),
          chromeMat
        );
        rung.position.set(bayW * 0.5, ladderBot + 0.2 + r * ((ladderH - 0.4) / rungs), ladderZ);
        abyssGroup.add(rung);
      }

      envGroup.add(abyssGroup);

      // Clear close-up of the groin-vaulted arch, ceiling manhole & hanging steel ladder
      const ladCam = wallToWorld(bayW * 0.5 - 2.1, ladderBot - 0.65, 2.35);
      const ladLook = wallToWorld(bayW * 0.5 + 0.45, ladderBot + 1.1, ladderZ);
      closeups.push({
        kind: 'passage',
        camPos: ladCam,
        lookAt: ladLook,
        fov: 36,
        drift: [0, 0.028, -0.02],
      });
    } else if (feature === 'sun_windows') {
      // IMAGES 1, 2, 6, 7: Blinding Tall Arched Daylight Sun-Windows + Slanting Golden Sunbeams!
      const s = baseRectShape();
      const winCount = 2;
      const winSpacing = 8.4;
      const winR = 1.25;
      const winSillLocal = WATER_Y - wallBottom + 1.1;
      const winSpringLocal = winSillLocal + 4.4;

      for (let i = 0; i < winCount; i++) {
        const u = (i - (winCount - 1) / 2) * winSpacing;
        const h = new THREE.Path();
        h.moveTo(u - winR, winSillLocal);
        h.lineTo(u - winR, winSpringLocal);
        h.absarc(u, winSpringLocal, winR, Math.PI, 0, true);
        h.lineTo(u + winR, winSillLocal);
        h.closePath();
        s.holes.push(h);
      }

      placeWallShape(s, 1.1);

      const sunGroup = new THREE.Group();
      sunGroup.position.set(wallX, 0, wallZ);
      sunGroup.rotation.y = wallRotY;

      const glowColor =
        timeOfDay === 'sunset'
          ? '#ffbe6b'
          : timeOfDay === 'night'
            ? '#0c202b'
            : timeOfDay === 'morning'
              ? '#ffe7cc'
              : mood === 'aquapark'
                ? '#c8fff7'
                : '#fff6dc';
      const winGlowMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(glowColor).multiplyScalar(isNight ? 0.55 : 2.1),
        })
      );

      if (!isNight) {
        // Soft feathered gradient texture so sunbeams originate inside the arch with no hard edges
        const beamCanvas = document.createElement('canvas');
        beamCanvas.width = 64;
        beamCanvas.height = 128;
        const bCtx = beamCanvas.getContext('2d')!;
        const vGrad = bCtx.createLinearGradient(0, 0, 0, 128);
        vGrad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
        vGrad.addColorStop(0.09, 'rgba(255,255,255,0.88)');
        vGrad.addColorStop(0.32, 'rgba(255,255,255,0.72)');
        vGrad.addColorStop(0.72, 'rgba(255,255,255,0.28)');
        vGrad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
        bCtx.fillStyle = vGrad;
        bCtx.fillRect(0, 0, 64, 128);
        bCtx.globalCompositeOperation = 'destination-in';
        const hGrad = bCtx.createLinearGradient(0, 0, 64, 0);
        hGrad.addColorStop(0.0, 'rgba(255,255,255,0.0)');
        hGrad.addColorStop(0.22, 'rgba(255,255,255,1.0)');
        hGrad.addColorStop(0.78, 'rgba(255,255,255,1.0)');
        hGrad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
        bCtx.fillStyle = hGrad;
        bCtx.fillRect(0, 0, 64, 128);
        const beamTex = new THREE.CanvasTexture(beamCanvas);
        beamTex.colorSpace = THREE.SRGBColorSpace;
        disposableTextures.push(beamTex);

        const beamMat = registerMat(
          new THREE.MeshBasicMaterial({
            color: glowColor,
            map: beamTex,
            transparent: true,
            opacity: 0.14,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
          0.14
        );

        // Anchor beam top edge directly inside the arched window opening down to the water surface
        const winTopWorldY = wallBottom + winSpringLocal + winR - 0.12;
        const beamTiltX = -0.68;
        const beamTopZ = -0.32;
        const beamHeight = Math.max(2.5, (winTopWorldY - (WATER_Y - 0.08)) / Math.cos(beamTiltX));
        const beamCenterY = winTopWorldY - beamHeight * 0.5 * Math.cos(beamTiltX);
        const beamCenterZ = beamTopZ + beamHeight * 0.5 * Math.sin(-beamTiltX);

        for (let i = 0; i < winCount; i++) {
          const u = (i - (winCount - 1) / 2) * winSpacing;
          const beam = new THREE.Mesh(new THREE.PlaneGeometry(winR * 2.0, beamHeight), beamMat);
          beam.position.set(u, beamCenterY, beamCenterZ);
          beam.rotation.x = beamTiltX;
          sunGroup.add(beam);
        }
      }

      for (let i = 0; i < winCount; i++) {
        const u = (i - (winCount - 1) / 2) * winSpacing;
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(winR * 2.1, 6.2), winGlowMat);
        pane.position.set(u, wallBottom + winSillLocal + 2.8, -1.02);
        sunGroup.add(pane);
      }

      envGroup.add(sunGroup);
    } else {
      // IMAGES 1, 6, 7: Low Half-Submerged Dark Water Tunnel + Giant Circular Walk-Through Tunnel + High Dark Slit!
      const s = baseRectShape();

      // A. Low half-submerged semicircular dark water tunnel right at water level (Images 1 & 6!)
      const lowU = -spanLen * 0.22;
      const lowR = 2.05;
      const waterLocal = WATER_Y - wallBottom;
      const lowHole = new THREE.Path();
      lowHole.moveTo(lowU - lowR, 0.1);
      lowHole.lineTo(lowU - lowR, waterLocal + 0.15);
      lowHole.absarc(lowU, waterLocal + 0.15, lowR, Math.PI, 0, true);
      lowHole.lineTo(lowU + lowR, 0.1);
      lowHole.closePath();
      s.holes.push(lowHole);

      // B. Giant circular walk-through Poolrooms portal tunnel on the other half
      const circU = spanLen * 0.2;
      const circR = 2.15;
      const circLocalY = DECK_Y - wallBottom + circR + 0.25;
      const circHole = new THREE.Path();
      circHole.absarc(circU, circLocalY, circR, 0, Math.PI * 2, true);
      s.holes.push(circHole);

      // C. High dark rectangular observation slit near ceiling (Image 7!)
      const slitW = 4.2;
      const slitH = 1.25;
      const slitY = totalWallH - 2.35;
      const slitHole = new THREE.Path();
      slitHole.moveTo(lowU - slitW * 0.5, slitY);
      slitHole.lineTo(lowU - slitW * 0.5, slitY + slitH);
      slitHole.lineTo(lowU + slitW * 0.5, slitY + slitH);
      slitHole.lineTo(lowU + slitW * 0.5, slitY);
      slitHole.closePath();
      s.holes.push(slitHole);

      placeWallShape(s, 0.8);

      // A1. 12.6m-deep tiled arched barrel vault fading smoothly from depth = 0 to 0.000 void at 6.6m!
      {
        const tunDepth = 12.6;
        const archShell = new THREE.Shape();
        const outerR = lowR + 0.55;
        archShell.moveTo(lowU - outerR, 0.05);
        archShell.lineTo(lowU - outerR, waterLocal + 0.15);
        archShell.absarc(lowU, waterLocal + 0.15, outerR, Math.PI, 0, true);
        archShell.lineTo(lowU + outerR, 0.05);
        archShell.closePath();

        const archInner = new THREE.Path();
        archInner.moveTo(lowU - lowR, 0.02);
        archInner.lineTo(lowU - lowR, waterLocal + 0.15);
        archInner.absarc(lowU, waterLocal + 0.15, lowR, Math.PI, 0, true);
        archInner.lineTo(lowU + lowR, 0.02);
        archInner.closePath();
        archShell.holes.push(archInner);

        const barrelGeo = new THREE.ExtrudeGeometry(archShell, {
          depth: tunDepth,
          steps: 8,
          bevelEnabled: false,
          curveSegments: 28,
        });
        barrelGeo.translate(0, wallBottom, -0.77 - tunDepth);
        addFadedTiledWorldMesh(barrelGeo, false);
      }

      // B1. Gently curving 12.4m-deep tiled cylindrical portal tunnel disappearing around a dark bend!
      {
        const portCenterY = wallBottom + circLocalY;
        const bendDir = circU >= 0 ? -1 : 1;
        const portCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(circU, portCenterY, -0.77),
          new THREE.Vector3(circU, portCenterY, -3.1),
          new THREE.Vector3(circU + bendDir * 1.15, portCenterY, -7.2),
          new THREE.Vector3(circU + bendDir * 3.0, portCenterY, -12.8),
        ]);
        const tubeGeo = new THREE.TubeGeometry(portCurve, 32, circR + 0.015, 36, false);
        const uv = tubeGeo.getAttribute('uv') as THREE.BufferAttribute;
        const arcLen = portCurve.getLength();
        const lenRepeats = arcLen * WORLD_UV_SCALE;
        const radRepeats = Math.max(1, Math.round((2 * Math.PI * circR) / 0.8 / 8));
        for (let i = 0; i < uv.count; i++) {
          uv.setXY(i, uv.getY(i) * radRepeats, uv.getX(i) * lenRepeats);
        }
        uv.needsUpdate = true;
        tubeGeo.rotateY(wallRotY);
        tubeGeo.translate(wallX, 0, wallZ);
        const cylMesh = new THREE.Mesh(tubeGeo, fadeWallBackMat);
        cylMesh.receiveShadow = true;
        envGroup.add(cylMesh);
      }

      // C1. 12.6m-deep tiled rectangular shaft for high observation slit (0.000 void reached 6.7m before back!)
      {
        const slitDepth = 12.6;
        const slitBox = new THREE.BoxGeometry(slitW + 0.03, slitH + 0.03, slitDepth, 2, 2, 8);
        slitBox.translate(lowU, wallBottom + slitY + slitH * 0.5, -0.77 - slitDepth * 0.5);
        addFadedTiledWorldMesh(slitBox, true);
      }

      // Far safety end-caps placed >12.7m back (more than 6m beyond 0.000 full-black threshold)
      const voidGroup = new THREE.Group();
      voidGroup.position.set(wallX, 0, wallZ);
      voidGroup.rotation.y = wallRotY;
      const bendSign = circU >= 0 ? -1 : 1;
      for (const [vu, vy, vw, vh, vz] of [
        [lowU, WATER_Y + 0.8, lowR * 2.5, lowR * 2.8, -13.32],
        [circU + bendSign * 3.0, wallBottom + circLocalY, circR * 2.5, circR * 2.5, -12.75],
        [lowU, wallBottom + slitY + slitH * 0.5, slitW + 0.4, slitH + 0.4, -13.32],
      ]) {
        const cap = new THREE.Mesh(new THREE.PlaneGeometry(vw, vh), wallVoidMat);
        cap.position.set(vu, vy, vz);
        voidGroup.add(cap);
      }
      envGroup.add(voidGroup);

      // Close-up A: Full semicircular half-submerged dark water tunnel arch meeting the water
      {
        const tunCam = wallToWorld(lowU + 1.45, WATER_Y + 1.15, 4.4);
        const tunLook = wallToWorld(lowU - 0.45, WATER_Y + 0.65, -0.8);
        closeups.push({
          kind: 'passage',
          camPos: tunCam,
          lookAt: tunLook,
          fov: 35,
          drift: [(tunLook[0] - tunCam[0]) * 0.018, 0.006, (tunLook[2] - tunCam[2]) * 0.018],
        });
      }

      // Close-up B: Full circular walk-through tiled portal tunnel
      {
        const portY = wallBottom + circLocalY;
        const pCam = wallToWorld(circU - 1.55, portY - 0.35, 4.6);
        const pLook = wallToWorld(circU + 0.45, portY - 0.05, -1.1);
        closeups.push({
          kind: 'passage',
          camPos: pCam,
          lookAt: pLook,
          fov: 36,
          drift: [(pLook[0] - pCam[0]) * 0.018, 0.01, (pLook[2] - pCam[2]) * 0.018],
        });
      }
    }

    const extX = isNS ? halfW + 0.8 : 2.6;
    const extZ = !isNS ? halfD + 0.8 : 2.6;
    registerOccludable(wallX - extX, wallX + extX, wallZ - extZ, wallZ + extZ, occMats);
  };

  for (let sIdx = 0; sIdx < 4; sIdx++) {
    buildPerimeterSide(sIdx, sidePool[sIdx]);
  }

  // Scatter additional random pink inflatable swim rings & beach balls across open pool water
  {
    const extraTarget = 2 + Math.floor(rng() * 3); // 2..4 extra floaties around the central island
    let spawnedExtra = 0;
    for (let attempt = 0; attempt < 36 && spawnedExtra < extraTarget; attempt++) {
      const wx = randRange(-halfW + 3.6, halfW - 3.6);
      const wz = randRange(-halfD + 3.6, halfD - 3.6);
      const hasRingAlready = floatingBalls.some((f) => f.isRing);
      const kind: 'ball' | 'ring' =
        !hasRingAlready && spawnedExtra === extraTarget - 1
          ? 'ring'
          : chance(0.58)
            ? 'ring'
            : 'ball';
      if (spawnFloatingPoolProp(wx, wz, kind, spawnedExtra < 2)) {
        spawnedExtra++;
      }
    }
  }

  // 8. Fully Tiled Ceiling with Circular Oculi Cutouts & Receding Rectangular Panel Light Grid (Images 1, 3, 4)
  {
    const ceilShape = new THREE.Shape();
    ceilShape.moveTo(-halfW - 1, -halfD - 1);
    ceilShape.lineTo(halfW + 1, -halfD - 1);
    ceilShape.lineTo(halfW + 1, halfD + 1);
    ceilShape.lineTo(-halfW - 1, halfD + 1);
    ceilShape.closePath();

    for (const h of ceilingHoles) {
      const hp = new THREE.Path();
      hp.absarc(h.x, h.z, h.r, 0, Math.PI * 2, true);
      ceilShape.holes.push(hp);
    }

    const rawCeil = new THREE.ExtrudeGeometry(ceilShape, { depth: 0.4, bevelEnabled: false });
    rawCeil.rotateX(Math.PI / 2);
    rawCeil.translate(0, ceilY + 0.4, 0);
    const ceilMat = makeTileMat();
    const ceilMesh = new THREE.Mesh(applyWorldBoxUVs(rawCeil), ceilMat);
    ceilingGroup.add(ceilMesh);

    // Rectangular recessed ceiling panel lights (switched OFF into dark frosted acrylic during night!)
    const panelMat = isNight
      ? new THREE.MeshStandardMaterial({
          color: '#1b282e',
          roughness: 0.44,
          metalness: 0.08,
        })
      : new THREE.MeshBasicMaterial({
          color: new THREE.Color(
            timeOfDay === 'sunset'
              ? '#ffd39e'
              : timeOfDay === 'morning'
                ? '#fff0de'
                : mood === 'aquapark'
                  ? '#e6fffb'
                  : '#fff9ea'
          ).multiplyScalar(1.85),
        });
    const cols: number[] = [];
    const colSpan = Math.max(5.6, halfW - 5.2);
    const colCount = Math.max(2, Math.round((colSpan * 2) / 9.6));
    for (let ci = 0; ci < colCount; ci++) {
      const f = colCount === 1 ? 0.5 : ci / (colCount - 1);
      cols.push(snap(-colSpan + f * colSpan * 2));
    }
    const rows: number[] = [];
    const rowSpan = Math.max(4.8, halfD - 4.8);
    const rowCount = Math.max(2, Math.round((rowSpan * 2) / 6.8) + 1);
    for (let ri = 0; ri < rowCount; ri++) {
      const f = rowCount === 1 ? 0.5 : ri / (rowCount - 1);
      rows.push(snap(-rowSpan + f * rowSpan * 2));
    }
    for (const lx of cols) {
      for (const lz of rows) {
        if (ceilingHoles.some((h) => Math.hypot(lx - h.x, lz - h.z) < h.r + 1.8)) continue;
        const panel = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 1.6), panelMat);
        panel.position.set(lx, ceilY - 0.01, lz);
        ceilingGroup.add(panel);
      }
    }
  }

  // 9. Deep Emerald-Turquoise Translucent Pool Water Plane (carved cleanly around the central tub!)
  const waterMeshes: THREE.Mesh[] = [];
  {
    const waterShape = new THREE.Shape();
    waterShape.moveTo(-halfW - 27, -halfD - 27);
    waterShape.lineTo(halfW + 27, -halfD - 27);
    waterShape.lineTo(halfW + 27, halfD + 27);
    waterShape.lineTo(-halfW - 27, halfD + 27);
    waterShape.closePath();

    // Carve out the central bathtub drain footprint so water never clips inside table drain pipes
    const tubFootprint = offsetPolygon(table.outer, 0.45);
    const tubHole = new THREE.Path();
    tubFootprint.forEach((v, i) =>
      i === 0 ? tubHole.moveTo(v.x, v.z) : tubHole.lineTo(v.x, v.z)
    );
    tubHole.closePath();
    waterShape.holes.push(tubHole);

    const waterGeo = new THREE.ShapeGeometry(waterShape, 16);
    waterGeo.rotateX(Math.PI / 2);

    const waterColor =
      timeOfDay === 'sunset'
        ? '#2e7d85'
        : timeOfDay === 'night'
          ? '#1e8ea3'
          : timeOfDay === 'morning'
            ? '#388e91'
            : mood === 'crypt'
              ? '#12595c'
              : mood === 'aquapark'
                ? '#208c87'
                : '#248f8a';
    const waterMat = attachRoomBoundsDarknessShader(
      new THREE.MeshStandardMaterial({
        color: waterColor,
        emissive: isNight ? '#116275' : '#000000',
        emissiveIntensity: isNight ? 0.56 : 0.0,
        transparent: true,
        opacity: 0.68,
        roughness: 0.82,
        metalness: 0.0,
        envMapIntensity: 0.0,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      roomHalfVec,
      sideFadeNSEW,
      true
    );

    const mainWater = new THREE.Mesh(waterGeo, waterMat);
    mainWater.position.y = WATER_Y;
    mainWater.receiveShadow = true;
    envGroup.add(mainWater);
    waterMeshes.push(mainWater);

    // Stage 6 Flooded Ring central overflow well water
    for (const h of table.holes) {
      const wellShape = new THREE.Shape();
      h.forEach((v, i) =>
        i === 0 ? wellShape.moveTo(v.x, v.z) : wellShape.lineTo(v.x, v.z)
      );
      wellShape.closePath();
      const wellGeo = new THREE.ShapeGeometry(wellShape);
      wellGeo.rotateX(Math.PI / 2);
      const wellWater = new THREE.Mesh(wellGeo, waterMat);
      wellWater.position.y = WATER_Y;
      envGroup.add(wellWater);
      waterMeshes.push(wellWater);
    }

    // Underwater perimeter & island pool lamp fixtures illuminating the water from below during night
    if (isNight) {
      const bezelGeo = new THREE.CylinderGeometry(0.24, 0.26, 0.05, 18);
      const lensGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.06, 18);
      const lensMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color('#d2fbff').multiplyScalar(2.35),
      });
      let lampIdx = 0;

      const isClearForNightLamp = (wx: number, wz: number): boolean => {
        if (pointInPolygon(wx, wz, table.outer)) return false;
        if (pointInPolygon(wx, wz, centralDeckPoly)) return false;
        if (Math.abs(wx) < 2.35 && wz > subStepZ - 1.2 && wz < subStepZ + 3.0) return false;
        for (const cb of catwalkBoxes) {
          if (
            wx >= cb.minX - 0.5 &&
            wx <= cb.maxX + 0.5 &&
            wz >= cb.minZ - 0.5 &&
            wz <= cb.maxZ + 0.5
          ) {
            return false;
          }
        }
        for (const col of columnObstacles) {
          if (Math.hypot(wx - col.x, wz - col.z) < col.r + 0.35) return false;
        }
        for (let i = 0; i < lampIdx; i++) {
          if (Math.hypot(wx - nightLampVecs[i].x, wz - nightLampVecs[i].y) < 3.2) return false;
        }
        return true;
      };

      const addNightPoolLamp = (
        wx: number,
        wy: number,
        wz: number,
        wallNormal?: [number, number]
      ): void => {
        if (lampIdx >= NIGHT_LAMP_SLOTS || !isClearForNightLamp(wx, wz)) return;
        nightLampVecs[lampIdx].set(wx, wz);
        lampIdx++;

        const fixture = new THREE.Group();
        fixture.position.set(wx, wy, wz);
        if (wallNormal) {
          // Orient cylinder Y-axis horizontally along inward wall normal `(nx, 0, nz)`
          fixture.quaternion.setFromUnitVectors(
            new THREE.Vector3(0, 1, 0),
            new THREE.Vector3(wallNormal[0], 0, wallNormal[1]).normalize()
          );
        }
        fixture.add(new THREE.Mesh(bezelGeo, chromeMat));
        fixture.add(new THREE.Mesh(lensGeo, lensMat));
        envGroup.add(fixture);
      };

      // A. Perimeter wall underwater sconces (~34cm below waterline, casting upward wall plumes & floor pools)
      const serpInset = serpBaseWave + serpAmpWave + 1.85;
      for (let s = 0; s < 4 && lampIdx < 10; s++) {
        const isNS = s === 0 || s === 1;
        const feat = sidePool[s];
        const span = isNS ? halfW * 2 : halfD * 2;
        const uFracs = [-0.66, -0.24, 0.24, 0.66];
        for (const f of uFracs) {
          if (lampIdx >= 10) break;
          const u = f * (span * 0.5);
          // Skip open center breach on adjacent_room walls & low submerged water tunnel mouth
          if (feat === 'adjacent_room' && Math.abs(u) < span * 0.34) continue;
          if (feat === 'water_tunnels' && Math.abs(u - -span * 0.22) < 2.6) continue;

          const onSerpWall =
            (s === 2 && serpSide < 0) || (s === 3 && serpSide > 0);
          if (onSerpWall) {
            const wx = s === 2 ? -halfW + serpInset : halfW - serpInset;
            addNightPoolLamp(wx, POOL_BOTTOM_Y + 0.035, u);
          } else if (feat === 'vault_arcade') {
            const wx = isNS ? u : s === 2 ? -halfW + 0.85 : halfW - 0.85;
            const wz = isNS ? (s === 0 ? -halfD + 0.85 : halfD - 0.85) : u;
            addNightPoolLamp(wx, POOL_BOTTOM_Y + 0.035, wz);
          } else {
            const nx = s === 2 ? 1 : s === 3 ? -1 : 0;
            const nz = s === 0 ? 1 : s === 1 ? -1 : 0;
            const wx = isNS ? u : (s === 2 ? -halfW : halfW) + nx * 0.04;
            const wz = isNS ? (s === 0 ? -halfD : halfD) + nz * 0.04 : u;
            addNightPoolLamp(wx, WATER_Y - 0.34, wz, [nx, nz]);
          }
        }
      }

      // B. Central billiard-island underwater perimeter floor uplights
      const step = Math.max(1, Math.floor(centralDeckPoly.length / 6));
      for (let i = 0; i < centralDeckPoly.length && lampIdx < NIGHT_LAMP_SLOTS; i += step) {
        const a = centralDeckPoly[i];
        const b = centralDeckPoly[(i + 1) % centralDeckPoly.length];
        const mx = (a.x + b.x) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        const len = Math.hypot(mx, mz) || 1;
        addNightPoolLamp(
          mx + (mx / len) * 0.68,
          POOL_BOTTOM_Y + 0.035,
          mz + (mz / len) * 0.68
        );
      }
    }
  }

  const shadowExtent = Math.hypot(halfW, halfD) * 0.92 + 3.0;

  const lighting =
    timeOfDay === 'sunset'
      ? {
          bgColor: '#4a3040',
          fogColor: '#472c3c',
          fogDensity: 0.0112,
          hemiSky: '#d19aa8',
          hemiGround: '#261420',
          hemiIntensity: 0.72,
          keyColor: '#ffb673',
          keyIntensity: 1.78,
          keyPos,
          shadowExtent,
        }
      : timeOfDay === 'night'
        ? {
            isNight: true,
            bgColor: '#050e12',
            fogColor: '#061116',
            fogDensity: 0.0155,
            hemiSky: '#132730',
            hemiGround: '#103e4a',
            hemiIntensity: 0.16,
            keyColor: '#a8e2f5',
            keyIntensity: 0.56,
            keyPos,
            shadowExtent,
          }
        : timeOfDay === 'morning'
          ? {
              bgColor: '#9ab0b8',
              fogColor: '#95adb5',
              fogDensity: 0.0098,
              hemiSky: '#f2dfd8',
              hemiGround: '#32535c',
              hemiIntensity: 0.8,
              keyColor: '#ffe1bf',
              keyIntensity: 1.56,
              keyPos,
              shadowExtent,
            }
          : mood === 'aquapark'
            ? {
                bgColor: '#2c5c58',
                fogColor: '#2a5955',
                fogDensity: 0.0115,
                hemiSky: '#8ed6c8',
                hemiGround: '#163b3a',
                hemiIntensity: 0.78,
                keyColor: '#e6fff9',
                keyIntensity: 1.35,
                keyPos,
                shadowExtent,
              }
            : mood === 'crypt'
              ? {
                  bgColor: '#173033',
                  fogColor: '#162e30',
                  fogDensity: 0.013,
                  hemiSky: '#8bb5b8',
                  hemiGround: '#0d2224',
                  hemiIntensity: 0.62,
                  keyColor: '#fff2d6',
                  keyIntensity: 1.55,
                  keyPos,
                  shadowExtent,
                }
              : {
                  bgColor: '#7ca3a1',
                  fogColor: '#789e9c',
                  fogDensity: 0.0095,
                  hemiSky: '#dcebe6',
                  hemiGround: '#245250',
                  hemiIntensity: 0.74,
                  keyColor: '#fff0cc',
                  keyIntensity: 1.72,
                  keyPos,
                  shadowExtent,
                };

  return {
    seedCode: formatSeedCode(seed),
    ceilY,
    waterMeshes,
    floatingBalls,
    disposableTextures,
    closeups,
    tileBaseTint,
    tableTileTint,
    lighting,
  };
}
