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
    src: `${relPrefix}/${outName}.png`,
    bounds: { x: x0, y: y0, w, h },
    rawBox,
  };
}

/**
 * Color-agnostic commercial 7-layer Eye Jelly splitter (works for blue, violet, magenta, gold, etc.)
 */
function splitCommercialEye(featuresPng, box, fallbackIrisRgb = [130, 80, 190], excludeMask = null) {
  const xMin = Math.max(0, box.minX - 4);
  const xMax = Math.min(W - 1, box.maxX + 4);
  const yMin = Math.max(0, box.minY - 6);
  const yMax = Math.min(H - 1, box.maxY + 4);

  // Locate strongly saturated iris pixels (color-agnostic, immune to sclera/lash shadow!)
  const irisPts = [];
  let sumX = 0, sumY = 0, sumR = 0, sumG = 0, sumB = 0;

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (excludeMask && excludeMask[y * W + x]) continue;
      const i = (y * W + x) * 4;
      const r = featuresPng.data[i];
      const g = featuresPng.data[i + 1];
      const b = featuresPng.data[i + 2];
      const a = featuresPng.data[i + 3];
      if (a < 140) continue;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (sat > 55 && lum > 28 && lum < 228) {
        irisPts.push(x, y);
        sumX += x; sumY += y;
        sumR += r; sumG += g; sumB += b;
      }
    }
  }

  const count = irisPts.length / 2;
  const cx = count > 20 ? sumX / count : (box.minX + box.maxX) / 2;
  const cy = count > 20 ? sumY / count : (box.minY + box.maxY) / 2;
  let varX = 0, varY = 0;
  for (let k = 0; k < irisPts.length; k += 2) {
    const dx = irisPts[k] - cx;
    const dy = irisPts[k + 1] - cy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const stdX = count > 20 ? Math.sqrt(varX / count) : 10;
  const stdY = count > 20 ? Math.sqrt(varY / count) : 11;
  // For an iris annulus (dark center pupil + colorful ring), true outer iris radius ~= 1.92 * std
  const rx = count > 20 ? clamp(stdX * 1.92, 14, 27) : Math.max(15, box.w * 0.28);
  const ry = count > 20 ? clamp(stdY * 1.92, 15, 28) : Math.max(15, box.h * 0.40);
  const avgR = count > 20 ? sumR / count : fallbackIrisRgb[0];
  const avgG = count > 20 ? sumG / count : fallbackIrisRgb[1];
  const avgB = count > 20 ? sumB / count : fallbackIrisRgb[2];

  const isLash = new Uint8Array(W * H);
  const isCrease = new Uint8Array(W * H);
  const isInterior = new Uint8Array(W * H);

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (excludeMask && excludeMask[y * W + x]) continue;
      const i = (y * W + x) * 4;
      const r = featuresPng.data[i];
      const g = featuresPng.data[i + 1];
      const b = featuresPng.data[i + 2];
      const a = featuresPng.data[i + 3];
      if (a < 18) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const dIris = Math.hypot(dx, dy);

      // Keep pupil & iris dark limbal ring strictly INSIDE the iris layer (never on static lashes!)
      // Upper lash lies above the iris upper lid (y < cy - ry * 0.58) or outside the iris ellipse (dIris > 1.12).
      // Lower lash lies strictly below the iris bottom (y > cy + ry * 0.88).
      const isInsideIrisBody = dIris <= 1.12 && y >= cy - ry * 0.58 && y <= cy + ry * 0.88;
      const isUpperThinCrease = y <= cy - ry * 0.96 && lum > 55 && lum < 215 && sat < 65;
      const isDarkLash =
        !isInsideIrisBody &&
        ((lum < 88 && sat < 55) ||
          (y < cy - ry * 0.60 && lum < 165 && sat < 48) ||
          (dIris > 1.12 && lum < 180 && sat < 45) ||
          (y > cy + ry * 0.88 && lum < 172 && sat < 50));

      if (isUpperThinCrease) isCrease[y * W + x] = 1;
      else if (isDarkLash) isLash[y * W + x] = 1;
      else isInterior[y * W + x] = 1;
    }
  }

  const scleraPng = createEmpty(W, H);
  const irisPng = createEmpty(W, H);
  const hlMainPng = createEmpty(W, H);
  const hlSubPng = createEmpty(W, H);
  const lashesUpperPng = createEmpty(W, H);
  const lashesLowerPng = createEmpty(W, H);
  const creasePng = createEmpty(W, H);

  // Per-column upper lash ceiling so sclera NEVER escapes above the upper eyelashes!
  const colUpperLashY = new Int32Array(W).fill(9999);
  const colTop = new Int32Array(W).fill(9999);
  const colBot = new Int32Array(W).fill(-1);
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (isLash[y * W + x] && y < cy + ry * 0.35 && y < colUpperLashY[x]) {
        colUpperLashY[x] = y;
      }
    }
  }
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (isInterior[y * W + x]) {
        // Must lie below the upper lash ceiling (or within iris vertical band if lash is thinner)
        const minAllowedY = colUpperLashY[x] < 9999 ? colUpperLashY[x] : Math.round(cy - ry * 0.95);
        if (y < minAllowedY) continue;
        if (y < colTop[x]) colTop[x] = y;
        if (y > colBot[x]) colBot[x] = y;
      }
    }
  }

  // Smooth colTop & colBot with a 5-px box filter so the sclera silhouette is silky smooth at 200% zoom!
  const smoothTop = new Int32Array(W).fill(9999);
  const smoothBot = new Int32Array(W).fill(-1);
  for (let x = xMin; x <= xMax; x++) {
    if (colBot[x] < colTop[x]) continue;
    let sumT = 0, sumB = 0, cnt = 0;
    for (let dx = -2; dx <= 2; dx++) {
      const nx = x + dx;
      if (nx >= xMin && nx <= xMax && colBot[nx] >= colTop[nx]) {
        sumT += colTop[nx];
        sumB += colBot[nx];
        cnt++;
      }
    }
    if (cnt > 0) {
      smoothTop[x] = Math.round(sumT / cnt);
      smoothBot[x] = Math.round(sumB / cnt);
    }
  }

  for (let x = xMin; x <= xMax; x++) {
    if (smoothBot[x] < smoothTop[x]) continue;
    const topY = Math.max(yMin, smoothTop[x]);
    const botY = Math.min(yMax, smoothBot[x] - 1);
    if (botY <= topY) continue;
    const span = Math.max(1, botY - topY);
    for (let y = topY; y <= botY; y++) {
      const t = (y - topY) / span;
      const shadow = Math.max(0, 1 - t / 0.38);
      const i = (y * W + x) * 4;
      scleraPng.data[i] = Math.round(253 - shadow * 28);
      scleraPng.data[i + 1] = Math.round(252 - shadow * 26);
      scleraPng.data[i + 2] = Math.round(255 - shadow * 14);
      scleraPng.data[i + 3] = y === topY ? 190 : y === botY ? 155 : y === botY - 1 ? 225 : 255;
    }
  }

  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      if (excludeMask && excludeMask[y * W + x]) continue;
      const i = (y * W + x) * 4;
      const r = featuresPng.data[i];
      const g = featuresPng.data[i + 1];
      const b = featuresPng.data[i + 2];
      const a = featuresPng.data[i + 3];
      if (a < 12) continue;

      if (isCrease[y * W + x]) {
        creasePng.data[i] = r; creasePng.data[i + 1] = g; creasePng.data[i + 2] = b; creasePng.data[i + 3] = a;
        continue;
      }
      if (isLash[y * W + x]) {
        if (y >= cy + ry * 0.60) {
          lashesLowerPng.data[i] = r; lashesLowerPng.data[i + 1] = g; lashesLowerPng.data[i + 2] = b; lashesLowerPng.data[i + 3] = a;
        } else {
          lashesUpperPng.data[i] = r; lashesUpperPng.data[i + 1] = g; lashesUpperPng.data[i + 2] = b; lashesUpperPng.data[i + 3] = a;
        }
        continue;
      }

      // Include the entire iris + dark limbal ring + dark pupil (exclude white sclera outside iris!)
      const dx = (x - cx) / (rx * 1.12);
      const dy = (y - cy) / (ry * 1.08);
      const d = Math.hypot(dx, dy);
      if (d > 1.03) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      // Exclude white/grey sclera pixels outside the core iris while keeping dark limbal ring!
      if (d > 0.78 && lum > 175 && sat < 36) continue;

      const edgeFade = d < 0.93 ? 1 : Math.max(0, (1.03 - d) / 0.10);

      const isMainHighlight = d < 0.78 && lum > 224 && sat < 68 && y < cy + ry * 0.42;
      const isSubHighlight = d < 0.80 && y >= cy + ry * 0.18 && lum > 170 && sat > 32;

      if (isMainHighlight) {
        hlMainPng.data[i] = r; hlMainPng.data[i + 1] = g; hlMainPng.data[i + 2] = b; hlMainPng.data[i + 3] = Math.round(a * edgeFade);
        // If highlight overlaps dark pupil center, inpaint dark pupil behind it; otherwise smooth iris tone
        if (d < 0.36 && y > cy - ry * 0.30 && y < cy + ry * 0.30) {
          irisPng.data[i] = clamp(Math.round(avgR * 0.22), 0, 255);
          irisPng.data[i + 1] = clamp(Math.round(avgG * 0.20), 0, 255);
          irisPng.data[i + 2] = clamp(Math.round(avgB * 0.28), 0, 255);
        } else {
          const tY = clamp((y - (cy - ry)) / (2 * ry), 0, 1);
          const shade = 0.55 + tY * 0.65;
          irisPng.data[i] = clamp(Math.round(avgR * shade), 0, 255);
          irisPng.data[i + 1] = clamp(Math.round(avgG * shade), 0, 255);
          irisPng.data[i + 2] = clamp(Math.round(avgB * shade), 0, 255);
        }
        irisPng.data[i + 3] = Math.round(a * edgeFade);
      } else if (isSubHighlight) {
        hlSubPng.data[i] = r; hlSubPng.data[i + 1] = g; hlSubPng.data[i + 2] = b; hlSubPng.data[i + 3] = Math.round(a * 0.85 * edgeFade);
        irisPng.data[i] = clamp(Math.round(r * 0.65 + avgR * 0.35), 0, 255);
        irisPng.data[i + 1] = clamp(Math.round(g * 0.65 + avgG * 0.35), 0, 255);
        irisPng.data[i + 2] = clamp(Math.round(b * 0.65 + avgB * 0.35), 0, 255);
        irisPng.data[i + 3] = Math.round(a * edgeFade);
      } else {
        irisPng.data[i] = r; irisPng.data[i + 1] = g; irisPng.data[i + 2] = b; irisPng.data[i + 3] = Math.round(a * edgeFade);
      }
    }
  }

  return {
    scleraPng,
    irisPng,
    hlMainPng,
    hlSubPng,
    lashesUpperPng,
    lashesLowerPng,
    creasePng,
    center: [cx / W, cy / H],
    cx,
    cy,
    rx,
    ry,
  };
}

