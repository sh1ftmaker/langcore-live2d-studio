/**
 * Zero-dependency 60 FPS WebGL2 Stage Video Recorder.
 * Adapted from Mixel Live2D Studio's MIT-licensed `stageRecorder.ts`.
 *
 * Composites live frames from a WebGL2 stage canvas onto an offscreen 2D canvas
 * (either full-stage clamped up to 1080p, or tightly cropped around the character
 * silhouette) and encodes via `captureStream(fps)` + `MediaRecorder`.
 */

export interface RecordingResult {
  blob: Blob;
  durationMs: number;
  width: number;
  height: number;
  mimeType: string;
  ext: 'mp4' | 'webm';
}

export interface StageRecorderOptions {
  fps?: number;
  tightCrop?: boolean;
}

interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

function pickSupportedMimeType(): { mimeType: string; ext: 'mp4' | 'webm' } {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error(
      'MediaRecorder video recording is not supported in this browser. Please use Chrome, Edge, or Safari.'
    );
  }
  const candidates: Array<{ mimeType: string; ext: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1.640028', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=h264', ext: 'mp4' },
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  for (const candidate of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
        return candidate;
      }
    } catch {
      // Try next codec candidate
    }
  }
  return { mimeType: '', ext: 'webm' };
}

function toEven(value: number, min = 2): number {
  return Math.max(min, Math.round(value / 2) * 2);
}

/**
 * Full-stage layout clamped up to 1080p (1920x1080) with strictly even
 * width/height required by H.264 / VP9 hardware encoders.
 */
function computeFullStageLayout(webglCanvas: HTMLCanvasElement): {
  crop: CropRect;
  outW: number;
  outH: number;
} {
  const cw = Math.max(2, webglCanvas.width);
  const ch = Math.max(2, webglCanvas.height);
  const scale = Math.min(1, 1920 / cw, 1080 / ch);
  const outW = toEven(cw * scale, 64);
  const outH = toEven(ch * scale, 64);
  return {
    crop: { sx: 0, sy: 0, sw: cw, sh: ch },
    outW,
    outH,
  };
}

/**
 * Downsample the WebGL2 canvas once to locate the painted character silhouette
 * so tight-crop recordings eliminate empty sidebars while preserving headroom
 * for hair/cloth physics sway.
 */
