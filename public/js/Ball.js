import "./scene.js";
import "./bowlers/Bowler.js";
import "./pitch.js";

import { bowlingBackZ } from "./pitch.js";
import { FastBowler } from "./bowlers/FastBowler.js";
import { scene } from "./scene.js";
import { Bat } from "./Bat.js";
import { BallPhysics } from "./BallPhysics.js";

import { battersEndStumps } from "./pitch.js";

import { currentGameState, game_state, setGameState } from "./appState.js";

import { Player } from "./Player.js";

import { Fielding } from "./Fielding.js";
import { RunCalculator } from "./RunCalculator.js";
import { UIManager } from "./UIManager.js";

export class Ball {
  static #internalKey = "single ball";
  static #preBallDelaySeconds = 1.5; // seconds to wait before ball is released
  static #instance = new Ball(Ball.#internalKey);

  #mesh;
  #xPos;
  #yPos;
  #zPos;
  #vx;
  #vy;
  #vz;
  #ax;
  #ay;
  #az;
  #bowler;
  #speed;
  #beenHit;
  #ballBoundingBox;

  #hasBounced;
  #boundaryRadius = 65; // 65m boundaries

  #outcomeHandled;
  #waitingForStance = false;

  #preBallDelay; // seconds to wait before ball is released

  constructor(key) {
    if (key !== Ball.#internalKey) {
      throw new Error("Use Ball.getInstance()!");
    }
    //setup ball
    this.reset();
  }

  // speed (kph)
  get speed() {
    return this.#speed;
  }

  // get release point
  get releaseZ() {
    return bowlingBackZ + 1.7;
  }

  get releaseX() {
    return 1 / 2;
  }

  get releaseY() {
    return 2.2;
  }

  get mesh() {
    return this.#mesh;
  }

  // convert kph to ms^-1
  set speed(speed) {
    this.#speed = speed / 3.6;
  }

  set xPos(x) {
    this.#xPos = x;
  }
  set yPos(y) {
    this.#yPos = y;
  }
  set zPos(z) {
    this.#zPos = z;
  }

  set vx(v) {
    this.#vx = v;
  }

  set vy(v) {
    this.#vy = v;
  }

  set vz(v) {
    this.#vz = v;
  }

  set ax(v) {
    this.#ax = v;
  }

  set ay(v) {
    this.#ay = v;
  }

  set az(v) {
    this.#az = v;
  }

  set hit(hit) {
    this.#beenHit = hit;
  }

  get hit() {
    return this.#beenHit;
  }

  get x() {
    return this.#xPos;
  }
  get y() {
    return this.#yPos;
  }
  get z() {
    return this.#zPos;
  }

  get vx() {
    return this.#vx;
  }

  get vy() {
    return this.#vy;
  }

  get vz() {
    return this.#vz;
  }

  get ax() {
    return this.#ax;
  }

  get ay() {
    return this.#ay;
  }

  get az() {
    return this.#az;
  }

  // Add these getters inside your Ball class
  get radius() {
    return 0.036;
  }

  get mass() {
    return 0.16;
  }

