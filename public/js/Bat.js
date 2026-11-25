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

  constructor(key) {
    if (key != Bat.#key) {
      throw new Error("Use Bat.getInstance()!");
    }

    this.#hitOrigin = new THREE.Vector3(0, 1.0, battingPopping - 1.1);

    // Wide crease hitting box (generous X, Y, Z coverage so low/wide balls never slip under a sphere)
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

    this.reset();
  }

  get mesh() {
    return this.#batMesh;
  }

  // Updates visual direction arrow without skewing hit-box bounds
  updateRotationData(phoneData) {
    const yawDeg = THREE.MathUtils.clamp((phoneData.alpha || 0) * 0.8, -85, 85);
    this.#batMesh.rotation.set(0, THREE.MathUtils.degToRad(yawDeg), 0);
  }

  static get instance() {
    return this.#instance;
  }

  checkSwing(ball, speed, swingData) {
    console.log(
      "🏏 checkSwing called | speed:",
      speed.toFixed(1),
      "canSwing:",
      this.#canSwing,
      "ball.hit:",
      ball.hit,
    );

    if (!this.#canSwing || ball.hit) {
      return;
    }

    if (this.#tryConnect(ball, speed, swingData)) {
      return;
    }

    if (this.#activeSwingTimer) clearInterval(this.#activeSwingTimer);

    const swingStartTime = performance.now();
    const ACTIVE_SWING_WINDOW_MS = 220; // Generous 220ms window to absorb camera latency

    this.#activeSwingTimer = setInterval(() => {
      const elapsed = performance.now() - swingStartTime;

      if (!this.#canSwing || ball.hit || elapsed > ACTIVE_SWING_WINDOW_MS) {
        clearInterval(this.#activeSwingTimer);
        this.#activeSwingTimer = null;
        if (!ball.hit && elapsed > ACTIVE_SWING_WINDOW_MS) {
          console.log("❌ MISSED — ball z:", ball.mesh?.position?.z ?? ball.z);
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

    console.log("✅ HIT! Timing quality:", contact.timingQuality.toFixed(2));

    this.#canSwing = false;
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }

    const ballZ = ball.mesh ? ball.mesh.position.z : ball.z;
    let timingLabel = "GOOD TIMING";
    if (contact.timingQuality >= 0.85 || Timing.PERFECT.checkBounds(ballZ)) {
      this.#hitZone = Timing.PERFECT;
      timingLabel = "PERFECT TIMING";
    } else if (ballZ < this.#hitOrigin.z || Timing.EARLY.checkBounds(ballZ)) {
      this.#hitZone = Timing.EARLY;
      timingLabel = "EARLY TIMING";
    } else {
      this.#hitZone = Timing.NONE;
      timingLabel = "LATE TIMING";
    }

    this.#lastContactOffset = contact.offset;
    ball.hit = true;

    this.launchBall(ball, speed, swingData, contact.timingQuality);

    ArcadeFeedback.instance.triggerHitFeedback({
      speed,
      swingData,
      timingLabel,
      contactOffset: this.#lastContactOffset,
    });

    return true;
  }

  #checkBoxHit(ball) {
    // Axis-aligned bounds around #hitOrigin so rotating the arrow never shrinks the box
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
      return { isHit: false, timingQuality: 0, offset: null };
    }

    // Timing quality based on Z closeness to ideal impact plane
    const zRatio = Math.min(1, Math.abs(dz) / halfD);
    const timingQuality = THREE.MathUtils.lerp(1.0, 0.7, zRatio);
    const offset = new THREE.Vector3(dx, dy, dz);

    return { isHit: true, timingQuality, offset };
  }

  launchBall(ball, speed, swingData, timingQuality = 1.0) {
    const clampedSpeed = THREE.MathUtils.clamp(
      speed,
      this.#MIN_SPEED,
      this.#MAX_SPEED,
    );
    const normalizedPower =
      (clampedSpeed - this.#MIN_SPEED) / (this.#MAX_SPEED - this.#MIN_SPEED);

    const alpha = swingData.impactOrientation?.alpha || 0;
    const shoulderTilt = swingData.impactOrientation?.gamma || 0;
    const verticalSlope = swingData.verticalSlope || 0;

    // 1. Continuous Horizontal Angle (-95° leg-side to +95° off-side)
    const horizontalDeg = THREE.MathUtils.clamp(
      alpha * 0.95 + shoulderTilt * 0.3,
      -95,
      95,
    );
    const azimuthRad = THREE.MathUtils.degToRad(horizontalDeg);

    // 2. Continuous Elevation Angle (5° grounded push -> up to 28° lofted drive)
    const upwardFactor = THREE.MathUtils.clamp(verticalSlope / 4.0, 0, 1);
    const elevationDeg = THREE.MathUtils.lerp(
      5,
      28,
      normalizedPower * (0.35 + 0.65 * upwardFactor),
    );
    const elevationRad = THREE.MathUtils.degToRad(elevationDeg);

    // 3. Continuous Exit Speed
    const minExitSpeed = 3.5;
    const maxExitSpeed = Math.abs(ball.speed) * 0.35 + 19 * timingQuality;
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
