import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { PNG } from 'pngjs';

const W = 864;
const H = 1152;
const MID_X = Math.round(W / 2);

const CONFIG_PATH = process.argv[2];
if (!CONFIG_PATH) {
  console.error('Usage: node scripts/process_avatars.mjs <path-to-avatar_sources.json>');
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const SCRATCH_DIR = config.scratchDir;
const PNG_CACHE_DIR = path.join(SCRATCH_DIR, 'png_cache');
const VERIFY_DIR = path.join(SCRATCH_DIR, 'verify');
fs.mkdirSync(PNG_CACHE_DIR, { recursive: true });
fs.mkdirSync(VERIFY_DIR, { recursive: true });

function loadAsCanonicalPng(srcPath, cacheKey) {
  const outPng = path.join(PNG_CACHE_DIR, `${cacheKey}.png`);
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-z', String(H), String(W), srcPath, '--out', outPng], {
    stdio: 'pipe',
  });
  return PNG.sync.read(fs.readFileSync(outPng));
}

function createEmpty(w = W, h = H) {
  const png = new PNG({ width: w, height: h });
  png.data.fill(0);
  return png;
}

function clonePng(src) {
  const out = new PNG({ width: src.width, height: src.height });
  src.data.copy(out.data);
  return out;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Commercial-grade chroma green (#00FF00) removal with mathematical un-premultiplication
 * and border green-spill suppression. Preserves whites, skin, blonde, silver, pink, red, blue, black.
 */
function removeChromaGreen(src, { keepTinyDots = false } = {}) {
  const out = createEmpty(src.width, src.height);
  const w = src.width;
  const h = src.height;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = src.data[i];
      const g = src.data[i + 1];
      const b = src.data[i + 2];
      const maxRB = r > b ? r : b;
      const gExcess = g - maxRB;

      const cutoff = keepTinyDots ? 238 : 158;
      const span = cutoff - 10;
      if (gExcess <= 10) {
        out.data[i] = r;
        out.data[i + 1] = g;
        out.data[i + 2] = b;
        out.data[i + 3] = 255;
      } else if (gExcess >= cutoff) {
        out.data[i] = 0;
        out.data[i + 1] = 0;
        out.data[i + 2] = 0;
        out.data[i + 3] = 0;
      } else {
        const a = clamp(1 - (gExcess - 10) / span, 0, 1);
        if (a < (keepTinyDots ? 0.04 : 0.10)) {
          out.data[i + 3] = 0;
          continue;
        }
        const rf = clamp(Math.round(r / a), 0, 255);
        const bf = clamp(Math.round(b / a), 0, 255);
        const gfRaw = (g - (1 - a) * 255) / a;
        const gf = clamp(Math.round(Math.min(Math.max(rf, bf), Math.max(0, gfRaw))), 0, 255);
        out.data[i] = rf;
        out.data[i + 1] = gf;
        out.data[i + 2] = bf;
        out.data[i + 3] = Math.round(a * 255);
      }
    }
  }

  // Pass 2: Border green-spill suppression (2px halo around transparency)
  const alphaCopy = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) alphaCopy[p] = out.data[p * 4 + 3];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      const a = alphaCopy[p];
      if (a === 0) continue;
      const nearTransparent =
        alphaCopy[p - 1] < 160 ||
        alphaCopy[p + 1] < 160 ||
        alphaCopy[p - w] < 160 ||
        alphaCopy[p + w] < 160 ||
        alphaCopy[p - w - 1] < 90 ||
        alphaCopy[p - w + 1] < 90 ||
        alphaCopy[p + w - 1] < 90 ||
        alphaCopy[p + w + 1] < 90;
      if (nearTransparent) {
        const i = p * 4;
        const r = out.data[i];
        const g = out.data[i + 1];
        const b = out.data[i + 2];
        const maxRB = r > b ? r : b;
        const minRB = r < b ? r : b;
        if (g > maxRB) {
          out.data[i + 1] = Math.round(maxRB * 0.92 + minRB * 0.08);
        } else if (!keepTinyDots && a < 210 && g > Math.round(maxRB * 0.9 + minRB * 0.1)) {
          out.data[i + 1] = Math.round(maxRB * 0.9 + minRB * 0.1);
        }
        // Softly trim noisy semi-transparent green fringes (preserve thin ink on facial features)
        if (!keepTinyDots && a < 85 && g > maxRB - 4) {
          out.data[i + 3] = Math.round(a * 0.45);
        }
      }
    }
  }

  // Pass 3: Remove isolated JPEG speckle components (< 14 px unless keepTinyDots)
  if (!keepTinyDots) {
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const start = y * w + x;
        if (visited[start] || out.data[start * 4 + 3] < 20) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        visited[start] = 1;
        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          const neighbors = [
            cx > 0 ? cur - 1 : -1,
            cx < w - 1 ? cur + 1 : -1,
            cy > 0 ? cur - w : -1,
            cy < h - 1 ? cur + w : -1,
          ];
          for (const nb of neighbors) {
            if (nb >= 0 && !visited[nb] && out.data[nb * 4 + 3] >= 20) {
              visited[nb] = 1;
              queue[tail++] = nb;
            }
          }
        }
        if (tail < 14) {
          for (let k = 0; k < tail; k++) {
            const idx = queue[k] * 4;
            out.data[idx] = 0;
            out.data[idx + 1] = 0;
            out.data[idx + 2] = 0;
            out.data[idx + 3] = 0;
          }
        }
      }
    }
  }

  return out;
}

function findComponentsWithLabels(png, alphaThreshold = 20) {
  const w = png.width;
  const h = png.height;
  const labels = new Int32Array(w * h);
  const queue = new Int32Array(w * h);
  const comps = [];
  let nextId = 1;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (labels[start] !== 0 || png.data[start * 4 + 3] < alphaThreshold) continue;
      const id = nextId++;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      labels[start] = id;
      let minX = x, maxX = x, minY = y, maxY = y;
      let sumX = 0, sumY = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        sumX += cx;
        sumY += cy;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const nb = ny * w + nx;
            if (labels[nb] === 0 && png.data[nb * 4 + 3] >= alphaThreshold) {
              labels[nb] = id;
              queue[tail++] = nb;
            }
          }
        }
      }

      if (tail >= 3) {
        comps.push({
          id,
          count: tail,
          minX,
          maxX,
          minY,
          maxY,
          w: maxX - minX + 1,
          h: maxY - minY + 1,
          cx: sumX / tail,
          cy: sumY / tail,
        });
      }
    }
  }
  return { comps, labels };
}

function copyRegion(src, filterFn) {
  const out = createEmpty(src.width, src.height);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const idx = (y * src.width + x) * 4;
      const a = src.data[idx + 3];
      if (a === 0) continue;
      const r = src.data[idx];
      const g = src.data[idx + 1];
      const b = src.data[idx + 2];
      const res = filterFn(x, y, r, g, b, a);
      if (res) {
        if (Array.isArray(res)) {
          out.data[idx] = res[0];
          out.data[idx + 1] = res[1];
          out.data[idx + 2] = res[2];
          out.data[idx + 3] = res[3];
        } else {
          out.data[idx] = r;
          out.data[idx + 1] = g;
          out.data[idx + 2] = b;
          out.data[idx + 3] = a;
        }
      }
    }
  }
  return out;
}

function findBBox(png, alphaThreshold = 8) {
  let minX = png.width, minY = png.height, maxX = -1, maxY = -1;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const a = png.data[(y * png.width + x) * 4 + 3];
      if (a > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return { x: Math.round(png.width / 2), y: Math.round(png.height / 2), w: 2, h: 2, empty: true };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, empty: false };
}

const ASSET_VERSION = '20261209v7';

function cropAndSave(png, outPartsDir, relPrefix, outName, pad = 8) {
  const rawBox = findBBox(png, 8);
  const x0 = Math.max(0, rawBox.x - pad);
  const y0 = Math.max(0, rawBox.y - pad);
  const x1 = Math.min(png.width - 1, rawBox.x + rawBox.w - 1 + pad);
  const y1 = Math.min(png.height - 1, rawBox.y + rawBox.h - 1 + pad);
  const w = Math.max(2, x1 - x0 + 1);
  const h = Math.max(2, y1 - y0 + 1);
  const cropped = createEmpty(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y0 + y) * png.width + (x0 + x)) * 4;
      const di = (y * w + x) * 4;
      cropped.data[di] = png.data[si];
      cropped.data[di + 1] = png.data[si + 1];
      cropped.data[di + 2] = png.data[si + 2];
      cropped.data[di + 3] = png.data[si + 3];
    }
  }
  const outPath = path.join(outPartsDir, `${outName}.png`);
  fs.writeFileSync(outPath, PNG.sync.write(cropped));
  return {
    src: `${relPrefix}/${outName}.png?v=${ASSET_VERSION}`,
    bounds: { x: x0, y: y0, w, h },
    rawBox,
  };
}

/**
 * Bilinearly translates & scales a source RGBA layer from (srcCx, srcCy) to (dstCx, dstCy)
 */
