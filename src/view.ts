/**
 * Document for view.ts
 *
 * Responsibilities:
 *   The view layer: the only module allowed to perform side effects.
 *   Renders a given immutable `GameState` onto the DOM/SVG.
 *   Creates and manages SVG layers/elements (bird, pipes, HUD, overlays, ghosts).
 *
 * Contents:
 *   Part A — Generic DOM/SVG helpers (side-effectful view utilities)
 *     bringToForeground(elem): re-append to parent to ensure top-most ordering.
 *     show(elem) / hide(elem): visibility toggles.
 *     createSvgElement(namespace, name, props): create + set attributes for SVG nodes.
 *
 *   Part B — Main render() factory
 *     render(): returns a function `(state: GameState) => void` that:
 *         Queries static nodes once (SVG canvas, Text, overlays).
 *         Builds persistent layers: pipes group, power-ups group, bird image.
 *         Synchronizes DOM with state each frame (positions, text, opacity).
 *         Handles Game Over overlay visibility and pause hint text.
 *
 *   Part C — Ghost rendering add-on
 *     ensureGhostLayer(): find/create a <g id="ghost-layer"> below gameOver.
 *     renderGhosts(ghosts): reconciliation update (create/update/remove ghost images).
 *
 * Notes:
 *   Side effects belong here: DOM reads/writes, element creation/removal.
 *   No game logic: physics, RNG, collisions, and state transitions live in `state.ts`.
 *   Per-frame updates are respect to a given `GameState`.
 *   Static DOM queries and element creation happen once inside render()’s closure
 *      for performance; the returned updater only mutates attributes/styles per frame.
 *   All dimensions/positions derive from imported constants (Viewport/Birb/Constants).
 */

import { Constants, Viewport, Birb } from "./state";
import type { GameState, Pipe } from "./types";

// Rendering (side effects)

/* Part A — Generic DOM/SVG helpers */
/**
 * Brings an SVG element to the foreground.
 */
const bringToForeground = (elem: SVGElement): void => {
    // re-append the element to its parent node,
    // it moves to the end of the child list.
    elem.parentNode?.appendChild(elem);
};

/**
 * Displays a SVG element on the canvas. Brings to foreground.
 */

const show = (elem: SVGElement): void => {
    elem.setAttribute("visibility", "visible");
    bringToForeground(elem);
};

/**
 * Hides a SVG element on the canvas.
 */
const hide = (elem: SVGElement): void => {
    elem.setAttribute("visibility", "hidden");
};

/**
 * Creates an SVG element with the given properties.
 *
 * See https://developer.mozilla.org/en-US/docs/Web/SVG/Element for valid
 * element names and properties.
 *
 * @param namespace Namespace of the SVG element
 * @param name SVGElement name
 * @param props Properties to set on the SVG element
 * @returns SVG element
 */
const createSvgElement = (
    namespace: string | null,
    name: string,
    props: Record<string, string> = {},
): SVGElement => {
    const elem = document.createElementNS(namespace, name) as SVGElement;
    Object.entries(props).forEach(([k, v]) => elem.setAttribute(k, v)); // apply each properties
    return elem;
};

/* Part B — Main render() factory */

