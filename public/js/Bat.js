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

  #REACH_RADIUS = Math.max(2.6, windowLength * 0.85);
  #reachOrigin;

  #lastContactOffset;
  #batMesh;
  #activeSwingTimer = null;

  constructor(key) {
    if (key != Bat.#key) {
      throw new Error("Use Bat.getInstance()!");
    }

    this.#reachOrigin = new THREE.Vector3(0, 0.9, battingPopping - 1.1);

    const geometry = new THREE.SphereGeometry(this.#REACH_RADIUS, 16, 12);
    const material = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      visible: true,
      wireframe: true,
      transparent: true,
      opacity: 0.25,
    });

    this.#batMesh = new THREE.Mesh(geometry, material);
    this.#batMesh.position.copy(this.#reachOrigin);

    const dir = new THREE.Vector3(0, 0, -1);
    const origin = new THREE.Vector3(0, 0, 0);
    this.arrowHelper = new THREE.ArrowHelper(dir, origin, 2, 0xffff00);
    this.#batMesh.add(this.arrowHelper);

    this.reset();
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
    if (!this.#canSwing || ball.hit) {
      return;
    }

    if (this.#tryConnect(ball, speed, swingData)) {
      return;
    }

    if (this.#activeSwingTimer) clearInterval(this.#activeSwingTimer);

    const swingStartTime = performance.now();
    const ACTIVE_SWING_WINDOW_MS = 180;

    this.#activeSwingTimer = setInterval(() => {
      const elapsed = performance.now() - swingStartTime;

      if (!this.#canSwing || ball.hit || elapsed > ACTIVE_SWING_WINDOW_MS) {
        clearInterval(this.#activeSwingTimer);
        this.#activeSwingTimer = null;
        return;
      }

      this.#tryConnect(ball, speed, swingData);
    }, 10);
  }

  #tryConnect(ball, speed, swingData) {
    const contact = this.#checkReach(ball);
    if (!contact.inReach) {
      return false;
    }

    this.#canSwing = false;
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }

    let timingLabel = "GOOD TIMING";
    if (contact.timingQuality >= 0.85 || Timing.PERFECT.checkBounds(ball.z)) {
      this.#hitZone = Timing.PERFECT;
      timingLabel = "PERFECT TIMING";
    } else if (
      ball.z < this.#reachOrigin.z ||
      Timing.EARLY.checkBounds(ball.z)
    ) {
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

  #checkReach(ball) {
    const ballPos = ball.mesh.position;
    const distance = ballPos.distanceTo(this.#reachOrigin);

    if (distance > this.#REACH_RADIUS) {
      return { inReach: false, distance, timingQuality: 0, offset: null };
    }

    const normalizedDist = distance / this.#REACH_RADIUS;
    const timingQuality = THREE.MathUtils.lerp(1.0, 0.65, normalizedDist);
    const offset = ballPos.clone().sub(this.#reachOrigin);

    return { inReach: true, distance, timingQuality, offset };
  }

  launchBall(ball, speed, swingData, timingQuality = 1.0) {
    const clampedSpeed = THREE.MathUtils.clamp(
      speed,
      this.#MIN_SPEED,
      this.#MAX_SPEED,
    );
    // Smooth curve: slow hand push (speed 16-28) naturally produces a soft block; fast swing produces power
    const normalizedPower =
      (clampedSpeed - this.#MIN_SPEED) / (this.#MAX_SPEED - this.#MIN_SPEED);

    const alpha = swingData.impactOrientation?.alpha || 0;
    const shoulderTilt = swingData.impactOrientation?.gamma || 0;
    const verticalSlope = swingData.verticalSlope || 0;

    // 1. Continuous Horizontal Angle (-95° leg-side to +95° off-side) directly from hand & shoulder vector
    const horizontalDeg = THREE.MathUtils.clamp(
      alpha * 0.95 + shoulderTilt * 0.3,
      -95,
      95,
    );
    const azimuthRad = THREE.MathUtils.degToRad(horizontalDeg);

    // 2. Continuous Elevation Angle:
    // Low power stays along the ground (5°); high power + upward swing slope lifts smoothly up to 34°
    const upwardFactor = THREE.MathUtils.clamp(verticalSlope / 4.0, 0, 1);
    const elevationDeg = THREE.MathUtils.lerp(
      5,
      28,
      normalizedPower * (0.35 + 0.65 * upwardFactor),
    );
    const elevationRad = THREE.MathUtils.degToRad(elevationDeg);

    // 3. Continuous Exit Speed:
    // Soft push (normalizedPower ~ 0.05) -> ~3.5 m/s (rolls gently like a block)
    // Hard drive (normalizedPower ~ 0.90) -> ~24 m/s (races to the boundary)
    const minExitSpeed = 3.2;
    const maxExitSpeed = Math.abs(ball.speed) * 0.35 + 19 * timingQuality;
    const exitSpeed = THREE.MathUtils.lerp(
      minExitSpeed,
      maxExitSpeed,
      Math.pow(normalizedPower, 1.15),
    );

    // 4. Convert spherical angles into 3D velocity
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
