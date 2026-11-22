// public/js/main.js
import { animate } from "./scene.js";
import "./stump.js";
import { Ball } from "./Ball.js";
import { Bat } from "./Bat.js";
import { currentGameState, game_state, setGameState } from "./appState.js";
import "./scene.js";
import { Player } from "./Player.js";
import { ArcadeFeedback } from "./ArcadeFeedback.js";
import {
  proccessDataSample,
  buildShotClusters,
  classifyShotNearestCluster,
} from "./calibrationManager.js";

export const socket = io();

// Handle menu buttons
document.getElementById("startBtn")?.addEventListener("click", () => {
  setGameState(game_state.PLAYING);
  console.log("Game state set to PLAYING");
  document.getElementById("menuContainer").style.display = "none";
  document.getElementById("hudStatus").style.display = "none";
  document.getElementById("hudContainer").style.display = "flex";
  Ball.instance.draw();
  animate();
});

document.getElementById("calibrateBtn")?.addEventListener("click", () => {});

document.getElementById("restartBtn")?.addEventListener("click", () => {
  console.log("Game restarted");
  resetGame();
  setGameState(game_state.PLAYING);
  document.getElementById("gameOverModal").style.display = "none";
});

document.getElementById("exitBtn")?.addEventListener("click", () => {
  console.log("Game exited");
  resetGame();
  setGameState(game_state.MENU);
  document.getElementById("gameOverModal").style.display = "none";
  document.getElementById("menuContainer").style.display = "flex";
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

  const { batAcceleration, shotType, impactOrientation } = data;

  if (impactOrientation) {
    Bat.instance.updateRotationData(impactOrientation);
  }

  Bat.instance.checkSwing(Ball.instance, batAcceleration, data);
});

function resetGame() {
  Ball.instance.reset();
  Bat.instance.reset();
  Player.instance.reset();
  ArcadeFeedback.instance.reset();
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
