import { battingPopping } from "./pitch.js";
import { Timing, windowLength } from "./Constants.js";

export class Bat {
  static #key = "bat";
  static #instance = new Bat(Bat.#key);

  #canSwing;
  #hitZone;

  #MAX_SPEED = 100;
  #MIN_SPEED = 25;

  #lastContactPoint;
  #batMesh;
  #activeSwingTimer = null;

  constructor(key) {
    if (key != Bat.#key) {
      throw new Error("Use Bat.getInstance()!");
    }
    // Slightly deeper Z collision box (windowLength + 2.2) to absorb ~70ms camera latency
    const geometry = new THREE.BoxGeometry(5, 2.0, windowLength + 2.2);
    const material = new THREE.MeshBasicMaterial({
      visible: true, // Set to false when done debugging
      wireframe: true,
    });

    this.#batMesh = new THREE.Mesh(geometry, material);
    this.#batMesh.position.set(0, 0.9, battingPopping - 1.2);

    const dir = new THREE.Vector3(0, 0, -1);
    const origin = new THREE.Vector3(0, 0, 0);
    const length = 2;
    const hex = 0xffff00;

    this.arrowHelper = new THREE.ArrowHelper(dir, origin, length, hex);
    this.#batMesh.add(this.arrowHelper);

    this.reset();
  }

  get mesh() {
    return this.#batMesh;
  }

  updateRotationData(phoneData) {
    let yRotation = (phoneData.alpha || 0) * 0.35;
    let xRotation = (phoneData.gamma || 0) * 0.3;

    const maxTiltDeg = 45;
    yRotation = THREE.MathUtils.clamp(yRotation, -maxTiltDeg, maxTiltDeg);
    xRotation = THREE.MathUtils.clamp(xRotation, -maxTiltDeg, maxTiltDeg);

    this.#resetBatMesh();

    this.#batMesh.rotation.x = THREE.MathUtils.degToRad(-xRotation);
    this.#batMesh.rotation.y = THREE.MathUtils.degToRad(yRotation);
  }

  static get instance() {
    return this.#instance;
  }

  checkSwing(ball, speed, swingData) {
    console.log("Bat speed:", speed, "Data:", swingData);

    if (!this.#canSwing || ball.hit) {
      console.log("Cannot swing again on this ball!");
      return;
    }

    // Check immediate contact first
    if (this.#tryConnect(ball, speed, swingData)) {
      return;
    }

    // If swung slightly early (ball is approaching the hitting zone), keep the bat
    // "live" for 180ms so the swing sweeps through the ball instead of whiffing on 1 frame.
    if (this.#activeSwingTimer) clearInterval(this.#activeSwingTimer);

    const swingStartTime = performance.now();
    const ACTIVE_SWING_WINDOW_MS = 180;

    this.#activeSwingTimer = setInterval(() => {
      const elapsed = performance.now() - swingStartTime;

      if (!this.#canSwing || ball.hit || elapsed > ACTIVE_SWING_WINDOW_MS) {
        clearInterval(this.#activeSwingTimer);
        this.#activeSwingTimer = null;
        if (!ball.hit && elapsed > ACTIVE_SWING_WINDOW_MS) {
          console.log("MISSED! (Swing window expired)");
        }
        return;
      }

      this.#tryConnect(ball, speed, swingData);
    }, 10);
  }

  #tryConnect(ball, speed, swingData) {
    if (!this.#hit(ball)) {
      return false;
    }

    // Lock out further hits ONLY once contact is actually made!
    this.#canSwing = false;
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }

    this.#hitZone = Timing.PERFECT.checkBounds(ball.z)
      ? Timing.PERFECT
      : Timing.EARLY.checkBounds(ball.z)
        ? Timing.EARLY
        : Timing.NONE;

    // Fallback multiplier so a valid box hit never multiplies by 0
    const timingMult = this.#hitZone?.timingMultiplier || 0.85;

    ball.hit = true;
    this.changeVelocity(ball, speed, swingData, timingMult);
    return true;
  }

  #hit(ball) {
    const batBox = new THREE.Box3().setFromObject(this.#batMesh);
    const ballBox = new THREE.Box3().setFromObject(ball.mesh);

    const isContact = batBox.intersectsBox(ballBox);
    if (!isContact) {
      return false;
    }

    const localPoint = this.#batMesh.worldToLocal(ball.mesh.position.clone());
    this.#lastContactPoint = localPoint;

    console.log("HIT!");
    return true;
  }

  reset() {
    this.#hitZone = Timing.NONE;
    this.#canSwing = true;
    this.#lastContactPoint = new THREE.Vector3(0, 0, 0);
    if (this.#activeSwingTimer) {
      clearInterval(this.#activeSwingTimer);
      this.#activeSwingTimer = null;
    }
    this.#resetBatMesh();
  }

  changeVelocity(ball, speed, swingData, timingMult = 1.0) {
    const clampedSpeed = THREE.MathUtils.clamp(
      speed,
      this.#MIN_SPEED,
      this.#MAX_SPEED,
    );
    const swingPower = clampedSpeed / this.#MAX_SPEED;

    // 1. Defensive Block (soft hands dead-bat)
    if (swingData.isDefensiveBlock) {
      ball.vx = (swingData.impactOrientation?.alpha || 0) * 0.03;
      ball.vy = 1.5;
      ball.vz = -Math.max(2.5, Math.abs(ball.speed) * 0.15);
      return;
    }

    // 2. Cross-bat shot (Pull / Cut)
    if (swingData.shotType) {
      const exitMagnitude =
        Math.abs(ball.speed) * 0.35 + swingPower * 18 * timingMult;

      const sideSign = Math.sign(swingData.impactOrientation.alpha) || 1;
      ball.vx = sideSign * exitMagnitude * 0.85;
      ball.vy = swingData.isLofted
        ? Math.max(swingPower * 14, 7.5)
        : Math.max(swingData.batAcceleration * 0.12, 2.5);
      ball.vz = -exitMagnitude * 0.35;
      return;
    }

    // 3. Straight-bat shot (Drive / Lofted Drive)
    const normal = new THREE.Vector3(0, 0, 1);
    normal.applyEuler(this.#batMesh.rotation).normalize();

    const incomingV = new THREE.Vector3(
      ball.vx || 0,
      (ball.vy || 0) * 0.25,
      ball.vz || ball.speed || 0,
    );

    const reflectedV = incomingV.reflect(normal);

    const incomingPaceAbsorbed = Math.abs(ball.speed) * 0.35;
    const forwardMuscle = swingPower * 18 * timingMult;
    const exitMagnitude = incomingPaceAbsorbed + forwardMuscle;

    reflectedV.normalize().multiplyScalar(exitMagnitude);

    reflectedV.y += this.#lastContactPoint.y * 4;
    reflectedV.x += this.#lastContactPoint.x * 0.3;

    // Add extra elevation if the player swung upward into a lofted drive
    if (swingData.isLofted) {
      reflectedV.y = Math.max(reflectedV.y + 5.5, 7.0);
    }

    ball.vx = reflectedV.x;
    ball.vy = reflectedV.y;
    ball.vz = reflectedV.z;
  }

  #resetBatMesh() {
    this.#batMesh.rotation.set(0, 0, 0);
    this.#batMesh.quaternion.identity();
  }
}
