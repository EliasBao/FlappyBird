/**
 * Document for state.ts
 *
 * Responsibilities:
 *   Defines core game constants (physics, viewport, entity sizes).
 *   Provides the initial immutable GameState.
 *   Implements all pure, game-logic helpers (movement, collisions, scoring).
 *   Exposes the pure reducer `reduceState` that folds GameEvent → GameState.
 *   Contains ghost replay simulation (pure) for deterministic ghost rendering.
 *
 * Contents:
 *   Constants: Physics, Viewport, Birb, Constants, Bounce, PowerUpCfg, etc.
 *   initialState: Fully-initialized immutable GameState.
 *   Pure helpers:
 *       stepBird(), flap()
 *       spawnPipe(), movePipes()
 *       countNewlyPassedPipes()
 *       collideScreenCross(), pipeContact(), bounceOnPipe(), collidePipes()
 *       simulateGhostYAt()
 *   Reducer:
 *       reduceState(state, event): pure state transition for all GameEvent variants.
 *
 * Notes:
 *   This module is pure: no DOM access, no timers, no global mutation.
 *   All randomness is explicit via RNG threading (inputs/outputs carry RNG).
 *   Side effects are **not** allowed here; rendering and subscriptions live in view/main.
 *   All collections returned are new/immutable (no in-place mutation).
 *
 */

import type {
    Vec,
    Bird,
    Pipe,
    GameState,
    RNG,
    BounceResult,
    PowerUp,
} from "./types";
import {
    nextRand,
    randSpeed,
    spawnShieldPU,
    movePowerUps,
    aabbBirdVsPU_center,
} from "./util";

/** Constants */
export const Physics = {
    GRAVITY: 900,
    FLAP_IMPULSE: -300,
    PIPE_SPEED: 180,
    GAP_HEIGHT: 110,
} as const;

export const Viewport = {
    CANVAS_WIDTH: 600,
    CANVAS_HEIGHT: 400,
} as const;
//**  Birb field here
export const Birb = {
    WIDTH: 42,
    HEIGHT: 30,
} as const;

export const Constants = {
    PIPE_WIDTH: 50,
    TICK_RATE_MS: 16, // Might need to change this!
} as const;

export const Bounce = {
    MIN: 260,
    MAX: 300,
    EPS: 0.5,
} as const;
export const PowerUpSize = { W: 24, H: 24 } as const;
export const SHIELD_DURATION_MS = 3000;
// Power-up refresh parameter
export const PowerUpCfg = {
    // The generation probability of each tick
    PROB_PER_TICK: 0.006,
} as const;
/** ---------------- Initial State ---------------- */

export const initialState: GameState = {
    time: 0,
    bird: {
        pos: {
            x: Viewport.CANVAS_WIDTH * 0.3,
            y: Viewport.CANVAS_HEIGHT / 2,
        },
        vel: { x: 0, y: 0 },
        width: Birb.WIDTH,
        height: Birb.HEIGHT,
    },
    pipes: [],
    score: 0,
    lives: 3,
    gameEnd: false,
    rng: { seed: 123456789 },
    paused: false,
    ghostPipes: new Set<number>(),
    powerUps: [],
    activeShieldUntil: undefined,
};

// ---- Events ----
export type EvTick = Readonly<{ type: "Tick"; dt: number }>;
export type EvFlap = Readonly<{ type: "Flap" }>;
export type EvPause = Readonly<{ type: "Pause" }>;
export type EvResume = Readonly<{ type: "Resume" }>;
export type EvSpawn = Readonly<{
    type: "SpawnPipe";
    gapY: number;
    gapHeight: number;
    id: number;
}>;
export type EvRestart = Readonly<{ type: "Restart" }>;
export type GameEvent =
    | EvTick
    | EvFlap
    | EvSpawn
    | EvPause
    | EvResume
    | EvRestart;

// ---- Pure state helpers ----
// Export for sharing with the main loop and ghost playback
/** The physical update of a bird within a frame of time */
// Vprocess:  current vertical velocity add on GRAVITY per 20ms to go down
export function stepBird(b: Bird, dtSec: number): Bird {
    const nextvy = b.vel.y + Physics.GRAVITY * dtSec; // Bird Velocity: current vertical velocity add on GRAVITY per 20ms
    const unclampedY = b.pos.y + nextvy * dtSec;
    const halfH = b.height / 2;
    const clampedY = Math.max(
        halfH, //ensure bird doesn't beyond upper bounder
        Math.min(Viewport.CANVAS_HEIGHT - halfH, unclampedY), // ensure bird doesn't beyond bottom bounder
    );
    return {
        ...b,
        pos: { x: b.pos.x, y: clampedY }, // y is the center
        vel: { x: b.vel.x, y: nextvy },
    };
}