/**
 * Commercial 4-Layer Open Mouth Splitter (cavity mask, upper teeth/fangs, tongue, lip outline)
 */
function splitCommercialOpenMouth(exprAltPng, mouthYMin) {
  const cavity = createEmpty(W, H);
  const teeth = createEmpty(W, H);
  const tongue = createEmpty(W, H);
  const lipOpen = createEmpty(W, H);

  // Find actual mouth bbox below mouthYMin
  let mMinX = W, mMaxX = 0, mMinY = H, mMaxY = 0;
  for (let y = mouthYMin; y < H; y++) {
    for (let x = MID_X - 95; x <= MID_X + 95; x++) {
      const a = exprAltPng.data[(y * W + x) * 4 + 3];
      if (a > 24) {
        if (x < mMinX) mMinX = x;
        if (x > mMaxX) mMaxX = x;
        if (y < mMinY) mMinY = y;
        if (y > mMaxY) mMaxY = y;
      }
    }
  }
  if (mMaxX <= mMinX) return { cavity, teeth, tongue, lipOpen };
  const mH = Math.max(1, mMaxY - mMinY);

  for (let y = mMinY; y <= mMaxY; y++) {
    for (let x = mMinX; x <= mMaxX; x++) {
      const i = (y * W + x) * 4;
      const r = exprAltPng.data[i];
      const g = exprAltPng.data[i + 1];
      const b = exprAltPng.data[i + 2];
      const a = exprAltPng.data[i + 3];
      if (a < 20) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const relY = (y - mMinY) / mH;

      const isOutline = lum < 105 || (relY < 0.18 && lum < 138);
      const isTeeth = !isOutline && lum > 198 && sat < 45 && relY <= 0.45;
      const isTongue = !isOutline && !isTeeth && relY >= 0.34 && ((r > 168 && g > 85) || (lum > 150 && relY >= 0.50));

      if (isOutline) {
        lipOpen.data[i] = r; lipOpen.data[i + 1] = g; lipOpen.data[i + 2] = b; lipOpen.data[i + 3] = a;
        cavity.data[i] = 135; cavity.data[i + 1] = 48; cavity.data[i + 2] = 66; cavity.data[i + 3] = Math.round(a * 0.9);
      } else {
        cavity.data[i] = 148; cavity.data[i + 1] = 52; cavity.data[i + 2] = 72; cavity.data[i + 3] = a;
        if (isTeeth) {
          teeth.data[i] = Math.min(255, r + 5); teeth.data[i + 1] = Math.min(255, g + 5); teeth.data[i + 2] = Math.min(255, b + 6); teeth.data[i + 3] = a;
        } else if (isTongue) {
          tongue.data[i] = r; tongue.data[i + 1] = g; tongue.data[i + 2] = b; tongue.data[i + 3] = a;
        } else {
          cavity.data[i] = r; cavity.data[i + 1] = g; cavity.data[i + 2] = b; cavity.data[i + 3] = a;
        }
      }
    }
  }
  return { cavity, teeth, tongue, lipOpen };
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

  // Center mouth & nose below eyeBottomY
  const centerBelowComps = comps
    .filter(
      (c) =>
        c.id !== mainEyeRComp.id &&
        c.id !== mainEyeLComp.id &&
        Math.abs(c.cx - MID_X) <= 68 &&
        c.minY >= eyeBottomY - 8 &&
        c.maxY <= chinY + 18
    )
    .sort((a, b) => a.cy - b.cy);

  const mouthClosedComp = centerBelowComps[centerBelowComps.length - 1];
  const noseCutY = mouthClosedComp ? mouthClosedComp.minY - 5 : Math.round((eyeBottomY + chinY) / 2);

  const nose = copyRegion(
    featuresNeutral,
    (x, y) => Math.abs(x - MID_X) <= 28 && y >= eyeBottomY - 12 && y <= noseCutY
  );
  const mouthClosed = copyRegion(
    featuresNeutral,
    (x, y) => Math.abs(x - MID_X) <= 78 && y > noseCutY && y <= chinY + 20
  );

  // Split 7-layer Eye Jelly per eye (with brow exclusion mask!)
  const eyeRBox = {
    minX: mainEyeRComp.minX - 5,
    maxX: Math.min(MID_X - 4, mainEyeRComp.maxX + 5),
    minY: mainEyeRComp.minY - 6,
    maxY: mainEyeRComp.maxY + 6,
    w: mainEyeRComp.w,
    h: mainEyeRComp.h,
  };
  const eyeLBox = {
    minX: Math.max(MID_X + 4, mainEyeLComp.minX - 5),
    maxX: mainEyeLComp.maxX + 5,
    minY: mainEyeLComp.minY - 6,
    maxY: mainEyeLComp.maxY + 6,
    w: mainEyeLComp.w,
    h: mainEyeLComp.h,
  };

  const eyeR = splitCommercialEye(featuresNeutral, eyeRBox, av.fallbackIrisRgb, browExcludeMask);
  const eyeL = splitCommercialEye(featuresNeutral, eyeLBox, av.fallbackIrisRgb, browExcludeMask);
  const eyeCyAvg = (eyeR.cy + eyeL.cy) / 2;
  const mouthClosedBox = findBBox(mouthClosed, 10);
  const mouthCy = mouthClosedBox.empty ? eyeCyAvg + 60 : mouthClosedBox.y + mouthClosedBox.h / 2;
  const eyeMouthMidY = Math.round((eyeCyAvg + mouthCy) / 2);
  console.log(`  eyeR=(${eyeR.cx.toFixed(1)},${eyeR.cy.toFixed(1)}) eyeL=(${eyeL.cx.toFixed(1)},${eyeL.cy.toFixed(1)}) mouthY=${mouthCy.toFixed(1)}`);

  // Closed eyes & open mouth from expr_alt
  const eyeRClosed = copyRegion(exprAlt, (x, y) => x < MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const eyeLClosed = copyRegion(exprAlt, (x, y) => x >= MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const openMouth = splitCommercialOpenMouth(exprAlt, eyeMouthMidY);

  // Starry eyes & O/U pout mouth from pout_starry
  const starryR = copyRegion(poutStarry, (x, y) => x < MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const starryL = copyRegion(poutStarry, (x, y) => x >= MID_X && y <= eyeMouthMidY && y >= faceBox.y);
  const mouthPout = copyRegion(poutStarry, (x, y) => Math.abs(x - MID_X) <= 85 && y > eyeMouthMidY && y <= chinY + 35);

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
    eye_R_highlight_sub: save(eyeR.hlSubPng, 'eye_R_highlight_sub', 4),
    eye_L_highlight_sub: save(eyeL.hlSubPng, 'eye_L_highlight_sub', 4),
    eye_R_highlight_main: save(eyeR.hlMainPng, 'eye_R_highlight_main', 4),
    eye_L_highlight_main: save(eyeL.hlMainPng, 'eye_L_highlight_main', 4),
    eye_R_starry: save(starryR, 'eye_R_starry', 6),
    eye_L_starry: save(starryL, 'eye_L_starry', 6),
    eye_R_lashes_lower: save(eyeR.lashesLowerPng, 'eye_R_lashes_lower', 4),
    eye_L_lashes_lower: save(eyeL.lashesLowerPng, 'eye_L_lashes_lower', 4),
    eye_R_lashes_upper: save(eyeR.lashesUpperPng, 'eye_R_lashes_upper', 6),
    eye_L_lashes_upper: save(eyeL.lashesUpperPng, 'eye_L_lashes_upper', 6),
    eye_R_crease: save(eyeR.creasePng, 'eye_R_crease', 4),
    eye_L_crease: save(eyeL.creasePng, 'eye_L_crease', 4),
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

    // 7-Layer Commercial Eye Jelly + Starry + Closed
    { id: 'eye_R_sclera', name: 'Right Sclera (Mask)', nameZh: '右眼眼白（蒙版）', group: 'face', zIndex: 17, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_sclera },
    { id: 'eye_L_sclera', name: 'Left Sclera (Mask)', nameZh: '左眼眼白（蒙版）', group: 'face', zIndex: 18, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_sclera },
    { id: 'eye_R_iris', name: 'Right Iris (Jelly)', nameZh: '右眼虹膜（果冻物理）', group: 'face', zIndex: 19, pivot: eyeR.center, meshCols: 6, meshRows: 6, clipBy: 'eye_R_sclera', ...saved.eye_R_iris },
    { id: 'eye_L_iris', name: 'Left Iris (Jelly)', nameZh: '左眼虹膜（果冻物理）', group: 'face', zIndex: 20, pivot: eyeL.center, meshCols: 6, meshRows: 6, clipBy: 'eye_L_sclera', ...saved.eye_L_iris },
    { id: 'eye_R_highlight_sub', name: 'Right Sub-Sparkle', nameZh: '右眼次高光', group: 'face', zIndex: 21, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_sub },
    { id: 'eye_L_highlight_sub', name: 'Left Sub-Sparkle', nameZh: '左眼次高光', group: 'face', zIndex: 22, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_sub },
    { id: 'eye_R_highlight_main', name: 'Right Jelly Highlight', nameZh: '右眼果冻主高光', group: 'face', zIndex: 23, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_highlight_main },
    { id: 'eye_L_highlight_main', name: 'Left Jelly Highlight', nameZh: '左眼果冻主高光', group: 'face', zIndex: 24, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_highlight_main },
    { id: 'eye_R_starry', name: 'Right Starry Sparkle', nameZh: '右眼星芒', group: 'face', zIndex: 25, pivot: eyeR.center, meshCols: 4, meshRows: 4, clipBy: 'eye_R_sclera', ...saved.eye_R_starry },
    { id: 'eye_L_starry', name: 'Left Starry Sparkle', nameZh: '左眼星芒', group: 'face', zIndex: 26, pivot: eyeL.center, meshCols: 4, meshRows: 4, clipBy: 'eye_L_sclera', ...saved.eye_L_starry },
    { id: 'eye_R_lashes_lower', name: 'Right Lower Lash', nameZh: '右眼下睫毛', group: 'face', zIndex: 27, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_lashes_lower },
    { id: 'eye_L_lashes_lower', name: 'Left Lower Lash', nameZh: '左眼下睫毛', group: 'face', zIndex: 28, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_lashes_lower },
    { id: 'eye_R_lashes_upper', name: 'Right Upper Lash', nameZh: '右眼上睫毛', group: 'face', zIndex: 29, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_lashes_upper },
    { id: 'eye_L_lashes_upper', name: 'Left Upper Lash', nameZh: '左眼上睫毛', group: 'face', zIndex: 30, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_lashes_upper },
    { id: 'eye_R_crease', name: 'Right Eyelid Crease', nameZh: '右眼双眼皮褶皱', group: 'face', zIndex: 31, pivot: eyeR.center, meshCols: 6, meshRows: 2, ...saved.eye_R_crease },
    { id: 'eye_L_crease', name: 'Left Eyelid Crease', nameZh: '左眼双眼皮褶皱', group: 'face', zIndex: 32, pivot: eyeL.center, meshCols: 6, meshRows: 2, ...saved.eye_L_crease },
    { id: 'eye_R_closed', name: 'Right Closed Smile', nameZh: '右眼微笑闭眼', group: 'face', zIndex: 33, pivot: eyeR.center, meshCols: 8, meshRows: 4, ...saved.eye_R_closed },
    { id: 'eye_L_closed', name: 'Left Closed Smile', nameZh: '左眼微笑闭眼', group: 'face', zIndex: 34, pivot: eyeL.center, meshCols: 8, meshRows: 4, ...saved.eye_L_closed },

    // 6-Layer AIUEO + VBridger Mouth
    { id: 'mouth_cavity', name: 'Mouth Cavity (Mask)', nameZh: '口腔内壁（蒙版）', group: 'face', zIndex: 35, pivot: mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_cavity },
    { id: 'mouth_tongue', name: 'Mouth Tongue', nameZh: '舌头（蒙版裁剪）', group: 'face', zIndex: 36, pivot: mouthCenter, meshCols: 6, meshRows: 4, clipBy: 'mouth_cavity', ...saved.mouth_tongue },
    { id: 'mouth_teeth', name: 'Upper Teeth', nameZh: '上排牙齿（蒙版裁剪）', group: 'face', zIndex: 37, pivot: mouthCenter, meshCols: 6, meshRows: 2, clipBy: 'mouth_cavity', ...saved.mouth_teeth },
    { id: 'mouth_lip_open', name: 'Open Lip Outline', nameZh: '张口唇线（A/I/E）', group: 'face', zIndex: 38, pivot: mouthCenter, meshCols: 8, meshRows: 6, ...saved.mouth_lip_open },
    { id: 'mouth_pout', name: 'Rounded Pout O/U', nameZh: '嘟嘴圆唇（O/U 专用）', group: 'face', zIndex: 39, pivot: mouthCenter, meshCols: 6, meshRows: 6, ...saved.mouth_pout },
    { id: 'mouth_closed', name: 'Closed Lip Line', nameZh: '闭口微笑唇线', group: 'face', zIndex: 40, pivot: mouthCenter, meshCols: 8, meshRows: 4, ...saved.mouth_closed },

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
