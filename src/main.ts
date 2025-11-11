/**
 * Inside this file you will use the classes and functions from rx.js
 * to add visuals to the svg element in index.html, animate them, and make them
 * interactive.
 *
 * Study and complete the tasks in observable exercises first to get ideas.
 *
 * Course Notes showing Asteroids in FRP: https://tgdwyer.github.io/asteroids/
 *
 * You will be marked on your functional programming style
 * as well as the functionality that you implement.
 *
 * Document your code!
 */
////////////////////////////////////////////////////////////////////////////////
/**
 * Document for main.ts
 *
 * Responsibilities:
 *   Entry point of the application.
 *   Uses RxJS to define Observables for user input (pause, flap, restart, spawn).
 *   Merges all game events into a single event stream and folds them into the GameState.
 *   Subscribes to the GameState stream to update the DOM using render().
 *   Implements ghost bird replay logic by recording flap times and simulating trajectories.
 *
 * Contents:
 *   state$(csvContents): builds the full reactive game state stream.
 *   Ghost logic (recording runs, simulating past runs, rendering ghosts).
 *   Window onload bootstrap: fetch CSV map, wait for click, start the game loop.
 *
 * Notes:
 *   Pure state management is handled in `state.ts` (reduceState).
 *   Side effects are isolated to view functions (`render`, `renderGhosts`) and subscriptions.
 *   This file should not contain direct game logic, only construction.
 */
import "./style.css";

import {
    Observable,
    catchError,
    filter,
    fromEvent,
    map,
    scan,
    switchMap,
    take,
    merge,
    startWith,
    withLatestFrom,
    shareReplay,
    tap,
    pairwise,
} from "rxjs";
import { fromFetch } from "rxjs/fetch";

import { GameEvent, Constants, Viewport, Physics, Birb } from "./state";
import type { RNG, GameState, RunRecord } from "./types";
import { parsePipesCSV } from "./util";
import { initialState, reduceState, simulateGhostYAt } from "./state";
import { render, renderGhosts } from "./view";
import {
    makePaused$,
    makePauseState$,
    makeTick$,
    makeFlap$,
    makeRestart$,
    makeSpawn$,
} from "./observable";

export const state$ = (csvContents: string): Observable<GameState> => {
    /** User input */

    /** —— Pause/Resume(Leaving page or press P)**/
    // Paprocess: once pause start tick and flap will be frozen, as spawn pipe has dependency on tick,also be frozen
    const paused$ = makePaused$();
    const pauseState$ = makePauseState$(paused$);
    const tick$ = makeTick$(paused$, Constants.TICK_RATE_MS);
    const flap$ = makeFlap$(paused$);
    const restart$ = makeRestart$();
    const spawn$ = makeSpawn$(csvContents, tick$, restart$);

    /**  merge all events: pure reducer to merge as state*/
    // Bprocess: merge these stream into the events$
    const events$ = merge(
        tick$,
        flap$,
        spawn$, // Above three are gated
        pauseState$, // sync paused 到 state
        restart$,
    ).pipe(startWith<GameEvent>({ type: "Tick", dt: 0 }));

    // Fold the game state flow and share the nearest value for reuse by ghost logic
    // Bprocess:  keep accumulating the latest stream with the previous one to keep the bird flapping.
    const game$ = events$.pipe(
        scan(reduceState, initialState),
        shareReplay({ bufferSize: 1, refCount: true }), // share the latest value with all the stream
    );

    // ======== Ghost bird logic below =========

    // 1.Current time of this game (milliseconds)
    const timeMs$ = game$.pipe(map(s => s.time));

    // 2. Record the flapping time of this game. Reset to zero at Restart
    // Gprocess: create the flapTime$ to record the time that player presses the space and the duration of the game
    // and pack it into the RunRecord
    const flapTimes$ = merge(
        fromEvent<KeyboardEvent>(document, "keydown").pipe(
            filter(e => e.code === "Space" || e.code === "ArrowUp"),
            withLatestFrom(timeMs$), // pack the [event, time] together and send them
            map(([, t]) => t),
        ),
        restart$.pipe(map(() => "__RESET__" as const)),
    ).pipe(
        scan<number | "__RESET__", number[]>(
            (
                AccumulatedFlaps,
                value, // store the flapping time into the list
            ) => (value === "__RESET__" ? [] : AccumulatedFlaps.concat(value)), // clear the list
            [],
        ),
        startWith<number[]>([]), // start with an empty list
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    // 3. Produce a "Complete run" event:This round has never ended -> At the end
    type ClosedRun = { flapTimesMs: number[]; durationMs: number };

    const runClosed$: Observable<ClosedRun> = game$.pipe(
        pairwise(),
        filter(
            ([previousState, currentState]) =>
                !previousState.gameEnd && currentState.gameEnd,
        ),
        withLatestFrom(flapTimes$, timeMs$),
        map(([, flapTimes, duration]) => ({
            flapTimesMs: flapTimes,
            durationMs: duration,
        })),
    );

    // 4. Conversation history: Accumulated using scan
    // Gprocess:all records state and details push into SessionRun so it can replay multiple ghost birds(arraylist nested in an observable)
    const sessionRuns$: Observable<RunRecord[]> = runClosed$.pipe(
        scan<ClosedRun, RunRecord[]>((allRuns, closedRun) => {
            const newRunId = allRuns.length + 1; // increasing id
            return [
                ...allRuns,
                {
                    id: newRunId,
                    flapTimesMs: closedRun.flapTimesMs,
                    durationMs: closedRun.durationMs,
                    seed: 0,
                },
            ];
        }, []),
        startWith<RunRecord[]>([]),
        shareReplay({ bufferSize: 1, refCount: true }),
    );

    // 5. Ghost position flow: Each frame is derived from (t, runs)
    // Gprocess: Finally use Ghost$ to show the stream of the ghost location and let the game subscribe it.
    const ghosts$ = timeMs$.pipe(
        withLatestFrom(sessionRuns$),
        map(([time, runs]) =>
            runs
                .filter(run => time <= run.durationMs)
                .map(run => ({
                    runId: run.id,
                    y: simulateGhostYAt(
                        Math.min(time, run.durationMs),
                        run.flapTimesMs,
                    ),
                })),
        ),
    );

    // 6. IO boundary: Only do side effects here
    ghosts$.subscribe(renderGhosts);

    // ====== Ghost bird logic over ======

    // Return the state stream to the outside; External subscriptions are still
    // made using render()
    return game$;
    /** Determines the rate of time steps */
};
////////////////////////////////////////////////////////////////////////////////
// The following simply runs your main function on window load.
// Make sure to leave it in place.
// You should not need to change this, beware if you are.
if (typeof window !== "undefined") {
    const { protocol, hostname, port } = new URL(import.meta.url);
    const baseUrl = `${protocol}//${hostname}${port ? `:${port}` : ""}`;
    const csvUrl = `${baseUrl}/assets/map.csv`;

    // Get the file from URL
    const csv$ = fromFetch(csvUrl).pipe(
        switchMap(response => {
            if (response.ok) {
                return response.text();
            } else {
                throw new Error(`Fetch error: ${response.status}`);
            }
        }),
        catchError(err => {
            console.error("Error fetching the CSV file:", err);
            throw err;
        }),
    );

    // Observable: wait for first user click
    const click$ = fromEvent(document.body, "mousedown").pipe(take(1));

    csv$.pipe(
        switchMap(contents =>
            // On click - start the game
            click$.pipe(switchMap(() => state$(contents))),
        ),
    ).subscribe(render());
}
