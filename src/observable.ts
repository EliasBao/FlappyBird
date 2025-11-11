/**
 * Document for observable.ts
 *
 * Responsibilities:
 *   Provides factory functions that wrap user input and timers into RxJS Observables.
 *   Converts DOM/keyboard events (pause, flap, restart) into typed GameEvents.
 *   Produces continuous tick events and timed spawn events from CSV schedule.
 *
 * Contents:
 *   makePaused$(): Boolean stream indicating pause state (via visibility + key toggle).
 *   makePauseState$(): Converts pause boolean stream into Pause/Resume GameEvents.
 *   makeTick$(): Sending Tick GameEvents at fixed intervals when not paused.
 *   makeFlap$(): Sending Flap GameEvents from Space key when not paused.
 *   makeRestart$(): Sending Restart GameEvents from R key.
 *   makeSpawn$(): Sending SpawnPipe GameEvents based on CSV schedule and elapsed time.
 *
 * Notes:
 *   All functions return Observables, no side effects until subscribed.
 *   Keeps business logic separate: only event wiring here, no state transitions.
 *   Designed to be composed inside main.ts when building the game event stream.
 */

import {
    Observable,
    fromEvent,
    interval,
    merge,
    from,
    timer,
    map,
    filter,
    scan,
    startWith,
    shareReplay,
    switchMap,
    withLatestFrom,
    takeUntil,
    mergeMap,
    distinctUntilChanged,
    bufferToggle,
    combineLatest,
    EMPTY,
    concatMap,
    pairwise,
} from "rxjs";

import type { GameEvent } from "./state";
import { parsePipesCSV } from "./util";

// 1. paused$
export function makePaused$(): Observable<boolean> {
    // leaving page ⇒ pause the boolean stream
    const visibilityPaused$ = fromEvent(document, "visibilitychange").pipe(
        map(() => document.hidden),
        startWith(false),
        shareReplay({ bufferSize: 1, refCount: true }),
    );
    // read the event from keyboard
    const keydown$ = fromEvent<KeyboardEvent>(window, "keydown");
    // press k to switch the pause state
    const keyPaused$ = keydown$.pipe(
        filter(keyEvent => keyEvent.key.toLowerCase() === "p"),
        map(() => true),
        scan(previousPaused => !previousPaused, false),
        startWith(false),
        shareReplay({ bufferSize: 1, refCount: true }),
    );
    // Pause if any source is true
    const paused$ = combineLatest([visibilityPaused$, keyPaused$]).pipe(
        map(([vis, key]) => vis || key),
        startWith(false),
        shareReplay({ bufferSize: 1, refCount: true }),
    );
    return paused$;
}

// 2. Pause/Resume event
// PaProcess: Set it into a boolean value in the observable
// if player press p,it will let the event trigger the boolean value switch from false to true,
export function makePauseState$(
    paused$: Observable<boolean>,
): Observable<GameEvent> {
    return paused$.pipe(
        map(isPaused =>
            isPaused
                ? ({ type: "Pause" } as const)
                : ({ type: "Resume" } as const),
        ),
    );
}

// 3. Tick
// Bprocess: stream to update the physics velocity and location of the bird
export function makeTick$(
    paused$: Observable<boolean>,
    tickMs: number,
): Observable<GameEvent> {
    return interval(tickMs).pipe(
        map(() => ({ type: "Tick", dt: tickMs / 1000 }) as const),
        withLatestFrom(paused$),
        filter(([, isPaused]) => !isPaused),
        map(([event]) => event),
    );
}

// 4. Flap
// Bprocess: stream take in events that once player press space,set the velocity to a negative number to make bird flap
export function makeFlap$(paused$: Observable<boolean>): Observable<GameEvent> {
    return fromEvent<KeyboardEvent>(window, "keydown").pipe(
        filter(keyEvent => keyEvent.code === "Space"),
        map(() => ({ type: "Flap" }) as const),
        withLatestFrom(paused$),
        filter(([, isPaused]) => !isPaused),
        map(([event]) => event),
    );
}

// 5. Restart
export function makeRestart$(): Observable<GameEvent> {
    return fromEvent<KeyboardEvent>(document, "keydown").pipe(
        filter(
            keyEvent =>
                keyEvent.key === "r" ||
                keyEvent.key === "R" ||
                keyEvent.code === "KeyR",
        ),
        map(() => ({ type: "Restart" }) as const),
    );
}
// 6. Spawn
// Pprocess: use tick$ to decide the schedule of pipe base on the game time
export function makeSpawn$(
    csvText: string,
    tick$: Observable<GameEvent>,
    restart$: Observable<GameEvent>,
    timeScale = 1,
): Observable<GameEvent> {
    // First scale the time, then sort
    const pipeschedule = parsePipesCSV(csvText)
        .map((scheduleEntry, index) => ({
            ...scheduleEntry,
            id: index,
            timeMs: Math.round(scheduleEntry.timeMs * timeScale),
        }))
        .sort((a, b) => a.timeMs - b.timeMs);

    // Type guard: Narrow the GameEvent to Tick
    // I use AI to help me debug here for pause function using type guard
    const isTick = (
        event: GameEvent,
    ): event is Readonly<{ type: "Tick"; dt: number }> => event.type === "Tick";

    // Accumulated by tick$.dt; When paused, tick$does not pass
    // through → time and does not move forward
    const gameTime$ = restart$.pipe(
        startWith(null),
        switchMap(() =>
            tick$.pipe(
                filter(isTick),
                scan(
                    (currentTime, tickEvent) =>
                        currentTime + Math.round(tickEvent.dt * 1000),
                    0,
                ),
                startWith(0),
                shareReplay({ bufferSize: 1, refCount: true }),
            ),
        ),
    );

    // Send the pipe that should appear within previousTime, currentTime each frame
    return gameTime$.pipe(
        pairwise(), // previousTime, currentTime
        mergeMap(([previousTime, currentTime]) =>
            from(
                pipeschedule.filter(
                    p => p.timeMs > previousTime && p.timeMs <= currentTime,
                ),
            ).pipe(
                map(
                    pipe =>
                        ({
                            type: "SpawnPipe",
                            gapY: pipe.gapY,
                            gapHeight: pipe.gapHeight,
                            id: pipe.id,
                        }) as const,
                ),
            ),
        ),
    );
}
