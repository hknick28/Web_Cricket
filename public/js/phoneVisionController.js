// public/js/phoneVisionController.js
import {
  PoseLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/vision_bundle.mjs";
import { Bat } from "./Bat.js";
import { Ball } from "./Ball.js";
import { currentGameState, game_state } from "./appState.js";

export class PhoneVisionController {
  static #instance = null;

  static get instance() {
    if (!PhoneVisionController.#instance) {
      PhoneVisionController.#instance = new PhoneVisionController();
    }
    return PhoneVisionController.#instance;
  }

  #video;
  #canvas;
  #ctx;
  #statusEl;
  #containerEl;
  #onCalibratedCallback = null;

  #poseLandmarker = null;
  #cameraStarted = false;
  #lastVideoTime = -1;
  #lastFrameTimestamp = 0;

  #calibratedNeutral = null;
  #isCalibrated = false;
  #isCalibrating = false;
  #calibrationSamples = [];
  #autoCalibrateTimerMs = 0;

  #isLeftHanded = false;
  #isSwinging = false;
  #inCoolDown = false;
  #swingSamples = [];
  #idleBuffer = [];

  #smoothAlpha = 0;
  #smoothBeta = 0;
  #smoothGamma = 0;
  #prevHandCenter = null;
  #prevNormHandPos = null;

  // Balanced thresholds: blocks standing jitter, reliably triggers real swings
  #SMOOTHING_FACTOR = 0.65;
  #FRAME_DEADZONE_NORM = 0.025;
  #MIN_NET_SWING_ARC = 0.08;
  #MIN_SWING_TRIGGER_SPEED = 14;
  #ANGULAR_ACCEL_SCALE = 0.25;
  #ALPHA_SENSITIVITY = 95;
  #BETA_SENSITIVITY = 95;

  constructor() {
    this.#injectHud();
  }

  #injectHud() {
    const style = document.createElement("style");
    style.textContent = `
      /* Starts large & centered during pre-game calibration, then docks to corner PIP */
      #cast-vision-pip {
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: min(90vw, 440px);
        aspect-ratio: 4 / 3;
        border-radius: 16px;
        overflow: hidden;
        background: #0b0e14;
        border: 3px solid #fbbf24;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.85);
        z-index: 250;
        display: none;
        transition: all 0.45s cubic-bezier(0.16, 1, 0.3, 1);
      }
      #cast-vision-pip.active {
        display: block;
      }
      #cast-vision-pip.docked {
        top: auto;
        left: auto;
        bottom: 16px;
        right: 16px;
        transform: none;
        width: 170px;
        border-width: 2px;
        border-color: #38bdf8;
        z-index: 150;
      }
      #cast-video, #cast-canvas {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
        transform: scaleX(-1);
      }
      #cast-video.dimmed {
        opacity: 0.3;
      }
      #cast-pip-status {
        position: absolute;
        bottom: 10px;
        left: 10px;
        right: 10px;
        background: rgba(15, 23, 42, 0.9);
        color: #fbbf24;
        font-size: 14px;
        font-weight: 700;
        text-align: center;
        padding: 8px 10px;
        border-radius: 8px;
        pointer-events: none;
      }
      #cast-vision-pip.docked #cast-pip-status {
        bottom: 4px;
        left: 4px;
        right: 4px;
        font-size: 10px;
        padding: 3px 4px;
      }
      #cast-pip-controls {
        position: absolute;
        top: 10px;
        left: 10px;
        right: 10px;
        display: flex;
        justify-content: space-between;
        z-index: 5;
      }
      #cast-vision-pip.docked #cast-pip-controls {
        top: 4px;
        left: 4px;
        right: 4px;
      }
      .cast-mini-btn {
        background: rgba(30, 41, 59, 0.9);
        color: #fff;
        border: 1px solid #475569;
        border-radius: 6px;
        font-size: 13px;
        font-weight: 600;
        padding: 6px 12px;
        cursor: pointer;
      }
      #cast-vision-pip.docked .cast-mini-btn {
        font-size: 10px;
        padding: 2px 6px;
      }
    `;
    document.head.appendChild(style);

    const pip = document.createElement("div");
    pip.id = "cast-vision-pip";
    pip.innerHTML = `
      <video id="cast-video" autoplay playsinline muted></video>
      <canvas id="cast-canvas" width="320" height="240"></canvas>
      <div id="cast-pip-controls">
        <button class="cast-mini-btn" id="cast-recal-btn">Recalibrate</button>
        <button class="cast-mini-btn" id="cast-hand-btn">Right-Handed</button>
      </div>
      <div id="cast-pip-status">Starting camera...</div>
    `;
    document.body.appendChild(pip);

    this.#containerEl = pip;
    this.#video = document.getElementById("cast-video");
    this.#canvas = document.getElementById("cast-canvas");
    this.#ctx = this.#canvas.getContext("2d");
    this.#statusEl = document.getElementById("cast-pip-status");

    document.getElementById("cast-recal-btn").addEventListener("click", () => {
      this.#isCalibrated = false;
      this.#video.classList.remove("dimmed");
      this.#containerEl.classList.remove("docked");
      this.calibrate();
    });

    const handBtn = document.getElementById("cast-hand-btn");
    handBtn.addEventListener("click", () => {
      this.#isLeftHanded = !this.#isLeftHanded;
      handBtn.innerText = this.#isLeftHanded ? "Left-Handed" : "Right-Handed";
      this.#isCalibrated = false;
      this.#video.classList.remove("dimmed");
      this.#containerEl.classList.remove("docked");
    });
  }

  /**
   * Starts camera & waits for player to lock in stance BEFORE calling onReadyToPlay()
   */
  async startWithPreGameCalibration(onReadyToPlay) {
    this.#onCalibratedCallback = onReadyToPlay;
    this.#isCalibrated = false;
    this.#containerEl.classList.remove("docked");
    this.#containerEl.classList.add("active");

    if (this.#cameraStarted) {
      this.#statusEl.innerText = "Step into the box & hold stance to start";
      return;
    }

    this.#cameraStarted = true;
    this.#statusEl.innerText = "Loading camera & AI tracker...";

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 320 },
          height: { ideal: 240 },
        },
        audio: false,
      });
      this.#video.srcObject = stream;
      await new Promise((resolve) => {
        this.#video.onloadedmetadata = () => {
          this.#video.play();
          resolve();
        };
      });

      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm",
      );
      this.#poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 1,
      });

      this.#statusEl.innerText =
        "Step back until your torso fits inside the box";
      this.#lastFrameTimestamp = performance.now();
      requestAnimationFrame(() => this.#trackingLoop());
    } catch (err) {
      this.#cameraStarted = false;
      this.#statusEl.innerText = "Cam Error: " + err.message;
      console.error(err);
    }
  }

  #trackingLoop() {
    const now = performance.now();

    if (
      this.#poseLandmarker &&
      this.#video.currentTime !== this.#lastVideoTime
    ) {
      const dtMs = Math.max(1, now - this.#lastFrameTimestamp);
      this.#lastFrameTimestamp = now;
      this.#lastVideoTime = this.#video.currentTime;

      const results = this.#poseLandmarker.detectForVideo(this.#video, now);
      this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height);

      if (results.landmarks && results.landmarks.length > 0) {
        const landmarks = results.landmarks[0];
        const inBox = this.#evaluateFraming(landmarks, dtMs);
        this.#drawOverlay(landmarks, inBox);
        this.#processFrame(landmarks, dtMs);
      } else {
        this.#autoCalibrateTimerMs = 0;
        this.#prevNormHandPos = null;
        this.#drawStanceBox(false, 0);
        if (!this.#isCalibrated)
          this.#statusEl.innerText = "Step into camera view";
      }
    }

    requestAnimationFrame(() => this.#trackingLoop());
  }

  #evaluateFraming(landmarks, dtMs) {
    const ls = landmarks[11];
    const rs = landmarks[12];
    const lh = landmarks[23];
    const rh = landmarks[24];
    const lw = landmarks[15];
    const rw = landmarks[16];

    const visible =
      (ls.visibility ?? 1) > 0.6 &&
      (rs.visibility ?? 1) > 0.6 &&
      (lh.visibility ?? 1) > 0.6 &&
      (rh.visibility ?? 1) > 0.6;

    const hipCenterX = (lh.x + rh.x) / 2;
    const shoulderWidth = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    const inBox =
      visible &&
      hipCenterX > 0.25 &&
      hipCenterX < 0.75 &&
      shoulderWidth > 0.14 &&
      shoulderWidth < 0.5;

    const handCenter = { x: (lw.x + rw.x) / 2, y: (lw.y + rw.y) / 2 };

    if (!this.#isCalibrated && !this.#isCalibrating) {
      if (!visible) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Step back so shoulders & hips show";
      } else if (shoulderWidth >= 0.5) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Too close — step back slightly";
      } else if (shoulderWidth <= 0.14) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Too far — step closer";
      } else if (hipCenterX <= 0.25 || hipCenterX >= 0.75) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Center yourself in the box";
      } else {
        const handMove = this.#prevHandCenter
          ? Math.hypot(
              handCenter.x - this.#prevHandCenter.x,
              handCenter.y - this.#prevHandCenter.y,
            )
          : 0;
        if (handMove < 0.018) {
          this.#autoCalibrateTimerMs += dtMs;
          const pct = Math.min(
            100,
            Math.round((this.#autoCalibrateTimerMs / 1400) * 100),
          );
          this.#statusEl.innerText = `Hold batting stance still... ${pct}%`;
          if (this.#autoCalibrateTimerMs >= 1400) {
            this.#autoCalibrateTimerMs = 0;
            this.calibrate();
          }
        } else {
          this.#autoCalibrateTimerMs = 0;
          this.#statusEl.innerText = "Hold hands still to lock in";
        }
      }
    }

    this.#prevHandCenter = handCenter;
    return inBox;
  }

  #processFrame(landmarks, dtMs) {
    const ls = landmarks[11];
    const rs = landmarks[12];
    const lw = landmarks[15];
    const rw = landmarks[16];
    const lh = landmarks[23];
    const rh = landmarks[24];

    if ((lw.visibility ?? 1) < 0.45 || (rw.visibility ?? 1) < 0.45) return;

    const shoulderCenter = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
    const hipCenter = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };
    const handCenter = { x: (lw.x + rw.x) / 2, y: (lw.y + rw.y) / 2 };

    const torsoHeight = Math.max(
      0.05,
      Math.hypot(
        shoulderCenter.x - hipCenter.x,
        shoulderCenter.y - hipCenter.y,
      ),
    );
    const shoulderWidth = Math.max(0.05, Math.hypot(ls.x - rs.x, ls.y - rs.y));

    const normHandPos = {
      x: (shoulderCenter.x - handCenter.x) / shoulderWidth,
      y: (shoulderCenter.y - handCenter.y) / torsoHeight,
    };

    const frameDisplacement = this.#prevNormHandPos
      ? Math.hypot(
          normHandPos.x - this.#prevNormHandPos.x,
          normHandPos.y - this.#prevNormHandPos.y,
        )
      : 0;
    this.#prevNormHandPos = normHandPos;

    const sign = this.#isLeftHanded ? -1 : 1;
    const rawBeta = normHandPos.y * this.#BETA_SENSITIVITY;
    const rawAlpha = normHandPos.x * sign * this.#ALPHA_SENSITIVITY;
    const rawGamma =
      (Math.atan2(rs.y - ls.y, (rs.x - ls.x) * sign) * 180) / Math.PI;

    const prevAlpha = this.#smoothAlpha;
    const prevBeta = this.#smoothBeta;

    if (frameDisplacement >= this.#FRAME_DEADZONE_NORM * 0.5) {
      this.#smoothAlpha =
        this.#SMOOTHING_FACTOR * rawAlpha +
        (1 - this.#SMOOTHING_FACTOR) * this.#smoothAlpha;
      this.#smoothBeta =
        this.#SMOOTHING_FACTOR * rawBeta +
        (1 - this.#SMOOTHING_FACTOR) * this.#smoothBeta;
      this.#smoothGamma =
        this.#SMOOTHING_FACTOR * rawGamma +
        (1 - this.#SMOOTHING_FACTOR) * this.#smoothGamma;
    }

    const dtSeconds = Math.max(0.008, dtMs / 1000);
    const dAlpha = this.#smoothAlpha - prevAlpha;
    const dBeta = this.#smoothBeta - prevBeta;

    let virtualAcc = 0;
    if (frameDisplacement >= this.#FRAME_DEADZONE_NORM) {
      virtualAcc =
        (Math.hypot(dAlpha, dBeta) / dtSeconds) * this.#ANGULAR_ACCEL_SCALE;
    }

    const currentOrientation = {
      alpha: this.#smoothAlpha,
      beta: this.#smoothBeta,
      gamma: this.#smoothGamma,
    };

    if (this.#isCalibrating) {
      this.#calibrationSamples.push({ ...currentOrientation });
    }

    if (!this.#isSwinging) {
      this.#idleBuffer.push({ ...currentOrientation });
      if (this.#idleBuffer.length > 10) this.#idleBuffer.shift();
    }

    const liveOrientation = this.#isCalibrated
      ? {
          alpha: this.#normalizeAngle(
            currentOrientation.alpha - this.#calibratedNeutral.alpha,
          ),
          beta: this.#normalizeAngle(
            currentOrientation.beta - this.#calibratedNeutral.beta,
          ),
          gamma: this.#normalizeAngle(
            currentOrientation.gamma - this.#calibratedNeutral.gamma,
          ),
        }
      : currentOrientation;

    Bat.instance.updateRotationData(liveOrientation);

    if (this.#isSwinging) {
      this.#swingSamples.push({
        acc: virtualAcc,
        dBeta,
        normHandPos: { ...normHandPos },
        orientation: { ...currentOrientation },
      });
      return;
    }

    if (this.#inCoolDown || !this.#isCalibrated) return;

    if (virtualAcc < this.#MIN_SWING_TRIGGER_SPEED) return;

    this.#isSwinging = true;
    const startPos = { ...normHandPos };
    const baseline = this.#calibratedNeutral;

    this.#swingSamples = [
      {
        acc: virtualAcc,
        dBeta,
        normHandPos: { ...normHandPos },
        orientation: { ...currentOrientation },
      },
    ];

    setTimeout(() => {
      const peak = this.#swingSamples.reduce((max, s) =>
        s.acc > max.acc ? s : max,
      );
      const end = this.#swingSamples[this.#swingSamples.length - 1];
      const netArc = Math.hypot(
        end.normHandPos.x - startPos.x,
        end.normHandPos.y - startPos.y,
      );

      if (
        netArc >= this.#MIN_NET_SWING_ARC &&
        currentGameState === game_state.PLAYING
      ) {
        const swingPayload = {
          batAcceleration: peak.acc,
          verticalSlope: peak.dBeta,
          impactOrientation: {
            alpha: this.#normalizeAngle(
              peak.orientation.alpha - baseline.alpha,
            ),
            beta: this.#normalizeAngle(peak.orientation.beta - baseline.beta),
            gamma: this.#normalizeAngle(
              peak.orientation.gamma - baseline.gamma,
            ),
          },
        };

        Bat.instance.updateRotationData(swingPayload.impactOrientation);
        Bat.instance.checkSwing(Ball.instance, peak.acc, swingPayload);
      }

      this.#swingSamples = [];
      this.#isSwinging = false;
      this.#inCoolDown = true;
      setTimeout(() => {
        this.#inCoolDown = false;
      }, 380);
    }, 60);
  }

  calibrate() {
    if (this.#isCalibrating) return;
    this.#isCalibrating = true;
    this.#calibrationSamples = [];
    this.#statusEl.innerText = "Locking stance...";

    setTimeout(() => {
      this.#isCalibrating = false;
      if (this.#calibrationSamples.length === 0) {
        this.#statusEl.innerText = "No pose found — try again";
        return;
      }
      const sum = this.#calibrationSamples.reduce(
        (acc, s) => ({
          alpha: acc.alpha + s.alpha,
          beta: acc.beta + s.beta,
          gamma: acc.gamma + s.gamma,
        }),
        { alpha: 0, beta: 0, gamma: 0 },
      );
      const n = this.#calibrationSamples.length;
      this.#calibratedNeutral = {
        alpha: sum.alpha / n,
        beta: sum.beta / n,
        gamma: sum.gamma / n,
      };
      this.#isCalibrated = true;

      this.#video.classList.add("dimmed");
      this.#containerEl.classList.add("docked");
      this.#statusEl.innerText = "LOCKED IN";
      this.#statusEl.style.color = "#4ade80";

      // Trigger game start now that pre-game calibration is complete!
      if (this.#onCalibratedCallback) {
        const cb = this.#onCalibratedCallback;
        this.#onCalibratedCallback = null;
        setTimeout(() => cb(), 600);
      }
    }, 500);
  }

  #normalizeAngle(angle) {
    let wrapped = ((angle + 180) % 360) - 180;
    return wrapped < -180 ? wrapped + 360 : wrapped;
  }

  #drawStanceBox(inBox, progress) {
    const boxW = this.#canvas.width * 0.5;
    const boxH = this.#canvas.height * 0.78;
    const boxX = (this.#canvas.width - boxW) / 2;
    const boxY = (this.#canvas.height - boxH) / 2;

    this.#ctx.strokeStyle = this.#isCalibrated
      ? "rgba(56,189,248,0.4)"
      : inBox
        ? "#4ade80"
        : "#fbbf24";
    this.#ctx.lineWidth = 3;
    this.#ctx.strokeRect(boxX, boxY, boxW, boxH);

    if (!this.#isCalibrated && progress > 0) {
      this.#ctx.fillStyle = "#4ade80";
      this.#ctx.fillRect(boxX, boxY - 6, boxW * progress, 4);
    }
  }

  #drawOverlay(landmarks, inBox) {
    this.#drawStanceBox(inBox, Math.min(1, this.#autoCalibrateTimerMs / 1400));
    this.#ctx.strokeStyle = "#38bdf8";
    this.#ctx.lineWidth = 3;
    this.#ctx.beginPath();
    this.#ctx.moveTo(
      landmarks[11].x * this.#canvas.width,
      landmarks[11].y * this.#canvas.height,
    );
    this.#ctx.lineTo(
      landmarks[12].x * this.#canvas.width,
      landmarks[12].y * this.#canvas.height,
    );
    this.#ctx.stroke();
  }
}