/** Flapping wings: Instantly change vy */
// Vprocess: each time press space will change vertical velocity of bird to go up
export function flap(b: Bird): Bird {
    return { ...b, vel: { x: b.vel.x, y: Physics.FLAP_IMPULSE } };
}
/** Create a new pipe (enter from the right) */
function spawnPipe(id: number, gapY: number, gapHeight: number): Pipe {
    return {
        id,
        x: Viewport.CANVAS_WIDTH,
        gapY,
        gapHeight,
        width: Constants.PIPE_WIDTH,
    };
}
/** Move the pipes and remove the pipes out of the screen  */
// Pprocess:
function movePipes(
    pipes: ReadonlyArray<Pipe>,
    dtSec: number,
): ReadonlyArray<Pipe> {
    const deltaX = Physics.PIPE_SPEED * dtSec;
    return (
        pipes
            // let x location of minus speed*20ms per tick to go left
            .map(pipe => ({ ...pipe, x: pipe.x - deltaX }))
            // use filter to remove the pipes which the right edge already out of the left screen edge
            .filter(pipe => pipe.x + pipe.width > 0)
    );
}
/**
 * Count the number of pipes newly passed in this frame
 * Condition：The end of the pipe changes from > birdCenterX to <= birdCenterX
 * By matching the same tube in the previous and subsequent frames with the id,
 * it naturally avoids duplicate points.
 */
// Pprocess:
function countNewlyPassedPipes(
    prevPipes: ReadonlyArray<Pipe>,
    nextPipes: ReadonlyArray<Pipe>,
    birdCenterX: number,
): number {
    const prevById = new Map<number, Pipe>(
        prevPipes.map(pipe => [pipe.id, pipe]),
    );
    return nextPipes.reduce((count, nextPipe) => {
        if (!prevById.has(nextPipe.id)) return count;
        const prevPipe = prevById.get(nextPipe.id)!;
        const prevTailRight = prevPipe.x + prevPipe.width;
        const nextTailRight = nextPipe.x + nextPipe.width;
        //check if bird fly through the right side of the pipe and add one score each time
        const justCrossed =
            prevTailRight > birdCenterX && nextTailRight <= birdCenterX;
        return count + (justCrossed ? 1 : 0);
    }, 0);
}

/** Top/bottom "cross-frame" collision on the screen: It is triggered only
 *  once in the out-of-bounds frame */
// Cprocess: check whether previous and this frame bird inside the screen
function collideScreenCross(
    prevBird: Bird,
    bird: Bird,
    rngState: RNG,
): BounceResult {
    const halfH = bird.height / 2;

    // Check whether the bird fully inside the top bound in the previous frame
    const prevTopInside = prevBird.pos.y - prevBird.height / 2 > 0;
    const prevBottomInside =
        prevBird.pos.y + prevBird.height / 2 < Viewport.CANVAS_HEIGHT;

    // Check whether the bird is crossing the top edge now
    const nowHitTop = bird.pos.y - halfH <= 0;
    const nowHitBottom = bird.pos.y + halfH >= Viewport.CANVAS_HEIGHT;
    // Above fully ensure previous frame the bird is inside the screen
    // Case 1: Crossed the top boundary this frame
    return prevTopInside && nowHitTop
        ? (rng0 => {
              const { rng: rngNext, v: speed } = randSpeed(
                  rng0,
                  Bounce.MIN,
                  Bounce.MAX,
              );
              return {
                  bird: {
                      ...bird,
                      // Snap the bird's center slightly inside the top edge
                      pos: { x: bird.pos.x, y: Bounce.EPS + halfH },
                      // Bounce downwards with positive vy
                      vel: { x: bird.vel.x, y: Math.abs(speed) },
                  },
                  rng: rngNext, // Update RNG state
                  lifeLost: true, // Losing a life cuz collision
                  hit: true,
              };
          })(rngState)
        : // Case 2: Crossed the bottom boundary this frame
          prevBottomInside && nowHitBottom
          ? (rng0 => {
                const { rng: rngNext, v: speed } = randSpeed(
                    rng0,
                    Bounce.MIN,
                    Bounce.MAX,
                );
                const yInside = Viewport.CANVAS_HEIGHT - halfH - Bounce.EPS;
                return {
                    bird: {
                        ...bird,
                        // Snap the bird back to the inner side (center) of the edge
                        pos: { x: bird.pos.x, y: yInside },
                        vel: { x: bird.vel.x, y: -Math.abs(speed) }, // bounce upwards
                    },
                    rng: rngNext,
                    lifeLost: true,
                    hit: true,
                };
            })(rngState)
          : // Case 3: No boundary crossing
            { bird, rng: rngState, lifeLost: false, hit: false };
}

