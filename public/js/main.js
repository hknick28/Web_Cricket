// public/js/main.js
import { animate } from "./scene.js";
import "./stump.js";
import { Ball } from "./Ball.js";
import { Bat } from "./Bat.js";
import { currentGameState, game_state, setGameState } from "./appState.js";
import { Player } from "./Player.js";
import {
  proccessDataSample,
  buildShotClusters,
  classifyShotNearestCluster,
} from "./calibrationManager.js";

export const socket = io();

let waitingForPreGameCalibration = false;
let matchStarted = false;

function beginMatchPlay() {
  if (matchStarted) return;
  matchStarted = true;
  waitingForPreGameCalibration = false;

  setGameState(game_state.PLAYING);
  console.log("🏏 Game state set to PLAYING");
  const menu = document.getElementById("menuContainer");
  const status = document.getElementById("hudStatus");
  const hud = document.getElementById("hudContainer");

  if (menu) menu.style.display = "none";
  if (status) status.style.display = "none";
  if (hud) hud.style.display = "flex";

  Ball.instance.draw();
  animate();
}

// 2-Device Mode Start
document.getElementById("startBtn")?.addEventListener("click", () => {
  const menu = document.getElementById("menuContainer");
  const status = document.getElementById("hudStatus");
  if (menu) menu.style.display = "none";
  if (status) {
    status.style.display = "block";
    status.innerText =
      "Step into camera view on your phone & hold stance to calibrate...";
  }
  waitingForPreGameCalibration = true;
});

// Single-Device Cast Mode Start (exact capital P matching PhoneVisionController.js)
document.getElementById("castModeBtn")?.addEventListener("click", async () => {
  try {
    const { PhoneVisionController } =
      await import("./PhoneVisionController.js");
    const menu = document.getElementById("menuContainer");
    const status = document.getElementById("hudStatus");
    if (menu) menu.style.display = "none";
    if (status) status.style.display = "none";

    PhoneVisionController.instance.startWithPreGameCalibration(() => {
      beginMatchPlay();
    });
  } catch (err) {
    console.error("❌ Could not load PhoneVisionController.js:", err);
    alert("Error loading PhoneVisionController.js: " + err.message);
  }
});

document.getElementById("calibrateBtn")?.addEventListener("click", () => {});

document.getElementById("restartBtn")?.addEventListener("click", () => {
  resetGame();
  setGameState(game_state.PLAYING);
  const modal = document.getElementById("gameOverModal");
  if (modal) modal.style.display = "none";
});

document.getElementById("exitBtn")?.addEventListener("click", () => {
  resetGame();
  matchStarted = false;
  waitingForPreGameCalibration = false;
  setGameState(game_state.MENU);
  const modal = document.getElementById("gameOverModal");
  const menu = document.getElementById("menuContainer");
  if (modal) modal.style.display = "none";
  if (menu) menu.style.display = "flex";
});

export const phoneRotationData = {
  beta: 0,
  gamma: 0,
  alpha: 0,
  gammaOffset: 0,
  betaOffset: 0,
  alphaOffset: 0,
};

let gammaOffset = 0;
let betaOffset = 0;
let latestGamma = 0;
let latestBeta = 0;
let alphaOffset = 0;
let latestAlpha = 0;

function calibrate() {
  gammaOffset = latestGamma;
  betaOffset = latestBeta;
  alphaOffset = latestAlpha;
}

socket.on("calibrate", () => {
  calibrate();
  if (waitingForPreGameCalibration) {
    beginMatchPlay();
  }
});

socket.on("orientation", (data) => {
  const { alpha, beta, gamma } = data;
  latestAlpha = alpha;
  latestGamma = gamma;
  latestBeta = beta;

  phoneRotationData.alpha = alpha - alphaOffset;
  phoneRotationData.beta = beta - betaOffset;
  phoneRotationData.gamma = gamma - gammaOffset;
});

let swingEventCount = 0;

socket.on("swing", (data) => {
  swingEventCount++;
  console.log(`🏏 Swing Event #${swingEventCount}:`, data);

  if (currentGameState !== game_state.PLAYING) {
    return;
  }

  const { batAcceleration, impactOrientation } = data;

  if (impactOrientation) {
    Bat.instance.updateRotationData(impactOrientation);
  }

  Bat.instance.checkSwing(Ball.instance, batAcceleration, data);
});

function resetGame() {
  Ball.instance.reset();
  Bat.instance.reset();
  Player.instance.reset();
}

let activeClusters = null;

async function loadCalibrationProfiles() {
  try {
    const response = await fetch("/calibration_profiles.json");
    if (!response.ok) throw new Error("No calibration file found");

    const rawProfiles = await response.json();
    activeClusters = buildShotClusters(rawProfiles);
    console.log("🎯 Calibration clusters loaded:", activeClusters);
  } catch (err) {
    console.warn(
      "⚠️ Calibration file not loaded or missing. Run calibration first.",
      err,
    );
  }
}

loadCalibrationProfiles();