function computeTightCropLayout(webglCanvas: HTMLCanvasElement): {
  crop: CropRect;
  outW: number;
  outH: number;
} {
  const cw = Math.max(2, webglCanvas.width);
  const ch = Math.max(2, webglCanvas.height);

  // Fallback portrait frame centered on the stage
  const fallbackW = Math.min(cw, ch * 0.78);
  let minX = (cw - fallbackW) * 0.5;
  let maxX = minX + fallbackW;
  let minY = ch * 0.04;
  let maxY = ch * 0.96;
  let isFlatBottomCut = false;

  try {
    const sampleW = 160;
    const sampleH = Math.max(64, Math.round((ch / cw) * sampleW));
    const sc = document.createElement('canvas');
    sc.width = sampleW;
    sc.height = sampleH;
    const sctx = sc.getContext('2d', { willReadFrequently: true });
    if (sctx) {
      sctx.clearRect(0, 0, sampleW, sampleH);
      sctx.drawImage(webglCanvas, 0, 0, sampleW, sampleH);
      const data = sctx.getImageData(0, 0, sampleW, sampleH).data;

      // Determine whether the WebGL canvas has transparent corners or a solid/gradient stage backdrop
      const cornerCoords = [
        [2, 2],
        [sampleW - 3, 2],
        [2, sampleH - 3],
        [sampleW - 3, sampleH - 3],
      ];
      let transparentCorners = 0;
      for (const [cx, cy] of cornerCoords) {
        if (data[(cy * sampleW + cx) * 4 + 3] <= 20) {
          transparentCorners++;
        }
      }

      let sx0 = sampleW;
      let sy0 = sampleH;
      let sx1 = 0;
      let sy1 = 0;
      let count = 0;

      if (transparentCorners >= 2) {
        // Alpha silhouette detection (transparent stage)
        for (let y = 0; y < sampleH; y++) {
          const rowOff = y * sampleW * 4;
          for (let x = 0; x < sampleW; x++) {
            if (data[rowOff + x * 4 + 3] > 20) {
              count++;
              if (x < sx0) sx0 = x;
              if (x > sx1) sx1 = x;
              if (y < sy0) sy0 = y;
              if (y > sy1) sy1 = y;
            }
          }
        }
        if (count > 24 && sx1 > sx0 && sy1 > sy0) {
          const checkRow = Math.max(sy0, sy1 - 1);
          let bottomOpaque = 0;
          const rowOff = checkRow * sampleW * 4;
          for (let x = sx0; x <= sx1; x++) {
            if (data[rowOff + x * 4 + 3] > 28) bottomOpaque++;
          }
          isFlatBottomCut = bottomOpaque / Math.max(1, sx1 - sx0 + 1) >= 0.32;
        }
      } else {
        // Opaque backdrop fallback: compare against top-left / top-right border chroma/color
        const tlIdx = (2 * sampleW + 2) * 4;
        const trIdx = (2 * sampleW + (sampleW - 3)) * 4;
        const bgR = (data[tlIdx] + data[trIdx]) * 0.5;
        const bgG = (data[tlIdx + 1] + data[trIdx + 1]) * 0.5;
        const bgB = (data[tlIdx + 2] + data[trIdx + 2]) * 0.5;
        const cornerDiff = Math.hypot(
          data[tlIdx] - data[trIdx],
          data[tlIdx + 1] - data[trIdx + 1],
          data[tlIdx + 2] - data[trIdx + 2]
        );
        if (cornerDiff < 45) {
          const threshold = 36;
          for (let y = 0; y < sampleH; y++) {
            const rowOff = y * sampleW * 4;
            for (let x = 0; x < sampleW; x++) {
              const idx = rowOff + x * 4;
              const dist = Math.hypot(
                data[idx] - bgR,
                data[idx + 1] - bgG,
                data[idx + 2] - bgB
              );
              if (dist > threshold) {
                count++;
                if (x < sx0) sx0 = x;
                if (x > sx1) sx1 = x;
                if (y < sy0) sy0 = y;
                if (y > sy1) sy1 = y;
              }
            }
          }
          if (count > 24 && sx1 > sx0 && sy1 > sy0) {
            const checkRow = Math.max(sy0, sy1 - 1);
            let bottomFg = 0;
            const rowOff = checkRow * sampleW * 4;
            for (let x = sx0; x <= sx1; x++) {
              const idx = rowOff + x * 4;
              if (
                Math.hypot(data[idx] - bgR, data[idx + 1] - bgG, data[idx + 2] - bgB) > threshold
              ) {
                bottomFg++;
              }
            }
            isFlatBottomCut = bottomFg / Math.max(1, sx1 - sx0 + 1) >= 0.32;
          }
        }
      }

      if (count > 24 && sx1 > sx0 && sy1 > sy0) {
        minX = (sx0 / sampleW) * cw;
        maxX = ((sx1 + 1) / sampleW) * cw;
        minY = (sy0 / sampleH) * ch;
        maxY = ((isFlatBottomCut ? sy1 : sy1 + 1) / sampleH) * ch;
      }
    }
  } catch {
    // Keep fallback portrait framing
  }

  const paintW = Math.max(64, maxX - minX);
  const paintH = Math.max(64, maxY - minY);

  const padL = paintW * 0.13;
  const padR = paintW * 0.13;
  const padT = paintH * 0.1;
  const nearBottom = maxY > ch * 0.88;
  const padB = isFlatBottomCut ? -paintH * 0.008 : nearBottom ? paintH * 0.02 : paintH * 0.055;

  let sx = minX - padL;
  let sy = minY - padT;
  let sw = paintW + padL + padR;
  let sh = paintH + padT + padB;

  // Clamp aspect ratio to a balanced showcase frame [0.62 .. 0.92]
  const rawAr = sw / Math.max(1, sh);
  const targetAr = Math.max(0.62, Math.min(0.92, rawAr));

  if (rawAr < targetAr) {
    const nextW = sh * targetAr;
    sx -= (nextW - sw) * 0.5;
    sw = nextW;
  } else if (rawAr > targetAr) {
    const nextH = sw / targetAr;
    sy -= (nextH - sh) * (isFlatBottomCut ? 1.0 : 0.7);
    sh = nextH;
  }

  if (sw > cw) {
    const shrink = cw / sw;
    sw = cw;
    sh *= shrink;
  }
  if (sh > ch) {
    const shrink = ch / sh;
    sh = ch;
    sw *= shrink;
  }
  sx = Math.max(0, Math.min(cw - sw, sx));
  sy = Math.max(0, Math.min(ch - sh, sy));

  const outH = toEven(Math.min(1080, Math.max(480, sh)), 64);
  const outW = toEven(outH * (sw / Math.max(1, sh)), 64);

  return {
    crop: { sx, sy, sw, sh },
    outW,
    outH,
  };
}