function resampleLayer(src, srcCx, srcCy, dstCx, dstCy, scaleX = 1, scaleY = 1, srcMask = null) {
  const out = createEmpty(W, H);
  const invSX = 1 / scaleX;
  const invSY = 1 / scaleY;
  // Determine tight dst bounds from src bbox
  const sBox = findBBox(src, 8);
  if (sBox.empty) return out;
  const halfW = Math.ceil((sBox.w * 0.5 + 4) * scaleX);
  const halfH = Math.ceil((sBox.h * 0.5 + 4) * scaleY);
  const sMidX = sBox.x + sBox.w * 0.5;
  const sMidY = sBox.y + sBox.h * 0.5;
  const approxDstX = dstCx + (sMidX - srcCx) * scaleX;
  const approxDstY = dstCy + (sMidY - srcCy) * scaleY;

  const x0 = Math.max(0, Math.floor(approxDstX - halfW));
  const x1 = Math.min(W - 1, Math.ceil(approxDstX + halfW));
  const y0 = Math.max(0, Math.floor(approxDstY - halfH));
  const y1 = Math.min(H - 1, Math.ceil(approxDstY + halfH));

  for (let y = y0; y <= y1; y++) {
    const sy = srcCy + (y - dstCy) * invSY;
    const iy = Math.floor(sy);
    if (iy < 0 || iy >= H - 1) continue;
    const fy = sy - iy;
    for (let x = x0; x <= x1; x++) {
      const sx = srcCx + (x - dstCx) * invSX;
      const ix = Math.floor(sx);
      if (ix < 0 || ix >= W - 1) continue;
      const fx = sx - ix;

      const p00 = iy * W + ix;
      const p10 = p00 + 1;
      const p01 = p00 + W;
      const p11 = p01 + 1;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a00 = (srcMask && !srcMask[p00]) ? 0 : src.data[p00 * 4 + 3];
      const a10 = (srcMask && !srcMask[p10]) ? 0 : src.data[p10 * 4 + 3];
      const a01 = (srcMask && !srcMask[p01]) ? 0 : src.data[p01 * 4 + 3];
      const a11 = (srcMask && !srcMask[p11]) ? 0 : src.data[p11 * 4 + 3];

      const aOut = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      if (aOut < 4) continue;

      const wSum = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const rOut = (src.data[p00 * 4] * a00 * w00 + src.data[p10 * 4] * a10 * w10 + src.data[p01 * 4] * a01 * w01 + src.data[p11 * 4] * a11 * w11) / wSum;
      const gOut = (src.data[p00 * 4 + 1] * a00 * w00 + src.data[p10 * 4 + 1] * a10 * w10 + src.data[p01 * 4 + 1] * a01 * w01 + src.data[p11 * 4 + 1] * a11 * w11) / wSum;
      const bOut = (src.data[p00 * 4 + 2] * a00 * w00 + src.data[p10 * 4 + 2] * a10 * w10 + src.data[p01 * 4 + 2] * a01 * w01 + src.data[p11 * 4 + 2] * a11 * w11) / wSum;

      const di = (y * W + x) * 4;
      out.data[di] = clamp(Math.round(rOut), 0, 255);
      out.data[di + 1] = clamp(Math.round(gOut), 0, 255);
      out.data[di + 2] = clamp(Math.round(bOut), 0, 255);
      out.data[di + 3] = clamp(Math.round(aOut), 0, 255);
    }
  }
  return out;
}

/**
 * Ground-up dedicated-layer NB3 eye extractor (ZERO heuristic iris/lash color ripping!).
 * Uses dedicated isolated NB3 sheets: eye_whites (sclera), eye_irises (complete unobstructed iris),
 * and eye_lashes (hollow upper lashes + lower lashes + close crease), sub-pixel aligned to the canonical eye!
 */
function extractDedicatedEye(side, eyeWhitesPng, eyeIrisesPng, eyeLashesPng, refEyeComp, browBox, targetIrisCenter = null) {
  const isRight = side === 'R';
  const inHalf = (x) => (isRight ? x < MID_X : x >= MID_X);

  // 1. Split hollow eye_lashes into upper lash, lower lash, and close crease by connected components
  const lashesHalf = copyRegion(eyeLashesPng, (x) => inHalf(x));
  const { comps: lComps, labels: lLabels } = findComponentsWithLabels(lashesHalf, 16);
  const mainUpper = [...lComps].sort((a, b) => b.count - a.count)[0];
  if (!mainUpper) {
    throw new Error(`Failed to detect upper lash on side ${side} in eye_lashes!`);
  }

  const lowerIds = new Set();
  const creaseIds = new Set();
  for (const c of lComps) {
    if (c.id === mainUpper.id) continue;
    // Lower lash sits strictly below upper lash center and near/below bottom of eye opening
    if (c.cy > mainUpper.cy + mainUpper.h * 0.32 && c.minY <= mainUpper.maxY + 34 && c.maxX >= mainUpper.minX - 6 && c.minX <= mainUpper.maxX + 6) {
      lowerIds.add(c.id);
    }
    // Double-eyelid crease must sit closely above upper lash (<= 8px gap), be delicate (h <= 11),
    // and never overlap the eyebrow height (prevents duplicate eyebrow arcs on eye_lashes sheets!)
    else if (
      c.maxY <= mainUpper.minY + 3 &&
      mainUpper.minY - c.maxY <= 8 &&
      c.w >= 10 &&
      c.w <= mainUpper.w * 0.68 &&
      c.h <= 11 &&
      (browBox.empty || c.minY > browBox.y + browBox.h - 2)
    ) {
      creaseIds.add(c.id);
    }
  }

  const upperMask = new Uint8Array(W * H);
  const lowerMask = new Uint8Array(W * H);
  const creaseMask = new Uint8Array(W * H);
  let lMinX = mainUpper.minX, lMaxX = mainUpper.maxX, lMinY = mainUpper.minY, lMaxY = mainUpper.maxY;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const lid = lLabels[y * W + x];
      if (lid === mainUpper.id) upperMask[y * W + x] = 1;
      else if (lowerIds.has(lid)) {
        lowerMask[y * W + x] = 1;
        if (x < lMinX) lMinX = x;
        if (x > lMaxX) lMaxX = x;
        if (y < lMinY) lMinY = y;
        if (y > lMaxY) lMaxY = y;
      } else if (creaseIds.has(lid)) {
        creaseMask[y * W + x] = 1;
      }
    }
  }

  // Align the lash group cleanly onto the canonical reference eye position & width
  const lGroupW = Math.max(16, lMaxX - lMinX + 1);
  const lGroupH = Math.max(12, lMaxY - lMinY + 1);
  const lSrcCx = (lMinX + lMaxX) * 0.5;
  const lSrcCy = (lMinY + lMaxY) * 0.5;
  const refCx = (refEyeComp.minX + refEyeComp.maxX) * 0.5;
  const refCy = (refEyeComp.minY + refEyeComp.maxY) * 0.5;
  const lashScale = clamp(refEyeComp.w / lGroupW, 0.86, 1.16);

  const lashesUpperPng = resampleLayer(lashesHalf, lSrcCx, lSrcCy, refCx, refCy, lashScale, lashScale, upperMask);
  const lashesLowerPng = resampleLayer(lashesHalf, lSrcCx, lSrcCy, refCx, refCy, lashScale, lashScale, lowerMask);
  const creasePng = resampleLayer(lashesHalf, lSrcCx, lSrcCy, refCx, refCy, lashScale, lashScale, creaseMask);

  // Measure the EXACT aligned hollow opening between aligned upper & lower lashes!
  const uBox = findBBox(lashesUpperPng, 24);
  const loBox = findBBox(lashesLowerPng, 20);
  // Find exact hollow interior center & span under the upper lash arch
  const hollowTop = uBox.y + uBox.h * 0.28;
  const hollowBot = loBox.empty ? uBox.y + uBox.h * 0.98 : loBox.y + loBox.h * 0.48;
  const hollowH = Math.max(18, hollowBot - hollowTop);
  const hollowW = Math.max(28, uBox.w * 0.72);
  // Winged outer lash extends toward temple (left for R, right for L), so shift hollow center slightly inward
  const hollowCx = isRight ? uBox.x + uBox.w * 0.57 : uBox.x + uBox.w * 0.43;
  const hollowCy = (hollowTop + hollowBot) * 0.5;

  // 2. Extract smooth almond sclera directly from eye_whites and nestle cleanly inside the hollow opening!
  const whitesHalf = copyRegion(eyeWhitesPng, (x) => inHalf(x));
  const { comps: wComps, labels: wLabels } = findComponentsWithLabels(whitesHalf, 20);
  const mainWhite = [...wComps].sort((a, b) => b.count - a.count)[0];
  if (!mainWhite) {
    throw new Error(`Failed to detect sclera on side ${side} in eye_whites!`);
  }
  const whiteMask = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) {
    if (wLabels[p] === mainWhite.id) whiteMask[p] = 1;
  }
  // Fit sclera cleanly so its edges tuck 1-2px behind upper & lower lashes (ZERO white overhang!)
  // Gently nudge sclera 2.5px inward toward the nasal corner to cleanly back the viewer-focused iris
  const scleraDstCx = hollowCx + (isRight ? 2.5 : -2.5);
  const scScaleX = clamp((hollowW * 0.98) / Math.max(12, mainWhite.w), 0.78, 1.25);
  const scScaleY = clamp((hollowH * 1.04) / Math.max(12, mainWhite.h), 0.78, 1.28);
  const scleraPng = resampleLayer(
    whitesHalf,
    (mainWhite.minX + mainWhite.maxX) * 0.5,
    (mainWhite.minY + mainWhite.maxY) * 0.5,
    scleraDstCx,
    hollowCy,
    scScaleX,
    scScaleY,
    whiteMask
  );

  // 3. Extract 100% intact, unobstructed complete iris directly from eye_irises (ZERO hole-punching!)
  const irisesHalf = copyRegion(eyeIrisesPng, (x) => inHalf(x));
  const { comps: iComps, labels: iLabels } = findComponentsWithLabels(irisesHalf, 20);
  const mainIris = [...iComps].sort((a, b) => b.count - a.count)[0];
  if (!mainIris) {
    throw new Error(`Failed to detect iris on side ${side} in eye_irises!`);
  }
  const irisMask = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) {
    if (iLabels[p] === mainIris.id) irisMask[p] = 1;
  }
  // Size iris harmoniously to fill ~96-108% of sclera vertical height (rounded top tucks naturally under upper lash!)
  // Anchor iris & pupil directly onto the canonical Starry/viewer-focused pupil center so gaze is focused, never wall-eyed!
  const scBox = findBBox(scleraPng, 24);
  const targetIrisH = Math.max(24, scBox.h * 1.06);
  const irisScale = clamp(targetIrisH / Math.max(12, mainIris.h), 0.78, 1.22);
  const irisDstCx = targetIrisCenter ? targetIrisCenter.cx : scleraDstCx;
  const irisDstCy = targetIrisCenter ? targetIrisCenter.cy : hollowCy + 0.5;
  const irisPng = resampleLayer(
    irisesHalf,
    (mainIris.minX + mainIris.maxX) * 0.5,
    (mainIris.minY + mainIris.maxY) * 0.5,
    irisDstCx,
    irisDstCy,
    irisScale,
    irisScale,
    irisMask
  );

  return {
    scleraPng,
    irisPng,
    lashesUpperPng,
    lashesLowerPng,
    creasePng,
    hasCrease: !findBBox(creasePng, 16).empty,
    hasLowerLash: !findBBox(lashesLowerPng, 16).empty,
    center: [irisDstCx / W, irisDstCy / H],
    cx: irisDstCx,
    cy: irisDstCy,
  };
}

