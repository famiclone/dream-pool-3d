import * as THREE from 'three';
import type { BiomeId, SurfaceStyle, TableTheme } from './types';

/** One texture repeat spans 6.40 world units (8x8 tiles -> 0.80 world units per tile). */
export const WORLD_UV_SCALE = 1 / 6.4;

export const BALL_COLORS: Record<number, string> = {
  0: '#f0ebe0',
  1: '#d9b54e',
  2: '#3f739e',
  3: '#c2524a',
  4: '#735894',
  5: '#cf773e',
  6: '#43856d',
  7: '#964959',
  8: '#292725',
  9: '#d9b54e',
  10: '#3f739e',
  11: '#c2524a',
  12: '#735894',
};

export function createBallTexture(num: number): THREE.CanvasTexture {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const baseColor = BALL_COLORS[num] ?? '#7aa3a3';

  if (num === 0) {
    ctx.fillStyle = '#ede6d6';
    ctx.fillRect(0, 0, width, height);

    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, 'rgba(130, 116, 92, 0.18)');
    grad.addColorStop(0.5, 'rgba(255, 250, 240, 0.0)');
    grad.addColorStop(1, 'rgba(105, 92, 72, 0.22)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle dark ring around cue dots so white cue ball reads crisply even on white tiles
    for (const [dx, dy] of [
      [width * 0.25, height * 0.5],
      [width * 0.75, height * 0.5],
    ]) {
      ctx.beginPath();
      ctx.arc(dx, dy, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#a8443e';
      ctx.fill();
    }
  } else {
    const isStripe = num >= 9;
    if (isStripe) {
      ctx.fillStyle = '#ede6d6';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, height * 0.22, width, height * 0.56);
    } else {
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, width, height);
    }

    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, 'rgba(255,250,235,0.2)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(20,16,12,0.32)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = 'rgba(245, 236, 215, 0.05)';
    for (let i = 0; i < 220; i++) {
      ctx.fillRect(Math.random() * width, Math.random() * height, 2, 2);
    }

    for (const cx of [width * 0.25, width * 0.75]) {
      const cy = height * 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 34, 0, Math.PI * 2);
      ctx.fillStyle = '#efe9dc';
      ctx.fill();

      ctx.lineWidth = 2.5;
      ctx.strokeStyle = num === 8 ? '#b3a386' : 'rgba(35, 28, 20, 0.28)';
      ctx.stroke();

      ctx.fillStyle = '#201a14';
      ctx.font = 'bold 39px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(num), cx, cy + 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createSurfaceTexture(
  surface: SurfaceStyle,
  baseHex: string,
  groutHex: string
): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  if (surface === 'tile_wet' || surface === 'tile_dry') {
    // 8x8 crisp glazed ceramic pool tiles per 6.40 world units -> 0.80 world units per tile
    const cells = 8;
    const step = size / cells;

    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const px = x * step;
        const py = y * step;
        // Subtle natural kiln variation between tiles
        const delta = (Math.random() - 0.5) * 22;
        ctx.fillStyle =
          delta >= 0
            ? `rgba(255, 255, 252, ${delta / 180})`
            : `rgba(38, 74, 78, ${Math.abs(delta) / 170})`;
        ctx.fillRect(px + 2, py + 2, step - 4, step - 4);

        // Subtle glazed ceramic pillow highlight & shadow edge on each individual tile
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(px + 3, py + 3, step - 6, 3);
        ctx.fillRect(px + 3, py + 3, 3, step - 6);

        ctx.fillStyle = 'rgba(32, 58, 62, 0.14)';
        ctx.fillRect(px + 3, py + step - 6, step - 6, 3);
        ctx.fillRect(px + step - 6, py + 3, 3, step - 6);
      }
    }

    // Distinct cement/aqua grout joints so the tile grid reads clearly everywhere
    ctx.strokeStyle = groutHex;
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 4.5;
    for (let i = 0; i <= cells; i++) {
      const p = i * step;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    if (surface === 'tile_wet') {
      // Soft wet water caustics ripples across glazed tiles
      ctx.globalAlpha = 0.2;
      ctx.strokeStyle = '#eefdfd';
      ctx.lineWidth = 3;
      for (let i = 0; i < 14; i++) {
        const cx = Math.random() * size;
        const cy = Math.random() * size;
        const r = 24 + Math.random() * 64;
        ctx.beginPath();
        ctx.ellipse(cx, cy, r, r * 0.58, Math.random() * Math.PI, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  } else if (surface === 'carpet') {
    const img = ctx.getImageData(0, 0, size, size);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const px = (i / 4) % size;
      const py = Math.floor(i / 4 / size);
      const weave = ((px + py) % 4 < 2 ? 7 : -6) + (Math.random() - 0.5) * 22;
      d[i] = Math.max(0, Math.min(255, d[i] + weave));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + weave * 0.92));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + weave * 0.72));
    }
    ctx.putImageData(img, 0, 0);

    // Subtle carpet tile grid seams + damp stains
    ctx.strokeStyle = 'rgba(65, 52, 22, 0.22)';
    ctx.lineWidth = 2;
    const step = size / 4;
    for (let i = 0; i <= 4; i++) {
      ctx.beginPath();
      ctx.moveTo(i * step, 0);
      ctx.lineTo(i * step, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i * step);
      ctx.lineTo(size, i * step);
      ctx.stroke();
    }

    for (let i = 0; i < 6; i++) {
      const gx = Math.random() * size;
      const gy = Math.random() * size;
      const gr = 45 + Math.random() * 88;
      const grad = ctx.createRadialGradient(gx, gy, 4, gx, gy, gr);
      grad.addColorStop(0, 'rgba(60, 48, 20, 0.18)');
      grad.addColorStop(1, 'rgba(60, 48, 20, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (surface === 'terrazzo') {
    const cells = 4;
    const step = size / cells;
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? 'rgba(255,250,248,0.12)' : 'rgba(20,25,32,0.1)';
        ctx.fillRect(x * step, y * step, step, step);
      }
    }
    ctx.strokeStyle = 'rgba(35, 40, 48, 0.42)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= cells; i++) {
      const p = i * step;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    const flecks = ['#d9b8bf', '#9fc2bb', '#f0eadf', '#595f68'];
    for (let i = 0; i < 650; i++) {
      ctx.fillStyle = flecks[i % flecks.length];
      ctx.globalAlpha = 0.25 + Math.random() * 0.25;
      ctx.fillRect(
        Math.random() * size,
        Math.random() * size,
        3 + Math.random() * 4,
        2 + Math.random() * 4
      );
    }
    ctx.globalAlpha = 1;
  } else if (surface === 'concrete') {
    const img = ctx.getImageData(0, 0, size, size);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * 24;
      d[i] = Math.max(0, Math.min(255, d[i] + n));
      d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n));
      d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n));
    }
    ctx.putImageData(img, 0, 0);

    // Formwork concrete slab joints
    const cells = 4;
    const step = size / cells;
    ctx.strokeStyle = 'rgba(22, 24, 26, 0.45)';
    ctx.lineWidth = 3.5;
    for (let i = 0; i <= cells; i++) {
      const p = i * step;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
  } else {
    // Marble / stone slabs (4x4 slabs per 6.4 units)
    const cells = 4;
    const step = size / cells;
    ctx.strokeStyle = groutHex;
    ctx.globalAlpha = 0.22;
    for (let i = 0; i < 18; i++) {
      ctx.lineWidth = 1.5 + Math.random() * 3.5;
      ctx.beginPath();
      const y0 = Math.random() * size;
      ctx.moveTo(0, y0);
      ctx.bezierCurveTo(
        size * 0.33,
        y0 + (Math.random() - 0.5) * 90,
        size * 0.66,
        y0 + (Math.random() - 0.5) * 90,
        size,
        y0 + (Math.random() - 0.5) * 70
      );
      ctx.stroke();
    }
    ctx.globalAlpha = 0.48;
    ctx.lineWidth = 3;
    for (let i = 0; i <= cells; i++) {
      const p = i * step;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

let cachedCausticsTex: THREE.DataTexture | null = null;

/**
 * Generates (and caches once per session) a seamless 512×512 physical underwater
 * optical caustics & 2D wave-refraction map via forward photon splatting through
 * a periodic multi-harmonic capillary-gravity wave surface:
 * - R: primary ray-focused caustic filament intensity
 * - G, B: seamless 2D wave-slope refraction vector (0.5 = zero deflection)
 * - A: higher-dispersion caustic channel for subtle prismatic warm/cyan cusp fringes
 */
export function getUnderwaterCausticsTexture(): THREE.DataTexture {
  if (cachedCausticsTex) return cachedCausticsTex;

  const N = 512;
  const mask = N - 1;
  const R = 640; // 640×640 = 409,600 refracted rays bilinearly splatted onto 512×512
  const invRayMean = (N * N) / (R * R);

  const waves: readonly [number, number, number, number][] = [
    [2, 1, 0.0145, 0.42],
    [1, -2, 0.0138, 1.91],
    [3, 2, 0.0092, 3.14],
    [-2, 3, 0.0088, 0.83],
    [4, -1, 0.0064, 4.52],
    [1, 4, 0.0061, 2.31],
    [5, 3, 0.0037, 5.18],
    [-3, 5, 0.0035, 1.24],
    [6, -2, 0.0022, 3.77],
    [2, 6, 0.0021, 0.19],
  ];
  const W = waves.length;
  const TAU = Math.PI * 2;

  // Precompute 1D trig tables for R-grid (ray splatting) so the 2D loop uses zero Math.sin/cos
  const sinAX = new Float32Array(W * R);
  const cosAX = new Float32Array(W * R);
  const sinBY = new Float32Array(W * R);
  const cosBY = new Float32Array(W * R);
  const coeffX = new Float32Array(W);
  const coeffY = new Float32Array(W);

  for (let m = 0; m < W; m++) {
    const [px, qy, amp, phi] = waves[m];
    coeffX[m] = -TAU * px * amp;
    coeffY[m] = -TAU * qy * amp;
    const rowOff = m * R;
    for (let i = 0; i < R; i++) {
      const u = i / R;
      const ax = TAU * px * u + phi;
      const by = TAU * qy * u;
      sinAX[rowOff + i] = Math.sin(ax);
      cosAX[rowOff + i] = Math.cos(ax);
      sinBY[rowOff + i] = Math.sin(by);
      cosBY[rowOff + i] = Math.cos(by);
    }
  }

  const accumMain = new Float32Array(N * N);
  const accumDisp = new Float32Array(N * N);
  const alphaMain = 0.082 * N;
  const alphaDisp = 0.092 * N;
  const scaleToN = N / R;

  for (let iy = 0; iy < R; iy++) {
    const baseY = iy * scaleToN;
    for (let ix = 0; ix < R; ix++) {
      let gx = 0;
      let gy = 0;
      for (let m = 0; m < W; m++) {
        const off = m * R;
        const s = sinAX[off + ix] * cosBY[off + iy] + cosAX[off + ix] * sinBY[off + iy];
        gx += coeffX[m] * s;
        gy += coeffY[m] * s;
      }

      // Primary refracted ray landing position
      const hitX = baseY * 0 + ix * scaleToN - gx * alphaMain;
      const hitY = baseY - gy * alphaMain;
      const fx = Math.floor(hitX);
      const fy = Math.floor(hitY);
      const tx = hitX - fx;
      const ty = hitY - fy;
      const x0 = fx & mask;
      const x1 = (fx + 1) & mask;
      const y0 = (fy & mask) * N;
      const y1 = ((fy + 1) & mask) * N;
      const omtX = 1 - tx;
      const omtY = 1 - ty;

      accumMain[y0 + x0] += omtX * omtY;
      accumMain[y0 + x1] += tx * omtY;
      accumMain[y1 + x0] += omtX * ty;
      accumMain[y1 + x1] += tx * ty;

      // Chromatic-dispersed ray landing position
      const dHitX = ix * scaleToN - gx * alphaDisp;
      const dHitY = baseY - gy * alphaDisp;
      const dfx = Math.floor(dHitX);
      const dfy = Math.floor(dHitY);
      const dtx = dHitX - dfx;
      const dty = dHitY - dfy;
      const dx0 = dfx & mask;
      const dx1 = (dfx + 1) & mask;
      const dy0 = (dfy & mask) * N;
      const dy1 = ((dfy + 1) & mask) * N;
      accumDisp[dy0 + dx0] += (1 - dtx) * (1 - dty);
      accumDisp[dy0 + dx1] += dtx * (1 - dty);
      accumDisp[dy1 + dx0] += (1 - dtx) * dty;
      accumDisp[dy1 + dx1] += dtx * dty;
    }
  }

  // Precompute 1D trig tables on N-grid to store smooth refracted slope (G, B) per texel
  const nSinAX = new Float32Array(W * N);
  const nCosAX = new Float32Array(W * N);
  const nSinBY = new Float32Array(W * N);
  const nCosBY = new Float32Array(W * N);
  for (let m = 0; m < W; m++) {
    const [px, qy, , phi] = waves[m];
    const off = m * N;
    for (let i = 0; i < N; i++) {
      const u = i / N;
      const ax = TAU * px * u + phi;
      const by = TAU * qy * u;
      nSinAX[off + i] = Math.sin(ax);
      nCosAX[off + i] = Math.cos(ax);
      nSinBY[off + i] = Math.sin(by);
      nCosBY[off + i] = Math.cos(by);
    }
  }

  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const ym = ((y - 1) & mask) * N;
    const yc = y * N;
    const yp = ((y + 1) & mask) * N;

    for (let x = 0; x < N; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      // Gentle 3×3 tent filter for silky anti-aliased caustic filaments
      const blurMain =
        ((accumMain[ym + xm] + accumMain[ym + xp] + accumMain[yp + xm] + accumMain[yp + xp]) +
          2 * (accumMain[ym + x] + accumMain[yp + x] + accumMain[yc + xm] + accumMain[yc + xp]) +
          4 * accumMain[yc + x]) *
        (invRayMean / 16);

      const blurDisp =
        ((accumDisp[ym + xm] + accumDisp[ym + xp] + accumDisp[yp + xm] + accumDisp[yp + xp]) +
          2 * (accumDisp[ym + x] + accumDisp[yp + x] + accumDisp[yc + xm] + accumDisp[yc + xp]) +
          4 * accumDisp[yc + x]) *
        (invRayMean / 16);

      // Extract bright caustic focusing cusps above ambient mean (~0.78) with soft highlight roll-off
      const focusMain = Math.max(0, blurMain - 0.78);
      const normMain = 1 - Math.exp(-focusMain * 1.15);
      const focusDisp = Math.max(0, blurDisp - 0.78);
      const normDisp = 1 - Math.exp(-focusDisp * 1.15);

      let gx = 0;
      let gy = 0;
      for (let m = 0; m < W; m++) {
        const off = m * N;
        const s = nSinAX[off + x] * nCosBY[off + y] + nCosAX[off + x] * nSinBY[off + y];
        gx += coeffX[m] * s;
        gy += coeffY[m] * s;
      }

      const idx = (yc + x) * 4;
      data[idx] = Math.min(255, Math.round(normMain * 255));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round((0.5 + gx * 1.05) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round((0.5 + gy * 1.05) * 255)));
      data[idx + 3] = Math.min(255, Math.round(normDisp * 255));
    }
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  cachedCausticsTex = tex;
  return tex;
}

/** Procedural 6-panel colorful striped inflatable beach ball texture. */
export function createBeachBallTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const panels = ['#e84a43', '#f4f2ec', '#2c6ec9', '#f2c938', '#f4f2ec', '#2fa866'];
  const pw = w / panels.length;
  panels.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.fillRect(i * pw, 0, pw + 1, h);
  });

  // White polar caps
  ctx.fillStyle = '#f5f4ef';
  ctx.fillRect(0, 0, w, 16);
  ctx.fillRect(0, h - 16, w, 16);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural glossy pink PVC inflatable swim ring texture (heat-welded seams + subtle blush panels). */
