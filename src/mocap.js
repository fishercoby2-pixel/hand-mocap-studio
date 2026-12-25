import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { MP_CONNECTIONS } from './retargeter.js';

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const IS_IOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export class HandMocapTracker {
  constructor() {
    this.vision = null;
    this.landmarker = null;
    this.loadingPromise = null;
    this.lastTimestampMs = 0;
    this.usingCpu = false;

    // Downscaled staging canvas: prevents iOS Safari 4K HEVC .mov memory spikes
    // and avoids WebGL texture upload issues directly from <video> on iPhone.
    this.stageCanvas = document.createElement('canvas');
    this.stageCtx = this.stageCanvas.getContext('2d', { willReadFrequently: true });
    this.maxInputDim = IS_IOS ? 384 : 512;
  }

  async _createLandmarker(delegate) {
    return HandLandmarker.createFromOptions(this.vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate,
      },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  }

  async init(onStatus) {
    if (this.landmarker) return this.landmarker;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      onStatus?.('Loading MediaPipe Hands…');
      this.vision = await FilesetResolver.forVisionTasks(WASM_CDN);

      // On iOS Safari, Three.js + MediaPipe GPU delegate can compete for WebGL2 contexts
      // or stall on HEVC video frames; CPU/WASM on a 384px frame is rock-solid & fast.
      if (IS_IOS) {
        this.usingCpu = true;
        this.landmarker = await this._createLandmarker('CPU');
      } else {
        try {
          this.landmarker = await this._createLandmarker('GPU');
        } catch (gpuErr) {
          console.warn('GPU delegate failed, falling back to CPU:', gpuErr);
          this.usingCpu = true;
          this.landmarker = await this._createLandmarker('CPU');
        }
      }
      onStatus?.('MediaPipe Ready');
      return this.landmarker;
    })();

    return this.loadingPromise;
  }

  /**
   * Draw current video frame into a downscaled staging canvas and run MediaPipe.
   * Safe for 4K portrait iPhone .mov videos, scrubbing, looping, and iOS Safari.
   */
  detectFrame(videoEl) {
    if (!this.landmarker) return null;
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      return null;
    }

    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const scale = Math.min(1, this.maxInputDim / Math.max(vw, vh));
    const sw = Math.max(64, Math.round(vw * scale));
    const sh = Math.max(64, Math.round(vh * scale));

    if (this.stageCanvas.width !== sw || this.stageCanvas.height !== sh) {
      this.stageCanvas.width = sw;
      this.stageCanvas.height = sh;
    }

    try {
      this.stageCtx.drawImage(videoEl, 0, 0, sw, sh);
    } catch (drawErr) {
      console.warn('Video frame draw skipped:', drawErr);
      return null;
    }

    const nowMs = Math.max(performance.now(), this.lastTimestampMs + 1);
    this.lastTimestampMs = nowMs;

    try {
      return this.landmarker.detectForVideo(this.stageCanvas, nowMs);
    } catch (err) {
      console.warn('detectForVideo error:', err);
      // Automatic runtime fallback to CPU if GPU fails on first video frame
      if (!this.usingCpu && this.vision) {
        this.usingCpu = true;
        const prev = this.landmarker;
        this.landmarker = null;
        try { prev.close(); } catch {}
        this._createLandmarker('CPU').then((lm) => {
          this.landmarker = lm;
        });
      }
      return null;
    }
  }

  /**
   * Draw 2D landmarks & skeleton connections onto the overlay canvas aligned with the video.
   */
  drawOverlay(canvas, videoEl, result) {
    const ctx = canvas.getContext('2d');
    const cw = canvas.clientWidth || 200;
    const ch = canvas.clientHeight || 150;
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    ctx.clearRect(0, 0, cw, ch);

    if (!result || !result.landmarks || result.landmarks.length === 0) return;
    const lms = result.landmarks[0];

    const vw = videoEl.videoWidth || cw;
    const vh = videoEl.videoHeight || ch;
    const videoAspect = vw / vh;
    const boxAspect = cw / ch;
    let drawW = cw;
    let drawH = ch;
    let offX = 0;
    let offY = 0;

    if (videoAspect > boxAspect) {
      drawH = cw / videoAspect;
      offY = (ch - drawH) * 0.5;
    } else {
      drawW = ch * videoAspect;
      offX = (cw - drawW) * 0.5;
    }

    const pt = (i) => [offX + lms[i].x * drawW, offY + lms[i].y * drawH];

    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(74, 217, 232, 0.92)';
    ctx.beginPath();
    for (const [a, b] of MP_CONNECTIONS) {
      const [ax, ay] = pt(a);
      const [bx, by] = pt(b);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();

    const tips = new Set([4, 8, 12, 16, 20]);
    for (let i = 0; i < lms.length; i++) {
      const [x, y] = pt(i);
      ctx.beginPath();
      ctx.arc(x, y, tips.has(i) ? 3.5 : 2.3, 0, Math.PI * 2);
      ctx.fillStyle = tips.has(i) ? '#ff8c42' : '#e8fbff';
      ctx.fill();
    }
  }
}
