export declare const MAX_POINTER_NONE_SCAN_NODES = 64;
export declare function filterBaseLayerStack(rawStack: readonly HTMLElement[], shadowHost: HTMLElement | null, container: HTMLElement | null, maxTraversalDepth: number): HTMLElement[];
export declare function collectPointerEventsNoneHits(topHit: HTMLElement | null | undefined, clientX: number, clientY: number, excludedSet: ReadonlySet<HTMLElement>, shadowHost: HTMLElement | null, container: HTMLElement | null, maxNodes?: number): HTMLElement[];
export declare function buildLayerStack(baseStack: readonly HTMLElement[], clientX: number, clientY: number, excludedSet: ReadonlySet<HTMLElement>, shadowHost: HTMLElement | null, container: HTMLElement | null, maxTraversalDepth: number, maxNodes?: number): HTMLElement[];
