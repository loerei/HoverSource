import { describe, it, expect, vi, afterEach } from "vitest";
import { MAX_POINTER_NONE_SCAN_NODES, filterBaseLayerStack, collectPointerEventsNoneHits, buildLayerStack, } from "./layerHitTest.js";
function makeRect(left, top, width, height) {
    return {
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
    };
}
function makeEl(tagName, options = {}) {
    const el = {
        tagName,
        parentElement: options.parentElement ?? null,
        __style: options.style ?? {
            pointerEvents: "auto",
            display: "block",
            visibility: "visible",
            opacity: "1",
        },
    };
    if (!options.omitRect) {
        const rect = options.rect === undefined ? makeRect(0, 0, 100, 100) : options.rect;
        el.getBoundingClientRect = () => rect;
    }
    if (!options.omitChildren) {
        el.children = options.children ?? [];
        for (const child of el.children) {
            child.parentElement = el;
        }
    }
    return el;
}
function stubComputedStyle() {
    const spy = vi.fn((el) => el.__style);
    vi.stubGlobal("getComputedStyle", spy);
    return spy;
}
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
describe("layerHitTest", () => {
    it("filterBaseLayerStack excludes documentElement, body, shadowHost, container, and slices to maxTraversalDepth", () => {
        const htmlEl = makeEl("HTML");
        const bodyEl = makeEl("BODY");
        const shadowChild = makeEl("DIV");
        const shadowHost = {
            tagName: "DIV",
            contains: (node) => node === shadowChild,
        };
        const containerChild = makeEl("SPAN");
        const container = {
            tagName: "DIV",
            contains: (node) => node === containerChild,
        };
        vi.stubGlobal("document", {
            documentElement: htmlEl,
            body: bodyEl,
        });
        const el1 = makeEl("BUTTON");
        const el2 = makeEl("DIV");
        const el3 = makeEl("SECTION");
        const rawStack = [
            shadowHost,
            shadowChild,
            container,
            containerChild,
            el1,
            el2,
            el3,
            bodyEl,
            htmlEl,
        ];
        expect(filterBaseLayerStack(rawStack, shadowHost, container, 2)).toEqual([el1, el2]);
        expect(filterBaseLayerStack([], shadowHost, container, 5)).toEqual([]);
        expect(filterBaseLayerStack(rawStack, shadowHost, container, 0)).toEqual([]);
        expect(filterBaseLayerStack(rawStack, shadowHost, container, -1)).toEqual([]);
    });
    it("excludes hidden or out-of-bounds pointer-events: none elements, skips minimal mocks, and guards invalid inputs", () => {
        const styleSpy = stubComputedStyle();
        const hiddenOpacity = makeEl("DIV", {
            rect: makeRect(0, 0, 50, 50),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "0" },
        });
        const hiddenDisplay = makeEl("DIV", {
            rect: makeRect(0, 0, 50, 50),
            style: { pointerEvents: "none", display: "none", visibility: "visible", opacity: "1" },
        });
        const hiddenVisibility = makeEl("DIV", {
            rect: makeRect(0, 0, 50, 50),
            style: { pointerEvents: "none", display: "block", visibility: "hidden", opacity: "1" },
        });
        const outOfBounds = makeEl("DIV", {
            rect: makeRect(60, 60, 20, 20),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const zeroSize = makeEl("DIV", {
            rect: makeRect(0, 0, 0, 50),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const minimalMock = makeEl("SPAN", { omitRect: true, omitChildren: true });
        const visibleHit = makeEl("SPAN", {
            rect: makeRect(5, 5, 40, 40),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "0.8" },
        });
        const topHit = makeEl("DIV", {
            children: [
                hiddenOpacity,
                hiddenDisplay,
                hiddenVisibility,
                outOfBounds,
                zeroSize,
                minimalMock,
                visibleHit,
            ],
        });
        const excluded = new Set([topHit]);
        const hits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null);
        expect(hits).toEqual([visibleHit]);
        // Out-of-bounds, zero-size, and minimal mocks must be rejected before getComputedStyle
        expect(styleSpy).not.toHaveBeenCalledWith(outOfBounds);
        expect(styleSpy).not.toHaveBeenCalledWith(zeroSize);
        expect(styleSpy).not.toHaveBeenCalledWith(minimalMock);
        // Guard invalid inputs
        expect(collectPointerEventsNoneHits(null, 10, 10, excluded, null, null)).toEqual([]);
        expect(collectPointerEventsNoneHits(topHit, Number.NaN, 10, excluded, null, null)).toEqual([]);
        expect(collectPointerEventsNoneHits(topHit, 10, Number.POSITIVE_INFINITY, excluded, null, null)).toEqual([]);
        expect(collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null, 0)).toEqual([]);
        expect(collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null, -5)).toEqual([]);
    });
    it("Phase 1 traverses through excludedSet ancestors so deeper pointer-events: none descendants are collected", () => {
        stubComputedStyle();
        const deepBadge = makeEl("SPAN", {
            rect: makeRect(0, 0, 50, 20),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const wrapperInExcluded = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
            children: [deepBadge],
        });
        const topHit = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            children: [wrapperInExcluded],
        });
        const excluded = new Set([topHit, wrapperInExcluded]);
        const hits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null);
        expect(hits).toEqual([deepBadge]);
    });
    it("Phase 2 scans direct siblings without descending into sibling subtrees and enforces maxNodes", () => {
        stubComputedStyle();
        const gamePathChild = makeEl("DIV", {
            rect: makeRect(0, 0, 80, 20),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const topHit = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            children: [gamePathChild],
        });
        const siblingNestedPointerNone = makeEl("SPAN", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const deepSiblingChildren = Array.from({ length: 100 }, () => makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        }));
        const nonPointerNoneSibling = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "auto", display: "block", visibility: "visible", opacity: "1" },
            children: [siblingNestedPointerNone, ...deepSiblingChildren],
        });
        const directPointerNoneSibling = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const secondPointerNoneSibling = makeEl("DIV", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        // Parent contains sibling with huge subtree before topHit, plus direct pointer-events: none siblings
        makeEl("SECTION", {
            children: [nonPointerNoneSibling, topHit, directPointerNoneSibling, secondPointerNoneSibling],
        });
        const excluded = new Set([topHit]);
        const hits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null, 10);
        expect(hits).toEqual([gamePathChild, directPointerNoneSibling, secondPointerNoneSibling]);
        expect(hits).not.toContain(siblingNestedPointerNone);
        // Cap stops sibling scan cleanly when visited reaches maxNodes
        // visited: 1 (gamePathChild) + 1 (nonPointerNoneSibling) + 1 (directPointerNoneSibling) = 3
        const cappedHits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null, 3);
        expect(cappedHits).toEqual([gamePathChild, directPointerNoneSibling]);
        expect(cappedHits).not.toContain(secondPointerNoneSibling);
    });
    it("stops traversal cleanly at maxNodes / MAX_POINTER_NONE_SCAN_NODES on wide/deep DOM subtrees", () => {
        stubComputedStyle();
        const manyChildren = Array.from({ length: MAX_POINTER_NONE_SCAN_NODES + 20 }, () => makeEl("SPAN", {
            rect: makeRect(0, 0, 100, 100),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        }));
        const topHit = makeEl("DIV", { children: manyChildren });
        const excluded = new Set([topHit]);
        const defaultCapHits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null);
        expect(defaultCapHits).toHaveLength(MAX_POINTER_NONE_SCAN_NODES);
        const customCapHits = collectPointerEventsNoneHits(topHit, 10, 10, excluded, null, null, 5);
        expect(customCapHits).toHaveLength(5);
    });
    it("buildLayerStack returns [] on empty baseStack or non-positive maxTraversalDepth, splices hits at 1..k, and slices to maxTraversalDepth", () => {
        stubComputedStyle();
        const hit1 = makeEl("SPAN", {
            rect: makeRect(0, 0, 50, 50),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const hit2 = makeEl("SPAN", {
            rect: makeRect(0, 0, 50, 50),
            style: { pointerEvents: "none", display: "block", visibility: "visible", opacity: "1" },
        });
        const topHit = makeEl("DIV", { children: [hit1, hit2] });
        const parentHit = makeEl("SECTION");
        const baseStack = [topHit, parentHit];
        const excluded = new Set(baseStack);
        expect(buildLayerStack([], 10, 10, excluded, null, null, 10)).toEqual([]);
        expect(buildLayerStack(baseStack, 10, 10, excluded, null, null, 0)).toEqual([]);
        expect(buildLayerStack(baseStack, 10, 10, excluded, null, null, 10)).toEqual([
            topHit,
            hit1,
            hit2,
            parentHit,
        ]);
        expect(buildLayerStack(baseStack, 10, 10, excluded, null, null, 3)).toEqual([
            topHit,
            hit1,
            hit2,
        ]);
    });
});
