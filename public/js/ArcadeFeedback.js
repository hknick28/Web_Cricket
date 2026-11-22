// public/js/ArcadeFeedback.js
export class ArcadeFeedback {
  static #instance = null;

  #scene = null;
  #camera = null;
  #baseCameraPos = new THREE.Vector3();
  #shakeIntensity = 0;

  // Ball trail state
  #trailPoints = [];
  #trailMeshes = [];
  #MAX_TRAIL_LENGTH = 22;
  #currentTrailColor = new THREE.Color(0x38bdf8);

  // DOM banner elements
  #bannerEl;
  #titleEl;
  #subEl;
  #hideTimeout = null;

  static get instance() {
    if (!ArcadeFeedback.#instance) {
      ArcadeFeedback.#instance = new ArcadeFeedback();
    }
    return ArcadeFeedback.#instance;
  }

  constructor() {
    this.#injectArcadeHud();
  }

  init(scene, camera) {
    this.#scene = scene;
    this.#camera = camera;
    this.#baseCameraPos.copy(camera.position);
  }

  #injectArcadeHud() {
    if (document.getElementById("wc-arcade-banner")) return;

    const style = document.createElement("style");
    style.textContent = `
      #wc-arcade-banner {
        position: fixed;
        top: 12%;
        left: 50%;
        transform: translate(-50%, -20px) scale(0.9);
        padding: 14px 32px;
        border-radius: 14px;
        background: linear-gradient(135deg, rgba(15, 23, 42, 0.92), rgba(30, 41, 59, 0.92));
        border: 2px solid #38bdf8;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.6), 0 0 24px rgba(56, 189, 248, 0.4);
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        text-align: center;
        pointer-events: none;
        opacity: 0;
        transition: opacity 0.18s ease, transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
        z-index: 9999;
      }
      #wc-arcade-banner.active {
        opacity: 1;
        transform: translate(-50%, 0) scale(1);
      }
      #wc-arcade-title {
        font-size: 26px;
        font-weight: 900;
        letter-spacing: 1.5px;
        text-transform: uppercase;
        margin: 0;
        text-shadow: 0 2px 10px rgba(0, 0, 0, 0.5);
      }
      #wc-arcade-sub {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 1px;
        margin-top: 4px;
        color: #94a3b8;
        text-transform: uppercase;
      }
    `;
    document.head.appendChild(style);

    const banner = document.createElement("div");
    banner.id = "wc-arcade-banner";
    banner.innerHTML = `
      <div id="wc-arcade-title">PERFECT TIMING — COVER DRIVE</div>
      <div id="wc-arcade-sub">POWER 92% // MIDDLE OF THE BAT</div>
    `;
    document.body.appendChild(banner);