/** check whether bird hits the pipes and point out top or bottom of the pipe */
// Cprocess: do aabb overlap checking compare gap top and bottom to detect the part of the pipe
function pipeContact(
    bird: Bird,
    pipe: Pipe,
): { hit: boolean; topHalf: boolean } {
    // Bird's AABB (from center to edge)
    const birdLeftX = bird.pos.x - bird.width / 2;
    const birdRightX = bird.pos.x + bird.width / 2;
    const birdTopY = bird.pos.y - bird.height / 2;
    const birdBottomY = bird.pos.y + bird.height / 2;

    // The AABB of the pipe (pipe.x is on the left)
    const pipeLeftX = pipe.x;
    const pipeRightX = pipe.x + pipe.width;

    // Horizontal overlap
    const horizontalOverlap = birdRightX > pipeLeftX && birdLeftX < pipeRightX;
    if (!horizontalOverlap) return { hit: false, topHalf: false };

    // Top and bottom of gap
    const gapTopY = pipe.gapY - pipe.gapHeight / 2;
    const gapBottomY = pipe.gapY + pipe.gapHeight / 2;
    // The bird top edge crosses the gap top
    const hitTopHalf = birdTopY < gapTopY;
    // The bottom edge of the bird crosses the bottom of the gap
    const hitBottomHalf = birdBottomY > gapBottomY;

    return hitTopHalf
        ? { hit: true, topHalf: true }
        : hitBottomHalf
          ? { hit: true, topHalf: false }
          : { hit: false, topHalf: false };
}

/**  Bounce when hitting a pipe */
// Cprocess:
function bounceOnPipe(bird: Bird, pipe: Pipe, rngState: RNG): BounceResult {
    const contact = pipeContact(bird, pipe);
    if (!contact.hit)
        return { bird, rng: rngState, lifeLost: false, hit: false };

    const { rng: rngNext, v: speed } = randSpeed(
        rngState,
        Bounce.MIN,
        Bounce.MAX,
    );
    // Hit the top pipe,velocity goes down,vice versa
    const vyBounce = contact.topHalf ? Math.abs(speed) : -Math.abs(speed);

    const gapTopY = pipe.gapY - pipe.gapHeight / 2;
    const gapBottomY = pipe.gapY + pipe.gapHeight / 2;
    const ENTRY_MARGIN = 6;
    const halfH = bird.height / 2;

    // push the bird into a nearby place in the gap
    const separatedY = contact.topHalf
        ? Math.min(
              gapTopY + ENTRY_MARGIN + halfH,
              Viewport.CANVAS_HEIGHT - halfH,
          )
        : Math.max(gapBottomY - ENTRY_MARGIN - halfH, halfH);

    return {
        bird: {
            ...bird,
            pos: { x: bird.pos.x, y: separatedY },
            vel: { x: bird.vel.x, y: vyBounce },
        },
        rng: rngNext,
        lifeLost: true,
        hit: true,
        pipeId: pipe.id,
    };
}
// Cprocess: record the pipe already hitten and ignore it
/** Scan all the pipes, find the first collision and bounce it off */
function collidePipes(
    bird: Bird,
    pipes: ReadonlyArray<Pipe>,
    rngState: RNG,
    ignoredPipeIds?: ReadonlySet<number>,
): BounceResult {
    return pipes.reduce<BounceResult>(
        (result, pipe) =>
            result.hit
                ? result
                : ignoredPipeIds && ignoredPipeIds.has(pipe.id)
                  ? result // Skip the pipes in the ignoring table directly
                  : bounceOnPipe(result.bird, pipe, result.rng),
        { bird, rng: rngState, lifeLost: false, hit: false },
    );
}

// ---------------- Ghost playback (pure) ----------------

/** A trajectory playback simulator for "Ghost Birds" */
// Gprocess: tracking the path of the ghost bird by apply the time of flapping
export function simulateGhostYAt(
    tMs: number,
    flapTimesMs: ReadonlyArray<number>,
    start: Bird = initialState.bird,
    tickMs: number = Constants.TICK_RATE_MS,
): number {
    const dtSec = tickMs / 1000;

    // Convert all wing-flapping times into frame indexes
    const flapStepIdx = new Set(flapTimesMs.map(t => Math.floor(t / tickMs)));

    // Total number of frames should be simulated = current time ÷ tick size, plus 1
    const steps = Math.floor(tMs / tickMs) + 1;

    const finalBird = Array.from({ length: steps }).reduce<Bird>(
        (birdState, _, k) => {
            // If this frame index k is a flap time, apply flap()
            // otherwise just keep state unchanged
            const birdAfterFlap = flapStepIdx.has(k)
                ? flap(birdState)
                : birdState;
            return stepBird(birdAfterFlap, dtSec);
        },
        { ...start }, // Initial state of bird before any round
    );
    // return the y position of the bird
    return finalBird.pos.y;
}