function despillWarmLipInk(r, g, b) {
  // Neutralize both dark olive ink AND pale yellowish-green chroma fringe on lip/pout lower rims
  if (g > r * 0.86 && r < 145) {
    const nr = Math.max(r, Math.round((r + g) * 0.42));
    const ng = Math.min(g, Math.round(nr * 0.72 + 4));
    const nb = Math.min(b, Math.round(nr * 0.78 + 8));
    return [nr, ng, nb];
  }
  if (g > b + 22 && g > r * 0.86) {
    const nr = Math.min(255, Math.max(r, Math.round((r + g) * 0.52)));
    const ng = Math.min(g, Math.round(nr * 0.78));
    const nb = Math.max(b, Math.round(nr * 0.68));
    return [nr, ng, nb];
  }
  if (g > r + 4 && r < 210) {
    return [r, Math.round(r * 0.82), b];
  }
  return [r, g, b];
}

/**
 * Commercial 4-Layer Open Mouth Splitter (clean perimeter lip outline, full palate cavity mask,
 * crisp upper teeth/fangs, despilled rosy tongue — zero maroon blob in lip_open, zero olive rim!)
 */
function splitCommercialOpenMouth(exprAltPng, mouthAnchorX, mouthYMin, chinY) {
  const cavity = createEmpty(W, H);
  const teeth = createEmpty(W, H);
  const tongue = createEmpty(W, H);
  const lipOpen = createEmpty(W, H);

  // Isolate ONLY the open-mouth component(s) near mouthAnchorX below mouthYMin
  const { comps, labels } = findComponentsWithLabels(exprAltPng, 20);
  const mouthComps = comps.filter(
    (c) =>
      Math.abs(c.cx - mouthAnchorX) <= 72 &&
      c.minY >= mouthYMin + 4 &&
      c.maxY <= chinY + 32 &&
      c.count >= 45
  );
  if (mouthComps.length === 0) return { cavity, teeth, tongue, lipOpen };

  mouthComps.sort((a, b) => b.count - a.count);
  const mainComp = mouthComps[0];
  const keepIds = new Set(
    mouthComps
      .filter(
        (c) =>
          c.id === mainComp.id ||
          (c.minX >= mainComp.minX - 10 &&
            c.maxX <= mainComp.maxX + 10 &&
            c.minY >= mainComp.minY - 8 &&
            c.maxY <= mainComp.maxY + 8)
      )
      .map((c) => c.id)
  );

  // Build binary silhouette mask for accurate border-distance outline detection
  const mMinX = Math.max(2, mainComp.minX - 2);
  const mMaxX = Math.min(W - 3, mainComp.maxX + 2);
  const mMinY = Math.max(2, mainComp.minY - 2);
  const mMaxY = Math.min(H - 3, mainComp.maxY + 2);
  const mH = Math.max(1, mMaxY - mMinY);

  const mask = new Uint8Array(W * H);
  for (let y = mMinY; y <= mMaxY; y++) {
    for (let x = mMinX; x <= mMaxX; x++) {
      const idx = y * W + x;
      if (keepIds.has(labels[idx]) && exprAltPng.data[idx * 4 + 3] >= 22) {
        mask[idx] = 1;
      }
    }
  }

  // Distance to exterior (0 = outside, 1..4 = boundary ring thickness)
  const isNearExterior = (x, y, rad) => {
    for (let dy = -rad; dy <= rad; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= H) return true;
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= W || !mask[ny * W + nx]) return true;
      }
    }
    return false;
  };

  for (let y = mMinY; y <= mMaxY; y++) {
    for (let x = mMinX; x <= mMaxX; x++) {
      const pIdx = y * W + x;
      if (!mask[pIdx]) continue;
      const i = pIdx * 4;
      const r = exprAltPng.data[i];
      const g = exprAltPng.data[i + 1];
      const b = exprAltPng.data[i + 2];
      const a = exprAltPng.data[i + 3];

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const relY = (y - mMinY) / mH;
      const nearEdge3 = isNearExterior(x, y, 3);
      const nearEdge2 = isNearExterior(x, y, 2);

      // True anime lip outline: ONLY dark rim pixels along the silhouette boundary (never dark maroon upper cavity!)
      const isDarkRedInterior = r > 96 && r - g > 38 && !nearEdge2;
      const isOutline =
        !isDarkRedInterior &&
        ((nearEdge3 && (lum < 122 || (relY < 0.22 && lum < 148))) ||
          (nearEdge2 && lum < 155 && sat < 65) ||
          (lum < 58 && r - g < 32));

      const isTeeth = !isOutline && lum > 192 && sat < 52 && relY <= 0.48;
      const isTongue =
        !isOutline &&
        !isTeeth &&
        relY >= 0.32 &&
        ((r > 170 && g > 84 && r - g < 115) || (lum > 148 && relY >= 0.48 && r > 140));

      // Solid warm crimson palate base inside cavity so stencil mask is 100% leak-free
      const palateR = Math.round(138 - relY * 14);
      const palateG = Math.round(44 - relY * 6);
      const palateB = Math.round(64 - relY * 6);

      if (isOutline) {
        const [lr, lg, lb] = despillWarmLipInk(r, g, b);
        lipOpen.data[i] = lr;
        lipOpen.data[i + 1] = lg;
        lipOpen.data[i + 2] = lb;
        lipOpen.data[i + 3] = a;
        // Inset cavity mask slightly under outer rim so cavity fill never bleeds past outline
        const cavA = nearEdge2 ? Math.round(a * 0.55) : Math.round(a * 0.92);
        cavity.data[i] = palateR;
        cavity.data[i + 1] = palateG;
        cavity.data[i + 2] = palateB;
        cavity.data[i + 3] = cavA;
      } else {
        cavity.data[i] = palateR;
        cavity.data[i + 1] = palateG;
        cavity.data[i + 2] = palateB;
        cavity.data[i + 3] = a;

        if (isTeeth) {
          teeth.data[i] = Math.min(255, r + 6);
          teeth.data[i + 1] = Math.min(255, g + 6);
          teeth.data[i + 2] = Math.min(255, b + 8);
          teeth.data[i + 3] = a;
        } else if (isTongue) {
          const [tr, tg, tb] = despillWarmLipInk(r, g, b);
          tongue.data[i] = Math.min(255, Math.max(tr, 185));
          tongue.data[i + 1] = Math.min(tg, Math.round(Math.max(tr, 185) * 0.68));
          tongue.data[i + 2] = Math.min(tb, Math.round(Math.max(tr, 185) * 0.72));
          tongue.data[i + 3] = a;
        } else {
          // Despill dark interior cavity pixels cleanly
          const cr = Math.max(r, palateR - 18);
          const cg = Math.min(g, Math.round(cr * 0.44));
          const cb = Math.min(b, Math.round(cr * 0.54));
          cavity.data[i] = cr;
          cavity.data[i + 1] = cg;
          cavity.data[i + 2] = cb;
          cavity.data[i + 3] = a;
        }
      }
    }
  }

  // Horizontally align open mouth to mouthAnchorX if shifted slightly between sheets
  const openBox = findBBox(cavity, 20);
  if (!openBox.empty) {
    const openCx = openBox.x + openBox.w * 0.5;
    const dx = clamp(mouthAnchorX - openCx, -10, 10);
    if (Math.abs(dx) > 1.5) {
      return {
        cavity: resampleLayer(cavity, openCx, openBox.y + openBox.h * 0.5, openCx + dx, openBox.y + openBox.h * 0.5, 1, 1),
        teeth: resampleLayer(teeth, openCx, openBox.y + openBox.h * 0.5, openCx + dx, openBox.y + openBox.h * 0.5, 1, 1),
        tongue: resampleLayer(tongue, openCx, openBox.y + openBox.h * 0.5, openCx + dx, openBox.y + openBox.h * 0.5, 1, 1),
        lipOpen: resampleLayer(lipOpen, openCx, openBox.y + openBox.h * 0.5, openCx + dx, openBox.y + openBox.h * 0.5, 1, 1),
      };
    }
  }
  return { cavity, teeth, tongue, lipOpen };
}

