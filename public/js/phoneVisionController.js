// public/js/PhoneVisionController.js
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
  #stepBadgeEl;
  #containerEl;
  #onCalibratedCallback = null;

  #poseLandmarker = null;
  #cameraStarted = false;
  #lastVideoTime = -1;
  #lastFrameTimestamp = 0;

  // 2-Step Calibration State:
  // "STEP_1_FRONT" -> captures true anatomical shoulderWidth, torsoHeight, armLength
  // "STEP_2_STANCE" -> captures side-on neutral hand guard & lead-shoulder/hip anchor
  // "LOCKED" -> ready to play
  #calPhase = "STEP_1_FRONT";
  #bodyMetrics = null; // { trueShoulderWidth, trueTorsoHeight, trueArmLength }
  #stanceNeutral = null; // { alpha, beta, gamma, leadShoulderX, hipCenterX, apparentShoulderWidth }
  #isSampling = false;
  #calibrationSamples = [];
  #autoCalibrateTimerMs = 0;

  #isLeftHanded = false;
  #isSwinging = false;
  #inCoolDown = false;
  #swingSamples = [];

  #smoothAlpha = 0;
  #smoothBeta = 0;
  #smoothGamma = 0;
  #prevHandCenter = null;
  #prevWristState = null;

  // Tuned thresholds
  #SMOOTHING_FACTOR = 0.7;
  #FRAME_DEADZONE_NORM = 0.02;
  #MIN_NET_SWING_ARC = 0.055;
  #MIN_SWING_TRIGGER_SPEED = 11;
  #ANGULAR_ACCEL_SCALE = 0.26;
  #ALPHA_SENSITIVITY = 105;
  #BETA_SENSITIVITY = 95;

  constructor() {
    this.#injectHud();
  }

  #injectHud() {
    const style = document.createElement("style");
    style.textContent = `
      #cast-vision-pip {
        position: fixed;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        width: min(92vw, 460px);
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
        width: 175px;
        border-width: 2px;
        border-color: #38bdf8;
        z-index: 150;
      }
      #cast-vision-pip.swing-flash {
        border-color: #4ade80 !important;
        box-shadow: 0 0 24px rgba(74, 222, 128, 0.85) !important;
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
      #cast-step-badge {
        position: absolute;
        top: 44px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(2, 132, 199, 0.92);
        color: #fff;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.8px;
        padding: 4px 12px;
        border-radius: 999px;
        pointer-events: none;
        white-space: nowrap;
        z-index: 4;
      }
      #cast-vision-pip.docked #cast-step-badge {
        display: none;
      }
      #cast-pip-status {
        position: absolute;
        bottom: 10px;
        left: 10px;
        right: 10px;
        background: rgba(15, 23, 42, 0.92);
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
      <div id="cast-step-badge">STEP 1 OF 2: BODY SCALE</div>
      <div id="cast-pip-status">Starting camera...</div>
    `;
    document.body.appendChild(pip);

    this.#containerEl = pip;
    this.#video = document.getElementById("cast-video");
    this.#canvas = document.getElementById("cast-canvas");
    this.#ctx = this.#canvas.getContext("2d");
    this.#statusEl = document.getElementById("cast-pip-status");
    this.#stepBadgeEl = document.getElementById("cast-step-badge");

    document.getElementById("cast-recal-btn").addEventListener("click", () => {
      this.#resetCalibrationFlow();
    });

    const handBtn = document.getElementById("cast-hand-btn");
    handBtn.addEventListener("click", () => {
      this.#isLeftHanded = !this.#isLeftHanded;
      handBtn.innerText = this.#isLeftHanded ? "Left-Handed" : "Right-Handed";
      // Keep Step 1 body scale if already measured; just re-lock Step 2 side-on stance!
      if (this.#bodyMetrics) {
        this.#calPhase = "STEP_2_STANCE";
        this.#stepBadgeEl.innerText = "STEP 2 OF 2: BATTING STANCE";
        this.#statusEl.innerText = "Take your side-on batting guard";
        this.#statusEl.style.color = "#fbbf24";
      } else {
        this.#resetCalibrationFlow();
      }
      this.#video.classList.remove("dimmed");
      this.#containerEl.classList.remove("docked");
    });
  }

  #resetCalibrationFlow() {
    this.#calPhase = "STEP_1_FRONT";
    this.#bodyMetrics = null;
    this.#stanceNeutral = null;
    this.#autoCalibrateTimerMs = 0;
    this.#stepBadgeEl.innerText = "STEP 1 OF 2: BODY SCALE";
    this.#statusEl.innerText = "Face camera straight-on inside box";
    this.#statusEl.style.color = "#fbbf24";
    this.#video.classList.remove("dimmed");
    this.#containerEl.classList.remove("docked");
  }

  async startWithPreGameCalibration(onReadyToPlay) {
    this.#onCalibratedCallback = onReadyToPlay;
    this.#resetCalibrationFlow();
    this.#containerEl.classList.add("active");

    if (this.#cameraStarted) {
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

      this.#statusEl.innerText = "STEP 1: Face camera straight-on in box";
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
        const inBox = this.#evaluateTwoStepCalibration(landmarks, dtMs);
        this.#drawOverlay(landmarks, inBox);
        this.#processFrame(landmarks, dtMs);
      } else {
        this.#autoCalibrateTimerMs = 0;
        this.#prevWristState = null;
        this.#drawStanceBox(false, 0);
        if (this.#calPhase !== "LOCKED") {
          this.#statusEl.innerText = "Step into camera view";
        }
      }
    }

    requestAnimationFrame(() => this.#trackingLoop());
  }

  // --- 2-Step Calibration Evaluator ---
  #evaluateTwoStepCalibration(landmarks, dtMs) {
    const ls = landmarks[11];
    const rs = landmarks[12];
    const lh = landmarks[23];
    const rh = landmarks[24];
    const lw = landmarks[15];
    const rw = landmarks[16];

    const hipCenterX = (lh.x + rh.x) / 2;
    const shoulderWidth = Math.hypot(ls.x - rs.x, ls.y - rs.y);
    const handCenter = { x: (lw.x + rw.x) / 2, y: (lw.y + rw.y) / 2 };

    if (this.#isSampling || this.#calPhase === "LOCKED") {
      return true;
    }

    // STEP 1: Front-facing square pose to measure true anatomical shoulderWidth & torsoHeight
    if (this.#calPhase === "STEP_1_FRONT") {
      const bothShouldersVisible =
        (ls.visibility ?? 1) > 0.65 &&
        (rs.visibility ?? 1) > 0.65 &&
        (lh.visibility ?? 1) > 0.6 &&
        (rh.visibility ?? 1) > 0.6;

      const centered = hipCenterX > 0.25 && hipCenterX < 0.75;
      // Square-on requires visible horizontal separation between shoulders (> 0.16)
      const squareOnDistance = shoulderWidth > 0.16 && shoulderWidth < 0.52;
      const readyStep1 = bothShouldersVisible && centered && squareOnDistance;

      if (!bothShouldersVisible) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText =
          "Face camera squarely (shoulders & hips visible)";
      } else if (shoulderWidth >= 0.52) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Too close — step back slightly";
      } else if (shoulderWidth <= 0.16) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText =
          "Turn squarely toward camera (or step closer)";
      } else if (!centered) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Center yourself inside the box";
      } else {
        const handMove = this.#prevHandCenter
          ? Math.hypot(
              handCenter.x - this.#prevHandCenter.x,
              handCenter.y - this.#prevHandCenter.y,
            )
          : 0;
        if (handMove < 0.02) {
          this.#autoCalibrateTimerMs += dtMs;
          const pct = Math.min(
            100,
            Math.round((this.#autoCalibrateTimerMs / 1200) * 100),
          );
          this.#statusEl.innerText = `Step 1: Hold square-on... ${pct}%`;
          if (this.#autoCalibrateTimerMs >= 1200) {
            this.#autoCalibrateTimerMs = 0;
            this.#captureStep1BodyScale();
          }
        } else {
          this.#autoCalibrateTimerMs = 0;
          this.#statusEl.innerText = "Hold still to measure body scale...";
        }
      }

      this.#prevHandCenter = handCenter;
      return readyStep1;
    }

    // STEP 2: Side-on batting stance (allows 90° side-on where back shoulder is occluded!)
    if (this.#calPhase === "STEP_2_STANCE") {
      // Only require lead shoulder + at least one hip + hands visible (no minimum shoulderWidth!)
      const leadShoulder = this.#isLeftHanded ? rs : ls;
      const bodyVisible =
        (leadShoulder.visibility ?? 1) > 0.55 &&
        ((lh.visibility ?? 1) > 0.5 || (rh.visibility ?? 1) > 0.5);

      const centered = hipCenterX > 0.22 && hipCenterX < 0.78;
      const readyStep2 = bodyVisible && centered;

      if (!bodyVisible) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Keep lead shoulder & hips inside box";
      } else if (!centered) {
        this.#autoCalibrateTimerMs = 0;
        this.#statusEl.innerText = "Center your batting stance in the box";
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
            Math.round((this.#autoCalibrateTimerMs / 1300) * 100),
          );
          this.#statusEl.innerText = `Step 2: Hold batting guard... ${pct}%`;
          if (this.#autoCalibrateTimerMs >= 1300) {
            this.#autoCalibrateTimerMs = 0;
            this.#captureStep2StanceNeutral();
          }
        } else {
          this.#autoCalibrateTimerMs = 0;
          this.#statusEl.innerText = "Take side-on batting guard & hold still";
        }
      }

      this.#prevHandCenter = handCenter;
      return readyStep2;
    }

    return true;
  }

  #processFrame(landmarks, dtMs) {
    const ls = landmarks[11];
    const rs = landmarks[12];
    const lw = landmarks[15];
    const rw = landmarks[16];
    const lh = landmarks[23];
    const rh = landmarks[24];

    const lwVis = lw.visibility ?? 1;
    const rwVis = rw.visibility ?? 1;
    if (lwVis < 0.35 && rwVis < 0.35) return;

    // Anchor on lead shoulder (front shoulder facing bowler) so 90° side-on never loses its anchor
    // Right-handed batter: Left shoulder (11) is front/lead shoulder; Left-handed: Right shoulder (12)
    const leadShoulder = this.#isLeftHanded ? rs : ls;
    const shoulderCenter = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
    const hipCenter = { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 };

    const rawTorsoHeight = Math.max(
      0.05,
      Math.hypot(
        shoulderCenter.x - hipCenter.x,
        shoulderCenter.y - hipCenter.y,
      ),
    );
    const rawShoulderWidth = Math.max(
      0.02,
      Math.hypot(ls.x - rs.x, ls.y - rs.y),
    );

    // Use TRUE anatomical scale from Step 1 once captured (prevents side-on division blowup!)
    const scaleWidth =
      this.#bodyMetrics?.trueShoulderWidth || Math.max(0.16, rawShoulderWidth);
    const scaleHeight = this.#bodyMetrics?.trueTorsoHeight || rawTorsoHeight;

    // Anchor horizontal wrist displacement relative to lead shoulder (stable even at 90° side-on)
    const anchorX = this.#bodyMetrics ? leadShoulder.x : shoulderCenter.x;
    const anchorY = this.#bodyMetrics ? leadShoulder.y : shoulderCenter.y;

    const leftWristNorm = {
      x: (anchorX - lw.x) / scaleWidth,
      y: (anchorY - lw.y) / scaleHeight,
    };
    const rightWristNorm = {
      x: (anchorX - rw.x) / scaleWidth,
      y: (anchorY - rw.y) / scaleHeight,
    };

    const leadWeight =
      lwVis >= 0.35 && rwVis >= 0.35 ? 0.5 : lwVis > rwVis ? 1.0 : 0.0;

    const normHandPos = {
      x: leftWristNorm.x * leadWeight + rightWristNorm.x * (1 - leadWeight),
      y: leftWristNorm.y * leadWeight + rightWristNorm.y * (1 - leadWeight),
    };

    // Check if hands are settled near the calibrated Step 2 guard position
    const isStill = frameDisplacement < 0.015;
    const distFromGuard = this.#stanceNeutral
      ? Math.hypot(
          this.#smoothAlpha - this.#stanceNeutral.alpha,
          this.#smoothBeta - this.#stanceNeutral.beta,
        )
      : 0;
    const inGuard = distFromGuard < 28; // Within ~28° of neutral guard

    if (isLocked && currentGameState === game_state.PLAYING) {
      window.dispatchEvent(
        new CustomEvent("wc:stance_telemetry", {
          detail: { isStill, inGuard },
        }),
      );
    }

    const sign = this.#isLeftHanded ? -1 : 1;
    const wristVectorX = (rw.x - lw.x) * sign;
    const wristVectorY = rw.y - lw.y;
    const wristAngleDeg =
      lwVis >= 0.35 && rwVis >= 0.35
        ? (Math.atan2(wristVectorY, wristVectorX) * 180) / Math.PI
        : 0;

    const frameDisplacement = this.#prevWristState
      ? Math.hypot(
          normHandPos.x - this.#prevWristState.x,
          normHandPos.y - this.#prevWristState.y,
        )
      : 0;
    this.#prevWristState = { ...normHandPos };

    const rawAlpha =
      normHandPos.x * sign * this.#ALPHA_SENSITIVITY + wristAngleDeg * 0.25;
    const rawBeta = normHandPos.y * this.#BETA_SENSITIVITY;
    const rawGamma =
      (Math.atan2(rs.y - ls.y, (rs.x - ls.x) * sign) * 180) / Math.PI;

    const prevAlpha = this.#smoothAlpha;
    const prevBeta = this.#smoothBeta;

    if (frameDisplacement >= this.#FRAME_DEADZONE_NORM * 0.4) {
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

    // Side-on Footwork Detection:
    // Moving lead shoulder/hips forward toward bowler (in X) = FRONT_FOOT; rocking back = BACK_FOOT
    let footwork = "CREASE";
    if (
      this.#calPhase === "LOCKED" &&
      this.#stanceNeutral &&
      this.#bodyMetrics
    ) {
      const forwardShiftNorm =
        ((this.#stanceNeutral.leadShoulderX - leadShoulder.x) * sign) /
        this.#bodyMetrics.trueShoulderWidth;
      if (forwardShiftNorm > 0.22) footwork = "FRONT_FOOT";
      else if (forwardShiftNorm < -0.2) footwork = "BACK_FOOT";
    }

    const sampleSnapshot = {
      alpha: this.#smoothAlpha,
      beta: this.#smoothBeta,
      gamma: this.#smoothGamma,
      rawShoulderWidth,
      rawTorsoHeight,
      leadShoulderX: leadShoulder.x,
      footwork,
    };

    if (this.#isSampling) {
      this.#calibrationSamples.push(sampleSnapshot);
    }

    const isLocked = this.#calPhase === "LOCKED" && this.#stanceNeutral;
    const liveOrientation = isLocked
      ? {
          alpha: this.#normalizeAngle(
            sampleSnapshot.alpha - this.#stanceNeutral.alpha,
          ),
          beta: this.#normalizeAngle(
            sampleSnapshot.beta - this.#stanceNeutral.beta,
          ),
          gamma: this.#normalizeAngle(
            sampleSnapshot.gamma - this.#stanceNeutral.gamma,
          ),
        }
      : sampleSnapshot;

    Bat.instance.updateRotationData(liveOrientation);

    if (this.#isSwinging) {
      this.#swingSamples.push({
        acc: virtualAcc,
        dBeta,
        normHandPos: { ...normHandPos },
        orientation: sampleSnapshot,
      });
      return;
    }

    if (this.#inCoolDown || !isLocked) return;
    if (virtualAcc < this.#MIN_SWING_TRIGGER_SPEED) return;

    this.#isSwinging = true;
    const startPos = { ...normHandPos };
    const baseline = this.#stanceNeutral;

    this.#swingSamples = [
      {
        acc: virtualAcc,
        dBeta,
        normHandPos: { ...normHandPos },
        orientation: sampleSnapshot,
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
        const handTravelX =
          (end.normHandPos.x - startPos.x) * (this.#isLeftHanded ? -1 : 1);
        const handTravelY = end.normHandPos.y - startPos.y;

        const swingPayload = {
          batAcceleration: peak.acc,
          verticalSlope: peak.dBeta,
          footwork: peak.orientation.footwork,
          handTravelVector: { x: handTravelX, y: handTravelY },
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

        this.#containerEl.classList.add("swing-flash");
        this.#statusEl.innerText = `${swingPayload.footwork.replace("_", " ")} // PWR ${Math.round(peak.acc)}`;
        setTimeout(() => {
          this.#containerEl.classList.remove("swing-flash");
          if (this.#calPhase === "LOCKED") this.#statusEl.innerText = "READY";
        }, 500);

        Bat.instance.updateRotationData(swingPayload.impactOrientation);
        Bat.instance.checkSwing(Ball.instance, peak.acc, swingPayload);
      }

      this.#swingSamples = [];
      this.#isSwinging = false;
      this.#inCoolDown = true;
      setTimeout(() => {
        this.#inCoolDown = false;
      }, 350);
    }, 55);
  }

  // Step 1 Capture: True anatomical shoulder width & torso height
  #captureStep1BodyScale() {
    if (this.#isSampling) return;
    this.#isSampling = true;
    this.#calibrationSamples = [];
    this.#statusEl.innerText = "Measuring body scale...";

    setTimeout(() => {
      this.#isSampling = false;
      if (this.#calibrationSamples.length === 0) {
        this.#statusEl.innerText = "No pose found — face camera squarely";
        return;
      }

      const n = this.#calibrationSamples.length;
      const sum = this.#calibrationSamples.reduce(
        (acc, s) => ({
          w: acc.w + s.rawShoulderWidth,
          h: acc.h + s.rawTorsoHeight,
        }),
        { w: 0, h: 0 },
      );

      this.#bodyMetrics = {
        trueShoulderWidth: sum.w / n,
        trueTorsoHeight: sum.h / n,
      };

      // Advance to Step 2: Side-on Batting Stance
      this.#calPhase = "STEP_2_STANCE";
      this.#stepBadgeEl.innerText = "STEP 2 OF 2: BATTING STANCE";
      this.#stepBadgeEl.style.background = "rgba(16, 185, 129, 0.92)";
      this.#statusEl.innerText =
        "Great! Now turn side-on into your batting stance";
      this.#statusEl.style.color = "#4ade80";
    }, 450);
  }

  // Step 2 Capture: Side-on neutral batting stance & crease anchor
  #captureStep2StanceNeutral() {
    if (this.#isSampling) return;
    this.#isSampling = true;
    this.#calibrationSamples = [];
    this.#statusEl.innerText = "Locking batting stance...";

    setTimeout(() => {
      this.#isSampling = false;
      if (this.#calibrationSamples.length === 0) {
        this.#statusEl.innerText = "No pose found — hold batting stance";
        return;
      }

      const n = this.#calibrationSamples.length;
      const sum = this.#calibrationSamples.reduce(
        (acc, s) => ({
          alpha: acc.alpha + s.alpha,
          beta: acc.beta + s.beta,
          gamma: acc.gamma + s.gamma,
          leadShoulderX: acc.leadShoulderX + s.leadShoulderX,
        }),
        { alpha: 0, beta: 0, gamma: 0, leadShoulderX: 0 },
      );

      this.#stanceNeutral = {
        alpha: sum.alpha / n,
        beta: sum.beta / n,
        gamma: sum.gamma / n,
        leadShoulderX: sum.leadShoulderX / n,
      };
      this.#calPhase = "LOCKED";

      this.#video.classList.add("dimmed");
      this.#containerEl.classList.add("docked");
      this.#statusEl.innerText = "READY";
      this.#statusEl.style.color = "#4ade80";

      if (this.#onCalibratedCallback) {
        const cb = this.#onCalibratedCallback;
        this.#onCalibratedCallback = null;
        setTimeout(() => cb(), 600);
      }
    }, 450);
  }

  #normalizeAngle(angle) {
    let wrapped = ((angle + 180) % 360) - 180;
    return wrapped < -180 ? wrapped + 360 : wrapped;
  }

  #drawStanceBox(inBox, progress) {
    const boxW = this.#canvas.width * 0.52;
    const boxH = this.#canvas.height * 0.8;
    const boxX = (this.#canvas.width - boxW) / 2;
    const boxY = (this.#canvas.height - boxH) / 2;

    this.#ctx.strokeStyle =
      this.#calPhase === "LOCKED"
        ? "rgba(56,189,248,0.4)"
        : inBox
          ? "#4ade80"
          : "#fbbf24";
    this.#ctx.lineWidth = 3;
    this.#ctx.strokeRect(boxX, boxY, boxW, boxH);

    if (this.#calPhase !== "LOCKED" && progress > 0) {
      this.#ctx.fillStyle = "#4ade80";
      this.#ctx.fillRect(boxX, boxY - 6, boxW * progress, 4);
    }
  }

  #drawOverlay(landmarks, inBox) {
    const holdTarget = this.#calPhase === "STEP_1_FRONT" ? 1200 : 1300;
    this.#drawStanceBox(
      inBox,
      Math.min(1, this.#autoCalibrateTimerMs / holdTarget),
    );

    // Shoulder line (Cyan)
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

    // Wrist-to-wrist bat handle line (Gold)
    this.#ctx.strokeStyle = "#facc15";
    this.#ctx.lineWidth = 3;
    this.#ctx.beginPath();
    this.#ctx.moveTo(
      landmarks[15].x * this.#canvas.width,
      landmarks[15].y * this.#canvas.height,
    );
    this.#ctx.lineTo(
      landmarks[16].x * this.#canvas.width,
      landmarks[16].y * this.#canvas.height,
    );
    this.#ctx.stroke();

    // Highlight lead shoulder anchor in cyan-white ring
    const leadShoulder = this.#isLeftHanded ? landmarks[12] : landmarks[11];
    this.#ctx.strokeStyle = "#ffffff";
    this.#ctx.lineWidth = 2;
    this.#ctx.beginPath();
    this.#ctx.arc(
      leadShoulder.x * this.#canvas.width,
      leadShoulder.y * this.#canvas.height,
      6,
      0,
      2 * Math.PI,
    );
    this.#ctx.stroke();

    // Wrist dots (Left = Green, Right = Magenta)
    this.#ctx.fillStyle = "#4ade80";
    this.#ctx.beginPath();
    this.#ctx.arc(
      landmarks[15].x * this.#canvas.width,
      landmarks[15].y * this.#canvas.height,
      4,
      0,
      2 * Math.PI,
    );
    this.#ctx.fill();

    this.#ctx.fillStyle = "#f472b6";
    this.#ctx.beginPath();
    this.#ctx.arc(
      landmarks[16].x * this.#canvas.width,
      landmarks[16].y * this.#canvas.height,
      4,
      0,
      2 * Math.PI,
    );
    this.#ctx.fill();
  }
}
