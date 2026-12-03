// public/js/Bat.js
import { battingPopping } from "./pitch.js";
import { Timing, windowLength } from "./Constants.js";
import { ArcadeFeedback } from "./ArcadeFeedback.js";

export class Bat {
  static #key = "bat";
  static #instance = new Bat(Bat.#key);

  #canSwing;
  #hitZone;

  #MAX_SPEED = 100;
  #MIN_SPEED = 15;

  #hitOrigin;
  #lastContactOffset;
  #batMesh;
  #activeSwingTimer = null;
  #debugPillEl = null;
  #debugTimeout = null;

  constructor(key) {
    if (key != Bat.#key) {
      throw new Error("Use Bat.getInstance()!");
    }

    this.#hitOrigin = new THREE.Vector3(0, 1.0, battingPopping - 1.1);

    // Wide crease hitting box matching your original dimensions
    const geometry = new THREE.BoxGeometry(5.5, 2.6, windowLength + 2.6);
    const material = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      visible: true, // Set to false once you are happy with hit detection
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    });

    this.#batMesh = new THREE.Mesh(geometry, material);
    this.#batMesh.position.copy(this.#hitOrigin);

    const dir = new THREE.Vector3(0, 0, -1);
    const origin = new THREE.Vector3(0, 0, 0);
    this.arrowHelper = new THREE.ArrowHelper(dir, origin, 2, 0xffff00);
    this.#batMesh.add(this.arrowHelper);

    this.#injectSwingStatusPill();
    this.reset();
  }

  #injectSwingStatusPill() {
    if (document.getElementById("wc-swing-telemetry")) return;
    const pill = document.createElement("div");
    pill.id = "wc-swing-telemetry";
    pill.style.cssText = `
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      padding: 10px 22px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.9);
      border: 2px solid #38bdf8;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.8px;
      text-transform: uppercase;
      z-index: 9998;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.15s ease;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.5);
    `;
    document.body.appendChild(pill);
    this.#debugPillEl = pill;
  }

  #showSwingStatus(text, borderColor = "#38bdf8", durationMs = 1500) {
    if (!this.#debugPillEl) return;
    this.#debugPillEl.innerText = text;
    this.#debugPillEl.style.borderColor = borderColor;
    this.#debugPillEl.style.color = borderColor;
    this.#debugPillEl.style.opacity = "1";

    if (this.#debugTimeout) clearTimeout(this.#debugTimeout);
    this.#debugTimeout = setTimeout(() => {
      if (this.#debugPillEl) this.#debugPillEl.style.opacity = "0";
    }, durationMs);
  }

  get mesh() {
    return this.#batMesh;
  }

  updateRotationData(phoneData) {
    const yawDeg = THREE.MathUtils.clamp((phoneData.alpha || 0) * 0.8, -85, 85);
    this.#batMesh.rotation.set(0, THREE.MathUtils.degToRad(yawDeg), 0);
  }

  static get instance() {
    return this.#instance;
  }

  checkSwing(ball, speed, swingData) {
    const statusEl = document.getElementById("hudStatus");
    if (
      statusEl &&
      statusEl.style.display === "block" &&
      statusEl.innerText.includes("STANCE")
    ) {
      return; // Ignore bat movement while batter is resetting into stance
    }
    const ballZ = ball.mesh ? ball.mesh.position.z : ball.z;
    const distFromCrease = ballZ - this.#hitOrigin.z;

    if (!this.#canSwing || ball.hit) {
      return;
    }

    // Immediate visual confirmation that the camera picked up your swing
    this.#showSwingStatus(
      `SWING DETECTED (PWR ${Math.round(speed)})`,
      "#38bdf8",
      1200,
    );

    if (this.#tryConnect(ball, speed, swingData)) {
      return;
    }

    if (this.#activeSwingTimer) clearInterval(this.#activeSwingTimer);

    const swingStartTime = performance.now();
    const ACTIVE_SWING_WINDOW_MS = 240;

    this.#activeSwingTimer = setInterval(() => {
      const elapsed = performance.now() - swingStartTime;

      if (!this.#canSwing || ball.hit || elapsed > ACTIVE_SWING_WINDOW_MS) {
        clearInterval(this.#activeSwingTimer);
        this.#activeSwingTimer = null;

        // Tell the player clearly WHY they missed!
        if (!ball.hit && elapsed > ACTIVE_SWING_WINDOW_MS) {
          const currentBallZ = ball.mesh ? ball.mesh.position.z : ball.z;
          const currentDist = currentBallZ - this.#hitOrigin.z;
          if (Math.abs(currentDist) > Math.abs(distFromCrease)) {
            this.#showSwingStatus(
              "SWUNG TOO LATE! (Ball already passed)",
              "#f87171",
              1800,
            );
          } else {
            this.#showSwingStatus(
              `SWUNG TOO EARLY! (${Math.abs(currentDist).toFixed(1)}m short)`,
              "#fbbf24",
              1800,
            );
          }
        }
        return;
      }

      this.#tryConnect(ball, speed, swingData);
    }, 10);
  }

  #tryConnect(ball, speed, swingData) {
    const contact = this.#checkBoxHit(ball);
    if (!contact.isHit) {
      return false;
    }

    this.#canSwing = false;
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }

    // Use your EXACT original Timing zones from Constants.js!
    const ballZ = ball.mesh ? ball.mesh.position.z : ball.z;
    let timingLabel = "LATE TIMING";
    let badgeColor = "#fb923c";

    if (Timing.PERFECT.checkBounds(ballZ)) {
      this.#hitZone = Timing.PERFECT;
      timingLabel = "PERFECT TIMING";
      badgeColor = "#4ade80";
    } else if (Timing.EARLY.checkBounds(ballZ)) {
      this.#hitZone = Timing.EARLY;
      timingLabel = "EARLY TIMING";
      badgeColor = "#facc15";
    } else {
      this.#hitZone = Timing.NONE;
      timingLabel = "LATE / EDGE TIMING";
      badgeColor = "#fb923c";
    }

    const timingMult = this.#hitZone?.timingMultiplier || 0.8;

    this.#lastContactOffset = contact.offset;
    ball.hit = true;

    this.#showSwingStatus(
      `${timingLabel} // PWR ${Math.round(speed)}`,
      badgeColor,
      1800,
    );
    this.launchBall(ball, speed, swingData, timingMult);

    ArcadeFeedback.instance.triggerHitFeedback({
      speed,
      swingData,
      timingLabel,
      contactOffset: this.#lastContactOffset,
    });

    return true;
  }

  #checkBoxHit(ball) {
    const halfW = 2.75;
    const halfH = 1.3;
    const halfD = (windowLength + 2.6) / 2;

    const bx = ball.mesh ? ball.mesh.position.x : ball.x;
    const by = ball.mesh ? ball.mesh.position.y : ball.y;
    const bz = ball.mesh ? ball.mesh.position.z : ball.z;

    const dx = bx - this.#hitOrigin.x;
    const dy = by - this.#hitOrigin.y;
    const dz = bz - this.#hitOrigin.z;

    if (Math.abs(dx) > halfW || Math.abs(dy) > halfH || Math.abs(dz) > halfD) {
      return { isHit: false, offset: null };
    }

    return { isHit: true, offset: new THREE.Vector3(dx, dy, dz) };
  }

  launchBall(ball, speed, swingData, timingMult = 1.0) {
    const clampedSpeed = THREE.MathUtils.clamp(
      speed,
      this.#MIN_SPEED,
      this.#MAX_SPEED,
    );
    const normalizedPower =
      (clampedSpeed - this.#MIN_SPEED) / (this.#MAX_SPEED - this.#MIN_SPEED);

    const alpha = swingData.impactOrientation?.alpha || 0;
    const shoulderTilt = swingData.impactOrientation?.gamma || 0;
    const handTravelX = swingData.handTravelVector?.x || 0;
    const handTravelY = swingData.handTravelVector?.y || 0;
    const footwork = swingData.footwork || "CREASE";

    // 1. Horizontal Angle: combines where wrists end up (alpha) + the direction wrists traveled through the ball
    const timingAngleBias =
      this.#hitZone === Timing.EARLY
        ? -10
        : this.#hitZone === Timing.NONE
          ? 10
          : 0;
    const horizontalDeg = THREE.MathUtils.clamp(
      alpha * 0.75 + handTravelX * 65 + shoulderTilt * 0.25 + timingAngleBias,
      -95,
      95,
    );
    const azimuthRad = THREE.MathUtils.degToRad(horizontalDeg);

    // 2. Elevation Angle: upward hand travel (handTravelY > 0) lifts the ball; downward punch keeps it along the turf
    const upwardLift = THREE.MathUtils.clamp(handTravelY * 2.2, 0, 1);
    const baseElevation = footwork === "BACK_FOOT" ? 8 : 5;
    const elevationDeg = THREE.MathUtils.lerp(
      baseElevation,
      30,
      normalizedPower * (0.3 + 0.7 * upwardLift),
    );
    const elevationRad = THREE.MathUtils.degToRad(elevationDeg);

    // 3. Exit Speed (Front-foot drives get a slight timing/power bonus on full balls)
    const footworkBonus = footwork === "FRONT_FOOT" ? 1.08 : 1.0;
    const minExitSpeed = 3.5;
    const maxExitSpeed =
      (Math.abs(ball.speed) * 0.35 + 19 * timingMult) * footworkBonus;
    const exitSpeed = THREE.MathUtils.lerp(
      minExitSpeed,
      maxExitSpeed,
      Math.pow(normalizedPower, 1.1),
    );

    const horizontalSpeed = exitSpeed * Math.cos(elevationRad);
    ball.vx = Math.sin(azimuthRad) * horizontalSpeed;
    ball.vy = Math.sin(elevationRad) * exitSpeed;
    ball.vz = -Math.cos(azimuthRad) * horizontalSpeed;
  }

  reset() {
    this.#hitZone = Timing.NONE;
    this.#canSwing = true;
    this.#lastContactOffset = new THREE.Vector3(0, 0, 0);
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }
    ArcadeFeedback.instance.reset();
    this.#batMesh.rotation.set(0, 0, 0);
  }
}