export const render = (): ((s: GameState) => void) => {
    // Canvas elements (static DOM nodes)
    const gameOverElement = document.querySelector("#gameOver") as
        | SVGGElement
        | SVGElement
        | null;
    const container = document.querySelector("#main") as HTMLElement;

    // HUD text fields (score & lives)
    const livesText = document.querySelector("#livesText") as HTMLElement;
    const scoreText = document.querySelector("#scoreText") as HTMLElement;

    const svgCanvas = document.querySelector("#svgCanvas") as SVGSVGElement;

    // Set the internal position system x,y of the SVG
    svgCanvas.setAttribute(
        "viewBox",
        `0 0 ${Viewport.CANVAS_WIDTH} ${Viewport.CANVAS_HEIGHT}`,
    );

    // Helper function: batch-apply attributes to an SVG element
    const setAttrs = (
        element: SVGElement,
        attributes: Record<string, string | number>,
    ) =>
        Object.entries(attributes).forEach(([key, value]) =>
            element.setAttribute(key, String(value)),
        );

    // Create a group <g> for pipes (background layer)
    const pipesLayer = createSvgElement(svgCanvas.namespaceURI, "g");
    svgCanvas.appendChild(pipesLayer);

    // Create the bird image
    // Bprocess: import bird image here
    const birdImg = createSvgElement(svgCanvas.namespaceURI, "image", {
        href: "assets/birb.png",
        width: String(Birb.WIDTH),
        height: String(Birb.HEIGHT),
    }) as unknown as SVGImageElement;
    svgCanvas.appendChild(birdImg);

    // Bird’s fixed horizontal position (30% of canvas width)
    const birdX = Viewport.CANVAS_WIDTH * 0.3 - Birb.WIDTH / 2;

    /** Setup the Game Over overlay */
    if (gameOverElement) {
        // Ensure gameOver is inside this svg and always be the last child
        svgCanvas.appendChild(gameOverElement);

        // Hide initially & disable mouse events
        gameOverElement.setAttribute("visibility", "hidden");
        gameOverElement.setAttribute("pointer-events", "none");

        // Add or update the subtitle "Press R to restart"
        const namespace = svgCanvas.namespaceURI;
        const existingSub = gameOverElement.querySelector(
            "#gameOverSub",
        ) as SVGTextElement | null;
        const subtitleElement =
            existingSub ??
            (createSvgElement(namespace, "text", {
                id: "gameOverSub",
                x: String(Viewport.CANVAS_WIDTH / 2),
                y: String(Viewport.CANVAS_HEIGHT / 2 + 35),
                fill: "white",
                "text-anchor": "middle",
                "dominant-baseline": "middle",
                "font-size": "16",
            }) as SVGTextElement);
        subtitleElement.textContent = "Press R to restart";
        if (!existingSub) gameOverElement.appendChild(subtitleElement);
    }

    // Create a group <g> for power-ups (above pipes, below bird)
    const powerUpsLayer = createSvgElement(svgCanvas.namespaceURI, "g");
    svgCanvas.appendChild(powerUpsLayer);

    // Cache: map id → image node
    const powerUpElements = new Map<number, SVGImageElement>();

    // Sync powerUps with DOM nodes
    const syncPowerUps = (currentPowerUps: GameState["powerUps"]) => {
        const aliveIds = new Set(currentPowerUps.map(powerUp => powerUp.id));

        // Remove DOM nodes for vanished power-ups
        [...powerUpElements.entries()]
            .filter(([id]) => !aliveIds.has(id))
            .forEach(([id, img]) => {
                img.remove();
                powerUpElements.delete(id);
            });

        // Create DOM nodes for newly spawned power-ups
        currentPowerUps
            .filter(p => !powerUpElements.has(p.id))
            .forEach(powerUp => {
                const img = createSvgElement(svgCanvas.namespaceURI, "image", {
                    // shield icon image
                    href: "assets/shield.png", // SProcess
                    width: String(powerUp.width),
                    height: String(powerUp.height),
                    opacity: "0.95",
                    "pointer-events": "none",
                    // powerUp.x is left edge, powerUp.y is center
                    x: String(powerUp.x),
                    y: String(powerUp.y - powerUp.height / 2),
                }) as unknown as SVGImageElement;
                powerUpsLayer.appendChild(img);
                powerUpElements.set(powerUp.id, img);
            });

        // Update positions of existing power-ups
        currentPowerUps.forEach(powerUp => {
            const img = powerUpElements.get(powerUp.id)!;
            img.setAttribute("x", String(powerUp.x));
            img.setAttribute("y", String(powerUp.y - powerUp.height / 2));
        });
    };

    // Shield visualization: golden circle around the bird, hidden by default
    // I use AI to help me design the pattern of shield here
    const shieldRing = createSvgElement(svgCanvas.namespaceURI, "circle", {
        r: String(Math.max(Birb.WIDTH, Birb.HEIGHT) * 0.6),
        fill: "none",
        stroke: "gold",
        "stroke-width": "3",
        opacity: "0.0",
        "pointer-events": "none",
    }) as SVGCircleElement;
    svgCanvas.appendChild(shieldRing);

    // Cache: pipe.id → {topRect, bottomRect}
    const pipeElements = new Map<
        number,
        { top: SVGRectElement; bottom: SVGRectElement }
    >();

    // Sync pipes with DOM nodes
    const syncPipes = (currentPipes: ReadonlyArray<Pipe>) => {
        const aliveIds = new Set(currentPipes.map(pipe => pipe.id));

        // Remove pipes that no longer exist
        [...pipeElements.entries()]
            .filter(([id]) => !aliveIds.has(id))
            .forEach(([id, pipeGroup]) => {
                pipeGroup.top.remove();
                pipeGroup.bottom.remove();
                pipeElements.delete(id);
            });

        // Create DOM nodes for new pipes
        currentPipes
            .filter(pipe => !pipeElements.has(pipe.id))
            .forEach(pipe => {
                const top = createSvgElement(
                    svgCanvas.namespaceURI,
                    "rect",
                ) as SVGRectElement;
                const bottom = createSvgElement(
                    svgCanvas.namespaceURI,
                    "rect",
                ) as SVGRectElement;
                pipesLayer.appendChild(top);
                pipesLayer.appendChild(bottom);
                pipeElements.set(pipe.id, { top, bottom });
            });

        // Update the pattern of existing pipes
        currentPipes.forEach(pipe => {
            const { top, bottom } = pipeElements.get(pipe.id)!;
            const topHeight = Math.max(0, pipe.gapY - pipe.gapHeight / 2);
            const bottomY = Math.max(0, pipe.gapY + pipe.gapHeight / 2);
            const bottomHeight = Math.max(0, Viewport.CANVAS_HEIGHT - bottomY);
            // Pprocess: rander the pipe as two green rectangle with gap
            setAttrs(top, {
                x: pipe.x,
                y: 0,
                width: pipe.width,
                height: topHeight,
                fill: "green",
            });
            setAttrs(bottom, {
                x: pipe.x,
                y: bottomY,
                width: pipe.width,
                height: bottomHeight,
                fill: "green", // rander pipe
            });
        });
    };
    // Initial bird placement (center of screen)
    setAttrs(birdImg, {
        x: birdX,
        y: Viewport.CANVAS_HEIGHT / 2 - Birb.HEIGHT / 2,
    });

    // Pause hint text (top-right corner)
    const pauseHint = createSvgElement(svgCanvas.namespaceURI, "text", {
        id: "pauseHint",
        x: String(Viewport.CANVAS_WIDTH - 10),
        y: "20",
        "text-anchor": "end",
        "dominant-baseline": "middle",
        "font-size": "12",
        fill: "white",
        opacity: "0.85",
    }) as unknown as SVGTextElement;
    pauseHint.textContent = "Press P to pause";
    svgCanvas.appendChild(pauseHint);

    // Returned render function: update only existing nodes each frame
    return (gameState: GameState) => {
        // Update bird vertical position
        setAttrs(birdImg, {
            x: birdX,
            y: gameState.bird.pos.y - Birb.HEIGHT / 2,
        });

        // Sync pipes and power-ups with state
        syncPipes(gameState.pipes);
        syncPowerUps(gameState.powerUps);
        // Update HUD text
        if (livesText) livesText.textContent = String(gameState.lives);
        if (scoreText) scoreText.textContent = String(gameState.score);
        // Update pause hint based on state
        pauseHint.textContent = gameState.paused
            ? "Press P to resume"
            : "Press P to pause";
        // Shield ring follows the bird and fades when about to expire
        if (shieldRing) {
            const centerX = birdX + Birb.WIDTH / 2;
            const centerY = gameState.bird.pos.y;
            shieldRing.setAttribute("cx", String(centerX));
            shieldRing.setAttribute("cy", String(centerY));

            const remain =
                gameState.activeShieldUntil === undefined
                    ? 0
                    : Math.max(0, gameState.activeShieldUntil - gameState.time);
            // fade if <400ms
            const opacityValue = remain > 0 ? Math.min(1, remain / 400) : 0; // Sprocess(RING)
            shieldRing.setAttribute("opacity", String(opacityValue));
        }
        // Show or hide Game Over overlay
        if (gameOverElement) {
            gameState.gameEnd ? show(gameOverElement) : hide(gameOverElement);
        }
    };
};