export class StageVideoRecorder {
  private recCanvas: HTMLCanvasElement | null = null;
  private recCtx: CanvasRenderingContext2D | null = null;
  private sourceCanvas: HTMLCanvasElement | null = null;
  private crop: CropRect = { sx: 0, sy: 0, sw: 1, sh: 1 };
  private width = 0;
  private height = 0;
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];
  private recording = false;
  private startedAt = 0;
  private lastDrawAt = 0;
  private frameIntervalMs = 1000 / 60;
  private rafId: number | null = null;
  private mimeType = '';
  private ext: 'mp4' | 'webm' = 'webm';

  public get isRecording(): boolean {
    return this.recording;
  }

  public get elapsedMs(): number {
    if (!this.recording) return 0;
    return Math.max(0, performance.now() - this.startedAt);
  }

  public start(
    webglCanvas: HTMLCanvasElement,
    options?: StageRecorderOptions
  ): { width: number; height: number; ext: 'mp4' | 'webm' } {
    if (this.recording) {
      this.dispose();
    }

    const fps = Math.max(15, Math.min(60, Math.round(options?.fps ?? 60)));
    const tightCrop = Boolean(options?.tightCrop);

    const { mimeType, ext } = pickSupportedMimeType();
    this.mimeType = mimeType;
    this.ext = ext;

    const layout = tightCrop
      ? computeTightCropLayout(webglCanvas)
      : computeFullStageLayout(webglCanvas);

    this.crop = layout.crop;
    this.width = layout.outW;
    this.height = layout.outH;
    this.sourceCanvas = webglCanvas;
    this.chunks = [];
    // Slight tolerance so 60Hz displays don't skip alternate rAF ticks due to 16.67ms jitter
    this.frameIntervalMs = fps >= 60 ? 0 : 1000 / (fps + 1);

    const recCanvas = document.createElement('canvas');
    recCanvas.width = this.width;
    recCanvas.height = this.height;
    const recCtx = recCanvas.getContext('2d');
    if (!recCtx) {
      throw new Error('Unable to initialize offscreen 2D stage video recording context.');
    }
    this.recCanvas = recCanvas;
    this.recCtx = recCtx;

    // Paint frame 0 immediately before starting MediaRecorder so the opening frame is never blank
    this.drawFrame();

    const stream = recCanvas.captureStream(fps);
    this.stream = stream;

    const recorderOpts: MediaRecorderOptions = {
      videoBitsPerSecond: fps >= 50 ? 10_000_000 : 6_000_000,
    };
    if (this.mimeType) {
      recorderOpts.mimeType = this.mimeType;
    }

    const recorder = new MediaRecorder(stream, recorderOpts);
    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };
    this.mediaRecorder = recorder;

    this.startedAt = performance.now();
    this.lastDrawAt = this.startedAt;
    this.recording = true;

    recorder.start(250);
    this.scheduleFramePump();

    return {
      width: this.width,
      height: this.height,
      ext: this.ext,
    };
  }

  public stop(): Promise<RecordingResult> {
    this.cancelFramePump();

    const recorder = this.mediaRecorder;
    const stream = this.stream;
    const mimeType = this.mimeType;
    const ext = this.ext;
    const width = this.width;
    const height = this.height;

    if (!this.recording || !recorder) {
      const fallbackMime = mimeType || (ext === 'mp4' ? 'video/mp4' : 'video/webm');
      const blob = new Blob(this.chunks, { type: fallbackMime });
      return Promise.resolve({
        blob,
        durationMs: this.startedAt > 0 ? Math.max(0, performance.now() - this.startedAt) : 0,
        width,
        height,
        mimeType: fallbackMime,
        ext,
      });
    }

    // Draw one final crisp frame right before flushing
    this.drawFrame();
    this.recording = false;
    const durationMs = Math.max(100, performance.now() - this.startedAt);

    return new Promise<RecordingResult>((resolve) => {
      const finalize = () => {
        if (stream) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
        }
        const finalMime =
          recorder.mimeType || mimeType || (ext === 'mp4' ? 'video/mp4' : 'video/webm');
        const finalExt: 'mp4' | 'webm' = finalMime.includes('mp4') ? 'mp4' : ext;
        const blob = new Blob(this.chunks, { type: finalMime });

        this.mediaRecorder = null;
        this.stream = null;
        this.sourceCanvas = null;
        this.recCanvas = null;
        this.recCtx = null;

        resolve({
          blob,
          durationMs,
          width,
          height,
          mimeType: finalMime,
          ext: finalExt,
        });
      };

      recorder.onstop = finalize;

      if (recorder.state !== 'inactive') {
        try {
          recorder.requestData();
        } catch {
          // Some browsers throw if requestData is called immediately before stop
        }
        recorder.stop();
      } else {
        finalize();
      }
    });
  }

  public dispose(): void {
    this.cancelFramePump();
    this.recording = false;

    if (this.mediaRecorder) {
      this.mediaRecorder.ondataavailable = null;
      this.mediaRecorder.onstop = null;
      if (this.mediaRecorder.state !== 'inactive') {
        try {
          this.mediaRecorder.stop();
        } catch {
          // Ignore teardown errors
        }
      }
      this.mediaRecorder = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    this.chunks = [];
    this.sourceCanvas = null;
    this.recCanvas = null;
    this.recCtx = null;
    this.startedAt = 0;
  }

  private scheduleFramePump(): void {
    const tick = (now: number) => {
      if (!this.recording) return;
      if (this.frameIntervalMs <= 0 || now - this.lastDrawAt >= this.frameIntervalMs) {
        this.lastDrawAt = now;
        this.drawFrame();
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private cancelFramePump(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private drawFrame(): void {
    const ctx = this.recCtx;
    const src = this.sourceCanvas;
    if (!ctx || !src || src.width === 0 || src.height === 0) return;

    ctx.clearRect(0, 0, this.width, this.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      src,
      this.crop.sx,
      this.crop.sy,
      this.crop.sw,
      this.crop.sh,
      0,
      0,
      this.width,
      this.height
    );
  }
}

export function downloadRecording(result: RecordingResult, filenameBase: string): void {
  const safeBase =
    filenameBase
      .trim()
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 48) || 'live2d_stage';
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${safeBase}_${ts}.${result.ext}`;

  const url = URL.createObjectURL(result.blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