// ---- Reducer ----
export function reduceState(state: GameState, event: GameEvent): GameState {
    switch (event.type) {
        case "Pause":
            return { ...state, paused: true };

        case "Resume":
            return { ...state, paused: false };

        case "Restart":
            // return back to the initial state
            // if take in a restart stream
            return { ...initialState, rng: state.rng };

        case "Tick": {
            if (state.gameEnd) return state; // if game end,no tick state will update, everything stops and shows game over

            const dtSec = event.dt;

            // 1. basic game process
            const steppedBird = stepBird(state.bird, dtSec);
            const movedPipes = movePipes(state.pipes, dtSec); // on top
            const newTimeMs = state.time + Math.round(dtSec * 1000);

            // 2. count score when cross a pipe
            const birdCenterX = steppedBird.pos.x;
            const gained = countNewlyPassedPipes(
                state.pipes,
                movedPipes,
                birdCenterX,
            );

            // 3.0 Power-up start to move//Sprocess
            const movedPowerUps = movePowerUps(state.powerUps, dtSec);

            // 3.1 Power-up generation//Sprocess
            // Roll only when there are no shields on the screen; keep it reuse with RNG.
            const rngRoll = nextRand(state.rng); // consume one time RNG
            const maybeSpawn =
                movedPowerUps.length === 0 && //if there's no sheild on the screen
                rngRoll.u < PowerUpCfg.PROB_PER_TICK // use rng to create a random probability to create a shield
                    ? spawnShieldPU(
                          rngRoll.rng,
                          newTimeMs, // let time to be the id
                      )
                    : null;

            const powerUpsAfterSpawn = maybeSpawn
                ? [...movedPowerUps, maybeSpawn.pu]
                : movedPowerUps;

            const rngAfterSpawn = maybeSpawn ? maybeSpawn.rng : rngRoll.rng;

            // 3.2 Pickup: AABB collision check(Bird and PowerUp)//Sprocess
            const pickedPowerUps = powerUpsAfterSpawn.filter(
                pu =>
                    // Collect power-ups that collide with the bird (picked up this frame)
                    aabbBirdVsPU_center(steppedBird, pu), // if bird and shield are overlap
            );
            const powerUpsAfterPickup = powerUpsAfterSpawn.filter(
                // Remaining power-ups = those not picked up
                pu => !pickedPowerUps.includes(pu),
            );

            // If the bird picked up any shield this frame: refresh shield expiry time
            // (use the duration of the last picked-up shield)
            const activeShieldUntilAfterPickup =
                pickedPowerUps.length > 0
                    ? newTimeMs +
                      // New expiry = current time + duration of the last picked-up shield
                      pickedPowerUps[pickedPowerUps.length - 1].durationMs
                    : // If no shield picked up, keep the previous expiry time
                      state.activeShieldUntil;

            // 4. Ghost cleanup: keep only the ghost pipes that still overlap horizontally
            //  with the bird
            const stillGhostIds = new Set<number>(
                [...state.ghostPipes].filter(id => {
                    // Find the pipe with this id among the moved pipes
                    const pipe = movedPipes.find(pp => pp.id === id);
                    // If the pipe no longer exists, discard this id
                    if (!pipe) return false;

                    // Bird’s horizontal bounding box (left/right edges)
                    const birdLeftX = steppedBird.pos.x - steppedBird.width / 2;
                    const birdRightX =
                        steppedBird.pos.x + steppedBird.width / 2;

                    // Pipe’s horizontal bounding box (left/right edges)
                    const pipeLeftX = pipe.x;
                    const pipeRightX = pipe.x + pipe.width;

                    // Keep this pipe if the bird’s edge overlaps with the pipe’s edge horizontally
                    return birdRightX > pipeLeftX && birdLeftX < pipeRightX;
                }),
            );

            // 5. Collision check in two stages:
            // First check screen boundaries; if no hit, then check pipes
            // Passing stillGhostIds so the pipe currently being crossed is ignored
            const screenHit = collideScreenCross(
                state.bird,
                steppedBird,
                rngAfterSpawn,
            );
            const pipeHit = screenHit.hit
                ? screenHit // if already hit screen, no need to check pipes
                : collidePipes(
                      screenHit.bird,
                      movedPipes,
                      screenHit.rng,
                      stillGhostIds,
                  );

            // 6. If a pipe collision occurred: add that pipe’s id to ghost set
            // so the bird lives won't be consume into same pipe twice
            const ghostNext =
                !screenHit.hit && pipeHit.hit && pipeHit.pipeId !== undefined
                    ? new Set<number>([...stillGhostIds, pipeHit.pipeId])
                    : stillGhostIds;

            // 7. Shield check: is the shield still active at newTimeMs?
            // Sprocess
            const shieldActive =
                activeShieldUntilAfterPickup !== undefined &&
                newTimeMs <= activeShieldUntilAfterPickup;

            // Check whether the bird hit somthing this frame
            const didHit = screenHit.hit || pipeHit.hit;

            // Lives update:
            // If hit and shield active: No life lost
            // If hit and not shield: Lose 1 life (minimum 0)
            // If no hit: Lives unchanged
            const livesAfter = didHit
                ? shieldActive // Sprocess
                    ? state.lives
                    : Math.max(0, state.lives - 1)
                : state.lives;

            // Bird update for next state:
            // If hit: Use collision-resolved bird (screen or pipe)
            // If no hit: Just use steppedBird
            const birdAfter = didHit
                ? screenHit.hit
                    ? screenHit.bird
                    : pipeHit.bird
                : steppedBird;

            // Shield expiry handling for next state:
            // If shield was consumed by a hit: clear it
            // Else if shield naturally expired: clear it
            // Else keep it (either still active or just refreshed)
            const activeShieldUntilNext =
                didHit && shieldActive
                    ? undefined
                    : activeShieldUntilAfterPickup !== undefined &&
                        newTimeMs > activeShieldUntilAfterPickup
                      ? undefined
                      : activeShieldUntilAfterPickup;

            // End condition:
            // Game ends if lives drop to 0
            // Or if it was already ended in previous state
            const newGameEnd = livesAfter <= 0 || state.gameEnd;

            // return in three Cases A/B/C
            return !screenHit.hit && pipeHit.hit
                ? (() => {
                      // Case A: pipe collision (but no screen collision)
                      const newLives = Math.max(0, state.lives - 1);
                      const newGameEndBranch = newLives <= 0 || state.gameEnd;
                      return {
                          ...state,
                          time: newTimeMs, // advance game time
                          bird: pipeHit.bird, // use bird state after pipe collision
                          pipes: movedPipes, // update pipes
                          score: state.score + gained, // add score
                          lives: livesAfter, // update lives (shield logic already applied earlier)
                          gameEnd: newGameEndBranch, // mark game end if no lives left
                          paused: newGameEndBranch ? true : state.paused, // auto-pause if game ended
                          rng: pipeHit.rng, // RNG state after bounce
                          ghostPipes: ghostNext, // update ghost pipes
                          powerUps: powerUpsAfterPickup, // remove picked-up powerups
                          activeShieldUntil: activeShieldUntilNext, // updated/expired shield state
                      };
                  })()
                : screenHit.hit
                  ? (() => {
                        // Case B: screen collision (top or bottom edge of canvas)
                        const newLives = Math.max(0, state.lives - 1);
                        const newGameEndBranch = newLives <= 0 || state.gameEnd;
                        return {
                            ...state,
                            time: newTimeMs,
                            bird: screenHit.bird,
                            pipes: movedPipes,
                            score: state.score + gained,
                            lives: livesAfter,
                            gameEnd: newGameEndBranch,
                            paused: newGameEndBranch ? true : state.paused,
                            rng: screenHit.rng,
                            ghostPipes: ghostNext,
                            powerUps: powerUpsAfterPickup,
                            activeShieldUntil: activeShieldUntilNext,
                        };
                    })()
                  : {
                        // Case C: no collision this frame
                        ...state,
                        time: newTimeMs,
                        bird: steppedBird,
                        pipes: movedPipes,
                        score: state.score + gained,
                        lives: state.lives,
                        gameEnd: state.gameEnd,
                        rng: rngAfterSpawn,
                        ghostPipes: ghostNext,
                        powerUps: powerUpsAfterPickup,
                        activeShieldUntil: activeShieldUntilNext,
                    };
        }
        // Handle flap input: apply flap if not paused
        case "Flap":
            return state.paused ? state : { ...state, bird: flap(state.bird) };
        // Handle new pipe spawning
        case "SpawnPipe": {
            const newPipe = spawnPipe(event.id, event.gapY, event.gapHeight);
            return { ...state, pipes: [...state.pipes, newPipe] };
        }
    }
}