/* Part C — Ghost rendering add-on (independent view feature) */

// ====== Ghost rendering  ======
type GhostVisual = { runId: number; y: number };

// Find or create the ghost layer, and place it just below gameOver (same SVG).
function ensureGhostLayer(): SVGGElement | null {
    const svgCanvas = document.querySelector<SVGSVGElement>("#svgCanvas");
    // If canvas not found, skip rendering ghosts
    if (!svgCanvas) return null;
    // Reuse existing ghost-layer or create a new <g> group
    const ghostLayer: SVGGElement =
        svgCanvas.querySelector<SVGGElement>("#ghost-layer") ??
        (() => {
            const created = document.createElementNS(
                svgCanvas.namespaceURI,
                "g",
            ) as SVGGElement;
            created.setAttribute("id", "ghost-layer");
            // ghosts are non-interactive
            created.setAttribute("pointer-events", "none");
            // append to svg root
            svgCanvas.appendChild(created);
            return created;
        })();

    // Keep the layer ordering: ghost layer sits just under gameOver
    const gameOverElement = svgCanvas.querySelector<SVGGElement>("#gameOver");
    if (gameOverElement && ghostLayer.nextSibling !== gameOverElement) {
        svgCanvas.insertBefore(ghostLayer, gameOverElement);
    }

    return ghostLayer;
}