export function createPinkSwimRingTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Cross-section vinyl shading across the tube (v=0/1 outer equator, v=0.5 inner hole equator)
  const tubeGrad = ctx.createLinearGradient(0, 0, 0, h);
  tubeGrad.addColorStop(0.0, '#e35d8d');
  tubeGrad.addColorStop(0.24, '#ff96bc');
  tubeGrad.addColorStop(0.5, '#de5888');
  tubeGrad.addColorStop(0.76, '#ff92b9');
  tubeGrad.addColorStop(1.0, '#e35d8d');
  ctx.fillStyle = tubeGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle pastel-blush alternating vinyl segments around the ring circumference
  const segs = 8;
  const sw = w / segs;
  ctx.fillStyle = 'rgba(255, 228, 238, 0.22)';
  for (let i = 0; i < segs; i += 2) {
    ctx.fillRect(i * sw, 0, sw, h);
  }

  // Heat-welded PVC outer & inner seam ridges + inner radial crimp wrinkles
  ctx.fillStyle = 'rgba(184, 54, 102, 0.55)';
  ctx.fillRect(0, 0, w, 3);
  ctx.fillRect(0, h - 3, w, 3);
  ctx.fillRect(0, h * 0.5 - 2, w, 4);

  ctx.strokeStyle = 'rgba(196, 62, 110, 0.28)';
  ctx.lineWidth = 1.5;
  for (let x = 4; x < w; x += 8) {
    ctx.beginPath();
    ctx.moveTo(x, h * 0.5 - 9);
    ctx.lineTo(x, h * 0.5 + 9);
    ctx.stroke();
  }

  // Tiny translucent vinyl inflation valve cap on the upper tube face
  ctx.beginPath();
  ctx.arc(44, h * 0.25, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 238, 245, 0.78)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(190, 68, 112, 0.65)';
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural circular drain grate texture (water drain slots / HVAC louvers / storm grate). */
export function createDrainGrateTexture(biome: BiomeId): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;

  // Dark sump background
  ctx.fillStyle = biome === 'poolrooms' ? '#0b2226' : '#0b0d0e';
  ctx.fillRect(0, 0, size, size);

  // Metallic plate disc
  const metalHex =
    biome === 'level0'
      ? '#7a633b'
      : biome === 'parking'
        ? '#454a4e'
        : biome === 'mall'
          ? '#7c7874'
          : '#9eb0b3';

  ctx.beginPath();
  ctx.arc(c, c, c - 6, 0, Math.PI * 2);
  ctx.fillStyle = metalHex;
  ctx.fill();

  // Cut out dark drainage slots / perforations
  ctx.fillStyle = biome === 'poolrooms' ? '#081b1f' : '#090a0b';

  if (biome === 'poolrooms' || biome === 'corridor' || biome === 'dreamcore') {
    // Classic round shower/pool floor drain: concentric slotted rings + center screw boss
    for (const r of [42, 74, 102]) {
      const slots = r === 42 ? 6 : r === 74 ? 10 : 14;
      for (let i = 0; i < slots; i++) {
        const a0 = (i / slots) * Math.PI * 2 + 0.08;
        const a1 = ((i + 0.62) / slots) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(c, c, r + 8, a0, a1);
        ctx.arc(c, c, r - 8, a1, a0, true);
        ctx.closePath();
        ctx.fill();
      }
    }
    // Center screw head
    ctx.beginPath();
    ctx.arc(c, c, 15, 0, Math.PI * 2);
    ctx.fillStyle = '#738588';
    ctx.fill();
    ctx.fillStyle = '#243033';
    ctx.fillRect(c - 9, c - 2, 18, 4);
  } else {
    // Parallel heavy storm-drain / HVAC vent bars
    for (let y = 34; y <= size - 46; y += 26) {
      ctx.fillRect(28, y, size - 56, 14);
    }
    // Crossbar stiffener
    ctx.fillStyle = metalHex;
    ctx.fillRect(c - 7, 16, 14, size - 32);
  }

  // Outer shadow ring
  ctx.beginPath();
  ctx.arc(c, c, c - 10, 0, Math.PI * 2);
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Wall cladding for non-tiled biomes (Backrooms Level 0 wallpaper, Parking concrete, Mall plaster). */
export function createWallTexture(theme: TableTheme): THREE.CanvasTexture {
  // Tiled biomes reuse exact world-aligned surface tile texture for 100% unity!
  if (
    theme.biome === 'poolrooms' ||
    theme.biome === 'corridor' ||
    theme.biome === 'dreamcore'
  ) {
    return createSurfaceTexture('tile_dry', theme.rail, theme.feltGlow);
  }
  if (theme.biome === 'mall') {
    return createSurfaceTexture(theme.surface, theme.rail, theme.feltGlow);
  }

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (theme.biome === 'level0') {
    ctx.fillStyle = '#c9b870';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = 'rgba(145, 128, 56, 0.25)';
    for (let x = 0; x < size; x += 64) {
      ctx.fillRect(x, 0, 16, size);
      ctx.fillRect(x + 32, 0, 6, size);
    }
    ctx.strokeStyle = 'rgba(115, 98, 38, 0.18)';
    ctx.lineWidth = 3;
    for (let y = 32; y < size; y += 64) {
      for (let x = 32; x < size; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, y - 14);
        ctx.lineTo(x + 11, y);
        ctx.lineTo(x, y + 14);
        ctx.lineTo(x - 11, y);
        ctx.closePath();
        ctx.stroke();
      }
    }
  } else {
    // Parking concrete wall
    return createSurfaceTexture('concrete', theme.rail, theme.feltGlow);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function createEnvTexture(
  renderer: THREE.WebGLRenderer,
  theme?: TableTheme
): THREE.Texture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const top = theme?.bgColor ?? '#b3d2d4';
  const bottom =
    theme?.biome === 'parking' || theme?.biome === 'mall' ? '#202630' : '#5f7d7e';

  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, top);
  bg.addColorStop(0.5, theme?.ambientColor ?? '#d0e8e8');
  bg.addColorStop(0.55, bottom);
  bg.addColorStop(1, '#26292c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const equirect = new THREE.CanvasTexture(canvas);
  equirect.mapping = THREE.EquirectangularReflectionMapping;
  equirect.colorSpace = THREE.SRGBColorSpace;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(equirect);
  equirect.dispose();
  pmrem.dispose();
  return envRT.texture;
}

export function createCueTexture(): THREE.CanvasTexture {
  const w = 64;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const shaft = ctx.createLinearGradient(0, 0, 0, h);
  shaft.addColorStop(0.0, '#4f8c94'); // chalk tip
  shaft.addColorStop(0.025, '#e8dfd0'); // bone ferrule
  shaft.addColorStop(0.04, '#d4b48a'); // maple shaft
  shaft.addColorStop(0.5, '#b0875b');
  shaft.addColorStop(0.52, '#b89652'); // brass joint
  shaft.addColorStop(0.55, '#b89652');
  shaft.addColorStop(0.56, '#4a3320'); // walnut butt
  shaft.addColorStop(0.76, '#332114');
  shaft.addColorStop(0.89, '#4a3320');
  shaft.addColorStop(0.91, '#b89652');
  shaft.addColorStop(0.94, '#382517');
  shaft.addColorStop(1.0, '#211811');
  ctx.fillStyle = shaft;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = 'rgba(35, 20, 8, 0.16)';
  for (let x = 4; x < w; x += 8) {
    ctx.fillRect(x, 22, 1.5, h - 40);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
