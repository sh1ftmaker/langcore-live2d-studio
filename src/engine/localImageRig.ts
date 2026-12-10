/**
 * Zero-dependency, zero-API-key client-side 5-layer image decomposer.
 * Adapted from Mixel Live2D Creator's MIT-licensed `localDecomposer.ts`
 * to output this studio's exact `RigManifest` format for `Live2DWebGLRenderer.loadRig()`.
 */

import type { Live2DPartMeta, PartRect, RigManifest } from '../types/live2d';

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load source image for local rigging.'));
    img.src = src;
  });
}

async function resolveInputImage(fileOrDataUrl: File | Blob | string): Promise<HTMLImageElement> {
  if (typeof fileOrDataUrl === 'string') {
    return loadImageElement(fileOrDataUrl);
  }
  const objectUrl = URL.createObjectURL(fileOrDataUrl);
  try {
    return await loadImageElement(objectUrl);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function inferModelName(fileOrDataUrl: File | Blob | string, explicitName?: string): string {
  if (explicitName && explicitName.trim().length > 0) {
    return explicitName.trim();
  }
  if (typeof File !== 'undefined' && fileOrDataUrl instanceof File && fileOrDataUrl.name) {
    const base = fileOrDataUrl.name.replace(/\.[^.]+$/, '').trim();
    if (base.length > 0) return base;
  }
  return 'Custom Local Rig';
}

/**
 * Scales the input image cleanly to max 1024px height and removes uniform solid,
 * white, or green-screen backgrounds via border flood-fill with soft anti-aliased
 * edge despill. Preserves native alpha untouched when borders are already transparent.
 */
function prepareTransparentCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const natW = Math.max(1, img.naturalWidth || img.width || 768);
  const natH = Math.max(1, img.naturalHeight || img.height || 1024);

  const maxH = 1024;
  const maxW = 1280;
  const scale = Math.min(1, maxH / natH, maxW / natW);
  const W = Math.max(64, Math.round(natW * scale));
  const H = Math.max(64, Math.round(natH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Unable to create 2D canvas context for image decomposition.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, W, H);

  const imgData = ctx.getImageData(0, 0, W, H);
  const d = imgData.data;

  // Preserve native alpha if the borders are already substantially transparent
  const borderSamples = 40;
  let transparentBorder = 0;
  for (let i = 0; i < borderSamples; i++) {
    const x = Math.floor((i / borderSamples) * (W - 1));
    const y = Math.floor((i / borderSamples) * (H - 1));
    if (d[x * 4 + 3] < 30) transparentBorder++;
    if (d[((H - 1) * W + x) * 4 + 3] < 30) transparentBorder++;
    if (d[(y * W) * 4 + 3] < 30) transparentBorder++;
    if (d[(y * W + (W - 1)) * 4 + 3] < 30) transparentBorder++;
  }
  if (transparentBorder > borderSamples * 4 * 0.45) {
    return canvas;
  }

  // Sample border/corner points (favoring upper corners so bust-up shoulders touching
  // bottom corners don't falsely reject a clean solid background)
  const sampleCoords: Array<[number, number]> = [
    [2, 2],
    [W - 3, 2],
    [Math.floor(W * 0.5), 2],
    [2, Math.floor(H * 0.22)],
    [W - 3, Math.floor(H * 0.22)],
    [2, H - 3],
    [W - 3, H - 3],
  ];

  const tlIdx = (2 * W + 2) * 4;
  const trIdx = (2 * W + (W - 3)) * 4;
  const topCornerDist = Math.hypot(
    d[tlIdx] - d[trIdx],
    d[tlIdx + 1] - d[trIdx + 1],
    d[tlIdx + 2] - d[trIdx + 2]
  );

  // If the two top corners disagree strongly, keep the image intact
  if (topCornerDist > 58) {
    return canvas;
  }

  const refR = (d[tlIdx] + d[trIdx]) * 0.5;
  const refG = (d[tlIdx + 1] + d[trIdx + 1]) * 0.5;
  const refB = (d[tlIdx + 2] + d[trIdx + 2]) * 0.5;

  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgCount = 0;
  for (const [cx, cy] of sampleCoords) {
    const idx = (cy * W + cx) * 4;
    const dist = Math.hypot(d[idx] - refR, d[idx + 1] - refG, d[idx + 2] - refB);
    if (dist <= 55) {
      bgR += d[idx];
      bgG += d[idx + 1];
      bgB += d[idx + 2];
      bgCount++;
    }
  }
  if (bgCount < 2) {
    return canvas;
  }
  bgR /= bgCount;
  bgG /= bgCount;
  bgB /= bgCount;

  // Border flood-fill BFS
  const totalPixels = W * H;
  const visited = new Uint8Array(totalPixels);
  const isBg = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  const trySeed = (x: number, y: number) => {
    const p = y * W + x;
    if (visited[p]) return;
    const idx = p * 4;
    const dist = Math.hypot(d[idx] - bgR, d[idx + 1] - bgG, d[idx + 2] - bgB);
    if (dist < 62) {
      visited[p] = 1;
      isBg[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < W; x++) {
    trySeed(x, 0);
    trySeed(x, H - 1);
  }
  for (let y = 0; y < H; y++) {
    trySeed(0, y);
    trySeed(W - 1, y);
  }

  const dirs = [-1, 1, -W, W];
  while (head < tail) {
    const p = queue[head++];
    const px = p % W;
    for (const off of dirs) {
      const np = p + off;
      if (np < 0 || np >= totalPixels || visited[np]) continue;
      if (off === -1 && px === 0) continue;
      if (off === 1 && px === W - 1) continue;
      const idx = np * 4;
      const dist = Math.hypot(d[idx] - bgR, d[idx + 1] - bgG, d[idx + 2] - bgB);
      if (dist < 56) {
        visited[np] = 1;
        isBg[np] = 1;
        queue[tail++] = np;
      }
    }
  }

  // Clear background pixels + soft anti-aliased edge feathering & color despill
  const isGreenBg = bgG > bgR + 38 && bgG > bgB + 38;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const idx = p * 4;
      if (isBg[p]) {
        d[idx + 3] = 0;
        continue;
      }

      // Check 4-neighborhood for background boundary to apply soft anti-aliased edge despill
      const touchesBg =
        (x > 0 && isBg[p - 1] === 1) ||
        (x < W - 1 && isBg[p + 1] === 1) ||
        (y > 0 && isBg[p - W] === 1) ||
        (y < H - 1 && isBg[p + W] === 1);

      if (touchesBg) {
        const dist = Math.hypot(d[idx] - bgR, d[idx + 1] - bgG, d[idx + 2] - bgB);
        const edgeAlpha = Math.max(0, Math.min(1, (dist - 36) / 56));
        d[idx + 3] = Math.round(d[idx + 3] * (0.28 + 0.72 * edgeAlpha));

        // Gently unmix background color fringe from semi-transparent edge pixels
        const unmix = (1 - edgeAlpha) * 0.45;
        if (unmix > 0.01) {
          d[idx] = Math.max(0, Math.min(255, Math.round(d[idx] + (d[idx] - bgR) * unmix)));
          d[idx + 1] = Math.max(
            0,
            Math.min(255, Math.round(d[idx + 1] + (d[idx + 1] - bgG) * unmix))
          );
          d[idx + 2] = Math.max(
            0,
            Math.min(255, Math.round(d[idx + 2] + (d[idx + 2] - bgB) * unmix))
          );
        }
      }

      if (isGreenBg) {
        const r = d[idx];
        const g = d[idx + 1];
        const b = d[idx + 2];
        if (g > Math.max(r, b) + 16) {
          d[idx + 1] = Math.round(Math.max(r, b) * 1.02);
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

interface SilhouetteProfile {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  headCx: number;
  headHalfW: number;
  neckY: number;
  isFullBody: boolean;
}

/**
 * Analyzes the painted alpha silhouette to locate the character's bounding box,
 * horizontal head center, head width, and anatomical neck pinch Y (~38-44% of
 * portrait height, adapting automatically for tall full-body standing art).
 */
function analyzeCharacterSilhouette(canvas: HTMLCanvasElement): SilhouetteProfile {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const data = ctx.getImageData(0, 0, W, H).data;

  let minX = W;
  let maxX = 0;
  let minY = H;
  let maxY = 0;
  const rowMinX = new Float32Array(H).fill(W);
  const rowMaxX = new Float32Array(H).fill(0);
  const rowCount = new Uint32Array(H);

  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (data[rowOff + x * 4 + 3] > 28) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < rowMinX[y]) rowMinX[y] = x;
        if (x > rowMaxX[y]) rowMaxX[y] = x;
        rowCount[y]++;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) {
    return {
      minX: 0.18,
      maxX: 0.82,
      minY: 0.06,
      maxY: 0.96,
      headCx: 0.5,
      headHalfW: 0.16,
      neckY: 0.42,
      isFullBody: false,
    };
  }

  const charW = maxX - minX;
  const charH = maxY - minY;
  const bottomRow = Math.min(H - 1, Math.floor(maxY - charH * 0.04));
  const bottomWidthRatio = rowCount[bottomRow] / Math.max(1, charW);
  const isFullBody =
    charH / Math.max(1, charW) > 1.65 || (maxY < H * 0.96 && bottomWidthRatio < 0.38);

  const headScanTop = Math.floor(minY + charH * (isFullBody ? 0.06 : 0.1));
  const headScanBot = Math.floor(minY + charH * (isFullBody ? 0.17 : 0.3));
  let cxSum = 0;
  let widthSum = 0;
  let samples = 0;
  for (let y = headScanTop; y <= headScanBot; y++) {
    if (rowCount[y] > 6) {
      cxSum += (rowMinX[y] + rowMaxX[y]) * 0.5;
      widthSum += rowMaxX[y] - rowMinX[y];
      samples++;
    }
  }

  const headCx = samples > 0 ? cxSum / samples / W : ((minX + maxX) * 0.5) / W;
  const avgHeadSpan = samples > 0 ? widthSum / samples / W : (charW / W) * 0.44;
  const headHalfW = Math.max(0.07, Math.min(0.24, avgHeadSpan * 0.44));

  // Locate neck pinch point (~38-44% of portrait height; ~18-24% for full-body standing art)
  const expectedRatio = isFullBody ? 0.2 : 0.41;
  const neckMinY = Math.floor(minY + charH * (isFullBody ? 0.15 : 0.36));
  const neckMaxY = Math.floor(minY + charH * (isFullBody ? 0.25 : 0.47));
  const expectedY = minY + charH * expectedRatio;

  let bestNeckY = Math.round(expectedY);
  let bestScore = Infinity;
  for (let y = neckMinY; y <= neckMaxY; y++) {
    if (rowCount[y] > 4) {
      const span = rowMaxX[y] - rowMinX[y];
      const score = span + Math.abs(y - expectedY) * 0.4;
      if (score < bestScore) {
        bestScore = score;
        bestNeckY = y;
      }
    }
  }

  return {
    minX: minX / W,
    maxX: maxX / W,
    minY: minY / H,
    maxY: maxY / H,
    headCx: clamp01(headCx),
    headHalfW,
    neckY: clamp01(bestNeckY / H),
    isFullBody,
  };
}

interface CroppedLayer {
  src: string;
  bounds: PartRect;
  pixelCount: number;
}

/**
 * Applies a feathered 2D canvas mask to `srcCanvas`, tightly crops the resulting
 * non-transparent region to pixel-exact `PartRect` bounds, and encodes as PNG data URL.
 */
function sliceAndCropLayer(
  srcCanvas: HTMLCanvasElement,
  blurPx: number,
  drawMask: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): CroppedLayer | null {
  const W = srcCanvas.width;
  const H = srcCanvas.height;

  const masked = document.createElement('canvas');
  masked.width = W;
  masked.height = H;
  const ctx = masked.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.drawImage(srcCanvas, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none';
  ctx.fillStyle = '#ffffff';
  drawMask(ctx, W, H);
  ctx.restore();

  const data = ctx.getImageData(0, 0, W, H).data;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  let pixelCount = 0;

  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (data[rowOff + x * 4 + 3] > 6) {
        pixelCount++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }

  if (pixelCount < 24 || x1 <= x0 || y1 <= y0) {
    return null;
  }

  // Add 2px anti-aliasing padding clamped to canvas edges
  const pad = 2;
  const bx = Math.max(0, x0 - pad);
  const by = Math.max(0, y0 - pad);
  const bx2 = Math.min(W - 1, x1 + pad);
  const by2 = Math.min(H - 1, y1 + pad);
  const bw = Math.max(4, bx2 - bx + 1);
  const bh = Math.max(4, by2 - by + 1);

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = bw;
  cropCanvas.height = bh;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) return null;

  cropCtx.drawImage(masked, bx, by, bw, bh, 0, 0, bw, bh);

  return {
    src: cropCanvas.toDataURL('image/png'),
    bounds: { x: bx, y: by, w: bw, h: bh },
    pixelCount,
  };
}

/**
 * Decomposes any portrait/character image (`File`, `Blob`, or data/image URL)
 * entirely on the client into a 5-layer live WebGL2 `RigManifest` compatible with
 * `Live2DWebGLRenderer.loadRig(manifest)`.
 */
export async function decomposeImageToRigManifest(
  fileOrDataUrl: File | Blob | string,
  name?: string
): Promise<RigManifest> {
  const img = await resolveInputImage(fileOrDataUrl);
  const srcCanvas = prepareTransparentCanvas(img);
  const W = srcCanvas.width;
  const H = srcCanvas.height;

  const sil = analyzeCharacterSilhouette(srcCanvas);
  const charH = Math.max(0.2, sil.maxY - sil.minY);
  const headH = Math.max(0.1, sil.neckY - sil.minY);
  const headCx = sil.headCx;
  const headHalfW = sil.headHalfW;
  const neckY = sil.neckY;

  // Anatomical pivot & facial landmark estimates (normalized [0..1, 0..1])
  // Note: Studio convention matches Live2D anatomy (L = character's left / viewer's right, R = character's right / viewer's left)
  const headPivot: [number, number] = [headCx, clamp01(neckY - headH * 0.08)];
  const neckPivot: [number, number] = [headCx, neckY];
  const eyeY = clamp01(sil.minY + headH * 0.56);
  const eyeOffsetX = headHalfW * 0.44;
  const eyeLCenter: [number, number] = [clamp01(headCx + eyeOffsetX), eyeY];
  const eyeRCenter: [number, number] = [clamp01(headCx - eyeOffsetX), eyeY];
  const mouthCenter: [number, number] = [headCx, clamp01(sil.minY + headH * 0.77)];

  const faceLeft = clamp01(headCx - headHalfW * 1.18);
  const faceRight = clamp01(headCx + headHalfW * 1.18);
  const sideInnerR = clamp01(headCx - headHalfW * 0.78); // viewer-left hair inner edge
  const sideInnerL = clamp01(headCx + headHalfW * 0.78); // viewer-right hair inner edge
  const overlapY = headH * 0.09;
  const topY = Math.max(0, sil.minY - 0.025);
  const backBottomY = Math.min(1, Math.min(sil.maxY, neckY + charH * (sil.isFullBody ? 0.34 : 0.42)));
  const sideBottomY = Math.min(1, Math.min(sil.maxY, neckY + charH * (sil.isFullBody ? 0.38 : 0.48)));
  const browCutY = clamp01(sil.minY + headH * 0.47);

  // 1) back_hair (zIndex 0) — upper-back soft silhouette behind body & face for hair sway
  const backHairLayer = sliceAndCropLayer(srcCanvas, 6, (ctx, w, h) => {
    const bxL = Math.max(0, headCx - headHalfW * 1.65);
    const bxR = Math.min(1, headCx + headHalfW * 1.65);
    ctx.beginPath();
    ctx.moveTo(w * bxL, h * topY);
    ctx.lineTo(w * bxR, h * topY);
    ctx.lineTo(w * Math.min(1, bxR + 0.05), h * backBottomY);
    ctx.quadraticCurveTo(w * headCx, h * Math.min(1, backBottomY + headH * 0.08), w * Math.max(0, bxL - 0.05), h * backBottomY);
    ctx.closePath();
    ctx.fill();
  });

  // 2) body_inner (zIndex 4) — torso/shoulders below neck pinch with breathing & body/bust deform
  const bodyLayer = sliceAndCropLayer(srcCanvas, 4, (ctx, w, h) => {
    const bodyTop = Math.max(0, neckY - overlapY * 0.85);
    ctx.beginPath();
    ctx.moveTo(0, h * bodyTop);
    ctx.lineTo(w, h * bodyTop);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();
  });

  // 3) face_base (zIndex 8) — head/face oval with full 3D yaw/pitch/roll & 4x4 Bezier warp
  const faceLayer = sliceAndCropLayer(srcCanvas, 4, (ctx, w, h) => {
    const chinY = clamp01(neckY + overlapY * 0.6);
    const cheekBotY = clamp01(neckY + overlapY * 0.1);
    ctx.beginPath();
    ctx.moveTo(w * faceLeft, h * topY);
    ctx.lineTo(w * faceRight, h * topY);
    ctx.lineTo(w * faceRight, h * cheekBotY);
    ctx.quadraticCurveTo(w * headCx, h * chinY, w * faceLeft, h * cheekBotY);
    ctx.closePath();
    ctx.fill();
  });

  // 4a) hair_side_R (zIndex 14) — viewer's left outer hair lock beside face for pendulum sway
  const hairSideRLayer = sliceAndCropLayer(srcCanvas, 5, (ctx, w, h) => {
    ctx.beginPath();
    ctx.moveTo(0, h * topY);
    ctx.lineTo(w * sideInnerR, h * topY);
    ctx.lineTo(w * Math.max(0, sideInnerR - 0.02), h * (neckY + overlapY));
    ctx.lineTo(w * Math.max(0, sideInnerR - 0.04), h * sideBottomY);
    ctx.lineTo(0, h * sideBottomY);
    ctx.closePath();
    ctx.fill();
  });

  // 4b) hair_side_L (zIndex 15) — viewer's right outer hair lock beside face for pendulum sway
  const hairSideLLayer = sliceAndCropLayer(srcCanvas, 5, (ctx, w, h) => {
    ctx.beginPath();
    ctx.moveTo(w, h * topY);
    ctx.lineTo(w * sideInnerL, h * topY);
    ctx.lineTo(w * Math.min(1, sideInnerL + 0.02), h * (neckY + overlapY));
    ctx.lineTo(w * Math.min(1, sideInnerL + 0.04), h * sideBottomY);
    ctx.lineTo(w, h * sideBottomY);
    ctx.closePath();
    ctx.fill();
  });

  // 5) hair_bangs (zIndex 20) — upper forehead/crown bangs layer for front hair parallax & sway
  const bangsLayer = sliceAndCropLayer(srcCanvas, 5, (ctx, w, h) => {
    const bangLeft = clamp01(headCx - headHalfW * 1.08);
    const bangRight = clamp01(headCx + headHalfW * 1.08);
    ctx.beginPath();
    ctx.moveTo(w * bangLeft, h * topY);
    ctx.lineTo(w * bangRight, h * topY);
    ctx.lineTo(w * bangRight, h * browCutY);
    ctx.quadraticCurveTo(w * headCx, h * clamp01(browCutY + headH * 0.06), w * bangLeft, h * browCutY);
    ctx.closePath();
    ctx.fill();
  });

  const parts: Live2DPartMeta[] = [];

  if (backHairLayer) {
    parts.push({
      id: 'back_hair',
      name: 'Back Hair',
      nameZh: '后发轮廓',
      group: 'hair',
      src: backHairLayer.src,
      zIndex: 0,
      pivot: [headCx, clamp01(sil.minY + headH * 0.26)],
      bounds: backHairLayer.bounds,
      meshCols: 14,
      meshRows: 14,
      visible: true,
      opacity: 1,
    });
  }

  if (bodyLayer) {
    parts.push({
      id: 'body_inner',
      name: 'Body & Torso',
      nameZh: '躯干与肩部',
      group: 'body',
      src: bodyLayer.src,
      zIndex: 4,
      pivot: neckPivot,
      bounds: bodyLayer.bounds,
      meshCols: 16,
      meshRows: 24,
      visible: true,
      opacity: 1,
    });
  }

  // Ensure face_base is always present (falling back to full source canvas if silhouette was degenerate)
  const resolvedFace =
    faceLayer ??
    sliceAndCropLayer(srcCanvas, 0, (ctx, w, h) => {
      ctx.fillRect(0, 0, w, h);
    });

  if (resolvedFace) {
    parts.push({
      id: 'face_base',
      name: 'Head & Face',
      nameZh: '头部与面部',
      group: 'head',
      src: resolvedFace.src,
      zIndex: 8,
      pivot: headPivot,
      bounds: resolvedFace.bounds,
      meshCols: 16,
      meshRows: 16,
      visible: true,
      opacity: 1,
    });
  }

  if (hairSideRLayer && hairSideRLayer.pixelCount > 64) {
    parts.push({
      id: 'hair_side_R',
      name: 'Right Side Hair',
      nameZh: '右侧鬓发',
      group: 'hair',
      src: hairSideRLayer.src,
      zIndex: 14,
      pivot: [clamp01(headCx - headHalfW * 0.88), clamp01(sil.minY + headH * 0.25)],
      bounds: hairSideRLayer.bounds,
      meshCols: 10,
      meshRows: 16,
      visible: true,
      opacity: 1,
    });
  }

  if (hairSideLLayer && hairSideLLayer.pixelCount > 64) {
    parts.push({
      id: 'hair_side_L',
      name: 'Left Side Hair',
      nameZh: '左侧鬓发',
      group: 'hair',
      src: hairSideLLayer.src,
      zIndex: 15,
      pivot: [clamp01(headCx + headHalfW * 0.88), clamp01(sil.minY + headH * 0.25)],
      bounds: hairSideLLayer.bounds,
      meshCols: 10,
      meshRows: 16,
      visible: true,
      opacity: 1,
    });
  }

  if (bangsLayer && bangsLayer.pixelCount > 48) {
    parts.push({
      id: 'hair_bangs',
      name: 'Front Bangs & Crown',
      nameZh: '前刘海与发冠',
      group: 'hair',
      src: bangsLayer.src,
      zIndex: 20,
      pivot: [headCx, clamp01(sil.minY + headH * 0.14)],
      bounds: bangsLayer.bounds,
      meshCols: 14,
      meshRows: 12,
      visible: true,
      opacity: 1,
    });
  }

  return {
    modelName: inferModelName(fileOrDataUrl, name),
    version: '1.0.0-local-5layer',
    canvasWidth: W,
    canvasHeight: H,
    headPivot,
    neckPivot,
    eyeLCenter,
    eyeRCenter,
    mouthCenter,
    parts,
  };
}
