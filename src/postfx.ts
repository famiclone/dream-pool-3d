import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

/**
 * Unified Analog VHS Composite & Magnetic Tape Signal Shader:
 * 1. Composites UI/OSD fonts (`tUi`) onto the 3D scene (`tDiffuse`) with camcorder
 *    zoom-lens radial chromatic dispersion (`uTape`).
 * 2. Resolution-independent moderate YCbCr VHS bandwidth blur (`uBlur` in virtual
 *    920x560 broadcast space): softens razor-sharp digital CG edges into smooth
 *    analog video while keeping ball numbers & OSD fonts crisp and readable, paired
 *    with authentic wide horizontal color-under (`~40 TVL`) chroma bleed.
 * 3. Physical VHS Magnetic Tape characteristics (`uTape`):
 *    - Right-ward FM luminance demodulator overshoot/undershoot edge ghosting ("VHS halo")
 *    - Magnetic tape lifted black pedestal, warm highlight roll-off, and subtle desaturation
 *    - Soft camcorder optical corner vignette & rare micro oxide-dropout flecks
 * 4. Softened NTSC Composite Video (`CVBS`) dot-crawl & rainbow cross-color (`uComposite`).
 * 5. Black-keyed VHS static video sample (`tVhs`, `uMix`) + synchronized tracking distortion (`uDistort`).
 * 6. Curved CRT/NTSC Moiré (`uMoire`) & animated magnetic-tape grain (`uNoise`).
 */
const VhsSampleCompositeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tUi: { value: null as THREE.Texture | null },
    tVhs: { value: null as THREE.Texture | null },
    uUiActive: { value: 0.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0.0 },
    uBlur: { value: 1.0 },
    uTape: { value: 1.0 },
    uComposite: { value: 0.85 },
    uMoire: { value: 0.75 },
    uNoise: { value: 0.036 },
    uMix: { value: 0.0 },
    uDistort: { value: 0.0 },
    uFlipX: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tUi;
    uniform sampler2D tVhs;
    uniform float uUiActive;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uBlur;
    uniform float uTape;
    uniform float uComposite;
    uniform float uMoire;
    uniform float uNoise;
    uniform float uMix;
    uniform float uDistort;
    uniform float uFlipX;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 rgb2ycbcr(vec3 c) {
      float y = dot(c, vec3(0.299, 0.587, 0.114));
      float cb = (c.b - y) * 0.564;
      float cr = (c.r - y) * 0.713;
      return vec3(y, cb, cr);
    }

    vec3 ycbcr2rgb(vec3 ycc) {
      return vec3(
        ycc.x + 1.403 * ycc.z,
        ycc.x - 0.344 * ycc.y - 0.714 * ycc.z,
        ycc.x + 1.773 * ycc.y
      );
    }

    vec3 rgb2yiq(vec3 c) {
      return vec3(
        dot(c, vec3(0.299, 0.587, 0.114)),
        dot(c, vec3(0.5959, -0.2746, -0.3213)),
        dot(c, vec3(0.2115, -0.5227, 0.3112))
      );
    }

    vec3 yiq2rgb(vec3 yiq) {
      return vec3(
        yiq.x + 0.956 * yiq.y + 0.619 * yiq.z,
        yiq.x - 0.272 * yiq.y - 0.647 * yiq.z,
        yiq.x - 1.106 * yiq.y + 1.703 * yiq.z
      );
    }

    vec3 sampleScenePlusUi(vec2 uv) {
      vec2 cuv = clamp(uv, 0.001, 0.999);
      vec3 scene = texture2D(tDiffuse, cuv).rgb;
      if (uUiActive > 0.5) {
        vec4 ui = texture2D(tUi, cuv);
        scene = mix(scene, ui.rgb, ui.a);
      }
      return scene;
    }

    // Camcorder zoom-lens radial chromatic dispersion across scene + OSD
    vec3 sampleRawComposite(vec2 uv) {
      if (uTape <= 0.001) {
        return sampleScenePlusUi(uv);
      }
      vec2 fromCenter = uv - 0.5;
      float r2 = dot(fromCenter, fromCenter);
      vec2 caShift = fromCenter * (0.0042 + 0.0065 * r2) * uTape;
      float r = sampleScenePlusUi(uv + caShift).r;
      float g = sampleScenePlusUi(uv).g;
      float b = sampleScenePlusUi(uv - caShift * 1.1).b;
      return vec3(r, g, b);
    }

    vec3 sampleAnalogVhs(vec2 uv, float extraChromaShift) {
      if (uBlur <= 0.001 && uTape <= 0.001 && extraChromaShift <= 0.0002) {
        return sampleRawComposite(uv);
      }

      // Resolution-independent virtual VHS bandwidth grid (~920x560) so blur stays
      // right in the sweet spot (softening sharp CG edges without blurring out text) on all screens
      vec2 vpx = vec2(1.0 / 920.0, 1.0 / 560.0);

      // 1. Moderate 7-tap Gaussian composite luminance softness
      float lx1 = 0.95 * vpx.x * uBlur;
      float lx2 = 2.05 * vpx.x * uBlur;
      float ly1 = 0.85 * vpx.y * uBlur;

      vec3 c0  = sampleRawComposite(uv);
      vec3 cL1 = sampleRawComposite(uv - vec2(lx1, 0.0));
      vec3 cR1 = sampleRawComposite(uv + vec2(lx1, 0.0));
      vec3 cL2 = sampleRawComposite(uv - vec2(lx2, 0.0));
      vec3 cR2 = sampleRawComposite(uv + vec2(lx2, 0.0));
      vec3 cU1 = sampleRawComposite(uv + vec2(0.0, ly1));
      vec3 cD1 = sampleRawComposite(uv - vec2(0.0, ly1));

      float yCenter = rgb2ycbcr(c0).x;
      float yBlur = rgb2ycbcr(
        c0 * 0.28 +
        (cL1 + cR1) * 0.18 +
        (cL2 + cR2) * 0.09 +
        (cU1 + cD1) * 0.09
      ).x;

      // 2. Signature VHS right-ward FM luminance edge ghosting / overshoot halo
      if (uTape > 0.001) {
        float yLead = rgb2ycbcr(sampleRawComposite(uv - vec2(2.4 * vpx.x, 0.0))).x;
        float yLag  = rgb2ycbcr(sampleRawComposite(uv - vec2(4.6 * vpx.x, 0.0))).x;
        float fmGhost = (yLead - yLag) * 0.17 * uTape * clamp(uBlur, 0.25, 1.0);
        yBlur += fmGhost;
      }

      // 3. Low-bandwidth VHS color-under horizontal chroma bleed scaling cleanly with uBlur
      float cx = 3.6 * vpx.x * uBlur + extraChromaShift * 0.45;
      float cy = 1.05 * vpx.y * uBlur;
      float delay = 1.9 * vpx.x * uBlur;
      vec2 cuv = uv - vec2(delay, 0.0);

      vec2 cc0 = rgb2ycbcr(sampleRawComposite(cuv)).yz;
      vec2 cc1 = rgb2ycbcr(sampleRawComposite(cuv - vec2(cx, 0.0))).yz;
      vec2 cc2 = rgb2ycbcr(sampleRawComposite(cuv + vec2(cx, 0.0))).yz;
      vec2 cc3 = rgb2ycbcr(sampleRawComposite(cuv - vec2(cx * 2.1, 0.0))).yz;
      vec2 cc4 = rgb2ycbcr(sampleRawComposite(cuv + vec2(cx * 2.1, 0.0))).yz;
      vec2 ccU = rgb2ycbcr(sampleRawComposite(cuv + vec2(0.0, cy))).yz;
      vec2 ccD = rgb2ycbcr(sampleRawComposite(cuv - vec2(0.0, cy))).yz;

      vec2 chroma =
        cc0 * 0.24 +
        (cc1 + cc2) * 0.19 +
        (cc3 + cc4) * 0.11 +
        (ccU + ccD) * 0.08;

      float finalY = mix(yCenter, yBlur, clamp(uBlur, 0.0, 1.0));
      vec3 outRgb = ycbcr2rgb(vec3(finalY, chroma));

      if (extraChromaShift > 0.0003) {
        float rShift = sampleRawComposite(vec2(uv.x + extraChromaShift, uv.y)).r;
        float bShift = sampleRawComposite(vec2(uv.x - extraChromaShift * 1.15, uv.y)).b;
        outRgb = mix(outRgb, vec3(rShift, outRgb.g, bShift), 0.55);
      }

      return outRgb;
    }

    /**
     * Soft NTSC Composite Video (CVBS) dot-crawl & rainbow cross-color fringing
     * without re-sharpening edges (so edges retain their natural VHS analog softness).
     */
    vec3 applyCompositeCvbs(vec2 uv, vec3 vhsRgb) {
      if (uComposite <= 0.001) {
        return vhsRgb;
      }

      float stepX = 1.0 / 920.0;
      float stepY = 1.0 / 560.0;

      vec3 sM2 = rgb2yiq(sampleRawComposite(uv - vec2(2.0 * stepX, 0.0)));
      vec3 sM1 = rgb2yiq(sampleRawComposite(uv - vec2(stepX, 0.0)));
      vec3 s0  = rgb2yiq(sampleRawComposite(uv));
      vec3 sP1 = rgb2yiq(sampleRawComposite(uv + vec2(stepX, 0.0)));
      vec3 sP2 = rgb2yiq(sampleRawComposite(uv + vec2(2.0 * stepX, 0.0)));
      float yUp = rgb2yiq(sampleRawComposite(uv + vec2(0.0, stepY))).x;

      float lineParity = mod(floor(vUv.y * 480.0), 2.0);
      float fieldCrawl = mod(floor(uTime * 20.0), 2.0);
      float phi0 = vUv.x * 920.0 * 1.5707963 + (lineParity + fieldCrawl) * 3.14159265;
      float c0 = cos(phi0);
      float sn0 = sin(phi0);

      float cModM2 = sM2.y * (-c0)  + sM2.z * (-sn0);
      float cModM1 = sM1.y * ( sn0) + sM1.z * (-c0);
      float cMod0  = s0.y  * ( c0)  + s0.z  * ( sn0);
      float cModP1 = sP1.y * (-sn0) + sP1.z * ( c0);
      float cModP2 = sP2.y * (-c0)  + sP2.z * (-sn0);

      float dotCrawl = (cModM2 + 2.0 * cModM1 + 2.0 * cMod0 + 2.0 * cModP1 + cModP2) * 0.125;

      float crossI = 0.25 * (
        sM2.x * (-c0) + 2.0 * sM1.x * ( sn0) + 2.0 * s0.x * c0 + 2.0 * sP1.x * (-sn0) + sP2.x * (-c0)
      );
      float crossQ = 0.25 * (
        sM2.x * (-sn0) + 2.0 * sM1.x * (-c0) + 2.0 * s0.x * sn0 + 2.0 * sP1.x * c0 + sP2.x * (-sn0)
      );

      float combWeight = clamp(abs(s0.x - yUp) * 3.5 + 0.35, 0.35, 1.0);

      vec3 baseYiq = rgb2yiq(vhsRgb);
      baseYiq.x += dotCrawl * 0.42 * uComposite;
      baseYiq.y += crossI * 0.58 * combWeight * uComposite;
      baseYiq.z += crossQ * 0.58 * combWeight * uComposite;

      return yiq2rgb(baseYiq);
    }

    /**
     * Physical VHS Magnetic Tape Tone Curve, Camcorder Vignette & Rare Oxide Dropouts.
     */
    vec3 applyVhsTapeGrade(vec2 uv, vec3 col) {
      if (uTape <= 0.001) {
        return col;
      }

      // 1. Subtle analog tape saturation warmth & slight highlight knee roll-off
      vec3 ycc = rgb2ycbcr(col);
      ycc.yz *= mix(1.0, 0.90, uTape);
      // Warm nostalgic shift toward slightly creamy-amber highs and cool magnetic shadows
      float shadowMask = 1.0 - smoothstep(0.0, 0.45, ycc.x);
      ycc.y += 0.008 * shadowMask * uTape;
      ycc.z += 0.005 * (1.0 - shadowMask) * uTape;
      // Lifted magnetic tape black pedestal (never pure 0.000 digital black) + soft highlight shoulder
      float liftedY = 0.026 + ycc.x * 0.948;
      liftedY = liftedY / (1.0 + 0.05 * liftedY * liftedY);
      ycc.x = mix(ycc.x, liftedY, uTape);
      vec3 outCol = ycbcr2rgb(ycc);

      // 2. Camcorder zoom-lens corner vignette
      vec2 d = uv - 0.5;
      float vig = 1.0 - dot(d, d) * 0.42 * uTape;
      outCol *= clamp(vig, 0.65, 1.0);

      // 3. Rare 1-scanline horizontal magnetic oxide dropout specks
      float fieldTick = floor(uTime * 24.0);
      float rowId = floor(uv.y * 420.0);
      float segId = floor(uv.x * 26.0 + hash12(vec2(rowId, fieldTick)) * 7.0);
      float dropRoll = hash12(vec2(rowId * 1.37 + segId * 13.1, fieldTick));
      if (dropRoll > 0.99985) {
        float streakProfile = sin(fract(uv.x * 26.0) * 3.14159);
        outCol = mix(outCol, vec3(0.92, 0.91, 0.88), streakProfile * 0.55 * uTape);
      }

      return outCol;
    }

    void main() {
      vec2 sceneUv = vUv;
      vec3 cleanVhs = vec3(0.0);
      float keyMask = 0.0;
      float rowEnergy = 0.0;

      // Gentle analog helical-head horizontal wave (~0.3px) when VHS tape signal is active
      if (uTape > 0.001) {
        float subtleWave = sin(vUv.y * 38.0 + uTime * 4.2) * 0.00028 * uTape;
        float headSwitch = smoothstep(0.035, 0.0, vUv.y) * sin(uTime * 28.0 + vUv.y * 190.0) * 0.0032 * uTape;
        sceneUv.x += subtleWave + headSwitch;
      }

      // Triggered VHS static video sample + synchronized tracking picture & font distortion
      if (uMix > 0.001) {
        float sx = uFlipX > 0.5 ? 1.0 - vUv.x : vUv.x;
        vec2 sampleUv = vec2(sx, vUv.y);
        vec3 vhs = texture2D(tVhs, sampleUv).rgb;

        vec3 rowA = texture2D(tVhs, vec2(0.22, vUv.y)).rgb;
        vec3 rowB = texture2D(tVhs, vec2(0.50, vUv.y)).rgb;
        vec3 rowC = texture2D(tVhs, vec2(0.78, vUv.y)).rgb;
        float eA = max(rowA.r, max(rowA.g, rowA.b));
        float eB = max(rowB.r, max(rowB.g, rowB.b));
        float eC = max(rowC.r, max(rowC.g, rowC.b));
        rowEnergy = smoothstep(0.12, 0.55, (eA + eB + eC) * 0.3333);

        float peak = max(vhs.r, max(vhs.g, vhs.b));
        keyMask = smoothstep(0.11, 0.35, peak) * uMix;
        cleanVhs = max(vec3(0.0), (vhs - 0.11) / 0.89);

        if (uDistort > 0.001) {
          float d = uDistort * uMix;
          float tick = floor(uTime * 30.0);

          float vHop = (step(0.70, hash12(vec2(tick, 4.1))) - 0.5) * 0.015 * d;
          sceneUv.y += vHop;

          float topFlag = exp(-(1.0 - vUv.y) * 8.0) * sin(uTime * 23.0) * 0.032 * d;

          float lineNoise = hash12(vec2(floor(vUv.y * 260.0), tick)) - 0.5;
          float waveTear = sin(vUv.y * 24.0 + uTime * 34.0) * 0.016 * d * (0.28 + rowEnergy);
          float barTear = (lineNoise * 0.085 + (eA - eC) * 0.05) * rowEnergy * d;
          float localPull = (cleanVhs.r - cleanVhs.b) * 0.026 * keyMask * uDistort;

          sceneUv.x += topFlag + waveTear + barTear + localPull;
          sceneUv = clamp(sceneUv, vec2(0.001), vec2(0.999));
        }
      }

      float chromaShift = (0.0025 + 0.013 * rowEnergy) * uDistort * uMix;
      vec3 baseCol = sampleAnalogVhs(sceneUv, chromaShift);
      baseCol = applyCompositeCvbs(sceneUv, baseCol);
      baseCol = applyVhsTapeGrade(vUv, baseCol);

      // Screen-blend the black-keyed VHS static sample over the analog-blurred scene + fonts
      vec3 outCol = 1.0 - (1.0 - baseCol) * (1.0 - cleanVhs * keyMask);

      // Curved NTSC 3.58 MHz diagonal chroma-subcarrier herring-bone & CRT shadow-mask moiré
      if (uMoire > 0.001) {
        vec2 centered = vUv - 0.5;
        float r2 = dot(centered, centered);
        vec2 crtUv = centered * (1.0 + 0.16 * r2) + 0.5;

        float diagA = sin(
          (crtUv.x * 196.0 + crtUv.y * 148.0) * 3.14159 +
          sin(crtUv.y * 19.0) * 1.35 +
          uTime * 1.8
        );
        float diagB = sin(
          (crtUv.x * 189.0 - crtUv.y * 141.0) * 3.14159 +
          cos(crtUv.x * 15.0) * 1.15 -
          uTime * 1.25
        );
        float herringBone = diagA * 0.68 + diagB * 0.32;

        float scanline = sin(crtUv.y * 480.0 * 3.14159);
        float triadPhase = crtUv.x * 720.0 * 3.14159 * 1.035;
        vec3 shadowMask = vec3(
          sin(triadPhase),
          sin(triadPhase + 2.0944),
          sin(triadPhase + 4.1888)
        );

        float luma = dot(outCol, vec3(0.299, 0.587, 0.114));
        float midWeight = 0.55 + 0.45 * (1.0 - abs(luma * 2.0 - 1.0));

        outCol += herringBone * 0.016 * uMoire * midWeight;
        outCol *= 1.0 - (0.5 - 0.5 * scanline) * 0.034 * uMoire;
        outCol += shadowMask * 0.013 * uMoire * (0.4 + 0.6 * luma);
      }

      // Animated analog magnetic-tape / film grain
      float effectiveNoise = uNoise + 0.038 * uDistort * uMix;
      if (effectiveNoise > 0.0005) {
        vec2 seed = gl_FragCoord.xy + vec2(fract(uTime * 17.31) * 413.0, fract(uTime * 29.17) * 527.0);
        float grain = hash12(seed) - 0.5;
        float luma = dot(outCol, vec3(0.299, 0.587, 0.114));
        float weight = mix(1.0, 0.55, smoothstep(0.65, 1.0, luma));
        outCol += grain * effectiveNoise * weight;
      }

      gl_FragColor = vec4(clamp(outCol, 0.0, 1.0), 1.0);
    }
  `,
};

export class PostFXPipeline {
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private vhsSamplePass: ShaderPass;
  private vhsEnabled = true;
  private fallbackBlackTex: THREE.DataTexture;
  private fallbackClearTex: THREE.DataTexture;
  private renderSize = new THREE.Vector2(1280, 720);

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    initWidth = window.innerWidth,
    initHeight = window.innerHeight
  ) {
    this.renderSize.set(initWidth, initHeight);
    const msaaTarget = new THREE.WebGLRenderTarget(initWidth, initHeight, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(renderer, msaaTarget);
    this.composer.setSize(initWidth, initHeight);
    this.composer.addPass(new RenderPass(scene, camera));

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(initWidth, initHeight),
      0.26,
      0.66,
      0.82
    );
    this.composer.addPass(this.bloomPass);

    this.composer.addPass(new OutputPass());

    this.fallbackBlackTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 255]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackBlackTex.needsUpdate = true;

    this.fallbackClearTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackClearTex.needsUpdate = true;

    this.vhsSamplePass = new ShaderPass(VhsSampleCompositeShader);
    this.vhsSamplePass.uniforms.tVhs.value = this.fallbackBlackTex;
    this.vhsSamplePass.uniforms.tUi.value = this.fallbackClearTex;
    this.vhsSamplePass.uniforms.uResolution.value.set(initWidth, initHeight);
    this.composer.addPass(this.vhsSamplePass);
  }

  public getRenderSize(): THREE.Vector2 {
    return this.renderSize;
  }

  public isVHSEnabled(): boolean {
    return this.vhsEnabled;
  }

  public setVHSEnabled(enabled: boolean): void {
    this.vhsEnabled = enabled;
    if (!enabled) {
      this.vhsSamplePass.uniforms.uMix.value = 0.0;
      this.vhsSamplePass.uniforms.uDistort.value = 0.0;
      this.vhsSamplePass.uniforms.uNoise.value = 0.0;
      this.vhsSamplePass.uniforms.uBlur.value = 0.0;
      this.vhsSamplePass.uniforms.uTape.value = 0.0;
      this.vhsSamplePass.uniforms.uComposite.value = 0.0;
      this.vhsSamplePass.uniforms.uMoire.value = 0.0;
      this.vhsSamplePass.uniforms.uUiActive.value = 0.0;
    }
    this.bloomPass.strength = enabled ? 0.26 : 0.12;
  }

  public toggleVHS(): boolean {
    this.setVHSEnabled(!this.vhsEnabled);
    return this.vhsEnabled;
  }

  public setUiTexture(tex: THREE.Texture | null, active: boolean): void {
    this.vhsSamplePass.uniforms.tUi.value = tex ?? this.fallbackClearTex;
    this.vhsSamplePass.uniforms.uUiActive.value = this.vhsEnabled && active && tex ? 1.0 : 0.0;
  }

  public setBlurIntensity(amount: number): void {
    this.vhsSamplePass.uniforms.uBlur.value = this.vhsEnabled ? amount : 0.0;
  }

  public setTapeSignalIntensity(amount: number): void {
    this.vhsSamplePass.uniforms.uTape.value = this.vhsEnabled ? amount : 0.0;
  }

  public setCompositeIntensity(amount: number): void {
    this.vhsSamplePass.uniforms.uComposite.value = this.vhsEnabled ? amount : 0.0;
  }

  public setMoireIntensity(amount: number): void {
    this.vhsSamplePass.uniforms.uMoire.value = this.vhsEnabled ? amount : 0.0;
  }

  public setNoiseIntensity(amount: number): void {
    this.vhsSamplePass.uniforms.uNoise.value = this.vhsEnabled ? amount : 0.0;
  }

  public setVhsSampleFrame(
    tex: THREE.Texture | null,
    mix: number,
    distort: number,
    flipX: boolean
  ): void {
    this.vhsSamplePass.uniforms.tVhs.value = tex ?? this.fallbackBlackTex;
    this.vhsSamplePass.uniforms.uMix.value = tex ? mix : 0.0;
    this.vhsSamplePass.uniforms.uDistort.value = tex ? distort : 0.0;
    this.vhsSamplePass.uniforms.uFlipX.value = flipX ? 1.0 : 0.0;
  }

  public render(elapsedSec: number, _dt = 0.016): void {
    this.vhsSamplePass.uniforms.uTime.value = elapsedSec;
    this.composer.render();
  }

  public resize(width: number, height: number): void {
    this.renderSize.set(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
    this.vhsSamplePass.uniforms.uResolution.value.set(width, height);
  }
}