/**
 * Clean connected-component extractor for rounded O/U mouth_pout (eliminates stray star tips & aligns center!)
 */
function extractCleanMouthPout(poutStarryPng, mouthAnchorX, mouthAnchorY, eyeMouthMidY, chinY) {
  const { comps, labels } = findComponentsWithLabels(poutStarryPng, 22);
  const candidates = comps.filter(
    (c) =>
      Math.abs(c.cx - mouthAnchorX) <= 75 &&
      c.minY >= eyeMouthMidY + 8 &&
      c.maxY <= chinY + 34 &&
      c.count >= 80
  );
  if (candidates.length === 0) {
    return copyRegion(poutStarryPng, (x, y) => Math.abs(x - mouthAnchorX) <= 55 && y > eyeMouthMidY + 12 && y <= chinY + 25);
  }
  candidates.sort((a, b) => b.count - a.count);
  const mainPout = candidates[0];
  const keepIds = new Set(
    candidates
      .filter(
        (c) =>
          c.id === mainPout.id ||
          (c.minX >= mainPout.minX - 6 &&
            c.maxX <= mainPout.maxX + 6 &&
            c.minY >= mainPout.minY - 6 &&
            c.maxY <= mainPout.maxY + 6)
      )
      .map((c) => c.id)
  );

  const rawPout = copyRegion(poutStarryPng, (x, y, r, g, b, a) => {
    if (!keepIds.has(labels[y * W + x])) return false;
    const [nr, ng, nb] = despillWarmLipInk(r, g, b);
    return [nr, ng, nb, a];
  });

  const poutBox = findBBox(rawPout, 20);
  if (!poutBox.empty) {
    const poutCx = poutBox.x + poutBox.w * 0.5;
    const poutCy = poutBox.y + poutBox.h * 0.5;
    const dx = clamp(mouthAnchorX - poutCx, -12, 12);
    const dy = clamp(mouthAnchorY - poutCy, -8, 8);
    if (Math.abs(dx) > 1.0 || Math.abs(dy) > 1.0) {
      return resampleLayer(rawPout, poutCx, poutCy, poutCx + dx, poutCy + dy, 1, 1);
    }
  }
  return rawPout;
}

function buildNeckShadow(bodyInnerPng, chinY) {
  const neckShadow = createEmpty(W, H);
  const ncx = MID_X;
  const ncy = Math.round(chinY + 14);
  const nrx = 34;
  const nry = 20;
  for (let y = Math.max(0, ncy - 24); y <= Math.min(H - 1, ncy + 26); y++) {
    for (let x = Math.max(0, ncx - 40); x <= Math.min(W - 1, ncx + 40); x++) {
      const bi = (y * W + x) * 4;
      if (bodyInnerPng.data[bi + 3] < 120) continue;
      const d = Math.hypot((x - ncx) / nrx, (y - ncy) / nry);
      if (d < 1.0) {
        const falloff = Math.pow(1 - d, 1.55);
        neckShadow.data[bi] = 122;
        neckShadow.data[bi + 1] = 82;
        neckShadow.data[bi + 2] = 112;
        neckShadow.data[bi + 3] = Math.round(falloff * 115);
      }
    }
  }
  return neckShadow;
}

/**
 * Splits Knight's ahoge cleanly off the top of hair_bangs (and removes it from hair_bangs with soft root blend)
 */
function splitKnightAhoge(hairBangsPng) {
  const ahoge = createEmpty(W, H);
  const bangsClean = clonePng(hairBangsPng);

  // Find top of crown by finding the first row near center where hair width > 110px
  let crownTopY = 95;
  for (let y = 10; y < 260; y++) {
    let minX = W, maxX = -1, cnt = 0;
    for (let x = MID_X - 160; x <= MID_X + 160; x++) {
      if (hairBangsPng.data[(y * W + x) * 4 + 3] > 120) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        cnt++;
      }
    }
    if (cnt > 85 && maxX - minX > 105) {
      crownTopY = y;
      break;
    }
  }
  const splitY = crownTopY + 6;
  let rootSumX = 0, rootCnt = 0;

  for (let y = 0; y <= splitY + 8; y++) {
    for (let x = MID_X - 50; x <= MID_X + 100; x++) {
      const i = (y * W + x) * 4;
      const a = hairBangsPng.data[i + 3];
      if (a === 0) continue;
      if (y <= splitY) {
        ahoge.data[i] = hairBangsPng.data[i];
        ahoge.data[i + 1] = hairBangsPng.data[i + 1];
        ahoge.data[i + 2] = hairBangsPng.data[i + 2];
        ahoge.data[i + 3] = a;
        // Fade bangs clean right below split
        if (y < splitY - 4) {
          bangsClean.data[i + 3] = 0;
        } else {
          const keep = (y - (splitY - 4)) / 4;
          bangsClean.data[i + 3] = Math.round(a * keep);
        }
        if (y >= splitY - 4) {
          rootSumX += x;
          rootCnt++;
        }
      } else {
        const rootFade = Math.max(0, 1 - (y - splitY) / 8);
        ahoge.data[i] = hairBangsPng.data[i];
        ahoge.data[i + 1] = hairBangsPng.data[i + 1];
        ahoge.data[i + 2] = hairBangsPng.data[i + 2];
        ahoge.data[i + 3] = Math.round(a * rootFade);
      }
    }
  }

  const rootX = rootCnt > 0 ? rootSumX / rootCnt : MID_X + 18;
  return { ahoge, bangsClean, pivot: [rootX / W, splitY / H] };
}

function alphaComposite(dst, src, dx = 0, dy = 0, opacity = 1) {
  const dw = dst.width, dh = dst.height;
  for (let y = 0; y < src.height; y++) {
    const ty = Math.round(y + dy);
    if (ty < 0 || ty >= dh) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = Math.round(x + dx);
      if (tx < 0 || tx >= dw) continue;
      const si = (y * src.width + x) * 4;
      const sa = (src.data[si + 3] / 255) * opacity;
      if (sa <= 0.001) continue;
      const di = (ty * dw + tx) * 4;
      const da = dst.data[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA > 0) {
        dst.data[di] = Math.round((src.data[si] * sa + dst.data[di] * da * (1 - sa)) / outA);
        dst.data[di + 1] = Math.round((src.data[si + 1] * sa + dst.data[di + 1] * da * (1 - sa)) / outA);
        dst.data[di + 2] = Math.round((src.data[si + 2] * sa + dst.data[di + 2] * da * (1 - sa)) / outA);
        dst.data[di + 3] = Math.round(outA * 255);
      }
    }
  }
}

/**
 * Automatically detects neck collarbone Y from body_inner width profile below chinY
 */