    this.#bannerEl = banner;
    this.#titleEl = document.getElementById("wc-arcade-title");
    this.#subEl = document.getElementById("wc-arcade-sub");
  }

  triggerHitFeedback({ speed, swingData, timingLabel, contactOffset }) {
    const powerPct = Math.min(100, Math.round(speed));
    const alpha = swingData.impactOrientation?.alpha || 0;

    // 1. Classify cricket shot name from swing geometry & direction
    const shotName = this.#classifyShotName(swingData, alpha);

    // 2. Dynamic trail & banner accent color based on batAcceleration
    let accentHex = "#38bdf8";
    if (swingData.isDefensiveBlock) {
      accentHex = "#94a3b8";
      this.#currentTrailColor.setHex(0x94a3b8);
    } else if (speed >= 75) {
      accentHex = "#f59e0b"; // Gold (monster hit)
      this.#currentTrailColor.setHex(0xffaa00);
    } else if (speed >= 45) {
      accentHex = "#22d3ee"; // Electric Cyan (boundary pace)
      this.#currentTrailColor.setHex(0x00ffff);
    } else {
      accentHex = "#4ade80"; // Emerald Green (soft placement)
      this.#currentTrailColor.setHex(0x4ade80);
    }

    // 3. Detect "Middle of the Bat" sweet-spot contact
    const distFromSweetSpot = Math.hypot(
      contactOffset?.x || 0,
      contactOffset?.y || 0,
    );
    const isSweetSpot =
      !swingData.isDefensiveBlock && distFromSweetSpot < 0.65 && speed >= 50;

    // 4. Camera shake on middle-of-the-bat / hard contact
    if (!swingData.isDefensiveBlock) {
      const normalizedPower = Math.min(1, speed / 100);
      this.#shakeIntensity = normalizedPower * (isSweetSpot ? 0.35 : 0.16);
    }

    // 5. Show Big-Screen Shot Callout Banner
    const prefix = isSweetSpot ? "SWEET SPOT" : timingLabel || "GOOD TIMING";
    this.#titleEl.innerText = `${prefix} — ${shotName}`;
    this.#titleEl.style.color = accentHex;
    this.#bannerEl.style.borderColor = accentHex;
    this.#bannerEl.style.boxShadow = `0 12px 32px rgba(0,0,0,0.65), 0 0 28px ${accentHex}66`;

    this.#subEl.innerText = isSweetSpot
      ? `POWER ${powerPct}% // CRACKED OFF THE MIDDLE!`
      : `POWER ${powerPct}%`;

    this.#bannerEl.classList.add("active");
    if (this.#hideTimeout) clearTimeout(this.#hideTimeout);
    this.#hideTimeout = setTimeout(() => {
      this.#bannerEl.classList.remove("active");
    }, 2200);
  }

  #classifyShotName(swingData, alpha) {
    if (swingData.isDefensiveBlock) return "FORWARD DEFENSIVE BLOCK";

    const loftPrefix = swingData.isLofted ? "LOFTED " : "";

    if (swingData.shotType) {
      return alpha >= 0 ? `${loftPrefix}SQUARE CUT` : `${loftPrefix}PULL SHOT`;
    }

    if (alpha > 28) return `${loftPrefix}COVER DRIVE`;
    if (alpha > 10) return `${loftPrefix}OFF DRIVE`;
    if (alpha < -28) return `${loftPrefix}FLICK / ON DRIVE`;
    if (alpha < -10) return `${loftPrefix}ON DRIVE`;
    return `${loftPrefix}STRAIGHT DRIVE`;
  }

  update(dtSeconds, ballMesh, isBallHit) {
    if (!this.#scene || !this.#camera) return;

    // 1. Decaying camera shake
    if (this.#shakeIntensity > 0.002) {
      const offsetX = (Math.random() - 0.5) * 2 * this.#shakeIntensity;
      const offsetY = (Math.random() - 0.5) * 2 * this.#shakeIntensity;
      this.#camera.position.set(
        this.#baseCameraPos.x + offsetX,
        this.#baseCameraPos.y + offsetY,
        this.#baseCameraPos.z,
      );
      this.#shakeIntensity *= Math.pow(0.04, dtSeconds);
    } else if (this.#shakeIntensity > 0) {
      this.#shakeIntensity = 0;
      this.#camera.position.copy(this.#baseCameraPos);
    }

    // 2. Dynamic glowing ball trail
    if (ballMesh && isBallHit) {
      this.#trailPoints.push(ballMesh.position.clone());
      if (this.#trailPoints.length > this.#MAX_TRAIL_LENGTH) {
        this.#trailPoints.shift();
      }
      this.#renderTrail();
    } else if (this.#trailPoints.length > 0) {
      this.#trailPoints.shift();
      this.#renderTrail();
    }
  }

  reset() {
    this.#trailPoints = [];
    this.#renderTrail();
    this.#shakeIntensity = 0;
    if (this.#camera) {
      this.#camera.position.copy(this.#baseCameraPos);
    }
    if (this.#bannerEl) {
      this.#bannerEl.classList.remove("active");
    }
  }

  #renderTrail() {
    if (!this.#scene) return;

    for (const m of this.#trailMeshes) {
      this.#scene.remove(m);
      m.geometry.dispose();
      m.material.dispose();
    }
    this.#trailMeshes = [];

    const count = this.#trailPoints.length;
    if (count < 2) return;

    for (let i = 0; i < count; i++) {
      const ratio = (i + 1) / count;
      const radius = 0.03 + ratio * 0.085;
      const geom = new THREE.SphereGeometry(radius, 8, 8);
      const mat = new THREE.MeshBasicMaterial({
        color: this.#currentTrailColor,
        transparent: true,
        opacity: ratio * 0.55,
      });
      const node = new THREE.Mesh(geom, mat);
      node.position.copy(this.#trailPoints[i]);
      this.#scene.add(node);
      this.#trailMeshes.push(node);
    }
  }
}
