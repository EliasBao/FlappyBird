/**
 * Document for types.ts
 *
 * Responsibilities:
 *   Central definition of all immutable data types used across the game.
 *   Provides structural contracts only (no logic, no side effects).
 *
 * Contents:
 *   Core primitives
 *     Vec: vector (x,y).
 *
 *   Game entities
 *     Bird: player character state (position, velocity, dimensions).
 *     Pipe: obstacle definition with gap position/height.
 *     PipeSchedule: parsed CSV entry for spawn timing & gap configuration.
 *
 *   Global game state
 *     GameState: full snapshot of the game world (time, entities, score, RNG, etc).
 *
 *   RNG
 *     RNG: linear congruential generator state (seed only).
 *
 *   Collision/step results
 *     BounceResult: return type for collision checks & pipe/screen bounces.
 *
 *   Ghost recording & playback
 *     RunRecord: record of one full playthrough (id, flap times, duration).
 *     Ghost: minimal representation for ghost rendering (id + flap timings).
 *
 *   Power-ups
 *     PowerUp: shield pickup entity (position, size, duration, active flag).
 *
 * Notes:
 *   All types are Readonly for immutability.
 *   No DOM, randomness, or RxJS here — purely structural contracts.
 *   Used by util.ts, state.ts, main.ts, and view.ts for safe interop.
 */

// -------------Types---------------

/* Part 1 — Core primitives                                   */
export type Vec = Readonly<{ x: number; y: number }>;

/* Part 2 — Game entities (Bird, Pipe)  */
// Bprocess:Then define the attributes here
export type Bird = Readonly<{
    pos: Vec; // Position
    vel: Vec; // speed
    width: number;
    height: number;
}>;
// Pprocess: define pipe attributes
export type Pipe = Readonly<{
    id: number;
    x: number; // top left corner
    gapY: number; // center of the gap
    gapHeight: number; // height of the gap
    width: number; // const: PIPE_WIDTH
}>;
// Pprocess: time of each pipe
export type PipeSchedule = Readonly<{
    timeMs: number;
    gapY: number;
    gapHeight: number;
}>;

/* Part 3 — Global game state   */

export type GameState = Readonly<{
    time: number;
    bird: Bird;
    pipes: ReadonlyArray<Pipe>;
    score: number;
    lives: number;
    gameEnd: boolean;
    rng: RNG;
    paused: boolean;
    ghostPipes: ReadonlySet<number>;
    powerUps: ReadonlyArray<PowerUp>;
    activeShieldUntil?: number;
}>;

/* Part 4 — RNG (shared across modules) */
// Include RNG here so other modules can import the type without circular deps
export type RNG = Readonly<{
    seed: number;
}>;

/* Part 5 — Collision/step results */
export type BounceResult = Readonly<{
    bird: Bird;
    rng: RNG;
    lifeLost: boolean;
    hit: boolean;
    pipeId?: number;
}>;

/* Part 6 — Ghost recording & playback */
// Implementation of ghost bird here
// Gprocess: record the info of each round of the game
export type RunRecord = Readonly<{
    id: number; // incremental per run
    seed: number; // keep the environment same
    flapTimesMs: ReadonlyArray<number>; // space key timestamps relative to that run's start
    durationMs: number; // how long the run lasted
}>;
// Gprocess: record number of ghost bird
export type Ghost = Readonly<{
    runId: number;
    flapTimesMs: ReadonlyArray<number>;
}>;
// Sprocess
// define the shield attributes
/* Part 7 — Power-ups  */
export type PowerUp = Readonly<{
    id: number;
    kind: "shield";
    x: number;
    y: number;
    width: number;
    height: number;
    active: boolean;
    durationMs: number;
}>;