function detectNeckPivotY(bodyInnerPng, chinY) {
  const startY = Math.round(chinY + 8);
  const endY = Math.min(H - 1, Math.round(chinY + 120));
  let minWidth = 9999;
  let narrowY = Math.round(chinY + 25);
  const widths = [];
  for (let y = startY; y <= endY; y++) {
    let minX = W, maxX = -1;
    for (let x = MID_X - 180; x <= MID_X + 180; x++) {
      if (bodyInnerPng.data[(y * W + x) * 4 + 3] > 140) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    const span = maxX > minX ? maxX - minX : 0;
    widths.push({ y, span });
    if (span > 25 && span < minWidth) {
      minWidth = span;
      narrowY = y;
    }
  }
  // Collarbone is where neck begins widening significantly (> 1.45x min neck width)
  for (const row of widths) {
    if (row.y > narrowY && row.span > minWidth * 1.45) {
      return row.y;
    }
  }
  return Math.round(chinY + 42);
}

function processAvatar(av) {
  console.log(`\n=== Processing Avatar: ${av.id} (${av.modelName}) ===`);
  const outModelDir = av.outModelDir;
  const outPartsDir = path.join(outModelDir, 'parts');
  const relPrefix = `./models/${av.id}/parts`;

  fs.mkdirSync(outPartsDir, { recursive: true });
  for (const f of fs.readdirSync(outPartsDir)) {
    if (f.endsWith('.png')) fs.unlinkSync(path.join(outPartsDir, f));
  }

  // Load & chroma-key every NB3 sheet
  const loadKeyed = (key, opts = {}) => {
    const raw = loadAsCanonicalPng(av.sheets[key], `${av.id}_${key}`);
    return removeChromaGreen(raw, opts);
  };

  const backHair = loadKeyed('back_hair');
  const bodyInner = loadKeyed('body_inner');
  const armsSleeves = loadKeyed('arms_sleeves');
  const skirtPleated = loadKeyed('skirt_pleated');
  const jacketTorso = loadKeyed('jacket_torso');
  const faceEarless = loadKeyed('face_earless');
  const earsOnly = loadKeyed('ears_only');
  let hairBangs = loadKeyed('hair_bangs');
  const hairSides = loadKeyed('hair_sides');
  const featuresNeutral = loadKeyed('features_neutral', { keepTinyDots: true });
  const eyeWhites = loadKeyed('eye_whites');
  const eyeIrises = loadKeyed('eye_irises');
  const eyeLashes = loadKeyed('eye_lashes', { keepTinyDots: true });
  const exprAlt = loadKeyed('expr_alt', { keepTinyDots: true });
  const poutStarry = loadKeyed('pout_starry', { keepTinyDots: true });

  const extraSheet = av.sheets.extra ? loadKeyed('extra') : null;

  // Measure face & neck anatomy directly from face_earless and body_inner
  const faceBox = findBBox(faceEarless, 20);
  const chinY = faceBox.y + faceBox.h - 1;
  const headPivot = [0.5, (chinY - 8) / H];
  const neckY = detectNeckPivotY(bodyInner, chinY);
  const neckPivot = [0.5, neckY / H];
  console.log(`  faceBox: x=${faceBox.x} y=${faceBox.y} w=${faceBox.w} h=${faceBox.h} | chinY=${chinY} neckY=${neckY}`);

  // Detect eyes, brows, nose, closed mouth cleanly by disjoint connected components!
  const { comps, labels } = findComponentsWithLabels(featuresNeutral, 18);
  const leftHalfComps = comps.filter((c) => c.cx < MID_X - 18 && c.count >= 45);
  const rightHalfComps = comps.filter((c) => c.cx > MID_X + 18 && c.count >= 45);

  const mainEyeRComp = [...leftHalfComps].sort((a, b) => b.count - a.count)[0];
  const mainEyeLComp = [...rightHalfComps].sort((a, b) => b.count - a.count)[0];
  if (!mainEyeRComp || !mainEyeLComp) {
    throw new Error(`[${av.id}] Failed to detect main eyes in features_neutral!`);
  }

  const eyeBottomY = Math.max(mainEyeRComp.maxY, mainEyeLComp.maxY);

  // Disjoint brow components: distinct from mainEyeComp, centered above eye center, horizontal arc
  const browRIds = new Set(
    comps
      .filter(
        (c) =>
          c.id !== mainEyeRComp.id &&
          c.cx < MID_X - 10 &&
          c.cy < mainEyeRComp.cy - 18 &&
          c.minY >= faceBox.y - 10 &&
          c.w >= 16 &&
          c.h <= 34
      )
      .map((c) => c.id)
  );
  const browLIds = new Set(
    comps
      .filter(
        (c) =>
          c.id !== mainEyeLComp.id &&
          c.cx > MID_X + 10 &&
          c.cy < mainEyeLComp.cy - 18 &&
          c.minY >= faceBox.y - 10 &&
          c.w >= 16 &&
          c.h <= 34
      )
      .map((c) => c.id)
  );

  // Build exact brow exclusion mask (dilated by 2px so brow fringes never enter sclera!)
  const browExcludeMask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const lid = labels[y * W + x];
      if (browRIds.has(lid) || browLIds.has(lid)) {
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < W) browExcludeMask[ny * W + nx] = 1;
          }
        }
      }
    }
  }

  const browR = copyRegion(featuresNeutral, (x, y) => browRIds.has(labels[y * W + x]));
  const browL = copyRegion(featuresNeutral, (x, y) => browLIds.has(labels[y * W + x]));
  const browRRefBox = findBBox(browR, 16);
  const browLRefBox = findBBox(browL, 16);
  const eyeMidX = (mainEyeRComp.cx + mainEyeLComp.cx) * 0.5;

  // Center mouth & nose below eyeBottomY
  const centerBelowComps = comps
    .filter(
      (c) =>
        c.id !== mainEyeRComp.id &&
        c.id !== mainEyeLComp.id &&
        Math.abs(c.cx - eyeMidX) <= 68 &&
        c.minY >= eyeBottomY - 8 &&
        c.maxY <= chinY + 18
    )
    .sort((a, b) => a.cy - b.cy);

  const mouthClosedComp = centerBelowComps[centerBelowComps.length - 1];
  const noseCutY = mouthClosedComp ? mouthClosedComp.minY - 5 : Math.round((eyeBottomY + chinY) / 2);

  // Build strict component-based nose mask so inner corners of eyes NEVER bleed into nose.png!
  const noseMask = new Uint8Array(W * H);
  const noseCompIds = new Set(
    comps
      .filter(
        (c) =>
          c.id !== mainEyeRComp.id &&
          c.id !== mainEyeLComp.id &&
          c !== mouthClosedComp &&
          Math.abs(c.cx - eyeMidX) <= 22 &&
          c.minX >= mainEyeRComp.maxX - 4 &&
          c.maxX <= mainEyeLComp.minX + 4 &&
          c.minY >= eyeBottomY - 8 &&
          c.maxY <= noseCutY &&
          c.w <= 22 &&
          c.h <= 26
      )
      .map((c) => c.id)
  );
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (noseCompIds.has(labels[y * W + x])) {
        // Include 2px anti-aliased fringe around the nose dot only
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < W) {
              const lid = labels[ny * W + nx];
              if (lid !== mainEyeRComp.id && lid !== mainEyeLComp.id) {
                noseMask[ny * W + nx] = 1;
              }
            }
          }
        }
      }
    }
  }

  const nose = copyRegion(
    featuresNeutral,
    (x, y, r, g, b, a) => {
      if (!noseMask[y * W + x]) return false;
      // Despill & warm-tint tiny anime nose shadow dot so it is never olive/greenish
      const wr = Math.min(255, Math.max(r, 148));
      const wg = Math.min(g, Math.round(wr * 0.78));
      const wb = Math.min(b, Math.round(wr * 0.72));
      return [wr, wg, wb, a];
    }
  );
  const mouthClosed = copyRegion(
    featuresNeutral,
    (x, y, r, g, b, a) => {
      if (!(Math.abs(x - eyeMidX) <= 78 && y > noseCutY && y <= chinY + 20)) return false;
      const [nr, ng, nb] = despillWarmLipInk(r, g, b);
      return [nr, ng, nb, a];
    }
  );

  const refEyeCyAvg = (mainEyeRComp.cy + mainEyeLComp.cy) / 2;
  const mouthClosedBox = findBBox(mouthClosed, 10);
  const mouthCx = mouthClosedBox.empty ? eyeMidX : mouthClosedBox.x + mouthClosedBox.w / 2;
  const mouthCy = mouthClosedBox.empty ? refEyeCyAvg + 60 : mouthClosedBox.y + mouthClosedBox.h / 2;
  const eyeMouthMidY = Math.round((refEyeCyAvg + mouthCy) / 2);

  // Starry eyes & clean component-isolated O/U pout mouth from pout_starry (extract starry first so irises align 1:1!)
  const starryR = copyRegion(poutStarry, (x, y) => x < MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const starryL = copyRegion(poutStarry, (x, y) => x >= MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const mouthPout = extractCleanMouthPout(poutStarry, mouthCx, mouthCy + 2, eyeMouthMidY, chinY);
  const starryRBox = findBBox(starryR, 20);
  const starryLBox = findBBox(starryL, 20);
  const starryRCenter = starryRBox.empty ? null : { cx: starryRBox.x + starryRBox.w * 0.5, cy: starryRBox.y + starryRBox.h * 0.5 };
  const starryLCenter = starryLBox.empty ? null : { cx: starryLBox.x + starryLBox.w * 0.5, cy: starryLBox.y + starryLBox.h * 0.5 };

  // Ground-up dedicated NB3 eye extraction (sclera from eye_whites, full intact iris from eye_irises, hollow lashes from eye_lashes!)
  const eyeR = extractDedicatedEye('R', eyeWhites, eyeIrises, eyeLashes, mainEyeRComp, browRRefBox, starryRCenter);
  const eyeL = extractDedicatedEye('L', eyeWhites, eyeIrises, eyeLashes, mainEyeLComp, browLRefBox, starryLCenter);
  console.log(`  eyeR=(${eyeR.cx.toFixed(1)},${eyeR.cy.toFixed(1)}) eyeL=(${eyeL.cx.toFixed(1)},${eyeL.cy.toFixed(1)}) mouth=(${mouthCx.toFixed(1)},${mouthCy.toFixed(1)}) creaseR=${eyeR.hasCrease} lowerR=${eyeR.hasLowerLash}`);

  // Closed eyes & clean 4-layer open mouth from expr_alt
  const eyeRClosed = copyRegion(exprAlt, (x, y) => x < MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const eyeLClosed = copyRegion(exprAlt, (x, y) => x >= MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const openMouth = splitCommercialOpenMouth(exprAlt, mouthCx, eyeMouthMidY, chinY);

  // Goth bare-shoulder seamless blending: soften outer dark shoulder-socket contour on body_inner where arms overlap
  if (av.id === 'goth') {
    for (let y = 370; y <= 490; y++) {
      // Find leftmost and rightmost opaque pixels of body_inner on this row
      let rowMinX = W, rowMaxX = -1;
      for (let x = 250; x <= 614; x++) {
        if (bodyInner.data[(y * W + x) * 4 + 3] > 60) {
          if (x < rowMinX) rowMinX = x;
          if (x > rowMaxX) rowMaxX = x;
        }
      }
      if (rowMaxX <= rowMinX) continue;
      // Only feather the outer 12px of body_inner where arms_sleeves provides bare skin behind it
      for (let dx = 0; dx < 12; dx++) {
        for (const x of [rowMinX + dx, rowMaxX - dx]) {
          if (x < 0 || x >= W) continue;
          const ai = (y * W + x) * 4;
          if (armsSleeves.data[ai + 3] > 180) {
            const fade = clamp((dx - 2) / 10, 0, 1);
            bodyInner.data[ai + 3] = Math.round(bodyInner.data[ai + 3] * fade);
          }
        }
      }
    }
  }

  // Goth high-low skirt split: full sweeping train behind thighs (zIndex 1) + front mini-skirt above arched hem (zIndex 6)
  let gothSkirtBack = null;
  let skirtFront = skirtPleated;
  if (av.id === 'goth') {
    gothSkirtBack = clonePng(skirtPleated);
    skirtFront = copyRegion(skirtPleated, (x, y) => {
      const dx = Math.abs(x - MID_X);
      if (dx < 192) {
        const hemY = 880 - Math.pow(dx / 192, 2) * 56;
        if (y > hemY) return false;
      }
      return true;
    });
  }

  // Symmetrical pairs split cleanly at MID_X
  let armR = copyRegion(armsSleeves, (x) => x < MID_X);
  let armL = copyRegion(armsSleeves, (x) => x >= MID_X);

  // For Knight: split shoulder pauldrons onto dedicated foreground layers (zIndex 8, 9 above torso!)
  // so the ornate white-and-gold pauldrons cleanly overlap & hide the upper-arm/torso joint!
  let pauldronR = null;
  let pauldronL = null;
  if (av.id === 'knight') {
    const splitKnightPauldron = (armPng, isRightSide) => {
      const armBox = findBBox(armPng, 20);
      // Pauldron ends cleanly strictly ABOVE the black-and-gold bicep band (pTopY + 148)
      const pTopY = armBox.y;
      const pMaxY = pTopY + 148;
      const pauldron = createEmpty(W, H);
      const lowerArm = clonePng(armPng);

      // Identify warm rosy/peach arm skin pixels right underneath the inner gold pauldron rim
      const isSkinOrBand = new Uint8Array(W * H);
      const isArmor = new Uint8Array(W * H);
      for (let y = pTopY; y <= Math.min(H - 1, pMaxY + 16); y++) {
        for (let x = armBox.x; x < armBox.x + armBox.w; x++) {
          const i = (y * W + x) * 4;
          const a = armPng.data[i + 3];
          if (a < 16) continue;
          const r = armPng.data[i], g = armPng.data[i + 1], b = armPng.data[i + 2];
          // Rosy peach skin has high R > G + 36 and nearly equal G & B (whereas gold has G >> B!)
          const isSkin = r > 155 && r - g > 36 && g - b < 24;
          // Exclude narrow vertical dark inner-arm edge strictly below the gold shoulder hook (y > pTopY + 96)
          const innerSkinEdge =
            y > pTopY + 96 &&
            (isRightSide ? x > armBox.x + armBox.w - 16 : x < armBox.x + 16);
          if (y > pMaxY || isSkin || innerSkinEdge) {
            isSkinOrBand[y * W + x] = 1;
          } else {
            isArmor[y * W + x] = 1;
          }
        }
      }

      // Keep the largest connected armor component in the upper shoulder region (the pauldron itself!)
      // plus its immediate 2px dark outline
      const pVisited = new Uint8Array(W * H);
      const q = new Int32Array(W * H);
      let bestComp = [];
      for (let y = pTopY; y <= pMaxY; y++) {
        for (let x = armBox.x; x < armBox.x + armBox.w; x++) {
          const st = y * W + x;
          if (pVisited[st] || !isArmor[st]) continue;
          let hd = 0, tl = 0;
          q[tl++] = st;
          pVisited[st] = 1;
          while (hd < tl) {
            const cur = q[hd++];
            const cx = cur % W, cy = (cur - cx) / W;
            const nbs = [cur - 1, cur + 1, cur - W, cur + W];
            for (const nb of nbs) {
              if (nb >= 0 && nb < W * H && !pVisited[nb] && isArmor[nb]) {
                pVisited[nb] = 1;
                q[tl++] = nb;
              }
            }
          }
          if (tl > bestComp.length) {
            bestComp = Array.from(q.subarray(0, tl));
          }
        }
      }

      const pauldronMask = new Uint8Array(W * H);
      for (const p of bestComp) pauldronMask[p] = 1;
      // Fill any tiny enclosed interior holes inside the armor plate (e.g. warm gold specular dots)
      for (let y = pTopY + 2; y <= pMaxY - 2; y++) {
        let minPx = W, maxPx = -1;
        for (let x = armBox.x; x < armBox.x + armBox.w; x++) {
          if (pauldronMask[y * W + x]) {
            if (x < minPx) minPx = x;
            if (x > maxPx) maxPx = x;
          }
        }
        for (let x = minPx + 1; x < maxPx; x++) {
          const p = y * W + x;
          if (!pauldronMask[p] && !isSkinOrBand[p] && armPng.data[p * 4 + 3] > 20) {
            pauldronMask[p] = 1;
          }
        }
      }
      // Include 1px adjacent outline pixels that aren't skin/band
      const dilated = new Uint8Array(pauldronMask);
      for (let y = pTopY; y <= pMaxY; y++) {
        for (let x = armBox.x; x < armBox.x + armBox.w; x++) {
          const p = y * W + x;
          if (pauldronMask[p] || isSkinOrBand[p] || armPng.data[p * 4 + 3] < 16) continue;
          if (pauldronMask[p - 1] || pauldronMask[p + 1] || pauldronMask[p - W] || pauldronMask[p + W]) {
            dilated[p] = 1;
          }
        }
      }

      for (let y = pTopY; y <= pMaxY; y++) {
        for (let x = armBox.x; x < armBox.x + armBox.w; x++) {
          const p = y * W + x;
          if (!dilated[p]) continue;
          const i = p * 4;
          pauldron.data[i] = armPng.data[i];
          pauldron.data[i + 1] = armPng.data[i + 1];
          pauldron.data[i + 2] = armPng.data[i + 2];
          pauldron.data[i + 3] = armPng.data[i + 3];
          // Only erase upper pauldron dome above y = pTopY + 122 from lowerArm so the lower bicep & band stay 100% solid!
          if (y < pTopY + 122) {
            lowerArm.data[i + 3] = 0;
          }
        }
      }
      return { pauldron, lowerArm };
    };

    const resR = splitKnightPauldron(armR, true);
    const resL = splitKnightPauldron(armL, false);
    pauldronR = resR.pauldron;
    armR = resR.lowerArm;
    pauldronL = resL.pauldron;
    armL = resL.lowerArm;
  }
  const earR = copyRegion(earsOnly, (x) => x < MID_X);
  const earL = copyRegion(earsOnly, (x) => x >= MID_X);
  const hairSideR = copyRegion(hairSides, (x) => x < MID_X);
  const hairSideL = copyRegion(hairSides, (x) => x >= MID_X);
  const neckShadow = buildNeckShadow(bodyInner, chinY);

  // Character-specific special layers
  let ahogeData = null;
  if (av.hasAhoge) {
    ahogeData = splitKnightAhoge(hairBangs);
    hairBangs = ahogeData.bangsClean;
  }

  // Save core parts
  const save = (img, name, pad = 8) => cropAndSave(img, outPartsDir, relPrefix, name, pad);
  const saved = {
    back_hair: save(backHair, 'back_hair', 12),
    arm_R: save(armR, 'arm_R', 10),
    arm_L: save(armL, 'arm_L', 10),
    body_inner: save(bodyInner, 'body_inner', 8),
    neck_shadow: save(neckShadow, 'neck_shadow', 6),
    skirt_pleated: save(skirtFront, 'skirt_pleated', 10),
    jacket_torso: save(jacketTorso, 'jacket_torso', 10),
    ear_R: save(earR, 'ear_R', 6),
    ear_L: save(earL, 'ear_L', 6),
    face_base: save(faceEarless, 'face_base', 10),
    nose: save(nose, 'nose', 4),
    eye_R_sclera: save(eyeR.scleraPng, 'eye_R_sclera', 6),
    eye_L_sclera: save(eyeL.scleraPng, 'eye_L_sclera', 6),
    eye_R_iris: save(eyeR.irisPng, 'eye_R_iris', 6),
    eye_L_iris: save(eyeL.irisPng, 'eye_L_iris', 6),
    eye_R_starry: save(starryR, 'eye_R_starry', 6),
    eye_L_starry: save(starryL, 'eye_L_starry', 6),
    eye_R_lashes_lower: eyeR.hasLowerLash ? save(eyeR.lashesLowerPng, 'eye_R_lashes_lower', 4) : null,
    eye_L_lashes_lower: eyeL.hasLowerLash ? save(eyeL.lashesLowerPng, 'eye_L_lashes_lower', 4) : null,
    eye_R_lashes_upper: save(eyeR.lashesUpperPng, 'eye_R_lashes_upper', 6),
    eye_L_lashes_upper: save(eyeL.lashesUpperPng, 'eye_L_lashes_upper', 6),
    eye_R_crease: eyeR.hasCrease ? save(eyeR.creasePng, 'eye_R_crease', 4) : null,
    eye_L_crease: eyeL.hasCrease ? save(eyeL.creasePng, 'eye_L_crease', 4) : null,
    eye_R_closed: save(eyeRClosed, 'eye_R_closed', 6),
    eye_L_closed: save(eyeLClosed, 'eye_L_closed', 6),
    mouth_cavity: save(openMouth.cavity, 'mouth_cavity', 6),
    mouth_tongue: save(openMouth.tongue, 'mouth_tongue', 6),
    mouth_teeth: save(openMouth.teeth, 'mouth_teeth', 4),
    mouth_lip_open: save(openMouth.lipOpen, 'mouth_lip_open', 6),
    mouth_pout: save(mouthPout, 'mouth_pout', 6),
    mouth_closed: save(mouthClosed, 'mouth_closed', 6),
    brow_R: save(browR, 'brow_R', 6),
    brow_L: save(browL, 'brow_L', 6),
    hair_side_R: save(hairSideR, 'hair_side_R', 10),
    hair_side_L: save(hairSideL, 'hair_side_L', 10),
    hair_bangs: save(hairBangs, 'hair_bangs', 10),
  };

  if (ahogeData) {
    saved.ahoge = save(ahogeData.ahoge, 'ahoge', 8);
  }

  // Dynamic pivots calculated directly from each part's actual bounding box!
  const armRBox = saved.arm_R.rawBox;
  const armLBox = saved.arm_L.rawBox;
  const skirtBox = saved.skirt_pleated.rawBox;
  const jacketBox = saved.jacket_torso.rawBox;
  const earRBox = saved.ear_R.rawBox;
  const earLBox = saved.ear_L.rawBox;
  const noseBox = saved.nose.rawBox;
  const browRBox = saved.brow_R.rawBox;
  const browLBox = saved.brow_L.rawBox;
  const hairSideRBox = saved.hair_side_R.rawBox;
  const hairSideLBox = saved.hair_side_L.rawBox;
  const hairBangsBox = saved.hair_bangs.rawBox;
  const mouthCenter = [(mouthClosedBox.x + mouthClosedBox.w / 2) / W, mouthCy / H];

  const parts = [
    { id: 'back_hair', name: 'Back Hair & Ponytail', nameZh: '后发与高马尾', group: 'hair', zIndex: 0, pivot: [0.5, Math.max(0.12, (faceBox.y + 40) / H)], meshCols: 16, meshRows: 14, ...saved.back_hair },
  ];

  // Character-specific extra layers
  if (av.id === 'knight' && extraSheet) {
    saved.cape_back = save(extraSheet, 'cape_back', 12);
    parts.push({
      id: 'cape_back',
      name: 'Royal Knight Cape',
      nameZh: '皇家披风（布料物理）',
      group: 'accessory',
      zIndex: 1,
      pivot: [0.5, (neckY + 25) / H],
      meshCols: 16,
      meshRows: 14,
      ...saved.cape_back,
    });
  }
  if (av.id === 'goth' && gothSkirtBack) {
    saved.cape_back = save(gothSkirtBack, 'cape_back', 12);
    parts.push({
      id: 'cape_back',
      name: 'Gothic Skirt Train',
      nameZh: '哥特裙摆后拖尾（布料物理）',
      group: 'body',
      zIndex: 1,
      pivot: [0.5, (skirtBox.y + 24) / H],
      meshCols: 16,
      meshRows: 14,
      ...saved.cape_back,
    });
  }

  parts.push(
    { id: 'arm_R', name: 'Right Arm', nameZh: '右臂与护甲', group: 'body', zIndex: 2, pivot: [(armRBox.x + armRBox.w * 0.78) / W, (armRBox.y + 48) / H], meshCols: 10, meshRows: 14, ...saved.arm_R },
    { id: 'arm_L', name: 'Left Arm', nameZh: '左臂与护甲', group: 'body', zIndex: 3, pivot: [(armLBox.x + armLBox.w * 0.22) / W, (armLBox.y + 48) / H], meshCols: 10, meshRows: 14, ...saved.arm_L },
    { id: 'body_inner', name: 'Inner Body & Neck', nameZh: '内搭躯干与颈部', group: 'body', zIndex: 4, pivot: neckPivot, meshCols: 16, meshRows: 36, ...saved.body_inner },
    { id: 'neck_shadow', name: 'Dynamic Chin Shadow', nameZh: '动态下颌颈影', group: 'body', zIndex: 5, pivot: [0.5, (chinY + 14) / H], meshCols: 6, meshRows: 4, clipBy: 'body_inner', ...saved.neck_shadow },
    { id: 'skirt_pleated', name: 'Skirt (Cloth Physics)', nameZh: '独立裙摆（布料物理）', group: 'body', zIndex: 6, pivot: [0.5, (skirtBox.y + 24) / H], meshCols: 16, meshRows: 14, ...saved.skirt_pleated },
    { id: 'jacket_torso', name: av.torsoLabel || 'Torso Outfit', nameZh: av.torsoLabelZh || '上装外甲', group: 'body', zIndex: 7, pivot: [0.5, (jacketBox.y + 45) / H], meshCols: 14, meshRows: 12, ...saved.jacket_torso },
  );

  if (av.id === 'knight' && pauldronR && pauldronL) {
    saved.pauldron_R = save(pauldronR, 'pauldron_R', 10);
    saved.pauldron_L = save(pauldronL, 'pauldron_L', 10);
    const prBox = saved.pauldron_R.rawBox;
    const plBox = saved.pauldron_L.rawBox;
    parts.push(
      {
        id: 'pauldron_R',
        name: 'Right Shoulder Pauldron',
        nameZh: '右肩铠甲护肩',
        group: 'accessory',
        zIndex: 8,
        pivot: [(prBox.x + prBox.w * 0.72) / W, (prBox.y + prBox.h * 0.42) / H],
        meshCols: 8,
        meshRows: 8,
        ...saved.pauldron_R,
      },
      {
        id: 'pauldron_L',
        name: 'Left Shoulder Pauldron',
        nameZh: '左肩铠甲护肩',
        group: 'accessory',
        zIndex: 9,
        pivot: [(plBox.x + plBox.w * 0.28) / W, (plBox.y + plBox.h * 0.42) / H],
        meshCols: 8,
        meshRows: 8,
        ...saved.pauldron_L,
      }
    );
  }

  if (av.id === 'punk' && extraSheet) {
    saved.hip_pouch_ribbon_L = save(extraSheet, 'hip_pouch_ribbon_L', 10);
    const pb = saved.hip_pouch_ribbon_L.rawBox;
    parts.push({
      id: 'hip_pouch_ribbon_L',
      name: 'Skull Thigh Pouch',
      nameZh: '骷髅腿包（惯性摆动）',
      group: 'accessory',
      zIndex: 10,
      pivot: [(pb.x + pb.w * 0.5) / W, (pb.y + 16) / H],
      meshCols: 8,
      meshRows: 10,
      ...saved.hip_pouch_ribbon_L,
    });
  }

  parts.push(
    { id: 'ear_R', name: 'Right Ear', nameZh: '右耳（反视差景深）', group: 'head', zIndex: 13, pivot: [(earRBox.x + earRBox.w * 0.65) / W, (earRBox.y + earRBox.h * 0.45) / H], meshCols: 4, meshRows: 4, ...saved.ear_R },
    { id: 'ear_L', name: 'Left Ear', nameZh: '左耳（反视差景深）', group: 'head', zIndex: 14, pivot: [(earLBox.x + earLBox.w * 0.35) / W, (earLBox.y + earLBox.h * 0.45) / H], meshCols: 4, meshRows: 4, ...saved.ear_L },
    { id: 'face_base', name: 'Earless Face (4x4 Bezier)', nameZh: '无耳脸部底模', group: 'head', zIndex: 15, pivot: headPivot, meshCols: 14, meshRows: 14, ...saved.face_base },
    { id: 'nose', name: 'Nose (+2.5D Parallax)', nameZh: '鼻尖（高景深视差）', group: 'face', zIndex: 16, pivot: [(noseBox.x + noseBox.w / 2) / W, (noseBox.y + noseBox.h / 2) / H], meshCols: 2, meshRows: 2, ...saved.nose },

    // Ground-Up Dedicated NB3 Eye Layers (clean almond sclera, complete intact iris + rim + pupil, hollow lashes!)
    { id: 'eye_R_sclera', name: 'Right Sclera (Mask)', nameZh: '右眼眼白（蒙版）', group: 'face', zIndex: 17, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_sclera },
    { id: 'eye_L_sclera', name: 'Left Sclera (Mask)', nameZh: '左眼眼白（蒙版）', group: 'face', zIndex: 18, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_sclera },
    { id: 'eye_R_iris', name: 'Right Iris (Jelly)', nameZh: '右眼虹膜（果冻物理）', group: 'face', zIndex: 19, pivot: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera', ...saved.eye_R_iris },
    { id: 'eye_L_iris', name: 'Left Iris (Jelly)', nameZh: '左眼虹膜（果冻物理）', group: 'face', zIndex: 20, pivot: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera', ...saved.eye_L_iris },
    { id: 'eye_R_starry', name: 'Right Starry Sparkle', nameZh: '右眼星芒', group: 'face', zIndex: 25, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_starry },
    { id: 'eye_L_starry', name: 'Left Starry Sparkle', nameZh: '左眼星芒', group: 'face', zIndex: 26, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_starry },
    ...(saved.eye_R_lashes_lower ? [{ id: 'eye_R_lashes_lower', name: 'Right Lower Lash', nameZh: '右眼下睫毛', group: 'face', zIndex: 27, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_lashes_lower }] : []),
    ...(saved.eye_L_lashes_lower ? [{ id: 'eye_L_lashes_lower', name: 'Left Lower Lash', nameZh: '左眼下睫毛', group: 'face', zIndex: 28, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_lashes_lower }] : []),
    { id: 'eye_R_lashes_upper', name: 'Right Upper Lash', nameZh: '右眼上睫毛（路径变形）', group: 'face', zIndex: 29, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_lashes_upper },
    { id: 'eye_L_lashes_upper', name: 'Left Upper Lash', nameZh: '左眼上睫毛（路径变形）', group: 'face', zIndex: 30, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_lashes_upper },
    ...(saved.eye_R_crease ? [{ id: 'eye_R_crease', name: 'Right Eyelid Crease', nameZh: '右眼双眼皮褶皱', group: 'face', zIndex: 31, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_crease }] : []),
    ...(saved.eye_L_crease ? [{ id: 'eye_L_crease', name: 'Left Eyelid Crease', nameZh: '左眼双眼皮褶皱', group: 'face', zIndex: 32, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_crease }] : []),
    { id: 'eye_R_closed', name: 'Right Closed Smile', nameZh: '右眼微笑闭眼', group: 'face', zIndex: 33, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_closed },
    { id: 'eye_L_closed', name: 'Left Closed Smile', nameZh: '左眼微笑闭眼', group: 'face', zIndex: 34, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_closed },

    // 6-Layer High-Density 4x4 Bezier AIUEO + VBridger Talking Mouth
    { id: 'mouth_cavity', name: 'Mouth Cavity (Mask)', nameZh: '口腔内壁（蒙版）', group: 'face', zIndex: 35, pivot: mouthCenter, meshCols: 14, meshRows: 10, ...saved.mouth_cavity },
    { id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头（蒙版裁剪）', group: 'face', zIndex: 36, pivot: mouthCenter, meshCols: 10, meshRows: 6, clipBy: 'mouth_cavity', ...saved.mouth_tongue },
    { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿（蒙版裁剪）', group: 'face', zIndex: 37, pivot: mouthCenter, meshCols: 10, meshRows: 4, clipBy: 'mouth_cavity', ...saved.mouth_teeth },
    { id: 'mouth_lip_open', name: 'Open Lip Outline', nameZh: '张口唇线（A/I/E）', group: 'face', zIndex: 38, pivot: mouthCenter, meshCols: 14, meshRows: 10, ...saved.mouth_lip_open },
    { id: 'mouth_pout', name: 'Rounded Pout O/U', nameZh: '嘟嘴圆唇（O/U 专用）', group: 'face', zIndex: 39, pivot: mouthCenter, meshCols: 12, meshRows: 10, ...saved.mouth_pout },
    { id: 'mouth_closed', name: 'Closed Lip Line', nameZh: '闭口微笑唇线', group: 'face', zIndex: 40, pivot: mouthCenter, meshCols: 12, meshRows: 6, ...saved.mouth_closed },

    // Brows & Front Hair
    { id: 'brow_R', name: 'Right Eyebrow', nameZh: '右眉毛', group: 'face', zIndex: 41, pivot: [(browRBox.x + browRBox.w / 2) / W, (browRBox.y + browRBox.h / 2) / H], meshCols: 8, meshRows: 2, ...saved.brow_R },
    { id: 'brow_L', name: 'Left Eyebrow', nameZh: '左眉毛', group: 'face', zIndex: 42, pivot: [(browLBox.x + browLBox.w / 2) / W, (browLBox.y + browLBox.h / 2) / H], meshCols: 8, meshRows: 2, ...saved.brow_L },
    { id: 'hair_side_R', name: 'Right Side Hair', nameZh: '右侧发（三段摆）', group: 'hair', zIndex: 43, pivot: [(hairSideRBox.x + hairSideRBox.w * 0.65) / W, (hairSideRBox.y + 24) / H], meshCols: 10, meshRows: 14, ...saved.hair_side_R },
    { id: 'hair_side_L', name: 'Left Side Hair', nameZh: '左侧发（三段摆）', group: 'hair', zIndex: 44, pivot: [(hairSideLBox.x + hairSideLBox.w * 0.35) / W, (hairSideLBox.y + 24) / H], meshCols: 10, meshRows: 14, ...saved.hair_side_L },
    { id: 'hair_bangs', name: 'Front Bangs & Crown', nameZh: '前刘海与头顶发冠', group: 'hair', zIndex: 45, pivot: [0.5, (hairBangsBox.y + 32) / H], meshCols: 14, meshRows: 12, ...saved.hair_bangs },
  );

  if (ahogeData) {
    parts.push({
      id: 'ahoge',
      name: 'Bouncy Ahoge',
      nameZh: '独立呆毛（高弹物理）',
      group: 'hair',
      zIndex: 46,
      pivot: ahogeData.pivot,
      meshCols: 6,
      meshRows: 6,
      ...saved.ahoge,
    });
  }

  if (av.id === 'goth' && extraSheet) {
    // Split Goth's headgear into ponytail roses+ribbon (left) and tiara crown (center-top)
    const rosesR = copyRegion(extraSheet, (x, y) => x < MID_X - 65 || (x < MID_X - 45 && y > 135));
    const crownTop = copyRegion(extraSheet, (x, y) => !(x < MID_X - 65 || (x < MID_X - 45 && y > 135)));
    saved.headgear_roses = save(rosesR, 'headgear_roses', 10);
    saved.headgear_crown = save(crownTop, 'headgear_crown', 10);
    const rb = saved.headgear_roses.rawBox;
    const cb = saved.headgear_crown.rawBox;
    parts.push(
      {
        id: 'headgear_roses',
        name: 'Ponytail Roses & Ribbon',
        nameZh: '玫瑰与暗紫发带',
        group: 'accessory',
        zIndex: 11,
        pivot: [(rb.x + rb.w * 0.72) / W, (rb.y + 42) / H],
        meshCols: 8,
        meshRows: 10,
        ...saved.headgear_roses,
      },
      {
        id: 'headgear_crown',
        name: 'Gothic Tiara Crown',
        nameZh: '哥特黑金皇冠',
        group: 'accessory',
        zIndex: 46,
        pivot: [0.5, (cb.y + cb.h * 0.85) / H],
        meshCols: 8,
        meshRows: 6,
        ...saved.headgear_crown,
      }
    );
  }

  const cleanParts = parts
    .sort((a, b) => a.zIndex - b.zIndex)
    .map(({ rawBox, ...rest }) => ({
      ...rest,
      visible: true,
      opacity: 1,
    }));

  const manifest = {
    modelName: av.modelName,
    version: '3.0.0-nb3-live2d',
    canvasWidth: W,
    canvasHeight: H,
    headPivot,
    neckPivot,
    eyeLCenter: eyeL.center,
    eyeRCenter: eyeR.center,
    mouthCenter,
    parts: cleanParts,
  };

  fs.writeFileSync(path.join(outModelDir, 'rig.json'), JSON.stringify(manifest, null, 2));
  console.log(`  Saved ${cleanParts.length} RGBA parts + rig.json to ${outModelDir}`);

  // Build side-by-side verification composite (Left = Neutral, Right = Starry + Open Smile + dynamic shift)
  const comp = createEmpty(W * 2, H);
  for (let i = 0; i < comp.data.length; i += 4) {
    comp.data[i] = 22; comp.data[i + 1] = 28; comp.data[i + 2] = 44; comp.data[i + 3] = 255;
  }

  const skipNeutral = new Set(['eye_R_starry', 'eye_L_starry', 'eye_R_closed', 'eye_L_closed', 'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open', 'mouth_pout']);
  const skipAlt = new Set(['eye_R_closed', 'eye_L_closed', 'mouth_closed', 'mouth_pout']);

  for (const p of cleanParts) {
    const img = PNG.sync.read(fs.readFileSync(path.join(outPartsDir, `${p.id}.png`)));
    if (!skipNeutral.has(p.id)) {
      alphaComposite(comp, img, p.bounds.x, p.bounds.y, 1);
    }
    if (!skipAlt.has(p.id)) {
      let sx = 0;
      if (p.id === 'hair_side_R') sx = -6;
      if (p.id === 'hair_side_L') sx = 6;
      if (p.id === 'skirt_pleated') sx = 6;
      if (p.id === 'cape_back') sx = -8;
      if (p.id === 'hip_pouch_ribbon_L') sx = -6;
      alphaComposite(comp, img, W + p.bounds.x + sx, p.bounds.y, 1);
    }
  }

  const verifyPath = path.join(VERIFY_DIR, `verify_${av.id}.png`);
  fs.writeFileSync(verifyPath, PNG.sync.write(comp));
  console.log(`  Wrote verification composite: ${verifyPath}`);
}

for (const av of config.avatars) {
  processAvatar(av);
}
console.log('\nAll avatars processed successfully!');
