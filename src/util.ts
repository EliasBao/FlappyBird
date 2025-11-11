/**
 * Document for util.ts
 *
 * Responsibilities:
 *   Domain-agnostic helpers and small pure utilities.
 *   RNG utilities (LCG) and deterministic random helpers threaded via RNG state.
 *   CSV parsing for pipe spawn schedule (normalized → viewport-scaled pixels).
 *   Power-up helpers (spawn/move + AABB vs Bird); kept here due to 6-file limit.
 *
 * Contents:
 *   Part 1 — RNG
 *     lcg(seed): next 32-bit seed (LCG core).
 *     nextRand(rng): returns { rng, u } with u in [0,1).
 *     randSpeed(rng, min, max): returns { rng, v } with v in [min,max].
 *
 *   Part 2 — CSV parsing
 *     parsePipesCSV(csv): parses lines of "gap_y,gap_height,time",
 *     clamps to [0,1], scales by Viewport.CANVAS_HEIGHT, sorts by timeMs,
 *     returns ReadonlyArray<PipeSchedule>.
 *
 *   Part 3 — Power-ups (domain-specific helpers)
 *     PowerUpSize, SHIELD_DURATION_MS: constants.
 *     spawnShieldPU(rng, id): pure spawn at right edge with random Y; returns { pu, rng }.
 *     movePowerUps(powerUps, dt): pure leftward motion, filters off-screen.
 *     aabbBirdVsPU_center(bird, powerUp): AABB overlap (bird center-based box).
 *
 * Notes:
 *   Pure & side-effect free: no DOM access, no timers, no global mutation.
 *   Deterministic RNG: all randomness flows through explicit RNG in/out.
 *   Viewport scaling only depends on imported Viewport constants (no I/O).
 */

import type { RNG, GameState, PowerUp, Bird, PipeSchedule } from "./types";
import { Viewport, Physics, Birb, Constants } from "./state";

// Part 1 — RNG utilities (domain-agnostic)
/** Given a seed,produce the next 32-bit seed */
export const lcg = (seed: number) => (1664525 * seed + 1013904223) >>> 0;

/** Wraps lcg to give both the new seed and a normalized float*/
export function nextRand(rng: RNG): { rng: RNG; u: number } {
    // Parameters for 32bit LCG
    const multiplier = 1664525,
        increment = 1013904223,
        modulus = 2 ** 32;

    // Compute next seed
    const seed = (multiplier * rng.seed + increment) % modulus;
    return { rng: { seed }, u: seed / modulus };
}

/** Generate a random speed value within [min, max] */
export function randSpeed(
    rng: RNG,
    minSpeed: number,
    maxSpeed: number,
): { rng: RNG; v: number } {
    const { rng: r1, u: randFactor } = nextRand(rng); // call nextRand here to get a random number from 0 to 1
    // map to [min, max]
    return { rng: r1, v: minSpeed + randFactor * (maxSpeed - minSpeed) };
}

// Part 2 — CSV parsing (mostly domain-agnostic; scales to viewport)
// Pprocess: prase and import csv
export function parsePipesCSV(csv: string): ReadonlyArray<PipeSchedule> {
    // Split incoming CSV into lines, trimming space and handling CRLF/LF
    const lines = csv.trim().split(/\r?\n/);
    // if exsit the head of the table  gap_y,gap_height,time
    const dataLines =
        lines.length && /gap_y\s*,\s*gap_height\s*,\s*time/i.test(lines[0])
            ? lines.slice(1)
            : lines;
    // Helper function to keep values within [0,1]
    const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

    const schedules = dataLines
        // Normalize space on each line
        .map(l => l.trim())
        // Ignore any empty lines
        .filter(l => l.length > 0)
        // Parse each csv line into gap_y/gap_height/time
        .map(line => {
            const [gy, gh, timeStr] = line.split(",").map(s => s.trim());
            // Parse strings into numbers
            const gap_y = Number(gy); // [0,1]
            const gap_height = Number(gh); // [0,1]
            const timeSec = Number(timeStr); // seconds

            // if any parse failed,drop this line
            if ([gap_y, gap_height, timeSec].some(n => Number.isNaN(n)))
                return null;

            // Scale normalized values to pixels using canvas height
            const gapYpx = clamp01(gap_y) * Viewport.CANVAS_HEIGHT;
            const gapHpx = clamp01(gap_height) * Viewport.CANVAS_HEIGHT;

            // Build one schedule item and convert seconds to milliseconds
            return {
                timeMs: Math.max(0, Math.round(timeSec * 1000)),
                gapY: gapYpx,
                gapHeight: gapHpx,
            } as PipeSchedule;
        })
        // remove any null entries from failed parses
        .filter((x): x is PipeSchedule => x !== null)
        // sort all the data by spawn time
        .sort((a, b) => a.timeMs - b.timeMs);

    return schedules;
}

// Part 3 — Game extras: Power-up constants & helpers (domain-specific)

/** Shield power-up size and active duration */
export const PowerUpSize = { W: 24, H: 24 } as const;
export const SHIELD_DURATION_MS = 3000;

/**
 * Spawn a shield enters from the right side of the screen
 * with a random vertical position
 */
// Sprocess
export function spawnShieldPU(rng: RNG, id: number): { pu: PowerUp; rng: RNG } {
    const { rng: updatedRng, u: uniform } = nextRand(rng); // use a random number
    // prevent spawning too close to edges
    const margin = 40;
    const randomY = margin + uniform * (Viewport.CANVAS_HEIGHT - 2 * margin); // deploy shield in random y location

    const powerUp: PowerUp = {
        id,
        kind: "shield",
        x: Viewport.CANVAS_WIDTH, // spawn at right edge
        y: randomY,
        width: PowerUpSize.W,
        height: PowerUpSize.H,
        active: true,
        durationMs: SHIELD_DURATION_MS,
    };

    return { pu: powerUp, rng: updatedRng };
}

/** Move all power-ups leftwards
 *  same speed as pipes
 *  remove shields when moved off-screen
 */
// Sprocess
export function movePowerUps(
    powerUps: ReadonlyArray<PowerUp>,
    deltaTimeSec: number,
): ReadonlyArray<PowerUp> {
    const deltaX = Physics.PIPE_SPEED * deltaTimeSec; // same logic as movepipes
    return powerUps
        .map(powerUp => ({ ...powerUp, x: powerUp.x - deltaX }))
        .filter(powerUp => powerUp.x + powerUp.width > 0);
}

/**
 * AABB collision detection between a Bird and powerUp
 */
// Sprocess
// check if there are any overlap
export function aabbBirdVsPU_center(b: Bird, p: PowerUp): boolean {
    // Bird bounding box which convert from center to edges
    const birdLeftX = b.pos.x - b.width / 2;
    const birdRightX = b.pos.x + b.width / 2;
    const birdTopY = b.pos.y - b.height / 2;
    const birdBottomY = b.pos.y + b.height / 2;
    // powerUps bounding box x is left edge,y is center
    const powerUpLeftX = p.x;
    const powerUpRightX = p.x + p.width;
    const powerUpTopY = p.y - p.height / 2;
    const powerUpBottomY = p.y + p.height / 2;
    // Collision if horizontal ranges overlap And vertical ranges overlap
    return (
        birdRightX > powerUpLeftX &&
        birdLeftX < powerUpRightX &&
        birdBottomY > powerUpTopY &&
        birdTopY < powerUpBottomY
    );
}
