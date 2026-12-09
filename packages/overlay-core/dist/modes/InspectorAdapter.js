import { SourceResolver } from "@hoversource/source-resolver";
import { inspectVisualContext } from "../inspector.js";
import { companionRequestJson } from "../companionTransport.js";
import { escapeHtml } from "../safeDom.js";
import { collapseOverflowPairs, formatSourceLocation, prependRootHeader, } from "./formatUtils.js";
import { filterBaseLayerStack, buildLayerStack } from "./layerHitTest.js";
import { DEFAULT_SHORTCUTS, DEFAULT_LAYER_SCROLL_MODIFIERS, formatModifierLabel, formatShortcutLabel, isMacPlatform, matchScrollModifiers, } from "../shortcuts.js";
export class InspectorAdapter {
    id = "inspector";
    controller;
    resolver = new SourceResolver();
    isFrozen = false;
    minimalMode = false;
    currentElement = null;
    currentSourceInfo = null;
    debounceTimer = null;
    maxTraversalDepth = 32;
    lastPointerEvent = null;
    // --- Layer Picker state ---
    baseLayerStack = [];
    baseExcludedSet = new Set();
    layerStack = [];
    activeLayerIndex = 0;
    layerPickerEnabled = true;
    layerScrollModifiers = { ...DEFAULT_LAYER_SCROLL_MODIFIERS };
    layerRefreshRafId = null;
    pendingLayerRefreshEvent = null;
    activate(controller) {
        this.controller = controller;
        const config = this.controller.getConfig();
        this.minimalMode = !!config?.minimalModeByDefault;
        this.layerPickerEnabled = config?.layerPickerEnabled !== false;
        this.layerScrollModifiers = config?.layerPickerScroll ?? { ...DEFAULT_LAYER_SCROLL_MODIFIERS };
        this.maxTraversalDepth = config?.maxTraversalDepth ?? 32;
        if (this.layerPickerEnabled) {
            window.addEventListener("wheel", this.handleAltScroll, { capture: true, passive: false });
        }
        console.log("[HoverSource] Activated Inspector Mode");
    }
    deactivate() {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        this.cancelPendingLayerRefresh();
        this.controller.clear();
        this.currentElement = null;
        this.currentSourceInfo = null;
        this.baseLayerStack = [];
        this.baseExcludedSet = new Set();
        this.layerStack = [];
        this.activeLayerIndex = 0;
        window.removeEventListener("wheel", this.handleAltScroll, { capture: true });
        if (this.isFrozen) {
            this.isFrozen = false;
            this.controller.setFreezeMode(false);
        }
    }
    onScroll() {
        if (this.currentElement) {
            this.controller.drawHighlight(this.currentElement, this.isFrozen);
            if (this.lastPointerEvent) {
                this.renderTooltip(this.lastPointerEvent);
            }
        }
    }
    onPointerOver(event, target) {
        this.lastPointerEvent = event;
        this.cancelPendingLayerRefresh();
        const rawStack = document.elementsFromPoint(event.clientX, event.clientY);
        const container = this.controller.container ?? null;
        const shadowHost = this.controller.shadowHost ?? null;
        this.baseLayerStack = filterBaseLayerStack(rawStack, shadowHost, container, this.maxTraversalDepth);
        this.baseExcludedSet = new Set(rawStack);
        this.layerStack = buildLayerStack(this.baseLayerStack, event.clientX, event.clientY, this.baseExcludedSet, shadowHost, container, this.maxTraversalDepth);
        this.activeLayerIndex = 0;
        this.resolveAndShowLayer(this.activeLayerIndex, event);
    }
    onPointerMove(event) {
        this.lastPointerEvent = event;
        if (!this.currentElement)
            return;
        const activeEl = this.layerStack[this.activeLayerIndex];
        if (activeEl && this.activeLayerIndex > 0) {
            const rect = activeEl.getBoundingClientRect();
            const outside = event.clientX < rect.left ||
                event.clientX > rect.right ||
                event.clientY < rect.top ||
                event.clientY > rect.bottom;
            if (outside) {
                this.cancelPendingLayerRefresh();
                this.refreshLayerStack(event.clientX, event.clientY);
                this.activeLayerIndex = 0;
                this.resolveAndShowLayer(0, event);
                return;
            }
        }
        let tooltipRenderedInTick = false;
        if (this.activeLayerIndex === 0) {
            if (typeof globalThis.requestAnimationFrame === "function") {
                this.pendingLayerRefreshEvent = event;
                if (this.layerRefreshRafId === null) {
                    this.layerRefreshRafId = globalThis.requestAnimationFrame(() => {
                        this.layerRefreshRafId = null;
                        const pendingEvent = this.pendingLayerRefreshEvent;
                        this.pendingLayerRefreshEvent = null;
                        if (!pendingEvent || this.activeLayerIndex !== 0)
                            return;
                        if (this.refreshLayerStack(pendingEvent.clientX, pendingEvent.clientY) &&
                            this.currentSourceInfo &&
                            this.controller.isUIVisible()) {
                            this.renderTooltip(pendingEvent);
                        }
                    });
                }
            }
            else if (this.refreshLayerStack(event.clientX, event.clientY) &&
                this.currentSourceInfo &&
                this.controller.isUIVisible()) {
                this.renderTooltip(event);
                tooltipRenderedInTick = true;
            }
        }
        if (this.currentSourceInfo && this.controller.isUIVisible()) {
            if (!tooltipRenderedInTick) {
                this.controller.drawTooltip("", event);
            }
            const tooltipBox = this.controller.tooltipBox;
            if (tooltipBox && this.currentSourceInfo.visualContext) {
                const parentItems = tooltipBox.querySelectorAll(".hoversource-parent-item");
                const activeItems = [];
                parentItems.forEach((item) => {
                    if (item.classList.contains("hs-parent-active")) {
                        const idxStr = item.dataset.index;
                        if (idxStr !== undefined) {
                            const idx = Number.parseInt(idxStr, 10);
                            const fx = this.currentSourceInfo.visualContext.parentEffects[idx];
                            if (fx?.element) {
                                activeItems.push({ item: item, fx });
                            }
                        }
                    }
                });
                if (activeItems.length > 0) {
                    this.controller.clearParentHighlights();
                    activeItems.forEach(({ item, fx }) => {
                        const rowRect = item.getBoundingClientRect();
                        this.controller.drawParentHighlight(fx, rowRect);
                    });
                }
            }
        }
    }
    onShortcut(command) {
        if (command === 'toggleFreeze') {
            this.isFrozen = !this.isFrozen;
            this.controller.setFreezeMode(this.isFrozen);
            console.log(`[HoverSource] Freeze: ${this.isFrozen}`);
            if (this.isFrozen && this.currentElement) {
                this.flushResolve(this.currentElement, { clientX: 0, clientY: 0 });
            }
            else {
                this.renderTooltip({ clientX: 0, clientY: 0 });
            }
        }
        else if (command === 'toggleMinimal') {
            this.minimalMode = !this.minimalMode;
            console.log(`[HoverSource] Minimal Mode: ${this.minimalMode}`);
            this.renderTooltip({ clientX: 0, clientY: 0 });
        }
        else if (command === 'copyMetadata') {
            this.copyMetadata();
        }
        else if (command === 'copyAllLayers') {
            this.copyAllLayers();
        }
    }
    onConfigUpdate(newConfig) {
        if (newConfig?.minimalModeByDefault !== undefined) {
            this.minimalMode = !!newConfig.minimalModeByDefault;
        }
        this.maxTraversalDepth = newConfig?.maxTraversalDepth ?? 32;
        const newEnabled = newConfig?.layerPickerEnabled !== false;
        if (newEnabled !== this.layerPickerEnabled) {
            this.layerPickerEnabled = newEnabled;
            if (newEnabled) {
                window.addEventListener("wheel", this.handleAltScroll, { capture: true, passive: false });
            }
            else {
                window.removeEventListener("wheel", this.handleAltScroll, { capture: true });
            }
        }
        this.layerScrollModifiers = newConfig?.layerPickerScroll ?? this.layerScrollModifiers;
        if (this.currentElement && this.currentSourceInfo && this.controller.isUIVisible()) {
            this.renderTooltip({ clientX: 0, clientY: 0 });
        }
    }
    onUIVisibilityChanged(visible) {
    }
    cancelPendingLayerRefresh() {
        if (this.layerRefreshRafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
            globalThis.cancelAnimationFrame(this.layerRefreshRafId);
        }
        this.layerRefreshRafId = null;
        this.pendingLayerRefreshEvent = null;
    }
    refreshLayerStack(x, y) {
        if (!this.layerPickerEnabled ||
            this.isFrozen ||
            this.baseLayerStack.length === 0 ||
            !Number.isFinite(x) ||
            !Number.isFinite(y)) {
            return false;
        }
        const container = this.controller.container ?? null;
        const shadowHost = this.controller.shadowHost ?? null;
        const nextStack = buildLayerStack(this.baseLayerStack, x, y, this.baseExcludedSet, shadowHost, container, this.maxTraversalDepth);
        if (nextStack.length === this.layerStack.length &&
            nextStack.every((el, idx) => el === this.layerStack[idx])) {
            return false;
        }
        this.layerStack = nextStack;
        return true;
    }
    handleAltScroll = (e) => {
        if (!matchScrollModifiers(e, this.layerScrollModifiers))
            return;
        if (this.activeLayerIndex === 0) {
            this.cancelPendingLayerRefresh();
            this.refreshLayerStack(e.clientX, e.clientY);
        }
        if (this.layerStack.length === 0)
            return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const dir = e.deltaY > 0 ? 1 : -1;
        this.activeLayerIndex = (this.activeLayerIndex + dir + this.layerStack.length) % this.layerStack.length;
        this.resolveAndShowLayer(this.activeLayerIndex, { clientX: e.clientX, clientY: e.clientY });
    };
    resolveAndShowLayer(index, event) {
        const target = this.layerStack[index];
        if (!target) {
            this.controller.clear();
            this.currentElement = null;
            this.currentSourceInfo = null;
            if (this.debounceTimer) {
                clearTimeout(this.debounceTimer);
                this.debounceTimer = null;
            }
            return;
        }
        // Phase A: Draw highlight immediately
        this.currentElement = target;
        if (this.controller.isUIVisible()) {
            this.controller.drawHighlight(target, this.isFrozen);
        }
        // Cancel any pending debounce timer
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
        }
        // Phase B: Debounce source resolution and visual context
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            if (this.currentElement !== target)
                return;
            this.flushResolve(target, event);
        }, 50);
    }
    flushResolve(target, event) {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
        const info = this.resolver.resolve(target) || {
            componentName: target.tagName.toLowerCase(),
            tagName: target.tagName.toLowerCase(),
            framework: "Vanilla",
            fileName: "",
            lineNumber: 0,
            columnNumber: 0,
            classList: Array.from(target.classList),
            visualContext: null,
            staticMetadata: null
        };
        info.visualContext = inspectVisualContext(target, this.maxTraversalDepth);
        this.currentSourceInfo = info;
        if (this.controller.isUIVisible()) {
            this.renderTooltip(event);
        }
        if (info.fileName) {
            this.fetchBackgroundValidation(info, target, event);
        }
        else {
            this.fetchStaticHtmlResolution(info, target, event);
        }
    }
    fetchBackgroundValidation(info, target, e) {
        const validatePath = `/validate-line?file=${encodeURIComponent(info.fileName)}&line=${info.lineNumber || 1}&column=${info.columnNumber || 1}&tagName=${encodeURIComponent(info.tagName || "")}&classList=${encodeURIComponent((info.classList || []).join(","))}`;
        companionRequestJson(validatePath)
            .then(data => {
            if (this.currentElement === target) {
                let line = info.lineNumber || 1;
                let col = info.columnNumber || 1;
                if (data?.corrected) {
                    line = data.corrected.line;
                    col = data.corrected.column;
                }
                if (data?.correctedFile) {
                    info.fileName = data.correctedFile;
                }
                info.lineNumber = line;
                info.columnNumber = col;
                this.fetchStaticContextForElement(info, target, e, line, col);
            }
        })
            .catch(err => console.warn("[HoverSource] Background line validation failed:", err));
    }
    fetchStaticHtmlResolution(info, target, e) {
        const tagName = info.tagName || target.tagName.toLowerCase();
        const id = target.id || "";
        const classList = (info.classList || []).join(",");
        const attrs = {};
        if (target.attributes) {
            for (let i = 0; i < target.attributes.length; i++) {
                const attr = target.attributes[i];
                if (attr.name !== "id" && attr.name !== "class" && !attr.name.startsWith("data-hs-")) {
                    attrs[attr.name] = attr.value;
                }
            }
        }
        const queryParams = new URLSearchParams({
            tagName,
            id,
            classList,
            attributes: JSON.stringify(attrs)
        });
        const resolvePath = `/resolve-html-element?${queryParams.toString()}`;
        companionRequestJson(resolvePath)
            .then(data => {
            if (this.currentElement === target && data?.success && data?.fileName) {
                info.fileName = data.fileName;
                info.lineNumber = data.lineNumber;
                info.columnNumber = data.columnNumber;
                info.framework = data.framework || "Vanilla";
                if (this.controller.isUIVisible()) {
                    this.renderTooltip(e);
                }
                this.fetchStaticContextForElement(info, target, e, info.lineNumber, info.columnNumber);
            }
        })
            .catch(() => { });
    }
    fetchStaticContextForElement(info, target, e, line, col) {
        const classesToResolve = new Set();
        if (info.visualContext) {
            info.visualContext.parentEffects.forEach((fx) => {
                fx.classList.forEach(cls => classesToResolve.add(cls));
            });
        }
        if (info.classList) {
            info.classList.forEach((cls) => classesToResolve.add(cls));
        }
        const classListParam = Array.from(classesToResolve).join(",");
        const staticContextPath = `/static-context?file=${encodeURIComponent(info.fileName)}&line=${line}&column=${col}&tagName=${encodeURIComponent(info.componentName || info.tagName || "")}&classList=${encodeURIComponent(classListParam)}`;
        companionRequestJson(staticContextPath)
            .then(staticData => {
            if (staticData && this.currentElement === target) {
                info.staticMetadata = staticData;
                this.currentSourceInfo = info;
                if (this.controller.isUIVisible()) {
                    this.renderTooltip(e);
                }
            }
        })
            .catch(err => console.warn("[HoverSource] Static context fetch failed:", err));
    }
    renderMinimalTooltip(element, info, labels) {
        const { copyLabel, copyAllLabel, freezeLabel, minimalLabel, filterLabel, uiLabel, scrollLabel, dbLabel, modeLabel } = labels;
        const hintText = `Press ${copyLabel} to copy | ${copyAllLabel} to copy all | ${freezeLabel} to ${this.isFrozen ? "Unfreeze" : "Freeze"} | ${minimalLabel} for Detailed | ${filterLabel} for Filters | ${uiLabel} to Hide/Show | ${scrollLabel} for Layers | ${dbLabel} for Config | ${modeLabel} to Switch Mode`;
        const hintHtml = hintText.split("|").map(part => `<span style="white-space: nowrap;">${escapeHtml(part.trim())}</span>`).join(" | ");
        let vueHint = "";
        if (info.framework === "Vue" && !info.lineNumber) {
            vueHint = `
        <div class="hoversource-section" style="font-style: italic; color: #10b981; font-size: 9px; margin-top: 4px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 4px;">
          Tip: Run 'hs install --vue' to enable line/column targeting.
        </div>
      `;
        }
        const fileBase = info.fileName.split('/').pop().split('\\').pop();
        return `
      <div class="hoversource-title" style="${this.isFrozen ? 'color: #f59e0b;' : ''}">
        <span>${escapeHtml(info.componentName || element.tagName.toLowerCase())}${this.isFrozen ? ' [FROZEN]' : ''}</span>
        <span class="hoversource-framework" style="${this.isFrozen ? 'background: #78350f; color: #fde68a;' : ''}">${escapeHtml(info.framework)}</span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">File: </span>
        <span
          class="hoversource-link"
          data-hs-open-file="${escapeHtml(info.fileName)}"
          data-hs-open-line="${info.lineNumber || 1}"
          data-hs-open-col="${info.columnNumber || 1}"
          data-hs-open-tag="${escapeHtml(info.tagName || "")}"
          data-hs-open-classes="${escapeHtml((info.classList || []).join(","))}"
        >
          ${escapeHtml(fileBase)}${info.lineNumber ? `:${info.lineNumber}` : ""}
        </span>
      </div>
      ${vueHint}
      <div class="hoversource-shortcut-hint">
        ${hintHtml}
      </div>
    `;
    }
    renderBasicStats(element, info, computed) {
        const width = element.offsetWidth || element.clientWidth;
        const height = element.offsetHeight || element.clientHeight;
        const color = computed.color;
        const bgColor = computed.backgroundColor;
        const tagName = element.tagName.toLowerCase();
        const classList = Array.from(element.classList).filter((c) => !c.startsWith("hoversource") && !c.startsWith("hs-"));
        const classStr = classList.length > 0 ? `.${classList.join(".")}` : "";
        const elementSelector = `${tagName}${classStr}`;
        let selectorHtml = `<span class="hoversource-value">${escapeHtml(elementSelector)}</span>`;
        if (info.staticMetadata?.classOrigins) {
            const originParts = [];
            for (const cls of classList) {
                const origin = info.staticMetadata.classOrigins[cls];
                if (origin) {
                    const fileBase = origin.file.split("/").pop().split("\\").pop();
                    originParts.push(`<span style="color: #6b7280; font-size: 9px;">[${escapeHtml(fileBase)}:${escapeHtml(origin.line)}]</span>`);
                }
            }
            if (originParts.length > 0) {
                selectorHtml += ` ➔ ${originParts.join(" ")}`;
            }
        }
        const fileBase = info.fileName.split('/').pop().split('\\').pop();
        return `
      <div class="hoversource-title" style="${this.isFrozen ? 'color: #f59e0b;' : ''}">
        <span>${escapeHtml(info.componentName || element.tagName.toLowerCase())}${this.isFrozen ? ' [FROZEN]' : ''}</span>
        <span class="hoversource-framework" style="${this.isFrozen ? 'background: #78350f; color: #fde68a;' : ''}">${escapeHtml(info.framework)}</span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">Element: </span>
        ${selectorHtml}
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">File: </span>
        <span
          class="hoversource-link"
          data-hs-open-file="${escapeHtml(info.fileName)}"
          data-hs-open-line="${info.lineNumber || 1}"
          data-hs-open-col="${info.columnNumber || 1}"
          data-hs-open-tag="${escapeHtml(info.tagName || "")}"
          data-hs-open-classes="${escapeHtml((info.classList || []).join(","))}"
        >
          ${escapeHtml(fileBase)}${info.lineNumber ? `:${info.lineNumber}` : ""}
        </span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">Path: </span>
        <span class="hoversource-value">${escapeHtml(info.fileName)}</span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">Size: </span>
        <span class="hoversource-value">${width}px × ${height}px</span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">Color: </span>
        <span class="hoversource-value">${escapeHtml(color)}</span>
      </div>
      <div class="hoversource-section">
        <span class="hoversource-label">Background: </span>
        <span class="hoversource-value">${escapeHtml(bgColor)}</span>
      </div>
    `;
    }
    renderVisualDetails(shadow, animation, info) {
        let html = "";
        if (shadow && shadow !== "none") {
            html += `
        <div class="hoversource-section">
          <span class="hoversource-label">Shadow: </span>
          <span class="hoversource-value">${escapeHtml(shadow)}</span>
        </div>
      `;
        }
        if (animation) {
            html += `
        <div class="hoversource-section">
          <span class="hoversource-label">Animation: </span>
          <span class="hoversource-value">${escapeHtml(animation)}</span>
        </div>
      `;
        }
        if (info.visualContext && Object.keys(info.visualContext.layoutConstraints).length > 0) {
            const constraints = Object.entries(info.visualContext.layoutConstraints)
                .map(([prop, val]) => `${prop}: ${val}`)
                .join(", ");
            html += `
        <div class="hoversource-section">
          <span class="hoversource-label">Layout: </span>
          <span class="hoversource-value">${escapeHtml(constraints)}</span>
        </div>
      `;
        }
        return html;
    }
    renderParentEffects(info) {
        if (!info.visualContext || info.visualContext.parentEffects.length === 0) {
            return "";
        }
        const effectsHtml = info.visualContext.parentEffects
            .map((fx, idx) => {
            const classStr = fx.classList.length > 0 ? `.${fx.classList.join(".")}` : "";
            let originLabel = "";
            if (info.staticMetadata?.classOrigins) {
                for (const cls of fx.classList) {
                    const origin = info.staticMetadata.classOrigins[cls];
                    if (origin) {
                        const fileBase = origin.file.split("/").pop();
                        originLabel = ` <span style="color: #6b7280; font-size: 9px;">[${escapeHtml(fileBase)}:${escapeHtml(origin.line)}]</span>`;
                        break;
                    }
                }
            }
            const isVisual = fx.property === "mask-image" || fx.property === "clip-path" || fx.property.startsWith("overflow");
            const cursorStyle = isVisual ? "cursor: pointer;" : "cursor: default;";
            const hoverClass = isVisual ? " hoversource-parent-item" : "";
            return `<div class="hoversource-stack-item${hoverClass}" data-index="${idx}" style="${cursorStyle}">${escapeHtml(fx.tagName)}${escapeHtml(classStr)}${originLabel} ➔ ${escapeHtml(fx.property)}: ${escapeHtml(fx.value)}</div>`;
        })
            .join("");
        return `
      <div class="hoversource-section">
        <span class="hoversource-label">Parent Styles: </span>
        <div class="hoversource-stack">
          ${effectsHtml}
        </div>
      </div>
    `;
    }
    renderStaticMetadata(info) {
        if (!info.staticMetadata)
            return "";
        let html = "";
        if (info.staticMetadata.comments && info.staticMetadata.comments.length > 0) {
            const commentsHtml = info.staticMetadata.comments
                .map((c) => `<div class="hoversource-stack-item" style="color: #6b7280; font-style: italic;">${escapeHtml(c)}</div>`)
                .join("");
            html += `
        <div class="hoversource-section">
          <span class="hoversource-label">Source Comments: </span>
          <div class="hoversource-stack">
            ${commentsHtml}
          </div>
        </div>
      `;
        }
        if (info.staticMetadata.rawAttributes && Object.keys(info.staticMetadata.rawAttributes).length > 0) {
            const attrs = Object.entries(info.staticMetadata.rawAttributes)
                .map(([k, v]) => `${escapeHtml(k)}="${escapeHtml(v)}"`)
                .join(" ");
            html += `
        <div class="hoversource-section">
          <span class="hoversource-label">Source Attributes: </span>
          <span class="hoversource-value">${attrs}</span>
        </div>
      `;
        }
        return html;
    }
    renderDetailedTooltip(element, info, labels) {
        const { copyLabel, copyAllLabel, freezeLabel, minimalLabel, filterLabel, uiLabel, scrollLabel, dbLabel, modeLabel } = labels;
        const computed = globalThis.getComputedStyle(element);
        const shadow = computed.boxShadow;
        const animation = computed.animationName === "none" ? null : `${computed.animationName} ${computed.animationDuration}`;
        const stack = [];
        let current = element;
        while (current && stack.length < 5) {
            const elInfo = this.resolver.resolve(current);
            if (elInfo?.componentName) {
                stack.push(elInfo.componentName);
            }
            else {
                const classStr = current.className && typeof current.className === 'string' ? `.${Array.from(current.classList).join(".")}` : "";
                stack.push(`${current.tagName.toLowerCase()}${classStr}`);
            }
            current = current.parentElement;
        }
        let html = this.renderBasicStats(element, info, computed);
        html += this.renderVisualDetails(shadow, animation, info);
        html += this.renderParentEffects(info);
        html += this.renderStaticMetadata(info);
        const hintText = `Press ${copyLabel} to copy | ${copyAllLabel} to copy all | ${freezeLabel} to ${this.isFrozen ? "Unfreeze" : "Freeze"} | ${minimalLabel} for Minimal | ${filterLabel} for Filters | ${uiLabel} to Hide/Show | ${scrollLabel} for Layers | ${dbLabel} for Config | ${modeLabel} to Switch Mode`;
        const hintHtml = hintText.split("|").map(part => `<span style="white-space: nowrap;">${escapeHtml(part.trim())}</span>`).join(" | ");
        let vueHint = "";
        if (info.framework === "Vue" && !info.lineNumber) {
            vueHint = `
        <div class="hoversource-section" style="font-style: italic; color: #10b981; font-size: 9px; margin-top: 4px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 4px;">
          Tip: Run 'hs install --vue' to enable line/column targeting.
        </div>
      `;
        }
        html += `
      <div class="hoversource-section">
        <span class="hoversource-label">Stack: </span>
        <div class="hoversource-stack">
          ${stack.map(item => `<div class="hoversource-stack-item">${escapeHtml(item)}</div>`).join('')}
        </div>
      </div>
      ${vueHint}
      <div class="hoversource-shortcut-hint">
        ${hintHtml}
      </div>
    `;
        return html;
    }
    renderTooltip(e) {
        if (!this.currentElement || !this.currentSourceInfo)
            return;
        const element = this.currentElement;
        const info = this.currentSourceInfo;
        const config = this.controller.getConfig();
        const shortcuts = config?.shortcuts;
        const isMac = isMacPlatform();
        const copyLabel = formatShortcutLabel(shortcuts?.copyMetadata ?? DEFAULT_SHORTCUTS.copyMetadata, isMac);
        const copyAllLabel = formatShortcutLabel(shortcuts?.copyAllLayers ?? DEFAULT_SHORTCUTS.copyAllLayers, isMac);
        const minimalLabel = formatShortcutLabel(shortcuts?.toggleMinimal ?? DEFAULT_SHORTCUTS.toggleMinimal, isMac);
        const freezeLabel = formatShortcutLabel(shortcuts?.toggleFreeze ?? DEFAULT_SHORTCUTS.toggleFreeze, isMac);
        const filterLabel = formatShortcutLabel(shortcuts?.toggleFilterPanel ?? DEFAULT_SHORTCUTS.toggleFilterPanel, isMac);
        const uiLabel = formatShortcutLabel(shortcuts?.toggleUI ?? DEFAULT_SHORTCUTS.toggleUI, isMac);
        const dbLabel = formatShortcutLabel(shortcuts?.openDashboard ?? DEFAULT_SHORTCUTS.openDashboard, isMac);
        const modeLabel = formatShortcutLabel(shortcuts?.toggleMode ?? DEFAULT_SHORTCUTS.toggleMode, isMac);
        const scrollModLabel = formatModifierLabel(this.layerScrollModifiers, isMac);
        const scrollLabel = scrollModLabel ? `${scrollModLabel}+Scroll` : "Scroll";
        // Build layer column (always rendered, even for a single layer)
        const topLayerSvg = `<svg viewBox="64 60 512 260" width="18" height="9" style="display:block"><path class="hs-layer-shape" d="M296.5 69.2C311.4 62.3 328.6 62.3 343.5 69.2L562.1 170.2C570.6 174.1 576 182.6 576 192C576 201.4 570.6 209.9 562.1 213.8L343.5 314.8C328.6 321.7 311.4 321.7 296.5 314.8L77.9 213.8C69.4 209.8 64 201.3 64 192C64 182.7 69.4 174.1 77.9 170.2L296.5 69.2z" /></svg>`;
        const chevronLayerSvg = `<svg viewBox="64 60 512 260" width="18" height="9" style="display:block"><path class="hs-layer-shape" d="M112.1 154.4L276.4 230.3C304.1 243.1 336 243.1 363.7 230.3L528 154.4L562.1 170.2C570.6 174.1 576 182.6 576 192C576 201.4 570.6 209.9 562.1 213.8L343.5 314.8C328.6 321.7 311.4 321.7 296.5 314.8L77.9 213.8C69.4 209.8 64 201.3 64 192C64 182.7 69.4 174.1 77.9 170.2L112.1 154.4z" /></svg>`;
        const layerDots = this.layerStack.map((el, i) => {
            const isActive = i === this.activeLayerIndex;
            const tag = el.tagName.toLowerCase();
            const cls = Array.from(el.classList)
                .filter((c) => !c.startsWith("hoversource") && !c.startsWith("hs-"))
                .slice(0, 2).join(".");
            const label = cls ? `${tag}.${cls}` : tag;
            const zIndex = this.layerStack.length - i;
            const svgContent = i === 0 ? topLayerSvg : chevronLayerSvg;
            return `<div class="hs-layer-dot${isActive ? " hs-layer-dot--active" : ""}" style="z-index: ${zIndex}" title="Layer ${i + 1}: ${escapeHtml(label)}">${svgContent}</div>`;
        }).join("");
        const layerHint = this.layerStack.length > 1 ? `<div class="hs-layer-hint">${escapeHtml(scrollLabel)}</div>` : "";
        const layerColumnHtml = `<div class="hs-layer-column">${layerDots}${layerHint}</div>`;
        const labels = { copyLabel, copyAllLabel, freezeLabel, minimalLabel, filterLabel, uiLabel, scrollLabel, dbLabel, modeLabel };
        const innerHtml = this.minimalMode
            ? this.renderMinimalTooltip(element, info, labels)
            : this.renderDetailedTooltip(element, info, labels);
        const html = `<div class="hs-tooltip-content-wrapper"><div style="flex:1;min-width:0">${innerHtml}</div>${layerColumnHtml}</div>`;
        this.controller.drawTooltip(html, e);
        const tooltipBox = this.controller.tooltipBox;
        if (tooltipBox) {
            const parentItems = tooltipBox.querySelectorAll(".hoversource-parent-item");
            const drawDefaultHighlights = () => {
                this.controller.clearParentHighlights();
                parentItems.forEach((item) => {
                    const idxStr = item.dataset.index;
                    if (idxStr !== undefined) {
                        const idx = Number.parseInt(idxStr, 10);
                        const fx = info.visualContext?.parentEffects[idx];
                        const shouldHighlight = fx?.element && (fx.property === "mask-image" || fx.property === "clip-path");
                        if (shouldHighlight) {
                            const rowRect = item.getBoundingClientRect();
                            this.controller.drawParentHighlight(fx, rowRect);
                            item.classList.add("hs-parent-active");
                        }
                        else {
                            item.classList.remove("hs-parent-active");
                        }
                    }
                });
            };
            // Draw defaults on initial render
            drawDefaultHighlights();
            parentItems.forEach((item) => {
                item.addEventListener("mouseenter", () => {
                    const idxStr = item.dataset.index;
                    if (idxStr !== undefined) {
                        const idx = Number.parseInt(idxStr, 10);
                        const fx = info.visualContext?.parentEffects[idx];
                        if (fx?.element) {
                            const rowRect = item.getBoundingClientRect();
                            // Clear active class from all rows
                            parentItems.forEach(el => el.classList.remove("hs-parent-active"));
                            // Add to this row
                            item.classList.add("hs-parent-active");
                            this.controller.clearParentHighlights();
                            this.controller.drawParentHighlight(fx, rowRect);
                        }
                    }
                });
                item.addEventListener("mouseleave", () => {
                    drawDefaultHighlights();
                });
            });
        }
    }
    formatCoord(rawPath, line, column, projectRoot, onStripped) {
        const res = formatSourceLocation(rawPath, line, column, projectRoot);
        if (res.stripped)
            onStripped();
        return res.text;
    }
    collectUniqueOriginLabels(classList, classOrigins, projectRoot, onStripped) {
        if (!classOrigins)
            return [];
        const seen = new Set();
        const origins = [];
        for (const cls of classList) {
            const origin = classOrigins[cls];
            if (!origin?.file)
                continue;
            const coord = this.formatCoord(origin.file, origin.line, origin.column, projectRoot, onStripped);
            if (!seen.has(coord)) {
                seen.add(coord);
                origins.push(coord);
            }
        }
        return origins;
    }
    formatSelectorLabel(tagName, classList, classOrigins, projectRoot, onStripped) {
        const classStr = classList.length > 0 ? `.${classList.join(".")}` : "";
        const selector = `${tagName}${classStr}`;
        const origins = this.collectUniqueOriginLabels(classList, classOrigins, projectRoot, onStripped);
        return origins.length > 0 ? `${selector} [${origins.join(", ")}]` : selector;
    }
    formatParentStyles(parentEffects, classOrigins, projectRoot, onStripped, seenParentKeys) {
        const grouped = new Map();
        for (const fx of parentEffects) {
            const classStr = fx.classList.length > 0 ? `.${fx.classList.join(".")}` : "";
            const selector = `${fx.tagName}${classStr}`;
            let group = grouped.get(selector);
            if (!group) {
                group = { selector, classList: fx.classList, props: [] };
                grouped.set(selector, group);
            }
            group.props.push([fx.property, fx.value]);
        }
        const lines = [];
        for (const group of grouped.values()) {
            const collapsed = collapseOverflowPairs(group.props);
            const propText = collapsed.map(([k, v]) => `${k}: ${v}`).join("; ");
            const origins = this.collectUniqueOriginLabels(group.classList, classOrigins, projectRoot, onStripped);
            const originBracket = origins.length > 0 ? ` [${origins[0]}]` : "";
            const dedupeKey = `${group.selector}${originBracket}:${propText}`;
            if (seenParentKeys) {
                if (seenParentKeys.has(dedupeKey))
                    continue;
                seenParentKeys.add(dedupeKey);
            }
            lines.push(`- ${group.selector}${originBracket}: ${propText}`);
        }
        return lines.join("\n");
    }
    formatLayoutConstraints(entries) {
        const collapsed = collapseOverflowPairs(entries);
        if (collapsed.length === 0)
            return "";
        const pairsText = collapsed.map(([k, v]) => `${k}: ${v}`).join("; ");
        return `Layout: ${pairsText}`;
    }
    formatSourceComments(comments) {
        if (comments.length === 1 && !comments[0].includes("\n")) {
            return `Comments: ${comments[0]}`;
        }
        const bulletLines = comments.map((c) => `- ${c}`).join("\n");
        return `Comments:\n${bulletLines}`;
    }
    formatSourceAttributes(rawAttributes) {
        const pairs = Object.entries(rawAttributes).map(([k, v]) => `${k}="${v}"`);
        return `Attrs: ${pairs.join(" ")}`;
    }
    formatElementMetadata(element, info, options) {
        const computed = globalThis.getComputedStyle(element);
        const projectRoot = this.controller.getProjectRoot?.() ?? null;
        let anyStripped = false;
        const markStripped = () => {
            anyStripped = true;
            options?.onPathStripped?.();
        };
        const data = {
            framework: info.framework,
            component: info.componentName || element.tagName.toLowerCase(),
            file: info.fileName,
            line: info.lineNumber,
            column: info.columnNumber,
            dimensions: `${element.offsetWidth}x${element.offsetHeight}`,
            styles: {
                color: computed.color,
                backgroundColor: computed.backgroundColor,
                boxShadow: computed.boxShadow,
                margin: computed.margin,
                padding: computed.padding,
                display: computed.display,
                flexDirection: computed.flexDirection
            }
        };
        const tagName = element.tagName.toLowerCase();
        const classList = Array.from(element.classList).filter((c) => !c.startsWith("hoversource") && !c.startsWith("hs-"));
        const selectorLabel = this.formatSelectorLabel(tagName, classList, info.staticMetadata?.classOrigins, projectRoot, markStripped);
        const directionStr = data.styles.display === "flex" ? ` (direction: ${data.styles.flexDirection})` : "";
        const config = this.controller.getConfig();
        const filters = config?.metadataFilter?.filters?.component;
        const isChecked = (key) => filters ? (filters[key] !== false) : true;
        const lines = [];
        const showComp = isChecked("componentName");
        const showFw = isChecked("framework");
        const showDims = isChecked("dimensions");
        const showLayout = isChecked("layoutConstraints");
        if (showComp && showFw && data.framework) {
            lines.push(`Component: ${data.component} (${data.framework})`);
        }
        else if (showComp) {
            lines.push(`Component: ${data.component}`);
        }
        else if (showFw) {
            lines.push(`Framework: ${data.framework}`);
        }
        if (isChecked("filePath")) {
            const fileText = data.file
                ? this.formatCoord(data.file, data.line, data.column, projectRoot, markStripped)
                : "Unknown";
            lines.push(`File: ${fileText}`);
        }
        if (isChecked("elementSelector")) {
            lines.push(`Element: ${selectorLabel}`);
        }
        const rawLayoutEntries = Object.entries(info.visualContext?.layoutConstraints ?? {});
        const remainingLayoutEntries = [];
        let clientSize;
        let scrollSize;
        for (const [k, v] of rawLayoutEntries) {
            if (showDims && showLayout && k === "client-size") {
                clientSize = String(v);
            }
            else if (showDims && showLayout && k === "scroll-size") {
                scrollSize = String(v);
            }
            else {
                remainingLayoutEntries.push([k, String(v)]);
            }
        }
        if (showDims) {
            const sizeParts = [];
            if (clientSize && clientSize !== data.dimensions) {
                sizeParts.push(`client: ${clientSize}`);
            }
            if (scrollSize) {
                sizeParts.push(`scroll: ${scrollSize}`);
            }
            const sizeSuffix = sizeParts.length > 0 ? ` (${sizeParts.join(", ")})` : "";
            lines.push(`Size: ${data.dimensions}${sizeSuffix}`);
        }
        if (isChecked("keyStyles")) {
            lines.push(`Styles: display: ${data.styles.display}${directionStr}; color: ${data.styles.color}; bg: ${data.styles.backgroundColor}; shadow: ${data.styles.boxShadow}; margin: ${data.styles.margin}; padding: ${data.styles.padding}`);
        }
        if (showLayout && remainingLayoutEntries.length > 0) {
            const layoutLine = this.formatLayoutConstraints(remainingLayoutEntries);
            if (layoutLine)
                lines.push(layoutLine);
        }
        if (info.visualContext && isChecked("parentStyles") && info.visualContext.parentEffects.length > 0) {
            const parentList = this.formatParentStyles(info.visualContext.parentEffects, info.staticMetadata?.classOrigins, projectRoot, markStripped, options?.seenParentKeys);
            if (parentList) {
                lines.push(`Parents:\n${parentList}`);
            }
        }
        if (info.staticMetadata) {
            if (isChecked("sourceComments") && info.staticMetadata.comments?.length > 0) {
                lines.push(this.formatSourceComments(info.staticMetadata.comments));
            }
            if (isChecked("sourceAttributes") && info.staticMetadata.rawAttributes && Object.keys(info.staticMetadata.rawAttributes).length > 0) {
                lines.push(this.formatSourceAttributes(info.staticMetadata.rawAttributes));
            }
        }
        const body = lines.filter(Boolean).join("\n");
        return options?.omitRootHeader ? body : prependRootHeader(body, projectRoot, anyStripped);
    }
    copyMetadata() {
        if (!this.currentSourceInfo || !this.currentElement)
            return;
        const text = this.formatElementMetadata(this.currentElement, this.currentSourceInfo);
        this.controller.copyToClipboard(text)?.catch((err) => {
            console.warn("[HoverSource] Clipboard copy failed:", err);
        });
    }
    getElementAttributes(elNode) {
        const attrs = [];
        if (elNode.id) {
            attrs.push(`id="${elNode.id}"`);
        }
        if (elNode.className && typeof elNode.className === "string") {
            const classes = Array.from(elNode.classList).filter(c => !c.startsWith("hoversource") && !c.startsWith("hs-"));
            if (classes.length > 0) {
                attrs.push(`class="${classes.join(" ")}"`);
            }
        }
        const href = elNode.getAttribute("href");
        if (href) {
            attrs.push(`href="${href}"`);
        }
        return attrs;
    }
    formatMinifiedHtmlNode(node, indent) {
        if (node.nodeType === 3) { // Text node
            const text = node.nodeValue?.trim();
            return text ? `${indent}...` : "";
        }
        if (node.nodeType === 1) { // Element node
            const elNode = node;
            const tagName = elNode.tagName.toLowerCase();
            const attrs = this.getElementAttributes(elNode);
            const attrStr = attrs.length > 0 ? " " + attrs.join(" ") : "";
            const children = Array.from(elNode.childNodes);
            if (children.length === 0) {
                return `${indent}<${tagName}${attrStr}></${tagName}>`;
            }
            const childStrings = children
                .map(c => this.formatMinifiedHtmlNode(c, indent + "  "))
                .filter(s => s !== "");
            if (childStrings.length === 0) {
                return `${indent}<${tagName}${attrStr}></${tagName}>`;
            }
            return `${indent}<${tagName}${attrStr}>\n${childStrings.join("\n")}\n${indent}</${tagName}>`;
        }
        return "";
    }
    getMinifiedHTML(el) {
        const clone = el.cloneNode(true);
        // Remove HoverSource containers or elements if any inside the clone
        const hsEls = clone.querySelectorAll('#hoversource-host, .hoversource-container, [class^="hs-"]');
        hsEls.forEach(e => e.remove());
        return this.formatMinifiedHtmlNode(clone, "");
    }
    getTargetHTMLToCopy(el) {
        const parent = el.parentElement;
        if (parent && parent !== document.body && parent !== document.documentElement) {
            const parentInfo = this.resolver.resolve(parent);
            const isParentCustomComponent = !!parentInfo?.componentName && parentInfo.framework !== "Unknown";
            if (!isParentCustomComponent && parent.children.length <= 5) {
                const leafTags = ["input", "button", "img", "svg", "span", "i", "a", "label"];
                if (leafTags.includes(el.tagName.toLowerCase()) || el.children.length === 0) {
                    return parent;
                }
            }
        }
        return el;
    }
    copyAllLayers() {
        if (this.layerStack.length === 0)
            return;
        const config = this.controller.getConfig();
        const projectRoot = this.controller.getProjectRoot?.() ?? null;
        const filters = config?.metadataFilter?.filters?.layer;
        const isChecked = (key) => filters ? (filters[key] !== false) : true;
        const seenParentKeys = new Set();
        let anyStripped = false;
        const sections = [];
        if (isChecked("layerSummary")) {
            sections.push(`Layers (${this.layerStack.length}, leaf->root):`);
        }
        this.layerStack.forEach((el, index) => {
            const isLeaf = index === 0;
            if (isLeaf && !isChecked("layer1"))
                return;
            if (!isLeaf && !isChecked("layer2"))
                return;
            let info;
            if (el === this.currentElement && this.currentSourceInfo) {
                info = this.currentSourceInfo;
            }
            else {
                info = this.resolver.resolve(el) || {
                    componentName: el.tagName.toLowerCase(),
                    tagName: el.tagName.toLowerCase(),
                    framework: "Unknown",
                    fileName: "",
                    lineNumber: 0,
                    columnNumber: 0,
                    classList: Array.from(el.classList),
                    visualContext: null,
                    staticMetadata: null
                };
                info.visualContext = inspectVisualContext(el);
            }
            const layerNum = index + 1;
            const totalLayers = this.layerStack.length;
            const heading = `## Layer ${layerNum}/${totalLayers}: ${info.componentName || el.tagName.toLowerCase()} (${el.tagName.toLowerCase()})`;
            const layerBody = this.formatElementMetadata(el, info, {
                seenParentKeys,
                omitRootHeader: true,
                onPathStripped: () => {
                    anyStripped = true;
                },
            });
            sections.push(layerBody ? `${heading}\n${layerBody}` : heading);
        });
        if (isChecked("htmlStructure")) {
            const activeEl = this.layerStack[this.activeLayerIndex] || this.layerStack[0];
            if (activeEl) {
                const targetElToCopy = this.getTargetHTMLToCopy(activeEl);
                const label = targetElToCopy === activeEl ? `Layer ${this.activeLayerIndex + 1}` : `Layer ${this.activeLayerIndex + 1} with siblings`;
                sections.push(`HTML (${label}):\n\`\`\`html\n${this.getMinifiedHTML(targetElToCopy)}\n\`\`\``);
            }
        }
        const fullText = prependRootHeader(sections.join("\n\n"), projectRoot, anyStripped);
        this.controller.copyToClipboard(fullText.trim())?.catch((err) => {
            console.warn("[HoverSource] Clipboard copy failed:", err);
        });
    }
}
