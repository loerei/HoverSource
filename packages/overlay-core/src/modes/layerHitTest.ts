export const MAX_POINTER_NONE_SCAN_NODES = 64;

function isOverlayOrRoot(
  el: HTMLElement,
  shadowHost: HTMLElement | null,
  container: HTMLElement | null
): boolean {
  const doc = typeof document !== "undefined" ? document : null;
  if (doc && (el === doc.documentElement || el === doc.body)) {
    return true;
  }
  if (shadowHost && (el === shadowHost || shadowHost.contains?.(el))) {
    return true;
  }
  if (container && (el === container || container.contains?.(el))) {
    return true;
  }
  return false;
}

function isVisiblePointerEventsNoneHit(
  el: HTMLElement,
  clientX: number,
  clientY: number
): boolean {
  if (typeof el.getBoundingClientRect !== "function") {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const right = typeof rect.right === "number" ? rect.right : rect.left + rect.width;
  const bottom = typeof rect.bottom === "number" ? rect.bottom : rect.top + rect.height;
  if (clientX < rect.left || clientX > right || clientY < rect.top || clientY > bottom) {
    return false;
  }

  const getStyle = globalThis.getComputedStyle;
  if (typeof getStyle !== "function") {
    return false;
  }
  const style = getStyle(el);
  if (!style || style.pointerEvents !== "none") {
    return false;
  }
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }
  const opacity = Number.parseFloat(style.opacity || "1");
  return Number.isFinite(opacity) && opacity > 0;
}

export function filterBaseLayerStack(
  rawStack: readonly HTMLElement[],
  shadowHost: HTMLElement | null,
  container: HTMLElement | null,
  maxTraversalDepth: number
): HTMLElement[] {
  if (rawStack.length === 0 || maxTraversalDepth <= 0) {
    return [];
  }
  return rawStack
    .filter((el) => !isOverlayOrRoot(el, shadowHost, container))
    .slice(0, maxTraversalDepth);
}

export function collectPointerEventsNoneHits(
  topHit: HTMLElement | null | undefined,
  clientX: number,
  clientY: number,
  excludedSet: ReadonlySet<HTMLElement>,
  shadowHost: HTMLElement | null,
  container: HTMLElement | null,
  maxNodes: number = MAX_POINTER_NONE_SCAN_NODES
): HTMLElement[] {
  if (!topHit || maxNodes <= 0 || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return [];
  }

  const hits: HTMLElement[] = [];
  let visited = 0;

  // Phase 1: BFS over topHit descendants
  const queue: HTMLElement[] = topHit.children
    ? (Array.from(topHit.children) as HTMLElement[])
    : [];
  let head = 0;
  while (head < queue.length && visited < maxNodes) {
    const el = queue[head++];
    if (!el || isOverlayOrRoot(el, shadowHost, container)) {
      continue;
    }
    if (el.children && el.children.length > 0) {
      for (let i = 0; i < el.children.length; i++) {
        queue.push(el.children[i] as HTMLElement);
      }
    }
    visited++;
    if (excludedSet.has(el)) {
      continue;
    }
    if (isVisiblePointerEventsNoneHit(el, clientX, clientY)) {
      hits.push(el);
    }
  }

  // Phase 2: Flat scan over topHit.parentElement direct children (no sibling subtree descent)
  const siblings = topHit.parentElement?.children;
  if (visited < maxNodes && siblings && siblings.length > 0) {
    for (let i = 0; i < siblings.length; i++) {
      if (visited >= maxNodes) {
        break;
      }
      const el = siblings[i] as HTMLElement;
      if (!el || el === topHit || excludedSet.has(el) || isOverlayOrRoot(el, shadowHost, container)) {
        continue;
      }
      visited++;
      if (isVisiblePointerEventsNoneHit(el, clientX, clientY)) {
        hits.push(el);
      }
    }
  }

  return hits;
}

export function buildLayerStack(
  baseStack: readonly HTMLElement[],
  clientX: number,
  clientY: number,
  excludedSet: ReadonlySet<HTMLElement>,
  shadowHost: HTMLElement | null,
  container: HTMLElement | null,
  maxTraversalDepth: number,
  maxNodes: number = MAX_POINTER_NONE_SCAN_NODES
): HTMLElement[] {
  if (baseStack.length === 0 || maxTraversalDepth <= 0) {
    return [];
  }
  const pointerNoneHits = collectPointerEventsNoneHits(
    baseStack[0],
    clientX,
    clientY,
    excludedSet,
    shadowHost,
    container,
    maxNodes
  );
  if (pointerNoneHits.length === 0) {
    return baseStack.slice(0, maxTraversalDepth);
  }
  return [baseStack[0], ...pointerNoneHits, ...baseStack.slice(1)].slice(0, maxTraversalDepth);
}