  draw() {
    const geometry = new THREE.SphereGeometry(0.072, 32, 32);
    const material = new THREE.MeshStandardMaterial({ color: 0x8b0000 });
    this.#mesh = new THREE.Mesh(geometry, material);
    this.#mesh.position.set(this.#xPos, this.#yPos, this.#zPos); // 2.2m high (release height)
    scene.add(this.#mesh);
  }

  // Called by main.js once the batter holds their ready stance for 2.5s
  releaseStanceGate() {
    this.#waitingForStance = false;
    this.#preBallDelay = Ball.#preBallDelaySeconds;
    Bat.instance.reset();
  }

  //reset ball after delivery
  reset(waitForStance = false) {
    this.#xPos = this.releaseX;
    this.#yPos = this.releaseY;
    this.#zPos = this.releaseZ;

    this.#vx = 0;
    this.#vy = 0;
    this.#vz = 0;

    this.#ax = 0;
    this.#ay = 0;
    this.#az = 0;

    this.#beenHit = false;
    this.#bowler = FastBowler.instance;
    this.#bowler.setupBowler(this);
    this.speed = this.#bowler.speed;
    this.#hasBounced = false;
    this.#outcomeHandled = false;
    this.#waitingForStance = waitForStance;

    this.#preBallDelay = Ball.#preBallDelaySeconds;
  }

  //Move ball each frame
  update(deltaTime) {
    if (this.#beenHit) {
      this.#hitUpdate(deltaTime);
    } else {
      // Hold at release point until batter holds stance for 2.5s
      if (this.#waitingForStance) {
        if (this.#mesh)
          this.#mesh.position.set(this.#xPos, this.#yPos, this.#zPos);
        return;
      }

      if (this.#preBallDelay > 0) {
        this.#preBallDelay -= deltaTime;
        this.#mesh.position.set(this.#xPos, this.#yPos, this.#zPos);
        return; // ball just sits at release point, not bowled yet
      }

      this.#bowler.updateBall(this, deltaTime);

      if (this.#checkCollisionWithStumps()) {
        //stop game and display popup message
        setGameState(game_state.GAME_OVER);

        Player.instance.updateBallsFaced();

        UIManager.instance.showGameOver(
          Player.instance.runs,
          Player.instance.balls,
        );
      }

      if (this.z > -bowlingBackZ * 2 && !this.#outcomeHandled) {
        this.#outcomeHandled = true;

        this.#handleBallOutcome(0); // ball has gone past the stumps, so it is a dot ball
      }
    }
    this.#mesh.position.set(this.#xPos, this.#yPos, this.#zPos);
  }

  #hitUpdate(deltaTime) {
    //reverse the speed
    BallPhysics.update(this, deltaTime);

    if (this.#checkCollisionWithBoundary()) {
      return;
    }

    // find speed of ball after being hit
    let totalSpeed = Math.sqrt(this.vx ** 2 + this.vy ** 2 + this.vz ** 2);

    //reset if there is no more velocity, and ball is not bouncing
    if (totalSpeed < 1 && !this.#outcomeHandled) {
      console.log("Ball has stopped moving at: " + this.z);
      this.#outcomeHandled = true;
      const retrievalTime = Fielding.estimateRetrievalTime(this.x, this.z);
      const runs = RunCalculator.runsFor(retrievalTime);
      if (runs > 0) {
        Player.instance.addRuns(runs);
        console.log(runs + " run(s) taken.");
      }

      this.#handleBallOutcome(runs);
    }
  }

  static get instance() {
    return Ball.#instance;
  }

  // Check for collision with stumps, only if ball has not been hit by the bat
  #checkCollisionWithStumps() {
    if (this.z < 0) return;

    this.#ballBoundingBox = new THREE.Box3().setFromObject(this.#mesh);
    const stumpsBoundingBox = new THREE.Box3().setFromObject(
      battersEndStumps.group,
    );

    if (!this.#ballBoundingBox.intersectsBox(stumpsBoundingBox)) {
      return false;
    }
    return true; // ball has hit the stumps
  }

  #checkCollisionWithBoundary() {
    if (this.#outcomeHandled) {
      return true;
    }
    let ballDist = Math.abs(this.#zPos); //make sure position is positive

    if (ballDist < this.#boundaryRadius) {
      return false; // ball is still inside the boundary
    }

    //assumed that ball has crossed the boundary, so it is a 4, or a 6
    if (this.#hasBounced) {
      console.log("ball bounced, four! Total score: " + Player.instance.score);

      Player.instance.addFour();
      console.log(
        "Balls Z was: " +
          ballDist +
          " and boundary radius was: " +
          this.#boundaryRadius,
      );
    } else {
      //ball resets when bounced, so we can assume that if it has crossed the boundary, it is a 6
      Player.instance.addSix(); // add 6 runs to score
      console.log("SIX! Total score: " + Player.instance.score);
      console.log(
        "Balls Z was: " +
          ballDist +
          " and boundary radius was: " +
          this.#boundaryRadius,
      );
    }

    this.#handleBallOutcome(this.#hasBounced ? 4 : 6);
    return true; // ball has crossed the boundary
  }

  bounce() {
    this.#hasBounced = true;
  }

  async #handleBallOutcome(runs) {
    this.#outcomeHandled = true; //the outcome has been handled
    Player.instance.updateBallsFaced();

    UIManager.instance.updateHUD(Player.instance.runs, Player.instance.balls);
    await UIManager.instance.showShotOverlay(runs);

    // Park ball at release point and prompt batter to get into stance before next delivery
    this.reset(true);
    Bat.instance.reset();
    window.dispatchEvent(new CustomEvent("wc:await_batter_stance"));
  }
}
