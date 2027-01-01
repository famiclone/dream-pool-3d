import * as THREE from 'three';
import { offsetPolygon } from './levels';
import { createRng, formatSeedCode } from './procgen';
import {
  createBeachBallTexture,
  getUnderwaterCausticsTexture,
  WORLD_UV_SCALE,
} from './textures';
import type { MenuCloseupShot, TableDef } from './types';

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
  floatingBalls: { mesh: THREE.Mesh; baseX: number; baseZ: number; phase: number }[];
  disposableTextures: THREE.Texture[];
  closeups: MenuCloseupShot[];
  /** Mood overrides for scene lighting & fog so sunlit vs aquapark seeds look authentic */
  lighting: {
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

interface UnderwaterOpticsParams {
  causticsTex: THREE.Texture;
  sunSlope: THREE.Vector2;
  absorbCoeff: THREE.Vector3;
  causticTint: THREE.Color;
  roomBoundsFade?: {
    roomHalf: THREE.Vector2;
    sideFadeNSEW: THREE.Vector4;
  };
}

/** Shared time uniform driving gentle dual-layer animated underwater caustics & refraction. */
const sharedCausticsTimeUniform = { value: 0 };

export function setPoolroomsCausticsTime(elapsedSec: number): void {
  sharedCausticsTimeUniform.value = elapsedSec;
}

/**
 * Attaches lightweight animated underwater optics to tiled floor, submerged steps, deck walls,
 * and columns below `WATER_Y` (2 texture taps total, 0 extra render passes):
 * - refracts crisp tile UVs and directional shadow-map edges by the dual-scrolling wave-slope field
 * - applies Beer-Lambert emerald-turquoise depth absorption + waterline meniscus
 * - projects physical ray-splatted caustics with prismatic fringes strictly outside cast shadows
 */
function attachSubmergedTileOpticsShader<T extends THREE.Material>(
  mat: T,
  params: UnderwaterOpticsParams
): T {
  const hasBounds = Boolean(params.roomBoundsFade);

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uUwCaustics = { value: params.causticsTex };
    shader.uniforms.uUwTime = sharedCausticsTimeUniform;
    shader.uniforms.uUwWaterY = { value: WATER_Y };
    shader.uniforms.uUwSunSlope = { value: params.sunSlope };
    shader.uniforms.uUwAbsorb = { value: params.absorbCoeff };
    shader.uniforms.uUwCausticTint = { value: params.causticTint };

    if (params.roomBoundsFade) {
      shader.uniforms.uRoomHalf = { value: params.roomBoundsFade.roomHalf };
      shader.uniforms.uSideFade = { value: params.roomBoundsFade.sideFadeNSEW };
      shader.uniforms.uPassVoidColor = { value: PASSAGE_VOID_LINEAR };
    }

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPassageWorldPos;')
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
          'uniform sampler2D uUwCaustics;',
          'uniform float uUwTime;',
          'uniform float uUwWaterY;',
          'uniform vec2 uUwSunSlope;',
          'uniform vec3 uUwAbsorb;',
          'uniform vec3 uUwCausticTint;',
          hasBounds
            ? 'uniform vec2 uRoomHalf;\nuniform vec4 uSideFade;\nuniform vec3 uPassVoidColor;'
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
    }

    shader.fragmentShader = frag;
  };

  mat.customProgramCacheKey = () =>
    hasBounds ? 'poolrooms-uw-bounds-v2' : 'poolrooms-uw-tiles-v2';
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

  const causticsTex = getUnderwaterCausticsTexture();
  const beachBallTex = createBeachBallTexture();

  const disposableTextures: THREE.Texture[] = [beachBallTex];
  const closeups: MenuCloseupShot[] = [];

  // Room dimensions snapped to 1.60m (2 tiles)
  const snap = (v: number) => Math.round(v / 1.6) * 1.6;
  const halfW = snap(Math.max(17.6, table.bounds.maxX + randRange(10.4, 13.6)));
  const halfD = snap(Math.max(16.0, table.bounds.maxZ + randRange(9.6, 12.8)));
  const roomH = mood === 'aquapark' ? 9.6 : 10.4; // Ceiling at DECK_Y + roomH (+7.2m or +8.0m)
  const ceilY = DECK_Y + roomH;

  const tileBaseTint =
    mood === 'aquapark' ? '#b7ded6' : mood === 'crypt' ? '#c5d6d6' : '#f0eee6';

  const makeTileMat = () =>
    new THREE.MeshStandardMaterial({
      map: wallTexture,
      color: tileBaseTint,
      roughness: 0.22,
      metalness: 0.05,
    });

  const roomHalfVec = new THREE.Vector2(halfW, halfD);
  const sideFadeNSEW = new THREE.Vector4(8.0, 8.0, 8.0, 8.0);
  const sunSlopeVec = new THREE.Vector2(0.28, 0.31);
  const uwAbsorbVec =
    mood === 'crypt'
      ? new THREE.Vector3(1.52, 0.44, 0.42)
      : mood === 'aquapark'
        ? new THREE.Vector3(1.22, 0.26, 0.28)
        : new THREE.Vector3(1.16, 0.24, 0.26);
  const uwCausticTint = new THREE.Color(
    mood === 'aquapark' ? '#d4fff8' : mood === 'crypt' ? '#c8f5ee' : '#fff6dc'
  );

  const makeSubmergedCapableTileMat = () =>
    attachSubmergedTileOpticsShader(makeTileMat(), {
      causticsTex,
      sunSlope: sunSlopeVec,
      absorbCoeff: uwAbsorbVec,
      causticTint: uwCausticTint,
    });

  const sharedDeckMat = makeSubmergedCapableTileMat();
  const darkVoidMat = new THREE.MeshBasicMaterial({
    color: PASSAGE_VOID_LINEAR,
    side: THREE.DoubleSide,
    fog: false,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: '#c8d4d6',
    roughness: 0.16,
    metalness: 0.88,
  });

  // 1. Deep Sunken Underwater Pool Floor (crisp refracted porcelain tiles + shadow-coupled ray-traced caustics!)
  const poolFloorGeo = applyWorldBoxUVs(
    new THREE.PlaneGeometry(halfW * 2 + 44, halfD * 2 + 44, 16, 16).rotateX(-Math.PI / 2)
  );
  poolFloorGeo.translate(0, POOL_BOTTOM_Y, 0);
  const poolFloorMat = attachSubmergedTileOpticsShader(
    new THREE.MeshStandardMaterial({
      map: wallTexture,
      color: tileBaseTint,
      roughness: 0.28,
      metalness: 0.04,
    }),
    {
      causticsTex,
      sunSlope: sunSlopeVec,
      absorbCoeff: uwAbsorbVec,
      causticTint: uwCausticTint,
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
  const islandMargin = randRange(2.1, 3.0);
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

  // Pick which 4 perimeter sides get which signature Poolrooms architectural set-pieces!
  // Sides: 0 = North (-Z), 1 = South (+Z), 2 = West (-X), 3 = East (+X)
  type SideFeature = 'slides' | 'vault_arcade' | 'sun_windows' | 'water_tunnels';
  const sidePool: SideFeature[] =
    mood === 'aquapark'
      ? ['slides', 'water_tunnels', 'vault_arcade', 'water_tunnels']
      : mood === 'crypt'
        ? ['vault_arcade', 'water_tunnels', 'sun_windows', 'slides']
        : ['sun_windows', 'water_tunnels', 'vault_arcade', 'slides'];

  // Deterministic shuffle of the 4 sides
  for (let i = sidePool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [sidePool[i], sidePool[j]] = [sidePool[j], sidePool[i]];
  }

  const fadeDistForFeature = (f: SideFeature): number =>
    f === 'vault_arcade' ? 12.6 : f === 'slides' ? 8.0 : f === 'water_tunnels' ? 6.6 : 8.5;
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
  const catwalkSides = [0, 1, 2, 3].filter((s) => sidePool[s] !== 'slides' && sidePool[s] !== 'vault_arcade');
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
    }
    cwShape.closePath();
    extrudeDeckShape(cwShape, DECK_Y - 0.003);
  }

  // Serpentine wavy tiled perimeter promenade + submerged underwater wavy shelf along one side (Image 2!)
  const serpSide = chance(0.5) ? -1 : 1;
  const serpShape = new THREE.Shape();
  const serpBaseX = serpSide * halfW;
  const serpInward = -serpSide;
  serpShape.moveTo(serpBaseX, -halfD);
  const wavePts: THREE.Vector2[] = [];
  const waveSteps = 10;
  for (let i = 0; i <= waveSteps; i++) {
    const t = i / waveSteps;
    const z = -halfD + t * (halfD * 2);
    const wave = 3.2 + Math.sin(t * Math.PI * 3 + rng() * 1.5) * 1.45;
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

  // 5. Helical Tiled Spiral Staircase Wrapped Around Thick Round Column + Ceiling Oculus (Image 1!)
  {
    const colQuadrantX = -serpSide;
    const colX = snap(colQuadrantX * randRange(table.bounds.maxX + 4.6, halfW - 4.8));
    const colZ = snap((chance(0.5) ? -1 : 1) * randRange(4.8, halfD - 5.2));
    const colR = 1.28; // Circumference ~8.04m = 10 exact 0.80m tiles!
    const oculusR = 3.55;
    ceilingHoles.push({ x: colX, z: colZ, r: oculusR });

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

    // Cantilevered white tiled spiral treads rising from underwater up to the ceiling oculus!
    const stepMat = new THREE.MeshStandardMaterial({
      color: '#f2f0e8',
      roughness: 0.28,
      metalness: 0.04,
    });
    occMats.push({ mat: stepMat, baseOpacity: 1.0 });

    const totalSteps = 21;
    const startY = WATER_Y - 0.52; // Bottom 3 steps visibly submerged underwater!
    const endY = ceilY - 0.12;
    const startAngle = rng() * Math.PI * 2;
    const spinDir = chance(0.5) ? 1 : -1;

    // Reusable wedge tread geometry
    const treadShape = new THREE.Shape();
    const innerR = colR - 0.08;
    const outerR = oculusR - 0.22;
    const halfAng = 0.145;
    treadShape.moveTo(Math.cos(-halfAng) * innerR, Math.sin(-halfAng) * innerR);
    treadShape.lineTo(Math.cos(-halfAng) * outerR, Math.sin(-halfAng) * outerR);
    treadShape.absarc(0, 0, outerR, -halfAng, halfAng, false);
    treadShape.lineTo(Math.cos(halfAng) * innerR, Math.sin(halfAng) * innerR);
    treadShape.closePath();

    const treadGeo = new THREE.ExtrudeGeometry(treadShape, {
      depth: 0.22,
      bevelEnabled: false,
      curveSegments: 8,
    });
    treadGeo.rotateX(Math.PI / 2);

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
        color: mood === 'crypt' ? '#102426' : '#fff9e8',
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
  const roundColCount = 2 + Math.floor(rng() * 2);
  for (let i = 0; i < roundColCount; i++) {
    const cx = snap((i % 2 === 0 ? 1 : -1) * randRange(table.bounds.maxX + 5.0, halfW - 3.6));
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
    registerOccludable(cx - r, cx + r, cz - r, cz + r, [{ mat: cMat, baseOpacity: 1.0 }]);
  }

  const floatingBalls: { mesh: THREE.Mesh; baseX: number; baseZ: number; phase: number }[] = [];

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

    const wallMat = makeTileMat();
    const fadeWallMat = attachPassageDarknessShader(
      new THREE.MeshStandardMaterial({
        map: wallTexture,
        color: tileBaseTint,
        roughness: 0.22,
        metalness: 0.05,
      }),
      wallOrigin,
      wallOutDir,
      sideFadeDist
    );
    const fadeWallBackMat = attachPassageDarknessShader(
      new THREE.MeshStandardMaterial({
        map: wallTexture,
        color: tileBaseTint,
        roughness: 0.24,
        metalness: 0.05,
        side: THREE.BackSide,
      }),
      wallOrigin,
      wallOutDir,
      sideFadeDist
    );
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
      // IMAGES 3 & 4: Waterpark Slide Tubes + Recessed Dark Stairwell Alcove!
      const isRainbow = chance(0.45);
      const slideCount = isRainbow ? 5 : 3;
      const slideSpacing = isRainbow ? 1.85 : 2.15;
      const slideGroupOffset = -spanLen * 0.16;
      const tubeR = isRainbow ? 0.78 : 0.92;

      const s = baseRectShape();
      const holeY = isRainbow
        ? WATER_Y - wallBottom + 5.2
        : WATER_Y - wallBottom + 1.45;

      // Carve circular slide exit holes + a rectangular stairwell opening on the right!
      for (let i = 0; i < slideCount; i++) {
        const u = slideGroupOffset + (i - (slideCount - 1) / 2) * slideSpacing;
        const h = new THREE.Path();
        h.absarc(u, holeY, tubeR * 0.95, 0, Math.PI * 2, true);
        s.holes.push(h);
      }

      const stairU = spanLen * 0.27;
      const stairW = 4.4;
      const stairOpenH = 5.4;
      const stairFloorLocal = DECK_Y - wallBottom;
      if (stairU + stairW * 0.5 < spanLen * 0.46) {
        const sh = new THREE.Path();
        sh.moveTo(stairU - stairW * 0.5, stairFloorLocal);
        sh.lineTo(stairU - stairW * 0.5, stairFloorLocal + stairOpenH);
        sh.lineTo(stairU + stairW * 0.5, stairFloorLocal + stairOpenH);
        sh.lineTo(stairU + stairW * 0.5, stairFloorLocal);
        sh.closePath();
        s.holes.push(sh);

        // Build enclosed tiled stairwell shaft + upper hallway fading smoothly into darkness (Images 3 & ref 4!)
        const shaftDepth = 13.6;
        const stepCount = 13;
        const stepRise = 0.3;
        const stepRun = 0.48;
        const topLandingY = DECK_Y + stepCount * stepRise;
        const shaftCeilY = Math.max(DECK_Y + stairOpenH + 0.2, topLandingY + 2.4);
        const shaftH = shaftCeilY - (DECK_Y - 0.2);

        // Tiled stairwell walls & ceiling (BackSide enclosure open toward the main room)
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

        // Full-width solid tiled stair treads & risers smoothly darkening upward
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

        // Tiled upper hallway landing floor extending deep past full-black threshold behind the top step
        const landStart = -wallThick + 0.1 - (stepCount - 0.5) * stepRun;
        const landLen = Math.max(4.0, shaftDepth + wallThick + landStart);
        const landGeo = new THREE.BoxGeometry(stairW + 0.06, 0.4, landLen, 2, 1, 6);
        landGeo.translate(stairU, topLandingY - 0.204, landStart - landLen * 0.5);
        addFadedTiledWorldMesh(landGeo, false);

        // Little blue pool safety plaque on the pillar next to the stairs (Image 3!)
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

        // Clear close-up of recessed ascending tiled stairwell doorway & steps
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

      // Build glossy 3D waterslide tubes / chutes protruding into the natatorium!
      const slideGroup = new THREE.Group();
      slideGroup.position.set(wallX, 0, wallZ);
      slideGroup.rotation.y = wallRotY;

      const rainbowColors = ['#2d4a28', '#1fa85d', '#b8cf6e', '#3abcc4', '#464a8c'];
      for (let i = 0; i < slideCount; i++) {
        const u = slideGroupOffset + (i - (slideCount - 1) / 2) * slideSpacing;
        const slideColor = isRainbow ? rainbowColors[i % rainbowColors.length] : '#17b3bc';
        const slideMat = registerMat(
          new THREE.MeshPhysicalMaterial({
            color: slideColor,
            roughness: 0.14,
            metalness: 0.04,
            clearcoat: 0.95,
            clearcoatRoughness: 0.08,
            side: THREE.DoubleSide,
          })
        );

        const worldHoleY = wallBottom + holeY;

        if (!isRainbow) {
          // Image 3: 3 Giant Cyan Cylindrical Slide Mouths curving deep back into smooth full-radiance darkness!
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
                roughness: 0.14,
                metalness: 0.04,
                clearcoat: 0.95,
                clearcoatRoughness: 0.08,
                side: THREE.DoubleSide,
              }),
              wallOrigin,
              wallOutDir,
              4.2
            )
          );
          const tube = new THREE.Mesh(tubeGeo, fadeSlideMat);
          tube.castShadow = true;
          slideGroup.add(tube);

          // Lower extended half-cylinder splash lip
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
          slideGroup.add(lip);

          // Deep end-cap at z = -5.75 (1.55m past 0.000 full-black threshold)
          const throatCap = new THREE.Mesh(
            new THREE.CircleGeometry(tubeR * 1.02, 20),
            wallVoidMat
          );
          throatCap.position.set(u, worldHoleY + 1.85, -5.75);
          slideGroup.add(throatCap);
        } else {
          // Image 4: 5 Parallel Multi-Colored Open U-Trough Slides + deep dark tunnel barrels!
          const collar = new THREE.Mesh(
            new THREE.TorusGeometry(tubeR * 0.94, 0.12, 12, 24),
            slideMat
          );
          collar.position.set(u, worldHoleY, 0.08);
          slideGroup.add(collar);

          const tunnelLen = 5.8;
          const tunGeo = new THREE.CylinderGeometry(
            tubeR * 0.92,
            tubeR * 0.92,
            tunnelLen,
            22,
            8,
            true
          );
          tunGeo.rotateX(Math.PI / 2);
          tunGeo.translate(u, worldHoleY, 0.08 - tunnelLen * 0.5);
          const fadeTunMat = registerMat(
            attachPassageDarknessShader(
              new THREE.MeshStandardMaterial({
                color: slideColor,
                roughness: 0.25,
                side: THREE.BackSide,
              }),
              wallOrigin,
              wallOutDir,
              4.2
            )
          );
          slideGroup.add(new THREE.Mesh(tunGeo, fadeTunMat));

          const throatCap = new THREE.Mesh(
            new THREE.CircleGeometry(tubeR * 0.94, 20),
            wallVoidMat
          );
          throatCap.position.set(u, worldHoleY, 0.08 - tunnelLen + 0.05);
          slideGroup.add(throatCap);

          // Sloped glossy half-pipe chute running from top hole down to water surface!
          const dy = worldHoleY - 0.5 - (WATER_Y + 0.18);
          const dz = 5.4;
          const chuteLen = Math.hypot(dy, dz);
          const chuteGeo = new THREE.CylinderGeometry(
            tubeR * 0.92,
            tubeR * 0.92,
            chuteLen,
            18,
            1,
            true,
            Math.PI * 0.5,
            Math.PI
          );
          // Orient open trough facing upward along the slope
          chuteGeo.rotateY(Math.PI);
          const chute = new THREE.Mesh(chuteGeo, slideMat);
          chute.position.set(u, WATER_Y + 0.18 + dy * 0.5, dz * 0.5);
          chute.rotation.x = -Math.atan2(dz, dy);
          chute.castShadow = true;
          slideGroup.add(chute);
        }
      }

      envGroup.add(slideGroup);

      // Clear close-up framing the waterslide tube mouths / colored chutes above the pool water
      if (!isRainbow) {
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
        const slCam = wallToWorld(slideGroupOffset + 2.1, WATER_Y + 2.15, 8.2);
        const slLook = wallToWorld(slideGroupOffset - 0.6, WATER_Y + 1.85, 2.4);
        closeups.push({
          kind: 'passage',
          camPos: slCam,
          lookAt: slLook,
          fov: 36,
          drift: [0, 0.025, 0],
        });
      }

      // 2 floating striped beach balls bobbing near the slide splash zone (Image 4!)
      const ballMat = new THREE.MeshPhysicalMaterial({
        map: beachBallTex,
        roughness: 0.16,
        clearcoat: 0.9,
      });
      const bGeo = new THREE.SphereGeometry(0.54, 24, 18);
      for (let b = 0; b < 2; b++) {
        const localU = slideGroupOffset + (b === 0 ? -1.9 : 2.2);
        const localZ = 4.2 + b * 1.4;
        const wx = wallX + inX * localZ + (isNS ? localU : 0);
        const wz = wallZ + inZ * localZ + (!isNS ? localU : 0);
        // Only place if safely outside central deck
        if (
          Math.abs(wx) > table.bounds.maxX + 2.8 ||
          Math.abs(wz) > table.bounds.maxZ + 2.8
        ) {
          const bm = new THREE.Mesh(bGeo, ballMat);
          bm.position.set(wx, WATER_Y + 0.36, wz);
          bm.rotation.set(rng() * 0.5, rng() * Math.PI, rng() * 0.4);
          bm.castShadow = true;
          envGroup.add(bm);
          floatingBalls.push({ mesh: bm, baseX: wx, baseZ: wz, phase: rng() * Math.PI * 2 });
          const fbIdx = floatingBalls.length - 1;
          // Clear close-up of the whole floating striped beach ball bobbing on the turquoise water
          const toCenterLen = Math.hypot(wx, wz) || 1;
          const dirX = -wx / toCenterLen;
          const dirZ = -wz / toCenterLen;
          const sideSign = b === 0 ? 1 : -1;
          const rotAng = sideSign * 0.55;
          const rx = dirX * Math.cos(rotAng) - dirZ * Math.sin(rotAng);
          const rz = dirX * Math.sin(rotAng) + dirZ * Math.cos(rotAng);
          const dist = 2.85;
          // Offset lookAt so the whole beach ball sits cleanly to the side of the center menu card
          const rightX = -rz;
          const rightZ = rx;
          closeups.push({
            kind: 'beach_ball',
            camPos: [wx + rx * dist, WATER_Y + 1.28, wz + rz * dist],
            lookAt: [
              wx + rightX * sideSign * 0.52,
              WATER_Y + 0.28,
              wz + rightZ * sideSign * 0.52,
            ],
            fov: 34,
            drift: [-rx * 0.032, 0.006, -rz * 0.032],
            floatingBallIdx: fbIdx,
          });
        }
      }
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

      const glowColor = mood === 'aquapark' ? '#c8fff7' : '#fff6dc';
      const winGlowMat = registerMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(glowColor).multiplyScalar(2.1),
        })
      );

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
        const pane = new THREE.Mesh(new THREE.PlaneGeometry(winR * 2.1, 6.2), winGlowMat);
        pane.position.set(u, wallBottom + winSillLocal + 2.8, -1.02);
        sunGroup.add(pane);

        // Soft volumetric slanting sunbeam shaft anchored inside the arched window opening
        const beam = new THREE.Mesh(new THREE.PlaneGeometry(winR * 2.0, beamHeight), beamMat);
        beam.position.set(u, beamCenterY, beamCenterZ);
        beam.rotation.x = beamTiltX;
        sunGroup.add(beam);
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

    // Rectangular recessed ceiling panel lights in clean perspective rows (Images 3 & 4)
    const panelColor = mood === 'aquapark' ? '#e6fffb' : '#fff9ea';
    const panelMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(panelColor).multiplyScalar(1.85),
    });
    const cols = [-7.2, 7.2];
    const rows = [-11.2, -4.8, 1.6, 8.0];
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
    waterShape.moveTo(-halfW - 21, -halfD - 21);
    waterShape.lineTo(halfW + 21, -halfD - 21);
    waterShape.lineTo(halfW + 21, halfD + 21);
    waterShape.lineTo(-halfW - 21, halfD + 21);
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
      mood === 'crypt' ? '#12595c' : mood === 'aquapark' ? '#208c87' : '#248f8a';
    const waterMat = attachRoomBoundsDarknessShader(
      new THREE.MeshPhysicalMaterial({
        color: waterColor,
        transparent: true,
        opacity: 0.68,
        roughness: 0.06,
        metalness: 0.12,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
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
  }

  const shadowExtent = Math.max(halfW, halfD) + 2.5;

  const lighting =
    mood === 'aquapark'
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
    lighting,
  };
}