// Render ghosts per frame: fixed X (same as player), Y given by input (y - H/2).
// Semi-transparent and non-interactive.
// I use AI to debug the function below here
export function renderGhosts(ghosts: ReadonlyArray<GhostVisual>): void {
    const ghostLayer = ensureGhostLayer();
    // No layer → nothing to draw
    if (!ghostLayer) return;
    // Player bird’s fixed X (reuse same constant used in view)
    const birdX = Viewport.CANVAS_WIDTH * 0.3 - Birb.WIDTH / 2;

    // Index existing ghost nodes by runId for reconciliation
    const existing = new Map<number, SVGGraphicsElement>();
    ghostLayer
        .querySelectorAll<SVGGraphicsElement>("[data-ghost='1']")
        .forEach(ghostElement => {
            const idAttr =
                (ghostElement as SVGElement).getAttribute("data-run-id") ??
                (ghostElement as SVGElement).getAttribute("data-runid") ??
                (ghostElement as SVGElement).dataset.runId;
            const id = Number(idAttr);
            if (!Number.isNaN(id)) existing.set(id, ghostElement);
        });
    // The set of ghost runIds that should remain after this frame
    const activeRunIds = new Set<number>(ghosts.map(ghost => ghost.runId));

    // Update existing nodes or create new ones when missing
    ghosts.forEach(ghost => {
        const ghostNode: SVGGraphicsElement =
            existing.get(ghost.runId) ??
            (() => {
                // Create a new <image> for the ghost bird
                const img = document.createElementNS(
                    ghostLayer.namespaceURI,
                    "image",
                ) as SVGImageElement;
                img.setAttribute("href", "assets/birb.png"); // reuse player sprite
                img.setAttribute("width", String(Birb.WIDTH));
                img.setAttribute("height", String(Birb.HEIGHT));
                // Gprocess: different it from current bird by set semitransparent
                img.setAttribute("opacity", "0.35"); // semi-transparent
                img.setAttribute("pointer-events", "none"); // non-interactive
                // Tag attributes for future reconciliation by runId
                const ghostElement = img as unknown as SVGElement;
                ghostElement.setAttribute("data-ghost", "1");
                ghostElement.setAttribute("data-run-id", String(ghost.runId));
                // attach to ghost layer
                ghostLayer.appendChild(img);
                return img as unknown as SVGGraphicsElement;
            })();
        // Position the ghost: fixed X, Y adjusted by half height (SVG uses top-left)
        (ghostNode as SVGElement).setAttribute("x", String(birdX));
        (ghostNode as SVGElement).setAttribute(
            "y",
            String(ghost.y - Birb.HEIGHT / 2),
        );
    });

    // Remove ghosts that are no longer in the input list (cleanup)
    ghostLayer
        .querySelectorAll<SVGGraphicsElement>("[data-ghost='1']")
        .forEach(ghostElement => {
            const idAttr =
                (ghostElement as SVGElement).getAttribute("data-run-id") ??
                (ghostElement as SVGElement).dataset.runId;
            const runId = Number(idAttr);
            // remove stale ghost
            if (!activeRunIds.has(runId)) ghostElement.remove();
        });
}
