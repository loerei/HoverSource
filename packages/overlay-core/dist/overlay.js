import { setupVanillaMonkeyPatch } from "./vanillaPatch.js";
setupVanillaMonkeyPatch();
import { InspectorAdapter } from "./modes/InspectorAdapter.js";
import { DesignAdapter } from "./modes/DesignAdapter.js";
import { companionRequestJson, createCompanionConfigEventSource } from "./companionTransport.js";
import { waitForDomBody } from "./domReady.js";
import { initInspectorMutationObserver, disconnectInspectorMutationObserver } from "./inspector.js";
import { createSafeFragmentFromHtml, setElementContentSafely, el } from "./safeDom.js";
import { DEFAULT_SHORTCUTS, DEFAULT_LAYER_SCROLL_MODIFIERS, matchShortcut } from "./shortcuts.js";
export { waitForDomBody };
const BUILTIN_FILTER_PRESETS_FALLBACK = {
    full: {
        component: {
            componentName: true,
            elementSelector: true,
            filePath: true,
            framework: true,
            dimensions: true,
            keyStyles: true,
            parentStyles: true,
            layoutConstraints: true,
            sourceComments: true,
            sourceAttributes: true,
        },
        layer: { layerSummary: true, layer1: true, layer2: true, htmlStructure: true },
        design: {
            compInfo: true,
            horizontalAnchor: true,
            verticalAnchor: true,
            layoutContext: true,
            suggestedCss: true,
            sourceFiles: true,
            aiInstructions: true,
        },
    },
    "source-locate": {
        component: {
            componentName: true,
            elementSelector: true,
            filePath: true,
            framework: true,
            dimensions: false,
            keyStyles: false,
            parentStyles: false,
            layoutConstraints: false,
            sourceComments: false,
            sourceAttributes: false,
        },
        layer: { layerSummary: true, layer1: true, layer2: false, htmlStructure: false },
        design: {
            compInfo: true,
            horizontalAnchor: false,
            verticalAnchor: false,
            layoutContext: false,
            suggestedCss: false,
            sourceFiles: true,
            aiInstructions: false,
        },
    },
    "layout-styles": {
        component: {
            componentName: true,
            elementSelector: true,
            filePath: true,
            framework: false,
            dimensions: true,
            keyStyles: true,
            parentStyles: true,
            layoutConstraints: true,
            sourceComments: false,
            sourceAttributes: false,
        },
        layer: { layerSummary: true, layer1: true, layer2: true, htmlStructure: true },
        design: {
            compInfo: true,
            horizontalAnchor: true,
            verticalAnchor: true,
            layoutContext: true,
            suggestedCss: true,
            sourceFiles: false,
            aiInstructions: false,
        },
    },
    minimal: {
        component: {
            componentName: true,
            elementSelector: true,
            filePath: true,
            framework: false,
            dimensions: false,
            keyStyles: false,
            parentStyles: false,
            layoutConstraints: false,
            sourceComments: false,
            sourceAttributes: false,
        },
        layer: { layerSummary: true, layer1: false, layer2: false, htmlStructure: false },
        design: {
            compInfo: true,
            horizontalAnchor: false,
            verticalAnchor: false,
            layoutContext: false,
            suggestedCss: false,
            sourceFiles: true,
            aiInstructions: false,
        },
    },
};
export class OverlayEngine {
    static launchEpoch = 0;
    static activeInstance = null;
    static activeLaunchPromise = null;
    config = null;
    currentProject = null;
    shadowHost = null;
    shadowRoot = null;
    container = null;
    outlineBox = null;
    tooltipBox = null;
    filterPanel = null;
    isFilterPanelVisible = false;
    currentMetadataTypeIndex = 0;
    filterSaveTarget = "local";
    filterPresetsCatalog = null;
    isSaveFilterPresetOpen = false;
    savePresetError = null;
    filterSaveError = null;
    filterSaveWarning = null;
    retryLastFilterSave = null;
    configSaveSeq = 0;
    pendingSaveCount = 0;
    activeDragCleanup = null;
    parentHighlightElements = [];
    uiVisible = true;
    isFrozen = false;
    freezeStyle = null;
    freezeShadowStyle = null;
    launchAbortController = null;
    configEventSource = null;
    shortcutsAttached = false;
    modeActivated = false;
    listenersAttached = false;
    isDestroyed = false;
    copyHintTimer = null;
    copyHintTarget = null;
    copyHintOriginalNodes = null;
    inspectorMode = new InspectorAdapter();
    designMode = new DesignAdapter();
    activeMode = this.inspectorMode;
    constructor() { }
    static async launch(options) {
        const epoch = ++OverlayEngine.launchEpoch;
        const prevInstance = OverlayEngine.activeInstance;
        const prevPromise = OverlayEngine.activeLaunchPromise;
        OverlayEngine.activeInstance = null;
        OverlayEngine.activeLaunchPromise = null;
        prevInstance?.launchAbortController?.abort();
        prevInstance?.destroy();
        let currentPromise;
        currentPromise = (async () => {
            try {
                if (prevPromise) {
                    const prior = await prevPromise.catch(() => null);
                    prior?.destroy();
                }
                if (OverlayEngine.launchEpoch !== epoch) {
                    return null;
                }
                const engine = new OverlayEngine();
                OverlayEngine.activeInstance = engine;
                try {
                    await engine.init(options);
                }
                catch (err) {
                    engine.destroy();
                    throw err;
                }
                if (OverlayEngine.launchEpoch !== epoch) {
                    engine.destroy();
                    return null;
                }
                return engine.isDestroyed ? null : engine;
            }
            finally {
                if (OverlayEngine.activeLaunchPromise === currentPromise) {
                    OverlayEngine.activeLaunchPromise = null;
                }
            }
        })();
        OverlayEngine.activeLaunchPromise = currentPromise;
        return currentPromise;
    }
    static async destroyActive() {
        ++OverlayEngine.launchEpoch;
        const inst = OverlayEngine.activeInstance;
        const pending = OverlayEngine.activeLaunchPromise;
        OverlayEngine.activeInstance = null;
        OverlayEngine.activeLaunchPromise = null;
        inst?.launchAbortController?.abort();
        inst?.destroy();
        if (pending) {
            const resolved = await pending.catch(() => null);
            resolved?.destroy();
        }
    }
    handleWindowMessage = (e) => {
        if (e.origin === globalThis.location.origin &&
            e.source === globalThis &&
            e.data?.type === "HOVERSOURCE_CONFIG_CHANGED") {
            this.handleConfigUpdate(e.data.config);
        }
    };
    async init(options) {
        this.launchAbortController = new AbortController();
        await this.loadConfig(options?.configTimeoutMs ?? 2000, this.launchAbortController.signal);
        if (this.isDestroyed)
            return;
        const bodyReady = await waitForDomBody(options?.domReadyTimeoutMs, this.launchAbortController.signal);
        if (this.isDestroyed)
            return;
        if (!bodyReady) {
            console.warn("[HoverSource] Timed out waiting for document.body; skipping overlay UI mount.");
            return;
        }
        void initInspectorMutationObserver(options?.domReadyTimeoutMs, this.launchAbortController.signal);
        this.createUI();
        this.initStyles();
        this.initShortcuts();
        this.activeMode.activate(this);
        this.modeActivated = true;
        globalThis.addEventListener("pointerover", this.handlePointerOver, { capture: true });
        globalThis.addEventListener("pointermove", this.handlePointerMove, { capture: true });
        globalThis.addEventListener("scroll", this.handleScroll, { capture: true, passive: true });
        globalThis.addEventListener("message", this.handleWindowMessage);
        this.listenersAttached = true;
        this.initConfigEventStream();
    }
    initConfigEventStream() {
        this.configEventSource = createCompanionConfigEventSource((parsed) => {
            if (!this.isDestroyed) {
                this.handleConfigUpdate(parsed);
            }
        });
    }
    handleConfigUpdate(newConfig) {
        console.log("[HoverSource] Live reloading config...", newConfig);
        if (this.pendingSaveCount === 0) {
            ++this.configSaveSeq;
            this.filterSaveError = null;
            this.filterSaveWarning = null;
            this.retryLastFilterSave = null;
            this.config = newConfig;
        }
        const oldStyle = this.shadowRoot?.getElementById?.("hoversource-styles") ??
            this.shadowRoot?.querySelector("#hoversource-styles") ??
            document.getElementById("hoversource-styles");
        if (oldStyle)
            oldStyle.remove();
        this.initStyles();
        this.activeMode.onConfigUpdate(this.config);
        if (this.isFilterPanelVisible || this.filterPresetsCatalog !== null) {
            void this.refreshFilterPresets();
        }
        if (this.isFilterPanelVisible) {
            this.renderFilterPanel();
        }
    }
    async refreshFilterPresets() {
        try {
            const data = await companionRequestJson("/filter-presets", {
                timeoutMs: 1500,
                signal: this.launchAbortController?.signal,
            });
            if (data?.presets && typeof data.presets === "object") {
                this.filterPresetsCatalog = {
                    presets: data.presets,
                    sources: data.sources && typeof data.sources === "object" ? data.sources : {},
                };
                if (this.isFilterPanelVisible) {
                    this.renderFilterPanel();
                }
            }
        }
        catch {
            // Fall back cleanly to built-in catalog when companion endpoint is unavailable
        }
    }
    async loadConfig(timeoutMs = 2000, signal) {
        try {
            const data = await companionRequestJson("/config", { timeoutMs, signal });
            if (data?.config) {
                this.config = data.config;
                this.currentProject =
                    typeof data.currentProject === "string" && data.currentProject.trim().length > 0
                        ? data.currentProject.trim()
                        : null;
                console.log("[HoverSource] Configuration loaded from companion server:", this.config);
                return;
            }
        }
        catch (e) {
            if (!signal?.aborted) {
                console.warn("[HoverSource] Failed to fetch config, falling back to defaults", e);
            }
        }
        this.config = {
            theme: "dark",
            minimalModeByDefault: false,
            snappingThreshold: 15,
            desnappingThreshold: 15,
            maxTraversalDepth: 32,
            shortcuts: {
                toggleUI: { ...DEFAULT_SHORTCUTS.toggleUI },
                toggleMinimal: { ...DEFAULT_SHORTCUTS.toggleMinimal },
                toggleFreeze: { ...DEFAULT_SHORTCUTS.toggleFreeze },
                copyMetadata: { ...DEFAULT_SHORTCUTS.copyMetadata },
                copyAllLayers: { ...DEFAULT_SHORTCUTS.copyAllLayers },
                openDashboard: { ...DEFAULT_SHORTCUTS.openDashboard },
                toggleMode: { ...DEFAULT_SHORTCUTS.toggleMode },
                toggleFilterPanel: { ...DEFAULT_SHORTCUTS.toggleFilterPanel }
            },
            layerPickerScroll: { ...DEFAULT_LAYER_SCROLL_MODIFIERS }
        };
    }
    initStyles() {
        const isLightTheme = this.config?.theme === "light" ||
            (this.config?.theme === "system" && !globalThis.matchMedia("(prefers-color-scheme: dark)").matches);
        const colors = isLightTheme
            ? {
                tooltipBg: "rgba(255, 255, 255, 0.96)",
                tooltipBorder: "rgba(0, 0, 0, 0.15)",
                tooltipText: "#1f2937",
                borderSep: "rgba(0, 0, 0, 0.1)",
                labelColor: "#6b7280",
                stackText: "#374151",
                stackBg: "rgba(0, 0, 0, 0.05)",
                layerShapeFill: "#e5e7eb",
                layerShapeStroke: "rgba(0,0,0,0.35)",
                layerShapeHoverFill: "#d1d5db",
                layerShapeHoverStroke: "rgba(0,0,0,0.6)",
                layerHintColor: "#9ca3af",
                panelBorder: "rgba(37, 99, 235, 0.3)",
                panelGlow: "rgba(37, 99, 235, 0.2)",
                navBg: "rgba(0, 0, 0, 0.05)",
                navHoverBg: "rgba(0, 0, 0, 0.1)",
                accent: "#2563eb",
                accentGlow: "rgba(37, 99, 235, 0.4)",
                accentHover: "#3b82f6",
                rowHoverBg: "rgba(0, 0, 0, 0.02)",
            }
            : {
                tooltipBg: "rgba(18, 18, 18, 0.95)",
                tooltipBorder: "rgba(255, 255, 255, 0.15)",
                tooltipText: "#f3f4f6",
                borderSep: "rgba(255, 255, 255, 0.1)",
                labelColor: "#9ca3af",
                stackText: "#e5e7eb",
                stackBg: "rgba(255, 255, 255, 0.05)",
                layerShapeFill: "#262626",
                layerShapeStroke: "rgba(255,255,255,0.5)",
                layerShapeHoverFill: "#3f3f46",
                layerShapeHoverStroke: "rgba(255,255,255,0.7)",
                layerHintColor: "#6b7280",
                panelBorder: "rgba(59, 130, 246, 0.3)",
                panelGlow: "rgba(59, 130, 246, 0.2)",
                navBg: "rgba(255, 255, 255, 0.08)",
                navHoverBg: "rgba(255, 255, 255, 0.15)",
                accent: "#3b82f6",
                accentGlow: "rgba(59, 130, 246, 0.4)",
                accentHover: "#60a5fa",
                rowHoverBg: "rgba(255, 255, 255, 0.02)",
            };
        const style = document.createElement("style");
        style.id = "hoversource-styles";
        style.textContent = `
      :host {
        all: initial;
        display: block;
        position: fixed;
        top: 0;
        left: 0;
        width: 0;
        height: 0;
        pointer-events: none;
        z-index: 2147483647;
      }
      .hoversource-container {
        position: fixed;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
        pointer-events: none;
        z-index: 999999;
        font-family: system-ui, -apple-system, sans-serif;
      }
      .hoversource-outline {
        position: absolute;
        border: 2px dashed #3b82f6;
        background-color: rgba(59, 130, 246, 0.1);
        transition: all 0.05s ease-out;
        pointer-events: none;
        box-sizing: border-box;
      }
      .hoversource-parent-outline {
        position: absolute;
        border: 2px dashed #a855f7;
        background-color: rgba(168, 85, 247, 0.05);
        pointer-events: none;
        box-sizing: border-box;
        z-index: 999998;
      }
      .hoversource-parent-svg {
        position: absolute;
        top: 0;
        left: 0;
        width: 100vw;
        height: 100vh;
        pointer-events: none;
        z-index: 1000001;
      }
      .hoversource-leader-line {
        stroke: #a855f7;
        stroke-width: 1.5;
        fill: none;
        stroke-dasharray: 2 2;
      }
      .hoversource-leader-dot {
        fill: #a855f7;
        stroke: #c084fc;
        stroke-width: 1.5;
      }
      .hoversource-parent-badge {
        position: absolute;
        background: #a855f7;
        color: #ffffff;
        font-size: 10px;
        font-family: monospace;
        font-weight: 600;
        padding: 4px 8px;
        border-radius: 4px;
        box-shadow: 0 4px 12px rgba(168, 85, 247, 0.35);
        pointer-events: auto;
        white-space: nowrap;
        z-index: 1000000;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .hoversource-parent-badge-title {
        border-bottom: 1px solid rgba(255, 255, 255, 0.3);
        padding-bottom: 1px;
        margin-bottom: 2px;
        font-weight: bold;
      }
      .hoversource-parent-badge-effect {
        font-size: 9px;
        color: #f3e8ff;
      }
      .hoversource-parent-item:hover {
        background: rgba(168, 85, 247, 0.15) !important;
        color: #c084fc !important;
      }
      .hoversource-parent-item.hs-parent-active {
        background: rgba(168, 85, 247, 0.25) !important;
        border: 1px dashed #c084fc !important;
        color: #ffffff !important;
        border-radius: 4px;
        padding-left: 6px;
        transition: all 0.15s ease;
      }
      .hoversource-tooltip {
        position: absolute;
        background: ${colors.tooltipBg};
        backdrop-filter: blur(8px);
        border: 1px solid ${colors.tooltipBorder};
        color: ${colors.tooltipText};
        padding: 12px;
        border-radius: 8px;
        font-size: 11px;
        max-width: 460px;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
        pointer-events: auto;
        z-index: 1000000;
        line-height: 1.4;
      }
      .hoversource-title {
        font-weight: bold;
        font-size: 13px;
        color: #3b82f6;
        margin-bottom: 6px;
        border-bottom: 1px solid ${colors.borderSep};
        padding-bottom: 4px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .hoversource-framework {
        font-size: 9px;
        background: #1e3a8a;
        color: #93c5fd;
        padding: 2px 6px;
        border-radius: 4px;
        text-transform: uppercase;
      }
      .hoversource-section { margin-top: 6px; }
      .hoversource-label { color: ${colors.labelColor}; font-weight: 500; }
      .hoversource-value { font-family: monospace; color: #10b981; word-break: break-all; }
      .hoversource-link { color: #2563eb; text-decoration: underline; cursor: pointer; }
      .hoversource-link:hover { color: #3b82f6; }
      .hoversource-stack { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
      .hoversource-stack-item {
        font-family: monospace;
        color: ${colors.stackText};
        background: ${colors.stackBg};
        padding: 2px 4px;
        border-radius: 3px;
      }
      .hs-layer-column {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0;
        padding-top: 4px;
        flex-shrink: 0;
      }
      .hs-layer-dot {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 12px;
        cursor: pointer;
        border-radius: 3px;
        position: relative;
        margin-top: -7px;
        transition: transform 0.12s, z-index 0.12s;
      }
      .hs-layer-dot:first-child {
        margin-top: 0;
      }
      .hs-layer-dot:hover {
        transform: translateY(-3px);
        z-index: 100 !important;
      }
      .hs-layer-dot svg {
        overflow: visible;
      }
      .hs-layer-shape {
        fill: ${colors.layerShapeFill};
        stroke: ${colors.layerShapeStroke};
        stroke-width: 1.5;
        transition: fill 0.12s, stroke 0.12s;
      }
      .hs-layer-dot:hover .hs-layer-shape {
        fill: ${colors.layerShapeHoverFill};
        stroke: ${colors.layerShapeHoverStroke};
      }
      .hs-layer-dot--active .hs-layer-shape {
        fill: #3b82f6;
        stroke: #60a5fa;
      }
      .hs-layer-dot--active:hover .hs-layer-shape {
        fill: #2563eb;
        stroke: #3b82f6;
      }
      .hs-layer-dot--active svg {
        filter: drop-shadow(0 1px 3px rgba(59, 130, 246, 0.4));
      }
      .hs-layer-hint {
        font-size: 8px;
        color: ${colors.layerHintColor};
        text-align: center;
        margin-top: 2px;
        white-space: nowrap;
      }
      .hs-tooltip-content-wrapper {
        display: flex;
        gap: 8px;
        align-items: flex-start;
      }
      .hoversource-tooltip.hs-tooltip-above .hs-tooltip-content-wrapper {
        align-items: flex-end;
      }
      .hoversource-shortcut-hint {
        margin-top: 8px;
        font-size: 9px;
        color: #6b7280;
        text-align: right;
        border-top: 1px dashed ${colors.borderSep};
        padding-top: 4px;
      }
      .hoversource-config-panel {
        position: fixed;
        width: 280px;
        max-height: calc(100vh - 24px);
        overflow-y: auto;
        background: ${colors.tooltipBg};
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid ${colors.panelBorder};
        color: ${colors.tooltipText};
        padding: 10px 12px;
        border-radius: 8px;
        box-shadow: 0 0 12px ${colors.panelGlow}, 0 8px 20px -5px rgba(0, 0, 0, 0.5);
        z-index: 1000000;
        user-select: none;
        box-sizing: border-box;
        pointer-events: auto;
      }
      .hoversource-config-panel .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 8px;
        border-bottom: 1px solid ${colors.borderSep};
        padding-bottom: 4px;
        cursor: move;
      }
      .hs-header-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .hoversource-config-panel .nav-btn {
        background: ${colors.navBg};
        border: 1px solid ${colors.borderSep};
        color: ${colors.tooltipText};
        cursor: pointer;
        font-size: 10px;
        padding: 1px 6px;
        border-radius: 3px;
        transition: all 0.2s ease;
      }
      .hoversource-config-panel .nav-btn:hover {
        background: ${colors.navHoverBg};
      }
      .hoversource-config-panel .title {
        font-weight: 700;
        font-size: 11.5px;
        color: ${colors.accent};
        text-shadow: 0 0 6px ${colors.accentGlow};
        letter-spacing: 0.02em;
      }
      .hoversource-config-panel table {
        width: 100%;
        border-collapse: collapse;
      }
      .hoversource-config-panel tr {
        transition: background-color 0.15s ease;
      }
      .hoversource-config-panel tr:hover {
        background-color: ${colors.rowHoverBg};
      }
      .hoversource-config-panel td {
        padding: 4px 0;
        font-size: 10.5px;
        vertical-align: middle;
      }
      .hoversource-config-panel td.label-col {
        color: ${colors.labelColor};
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .hoversource-config-panel tr:hover td.label-col {
        color: ${colors.tooltipText};
      }
      .hoversource-config-panel td.check-col {
        text-align: right;
        width: 24px;
      }
      .hoversource-config-panel .icon-wrapper {
        display: flex;
        align-items: center;
        justify-content: center;
        color: ${colors.accent};
        width: 12px;
        height: 12px;
        opacity: 0.75;
      }
      .hoversource-config-panel tr:hover .icon-wrapper {
        color: ${colors.accentHover};
      }
      .hoversource-config-panel tr.hs-row-disabled {
        opacity: 0.5;
      }
      .hoversource-config-panel input[type="checkbox"] {
        cursor: pointer;
        accent-color: ${colors.accent};
        width: 12px;
        height: 12px;
      }
      .hs-preset-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 8px;
      }
      .hs-preset-select,
      .hs-preset-input {
        flex: 1;
        min-width: 0;
        background: ${colors.navBg};
        border: 1px solid ${colors.borderSep};
        color: ${colors.tooltipText};
        border-radius: 4px;
        padding: 3px 6px;
        font-size: 10.5px;
        font-family: inherit;
        outline: none;
      }
      .hs-preset-select option {
        background: ${isLightTheme ? "#ffffff" : "#111827"};
        color: ${colors.tooltipText};
      }
      .hs-save-preset-form {
        margin-bottom: 8px;
        padding: 7px 8px;
        border: 1px solid ${colors.borderSep};
        background: ${colors.stackBg};
        border-radius: 6px;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .hs-save-preset-row {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .hs-save-status-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-top: 6px;
      }
      .hs-save-preset-error {
        font-size: 9.5px;
        color: #ef4444;
      }
      .hs-save-preset-warn {
        font-size: 9.5px;
        color: #f59e0b;
        margin-top: 6px;
      }
    `;
        if (this.shadowRoot) {
            this.shadowRoot.appendChild(style);
        }
        else if (this.container) {
            this.container.appendChild(style);
        }
        else if (document.head) {
            document.head.appendChild(style);
        }
    }
    createUI() {
        if (this.shadowHost || this.container || !document.body)
            return;
        this.shadowHost = document.createElement("div");
        this.shadowHost.id = "hoversource-host";
        this.shadowRoot = this.shadowHost.attachShadow({ mode: "open" });
        this.container = document.createElement("div");
        this.container.className = "hoversource-container";
        this.outlineBox = document.createElement("div");
        this.outlineBox.className = "hoversource-outline";
        this.outlineBox.style.display = "none";
        this.container.appendChild(this.outlineBox);
        this.tooltipBox = document.createElement("div");
        this.tooltipBox.className = "hoversource-tooltip";
        this.tooltipBox.style.display = "none";
        this.tooltipBox.addEventListener("click", (e) => {
            const target = e.target;
            const link = target?.closest?.("[data-hs-open-file]");
            if (!link)
                return;
            const file = link.dataset.hsOpenFile;
            if (!file)
                return;
            const line = Number.parseInt(link.dataset.hsOpenLine || "1", 10) || 1;
            const col = Number.parseInt(link.dataset.hsOpenCol || "1", 10) || 1;
            const tagName = link.dataset.hsOpenTag || "";
            const classList = link.dataset.hsOpenClasses || "";
            openFileInIde(file, line, col, tagName, classList);
        });
        this.container.appendChild(this.tooltipBox);
        this.filterPanel = document.createElement("div");
        this.filterPanel.className = "hoversource-config-panel";
        this.filterPanel.style.display = "none";
        this.container.appendChild(this.filterPanel);
        this.shadowRoot.appendChild(this.container);
        document.body.appendChild(this.shadowHost);
    }
    ensureUI() {
        if (!document.body)
            return;
        if (this.shadowHost && !document.body.contains(this.shadowHost)) {
            console.log("[HoverSource] Self-healing: Restored overlay container to DOM.");
            document.body.appendChild(this.shadowHost);
        }
    }
    initShortcuts() {
        globalThis.addEventListener("keydown", this.handleKeyDown);
        this.shortcutsAttached = true;
    }
    handleModeShortcuts(e, shortcuts) {
        const toggleModeShortcut = shortcuts.toggleMode ?? DEFAULT_SHORTCUTS.toggleMode;
        if (matchShortcut(e, shortcuts.openDashboard ?? DEFAULT_SHORTCUTS.openDashboard)) {
            e.preventDefault();
            console.log("[HoverSource] Shortcut matched: openDashboard");
            this.openDashboardInBrowser();
        }
        else if (matchShortcut(e, toggleModeShortcut)) {
            e.preventDefault();
            this.switchMode();
        }
        else if (matchShortcut(e, shortcuts.toggleMinimal ?? DEFAULT_SHORTCUTS.toggleMinimal)) {
            e.preventDefault();
            this.activeMode.onShortcut('toggleMinimal');
        }
        else if (matchShortcut(e, shortcuts.toggleFreeze ?? DEFAULT_SHORTCUTS.toggleFreeze)) {
            e.preventDefault();
            this.activeMode.onShortcut('toggleFreeze');
        }
        else if (matchShortcut(e, shortcuts.copyMetadata ?? DEFAULT_SHORTCUTS.copyMetadata)) {
            e.preventDefault();
            this.activeMode.onShortcut('copyMetadata');
        }
        else if (matchShortcut(e, shortcuts.copyAllLayers ?? DEFAULT_SHORTCUTS.copyAllLayers)) {
            e.preventDefault();
            this.activeMode.onShortcut('copyAllLayers');
        }
    }
    handleKeyDown = (e) => {
        const shortcuts = this.config?.shortcuts ?? DEFAULT_SHORTCUTS;
        if (matchShortcut(e, shortcuts.toggleFilterPanel ?? DEFAULT_SHORTCUTS.toggleFilterPanel)) {
            e.preventDefault();
            this.toggleFilterPanel();
            return;
        }
        if (e.key === "Escape" && this.isFilterPanelVisible) {
            if (this.isSaveFilterPresetOpen) {
                e.preventDefault();
                this.isSaveFilterPresetOpen = false;
                this.savePresetError = null;
                this.renderFilterPanel("hoversource-save-preset-btn");
                return;
            }
            if (!this.isTyping(e)) {
                e.preventDefault();
                this.toggleFilterPanel();
                return;
            }
        }
        if (matchShortcut(e, shortcuts.toggleUI ?? DEFAULT_SHORTCUTS.toggleUI)) {
            e.preventDefault();
            this.uiVisible = !this.uiVisible;
            if (this.container) {
                this.container.style.display = this.uiVisible ? "block" : "none";
            }
            console.log(`[HoverSource] UI Tooltip Visibility: ${this.uiVisible ? "visible" : "hidden"} (Background tracking active)`);
            this.activeMode.onUIVisibilityChanged(this.uiVisible);
            return;
        }
        if (this.isTyping(e))
            return;
        this.handleModeShortcuts(e, shortcuts);
    };
    clampPanelCoordinates(x, y) {
        const viewW = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1024;
        const viewH = typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 768;
        const panelW = this.filterPanel?.offsetWidth || 280;
        const maxX = Math.max(8, viewW - panelW - 8);
        const maxY = Math.max(8, viewH - 64);
        return {
            x: Math.max(8, Math.min(x, maxX)),
            y: Math.max(8, Math.min(y, maxY)),
        };
    }
    toggleFilterPanel() {
        if (!this.filterPanel)
            return;
        this.isFilterPanelVisible = !this.isFilterPanelVisible;
        if (this.isFilterPanelVisible) {
            this.filterPanel.style.display = "block";
            const savedPos = this.config?.metadataFilter?.panelPosition;
            if (savedPos && typeof savedPos.x === "number" && typeof savedPos.y === "number") {
                const clamped = this.clampPanelCoordinates(savedPos.x, savedPos.y);
                this.filterPanel.style.left = clamped.x + "px";
                this.filterPanel.style.top = clamped.y + "px";
                this.filterPanel.style.right = "auto";
            }
            else {
                this.filterPanel.style.top = "100px";
                this.filterPanel.style.right = "40px";
                this.filterPanel.style.left = "auto";
            }
            this.renderFilterPanel();
            void this.refreshFilterPresets();
        }
        else {
            this.activeDragCleanup?.();
            this.isSaveFilterPresetOpen = false;
            this.savePresetError = null;
            this.filterPanel.style.display = "none";
        }
    }
    isAmbiguousSaveError(err) {
        if (!(err instanceof Error))
            return false;
        return /timed out|timeout|abort/i.test(err.name) || /timed out|timeout|abort/i.test(err.message);
    }
    getEffectiveFilterPresets() {
        if (this.filterPresetsCatalog) {
            return this.filterPresetsCatalog;
        }
        const sources = {};
        for (const key of Object.keys(BUILTIN_FILTER_PRESETS_FALLBACK)) {
            sources[key] = "builtin";
        }
        return {
            presets: BUILTIN_FILTER_PRESETS_FALLBACK,
            sources,
        };
    }
    getCurrentMetadataFiltersSnapshot() {
        const base = BUILTIN_FILTER_PRESETS_FALLBACK.full;
        const current = this.config?.metadataFilter?.filters;
        const out = { component: {}, layer: {}, design: {} };
        for (const cat of ["component", "layer", "design"]) {
            for (const field of Object.keys(base[cat])) {
                const val = current?.[cat]?.[field];
                out[cat][field] = val !== false;
            }
        }
        return out;
    }
    async activateFilterPreset(presetName, target = this.filterSaveTarget) {
        const seq = ++this.configSaveSeq;
        this.pendingSaveCount++;
        this.filterSaveError = null;
        this.filterSaveWarning = null;
        this.retryLastFilterSave = null;
        const { presets } = this.getEffectiveFilterPresets();
        const chosenFilters = presets[presetName];
        if (chosenFilters) {
            this.applyLocalConfigDelta({
                metadataFilter: {
                    preset: presetName,
                    filters: structuredClone(chosenFilters),
                },
            });
        }
        else {
            this.applyLocalConfigDelta({ metadataFilter: { preset: presetName } });
        }
        this.isSaveFilterPresetOpen = false;
        this.savePresetError = null;
        if (this.isFilterPanelVisible) {
            this.renderFilterPanel("hoversource-preset-select");
        }
        const tryUse = async (saveTarget) => {
            const data = await companionRequestJson("/filter-presets/use", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: presetName, target: saveTarget }),
            });
            if (!data?.success || !data?.config) {
                throw new Error(data?.error || `Failed to activate filter preset (${saveTarget})`);
            }
            if (seq === this.configSaveSeq) {
                this.config = data.config;
                if (saveTarget === "global" && data.config?.metadataFilter?.preset !== presetName) {
                    this.filterSaveWarning = "Saved Global (Repo overrides)";
                }
            }
            if (data.list?.presets) {
                this.filterPresetsCatalog = {
                    presets: data.list.presets,
                    sources: data.list.sources || {},
                };
            }
        };
        try {
            await tryUse(target);
            if (this.isFilterPanelVisible) {
                this.renderFilterPanel();
            }
        }
        catch (err) {
            if (target === "local" && !this.isAmbiguousSaveError(err)) {
                try {
                    await tryUse("global");
                    if (this.isFilterPanelVisible) {
                        this.renderFilterPanel();
                    }
                    console.warn("[HoverSource] Local filter preset activation failed; saved to global instead.");
                    return;
                }
                catch (fallbackErr) {
                    console.error("[HoverSource] Failed to activate filter preset in local and global", fallbackErr);
                }
            }
            else {
                console.error("[HoverSource] Failed to activate filter preset", err);
            }
            if (seq === this.configSaveSeq) {
                this.filterSaveError = "Changes not saved";
                this.retryLastFilterSave = () => {
                    void this.activateFilterPreset(presetName, target);
                };
                if (this.isFilterPanelVisible) {
                    this.renderFilterPanel();
                }
            }
        }
        finally {
            this.pendingSaveCount = Math.max(0, this.pendingSaveCount - 1);
        }
    }
    async saveCustomFilterPreset(name, scope) {
        const trimmed = name.trim();
        if (!trimmed || trimmed.toLowerCase() === "custom") {
            this.savePresetError = 'Enter a valid name (not "custom")';
            this.renderFilterPanel();
            return false;
        }
        const seq = ++this.configSaveSeq;
        this.pendingSaveCount++;
        this.filterSaveError = null;
        this.filterSaveWarning = null;
        this.retryLastFilterSave = null;
        const snapshot = this.getCurrentMetadataFiltersSnapshot();
        const saveAndActivate = async (targetScope) => {
            const saveRes = await companionRequestJson("/filter-presets", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: trimmed,
                    scope: targetScope,
                    filters: snapshot,
                }),
            });
            if (!saveRes?.success) {
                throw new Error(saveRes?.error || `Failed to save filter preset (${targetScope})`);
            }
            const useRes = await companionRequestJson("/filter-presets/use", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: saveRes.name || trimmed, target: targetScope }),
            });
            if (!useRes?.success || !useRes?.config) {
                throw new Error(useRes?.error || `Saved preset, failed to activate (${targetScope})`);
            }
            if (seq === this.configSaveSeq) {
                this.config = useRes.config;
            }
            if (useRes.list?.presets) {
                this.filterPresetsCatalog = {
                    presets: useRes.list.presets,
                    sources: useRes.list.sources || {},
                };
            }
        };
        try {
            await saveAndActivate(scope);
        }
        catch (err) {
            if (scope === "local" && !this.isAmbiguousSaveError(err)) {
                try {
                    await saveAndActivate("global");
                    console.warn("[HoverSource] Local preset save failed; saved to global config instead.");
                }
                catch (fallbackErr) {
                    this.savePresetError =
                        fallbackErr instanceof Error ? fallbackErr.message : "Failed to save preset";
                    this.renderFilterPanel();
                    return false;
                }
            }
            else {
                this.savePresetError = err instanceof Error ? err.message : "Failed to save preset";
                this.renderFilterPanel();
                return false;
            }
        }
        finally {
            this.pendingSaveCount = Math.max(0, this.pendingSaveCount - 1);
        }
        this.isSaveFilterPresetOpen = false;
        this.savePresetError = null;
        if (this.isFilterPanelVisible) {
            this.renderFilterPanel("hoversource-preset-select");
        }
        return true;
    }
    getSafeFilterPanelActiveElement() {
        try {
            return this.shadowRoot?.activeElement ?? document.activeElement ?? null;
        }
        catch {
            try {
                return document.activeElement ?? null;
            }
            catch {
                return null;
            }
        }
    }
    renderFilterPanel(restoreFocusId, restoreFocusSelector) {
        if (!this.filterPanel)
            return;
        let resolvedFocusSelector = restoreFocusSelector || (restoreFocusId ? `#${restoreFocusId}` : null);
        if (!resolvedFocusSelector && this.filterPanel.childElementCount > 0) {
            const activeEl = this.getSafeFilterPanelActiveElement();
            if (activeEl instanceof HTMLElement && this.filterPanel.contains(activeEl)) {
                if (activeEl.id) {
                    resolvedFocusSelector = `#${activeEl.id}`;
                }
                else if (activeEl instanceof HTMLInputElement &&
                    activeEl.dataset.type &&
                    activeEl.dataset.field) {
                    resolvedFocusSelector = `input[data-type="${activeEl.dataset.type}"][data-field="${activeEl.dataset.field}"]`;
                }
            }
        }
        const metadataTypes = [
            { id: "component", name: "Component Metadata" },
            { id: "layer", name: "Layer Stack Metadata" },
            { id: "design", name: "Design Placement" }
        ];
        const activeType = metadataTypes[this.currentMetadataTypeIndex];
        const fieldsMap = {
            component: [
                { key: "componentName", label: "Component Name" },
                { key: "elementSelector", label: "Element Selector" },
                { key: "filePath", label: "File Path & Line" },
                { key: "framework", label: "Framework" },
                { key: "dimensions", label: "Dimensions" },
                { key: "keyStyles", label: "Key Styles" },
                { key: "parentStyles", label: "Parent Styles" },
                { key: "layoutConstraints", label: "Layout Constraints" },
                { key: "sourceComments", label: "Source Comments" },
                { key: "sourceAttributes", label: "Source Attributes" }
            ],
            layer: [
                { key: "layerSummary", label: "Layers Summary" },
                { key: "layer1", label: "Layer 1: Leaf" },
                { key: "layer2", label: "Layer 2: Parents" },
                { key: "htmlStructure", label: "HTML Structure Block" }
            ],
            design: [
                { key: "compInfo", label: "Component & Element" },
                { key: "horizontalAnchor", label: "Horizontal Anchor" },
                { key: "verticalAnchor", label: "Vertical Anchor" },
                { key: "layoutContext", label: "Layout Context" },
                { key: "suggestedCss", label: "Suggested CSS Block" },
                { key: "sourceFiles", label: "Source Files" },
                { key: "aiInstructions", label: "AI Instructions" }
            ]
        };
        const iconsMap = {
            componentName: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M14.25 9.75L16.5 12l-2.25 2.25m-4.5 0L7.5 12l2.25-2.25M6 20.25h12A2.25 2.25 0 0020.25 18V6A2.25 2.25 0 0018 3.75H6A2.25 2.25 0 003.75 6v12A2.25 2.25 0 006 20.25z" /></svg>`,
            elementSelector: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M5.25 8.25h15m-16.5 6h15m-1.875-10.5l-3.375 15m-1.5-15l-3.375 15" /></svg>`,
            filePath: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" /></svg>`,
            framework: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904L9 21l8.97-8.97m-8.97 8.97L15 15M9 21l-3.75-3.75M5.25 17.25L13.5 9M18.75 5.25l-.323.323m0 0a1.875 1.875 0 11-2.652-2.652L16.1 3.25m2.652 2.652L19.5 5.25m-3.077-1.427L15.6 4.5m0 0l-1.5-1.5M16.1 3.25l-1.427 1.427m3.077 1.427l1.5 1.5" /></svg>`,
            dimensions: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M3.75 3.75v16.5m0-16.5h16.5m-16.5 0L19.5 19.5M19.5 3.75v16.5m0-16.5H3.75m15.75 15.75H3.75" /></svg>`,
            keyStyles: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M9.53 16.122a3 3 0 00-2.225.016 9.778 9.778 0 00-2.524 1.307c-.152.1-.347.052-.44-.1a9.033 9.033 0 01-1.19-4.358 9 9 0 0117.189-3.674a5.006 5.006 0 00-.834-.055 3.99 3.99 0 00-2.827 1.172 5.006 5.006 0 00-1.172 2.827 3.99 3.99 0 001.172 2.827c.29.29.616.536.969.736a9.07 9.07 0 01-5.267 1.258c-.347-.008-.7-.04-1.045-.097z" /></svg>`,
            parentStyles: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.999 5.999 0 00-5.414-5.74M6 18.72a9.094 9.094 0 01-3.741-.479 3 3 0 014.682-2.72m-.94 3.198l-.002.031c0 .225.012.447.038.666A11.944 11.944 0 0012 21c2.17 0 4.207-.576 5.963-1.584A6.062 6.062 0 0018 18.719m-12 0a5.999 5.999 0 015.414-5.74m0 0a3 3 0 110-6 3 3 0 010 6z" /></svg>`,
            layoutConstraints: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3 3m12 6V4.5M15 9h4.5M15 9l6-6M9 15v4.5M9 15H4.5M9 15l-6 6m12-6v4.5M15 15h4.5M15 15l6 6" /></svg>`,
            sourceComments: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 01.865-.501 48.172 48.172 0 003.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" /></svg>`,
            sourceAttributes: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581a1.65 1.65 0 002.333 0l4.318-4.318a1.65 1.65 0 000-2.333L10.312 4.319a2.25 2.25 0 00-1.591-.659z" /><path stroke-linecap="round" stroke-linejoin="round" d="M6 7.5h.008v.008H6V7.5z" /></svg>`,
            layerSummary: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M6.429 9.75L2.25 12l4.179 2.25m11.142 0L21.75 12l-4.179-2.25M12 5.75L6.429 9.75 12 13.75l5.571-4L12 5.75zm0 8l-5.571 4L12 21.75l5.571-4-5.571-4z" /></svg>`,
            layer1: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18c-2.305 0-4.408.867-6 2.292m0-14.25v14.25" /></svg>`,
            layer2: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18c-2.305 0-4.408.867-6 2.292m0-14.25v14.25" /></svg>`,
            htmlStructure: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M17.25 6.75L22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3l-4.5 16.5" /></svg>`,
            compInfo: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 111.063.852l-.708 2.836a.75.75 0 001.063.852l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" /></svg>`,
            horizontalAnchor: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" /></svg>`,
            verticalAnchor: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M3 7.5L7.5 3m0 0L12 7.5M7.5 3v13.5m13.5 0L16.5 21m0 0L12 16.5m4.5 4.5V7.5" /></svg>`,
            layoutContext: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 7.125C2.25 6.504 2.754 6 3.375 6h17.25c.621 0 1.125.504 1.125 1.125v12.75c0 .621-.504 1.125-1.125 1.125H3.375a1.125 1.125 0 01-1.125-1.125V7.125z" /></svg>`,
            suggestedCss: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M14.25 9.75L16.5 12l-2.25 2.25m-4.5 0L7.5 12l2.25-2.25M6 20.25h12A2.25 2.25 0 0020.25 18V6A2.25 2.25 0 0018 3.75H6A2.25 2.25 0 003.75 6v12A2.25 2.25 0 006 20.25z" /></svg>`,
            sourceFiles: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M3.75 9.776c.112-.017.227-.026.344-.026h15.812c.117 0 .232.009.344.026m-16.5 0a2.25 2.25 0 00-1.883 2.542l.857 6a2.25 2.25 0 002.227 1.932H19.05a2.25 2.25 0 002.227-1.932l.857-6a2.25 2.25 0 00-1.883-2.542m-16.5 0V6A2.25 2.25 0 016 3.75h3.879a1.5 1.5 0 011.06.44l2.122 2.12a1.5 1.5 0 001.06.44H18A2.25 2.25 0 0120.25 9v.776" /></svg>`,
            aiInstructions: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:12px;height:12px;"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>`
        };
        const fields = fieldsMap[activeType.id] || [];
        const rowNodes = fields.map((field) => {
            // Look up current filter value from config (default to true if not set)
            const filtersObj = this.config?.metadataFilter?.filters?.[activeType.id];
            const isChecked = filtersObj ? (filtersObj[field.key] !== false) : true;
            const svgIcon = iconsMap[field.key] || "";
            return el("tr", { class: isChecked ? "" : "hs-row-disabled", style: "cursor: pointer;" }, [
                el("td", { class: "label-col" }, [
                    el("span", { class: "icon-wrapper" }, [
                        svgIcon ? createSafeFragmentFromHtml(svgIcon) : null,
                    ]),
                    el("span", {}, [field.label]),
                ]),
                el("td", { class: "check-col" }, [
                    el("input", {
                        type: "checkbox",
                        "data-type": activeType.id,
                        "data-field": field.key,
                        checked: isChecked,
                    }),
                ]),
            ]);
        });
        const headerEl = el("div", { class: "header", id: "hoversource-drag-header" }, [
            el("button", {
                type: "button",
                class: "nav-btn",
                id: "hoversource-prev-btn",
                "aria-label": "Previous metadata category",
            }, ["<"]),
            el("div", { class: "title" }, [activeType.name]),
            el("div", { class: "hs-header-actions" }, [
                el("button", {
                    type: "button",
                    class: "nav-btn",
                    id: "hoversource-next-btn",
                    "aria-label": "Next metadata category",
                }, [">"]),
                el("button", {
                    type: "button",
                    class: "nav-btn",
                    id: "hoversource-close-filter-btn",
                    "aria-label": "Close filter panel",
                    title: "Close (Esc)",
                }, ["\u00d7"]),
            ]),
        ]);
        const { presets, sources } = this.getEffectiveFilterPresets();
        const presetNames = Object.keys(presets);
        const activePresetName = this.config?.metadataFilter?.preset || "source-locate";
        const isCustomMode = activePresetName === "custom" || !Object.prototype.hasOwnProperty.call(presets, activePresetName);
        const presetOptions = presetNames.map((name) => {
            const src = sources[name] || "builtin";
            const label = src === "builtin" ? name : `${name} (${src})`;
            const optEl = el("option", { value: name }, [label]);
            if (optEl && !isCustomMode && activePresetName === name) {
                optEl.selected = true;
            }
            return optEl;
        }).filter((n) => n !== null);
        if (isCustomMode) {
            const customOpt = el("option", { value: "custom" }, ["Custom (Modified)"]);
            if (customOpt) {
                customOpt.selected = true;
                presetOptions.unshift(customOpt);
            }
        }
        const presetSelectEl = el("select", {
            id: "hoversource-preset-select",
            class: "hs-preset-select",
            "aria-label": "Metadata filter preset",
        }, presetOptions);
        if (presetSelectEl) {
            presetSelectEl.value = isCustomMode ? "custom" : activePresetName;
        }
        const savePresetBtnEl = isCustomMode
            ? el("button", {
                type: "button",
                class: "nav-btn",
                id: "hoversource-save-preset-btn",
                title: "Save current custom selection as a new or overwritten preset",
            }, ["Save as Preset"])
            : null;
        const presetBarEl = el("div", { class: "hs-preset-bar" }, [presetSelectEl, savePresetBtnEl].filter((n) => n !== null));
        let savePresetFormEl = null;
        if (this.isSaveFilterPresetOpen) {
            const overwriteOptions = [
                el("option", { value: "__new__" }, ["-- Enter new preset name --"]),
                ...presetNames.map((name) => {
                    const src = sources[name] || "builtin";
                    return el("option", { value: name }, [`Overwrite: ${name} (${src})`]);
                }),
            ].filter((n) => n !== null);
            const overwriteSelectEl = el("select", { id: "hoversource-overwrite-select", class: "hs-preset-select" }, overwriteOptions);
            const nameInputEl = el("input", {
                type: "text",
                id: "hoversource-preset-name-input",
                class: "hs-preset-input",
                placeholder: "Preset name (e.g. api-debug)",
            });
            const scopeSelectEl = el("select", {
                id: "hoversource-save-preset-scope",
                class: "hs-preset-select",
                style: "flex:0 0 auto;width:82px;",
            }, [
                el("option", { value: "local" }, ["Repo"]),
                el("option", { value: "global" }, ["Global"]),
            ].filter((n) => n !== null));
            if (scopeSelectEl) {
                scopeSelectEl.value = this.filterSaveTarget;
            }
            const confirmBtnEl = el("button", { type: "button", class: "nav-btn", id: "hoversource-save-preset-confirm" }, ["Save"]);
            const cancelBtnEl = el("button", { type: "button", class: "nav-btn", id: "hoversource-save-preset-cancel" }, ["Cancel"]);
            savePresetFormEl = el("div", { class: "hs-save-preset-form", id: "hoversource-save-preset-form" }, [
                overwriteSelectEl,
                el("div", { class: "hs-save-preset-row" }, [nameInputEl, scopeSelectEl].filter((n) => n !== null)),
                this.savePresetError ? el("div", { class: "hs-save-preset-error" }, [this.savePresetError]) : null,
                el("div", { class: "hs-save-preset-row", style: "justify-content:flex-end;" }, [cancelBtnEl, confirmBtnEl].filter((n) => n !== null)),
            ].filter((n) => n !== null));
        }
        const tableContainerEl = el("div", { class: "table-container" }, [
            el("table", {}, rowNodes),
        ]);
        const scopeBtnEl = el("button", {
            type: "button",
            class: "nav-btn",
            id: "hoversource-scope-btn",
            title: "Choose whether filter changes persist to local .hoversourcerc or global ~/.hoversourcerc",
        }, [this.filterSaveTarget === "global" ? "Global" : "Local"]);
        let saveStatusEl = null;
        if (this.filterSaveError) {
            saveStatusEl = el("div", { class: "hs-save-status-row" }, [
                el("span", { class: "hs-save-preset-error", id: "hoversource-save-error" }, [this.filterSaveError]),
                this.retryLastFilterSave
                    ? el("button", {
                        type: "button",
                        class: "nav-btn",
                        id: "hoversource-retry-save-btn",
                        title: "Retry saving filter changes",
                    }, ["Retry"])
                    : null,
            ].filter((n) => n !== null));
        }
        else if (this.filterSaveWarning) {
            saveStatusEl = el("div", { class: "hs-save-preset-warn", id: "hoversource-save-warning" }, [this.filterSaveWarning]);
        }
        const footerEl = el("div", {
            class: "hoversource-config-footer",
            style: "display:flex;align-items:center;justify-content:space-between;margin-top:8px;padding-top:6px;border-top:1px solid rgba(128,128,128,0.2);font-size:10px;",
        }, [
            el("span", { style: "opacity:0.75;" }, ["Persist Target"]),
            scopeBtnEl,
        ]);
        this.filterPanel.replaceChildren(...[headerEl, presetBarEl, savePresetFormEl, tableContainerEl, saveStatusEl, footerEl].filter((n) => n !== null));
        // Hook events
        const prevBtn = this.filterPanel.querySelector("#hoversource-prev-btn");
        const nextBtn = this.filterPanel.querySelector("#hoversource-next-btn");
        const closeBtn = this.filterPanel.querySelector("#hoversource-close-filter-btn");
        const retrySaveBtn = this.filterPanel.querySelector("#hoversource-retry-save-btn");
        const scopeBtn = this.filterPanel.querySelector("#hoversource-scope-btn");
        const presetSelect = this.filterPanel.querySelector("#hoversource-preset-select");
        const savePresetBtn = this.filterPanel.querySelector("#hoversource-save-preset-btn");
        const overwriteSelect = this.filterPanel.querySelector("#hoversource-overwrite-select");
        const nameInput = this.filterPanel.querySelector("#hoversource-preset-name-input");
        const saveScopeSelect = this.filterPanel.querySelector("#hoversource-save-preset-scope");
        const saveConfirmBtn = this.filterPanel.querySelector("#hoversource-save-preset-confirm");
        const saveCancelBtn = this.filterPanel.querySelector("#hoversource-save-preset-cancel");
        if (presetSelect) {
            presetSelect.addEventListener("change", () => {
                const chosen = presetSelect.value;
                if (!chosen || chosen === "custom")
                    return;
                void this.activateFilterPreset(chosen);
            });
        }
        if (savePresetBtn) {
            savePresetBtn.addEventListener("click", () => {
                this.isSaveFilterPresetOpen = !this.isSaveFilterPresetOpen;
                this.savePresetError = null;
                this.renderFilterPanel("hoversource-save-preset-btn");
                if (this.isSaveFilterPresetOpen) {
                    this.filterPanel?.querySelector("#hoversource-preset-name-input")?.focus();
                }
            });
        }
        if (overwriteSelect && nameInput) {
            overwriteSelect.addEventListener("change", () => {
                if (overwriteSelect.value === "__new__") {
                    nameInput.value = "";
                    nameInput.readOnly = false;
                    nameInput.focus();
                }
                else {
                    nameInput.value = overwriteSelect.value;
                    nameInput.readOnly = true;
                }
            });
        }
        if (saveCancelBtn) {
            saveCancelBtn.addEventListener("click", () => {
                this.isSaveFilterPresetOpen = false;
                this.savePresetError = null;
                this.renderFilterPanel("hoversource-save-preset-btn");
            });
        }
        if (saveConfirmBtn && nameInput) {
            const submitPreset = () => {
                const chosenScope = (saveScopeSelect?.value === "global" ? "global" : "local");
                const targetName = overwriteSelect && overwriteSelect.value !== "__new__"
                    ? overwriteSelect.value
                    : nameInput.value;
                void this.saveCustomFilterPreset(targetName, chosenScope);
            };
            saveConfirmBtn.addEventListener("click", submitPreset);
            nameInput.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") {
                    ev.preventDefault();
                    submitPreset();
                }
                else if (ev.key === "Escape") {
                    ev.preventDefault();
                    this.isSaveFilterPresetOpen = false;
                    this.savePresetError = null;
                    this.renderFilterPanel("hoversource-save-preset-btn");
                }
            });
        }
        if (prevBtn) {
            prevBtn.addEventListener("click", () => {
                const activeEl = this.shadowRoot?.activeElement ?? document.activeElement;
                const shouldRestoreFocus = activeEl === prevBtn;
                this.currentMetadataTypeIndex = (this.currentMetadataTypeIndex - 1 + metadataTypes.length) % metadataTypes.length;
                this.renderFilterPanel(shouldRestoreFocus ? "hoversource-prev-btn" : undefined);
            });
        }
        if (nextBtn) {
            nextBtn.addEventListener("click", () => {
                const activeEl = this.shadowRoot?.activeElement ?? document.activeElement;
                const shouldRestoreFocus = activeEl === nextBtn;
                this.currentMetadataTypeIndex = (this.currentMetadataTypeIndex + 1 + metadataTypes.length) % metadataTypes.length;
                this.renderFilterPanel(shouldRestoreFocus ? "hoversource-next-btn" : undefined);
            });
        }
        if (closeBtn) {
            closeBtn.addEventListener("click", () => {
                if (this.isFilterPanelVisible) {
                    this.toggleFilterPanel();
                }
            });
        }
        if (retrySaveBtn) {
            retrySaveBtn.addEventListener("click", () => {
                this.retryLastFilterSave?.();
            });
        }
        if (scopeBtn) {
            scopeBtn.addEventListener("click", () => {
                const activeEl = this.shadowRoot?.activeElement ?? document.activeElement;
                const shouldRestoreFocus = activeEl === scopeBtn;
                this.filterSaveTarget = this.filterSaveTarget === "local" ? "global" : "local";
                this.renderFilterPanel(shouldRestoreFocus ? "hoversource-scope-btn" : undefined);
            });
        }
        const rows = this.filterPanel.querySelectorAll("tr");
        rows.forEach((row) => {
            const cb = row.querySelector("input[type='checkbox']");
            if (!cb)
                return;
            row.addEventListener("click", (e) => {
                if (e.target === cb)
                    return;
                cb.checked = !cb.checked;
                cb.dispatchEvent(new Event("change"));
            });
        });
        const checkboxes = this.filterPanel.querySelectorAll("input[type='checkbox']");
        checkboxes.forEach((cb) => {
            cb.addEventListener("change", () => {
                const type = cb.dataset.type;
                const field = cb.dataset.field;
                const checked = cb.checked;
                const row = cb.closest("tr");
                if (row) {
                    if (checked) {
                        row.classList.remove("hs-row-disabled");
                    }
                    else {
                        row.classList.add("hs-row-disabled");
                    }
                }
                const updatedFilters = this.getCurrentMetadataFiltersSnapshot();
                updatedFilters[type][field] = checked;
                const delta = {
                    metadataFilter: {
                        preset: "custom",
                        filters: updatedFilters,
                    },
                };
                const activeEl = this.shadowRoot?.activeElement ?? document.activeElement;
                const hadCheckboxFocus = activeEl === cb;
                this.applyLocalConfigDelta(delta);
                if (this.isFilterPanelVisible) {
                    this.renderFilterPanel(undefined, hadCheckboxFocus ? `input[data-type="${type}"][data-field="${field}"]` : undefined);
                }
                void this.saveConfig(delta);
            });
        });
        this.makePanelDraggable();
        if (resolvedFocusSelector) {
            this.filterPanel.querySelector(resolvedFocusSelector)?.focus();
        }
    }
    makePanelDraggable() {
        if (!this.filterPanel)
            return;
        const header = this.filterPanel.querySelector("#hoversource-drag-header");
        if (!header)
            return;
        this.activeDragCleanup?.();
        let pos1 = 0, pos2 = 0, pos3 = 0, pos4 = 0;
        header.onmousedown = (e) => {
            if (e.target && (e.target.tagName.toLowerCase() === 'button' || e.target.closest('button')))
                return;
            e.preventDefault();
            pos3 = e.clientX;
            pos4 = e.clientY;
            const onMouseMove = (ev) => {
                ev.preventDefault();
                pos1 = pos3 - ev.clientX;
                pos2 = pos4 - ev.clientY;
                pos3 = ev.clientX;
                pos4 = ev.clientY;
                if (this.filterPanel) {
                    const clamped = this.clampPanelCoordinates(this.filterPanel.offsetLeft - pos1, this.filterPanel.offsetTop - pos2);
                    this.filterPanel.style.top = clamped.y + "px";
                    this.filterPanel.style.left = clamped.x + "px";
                    this.filterPanel.style.right = "auto";
                }
            };
            const onMouseUp = () => {
                cleanupDragListeners();
                if (this.filterPanel) {
                    const delta = {
                        metadataFilter: {
                            panelPosition: {
                                x: this.filterPanel.offsetLeft,
                                y: this.filterPanel.offsetTop
                            }
                        }
                    };
                    void this.saveConfig(delta, "local", { silentError: true });
                }
            };
            const cleanupDragListeners = () => {
                globalThis.removeEventListener("mousemove", onMouseMove);
                globalThis.removeEventListener("mouseup", onMouseUp);
                if (this.activeDragCleanup === cleanupDragListeners) {
                    this.activeDragCleanup = null;
                }
            };
            this.activeDragCleanup?.();
            this.activeDragCleanup = cleanupDragListeners;
            globalThis.addEventListener("mousemove", onMouseMove);
            globalThis.addEventListener("mouseup", onMouseUp);
        };
    }
    switchMode() {
        this.activeMode.deactivate();
        this.activeMode = this.activeMode === this.inspectorMode ? this.designMode : this.inspectorMode;
        this.activeMode.activate(this);
    }
    openDashboardInBrowser() {
        companionRequestJson("/open-dashboard")
            .then(data => {
            if (data.success) {
                console.log("[HoverSource] Triggered dashboard browser open.");
            }
            else {
                console.error("[HoverSource] Failed to open dashboard:", data.error);
            }
        })
            .catch(e => {
            console.error("[HoverSource] Failed to request dashboard open:", e);
        });
    }
    static NON_TEXT_INPUT_TYPES = new Set([
        "checkbox",
        "radio",
        "button",
        "submit",
        "reset",
        "range",
        "color",
        "file",
        "image",
    ]);
    isTyping(e) {
        const activeEl = this.getSafeFilterPanelActiveElement();
        if (!activeEl)
            return false;
        const tag = activeEl.tagName.toLowerCase();
        if (tag === "input") {
            const inputType = (activeEl.type || "text").toLowerCase();
            return !OverlayEngine.NON_TEXT_INPUT_TYPES.has(inputType);
        }
        if (tag === "textarea")
            return true;
        if (tag === "select") {
            return e.key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey;
        }
        if (this.shadowRoot?.contains(activeEl))
            return false;
        return (activeEl.isContentEditable === true ||
            (activeEl.hasAttribute("contenteditable") && activeEl.getAttribute("contenteditable") !== "false"));
    }
    handlePointerOver = (e) => {
        this.ensureUI();
        const target = e.target;
        const composedPath = typeof e.composedPath === "function" ? e.composedPath() : [];
        const isOverlayEvent = Boolean((this.shadowHost && (target === this.shadowHost || this.shadowHost.contains(target) || composedPath.includes(this.shadowHost))) ||
            (this.container && (target === this.container || this.container.contains(target) || composedPath.includes(this.container))));
        if (isOverlayEvent)
            return;
        if (!target) {
            if (this.isFrozen) {
                e.stopImmediatePropagation();
                e.preventDefault();
            }
            return;
        }
        this.activeMode.onPointerOver(e, target);
        if (this.isFrozen) {
            e.stopImmediatePropagation();
            e.preventDefault();
        }
    };
    handlePointerMove = (e) => {
        this.ensureUI();
        this.activeMode.onPointerMove(e);
        if (this.isFrozen) {
            e.stopImmediatePropagation();
            e.preventDefault();
        }
    };
    handleScroll = (e) => {
        if (this.activeMode.onScroll) {
            this.activeMode.onScroll(e);
        }
    };
    blockEvent = (e) => {
        const target = e.target;
        const composedPath = typeof e.composedPath === "function" ? e.composedPath() : [];
        if ((this.shadowHost && (target === this.shadowHost || this.shadowHost.contains(target) || composedPath.includes(this.shadowHost))) ||
            (this.container && (target === this.container || this.container.contains(target) || composedPath.includes(this.container)))) {
            return;
        }
        e.stopImmediatePropagation();
        e.preventDefault();
    };
    // --- OverlayController Implementation ---
    drawHighlight(target, isFrozen) {
        if (!this.outlineBox)
            return;
        const rect = target.getBoundingClientRect();
        this.outlineBox.style.width = `${rect.width}px`;
        this.outlineBox.style.height = `${rect.height}px`;
        this.outlineBox.style.left = `${rect.left}px`;
        this.outlineBox.style.top = `${rect.top}px`;
        this.outlineBox.style.display = "block";
        this.outlineBox.style.borderColor = isFrozen ? "#f59e0b" : "#3b82f6";
        this.outlineBox.style.backgroundColor = isFrozen ? "rgba(245, 158, 11, 0.15)" : "rgba(59, 130, 246, 0.1)";
    }
    drawTooltip(html, pointerEvent) {
        if (!this.tooltipBox)
            return;
        if (html) {
            if (this.copyHintTimer !== null) {
                clearTimeout(this.copyHintTimer);
                this.copyHintTimer = null;
            }
            this.copyHintTarget = null;
            this.copyHintOriginalNodes = null;
            setElementContentSafely(this.tooltipBox, html);
            if (this.tooltipBox.style.display !== "block") {
                this.tooltipBox.style.display = "block";
            }
        }
        if (pointerEvent.clientX !== 0 || pointerEvent.clientY !== 0) {
            this.positionTooltip(pointerEvent);
        }
    }
    positionTooltip(e) {
        if (!this.tooltipBox)
            return;
        const padding = 15;
        const boxRect = this.tooltipBox.getBoundingClientRect();
        let x = e.clientX + padding;
        if (x + boxRect.width > window.innerWidth) {
            x = e.clientX - boxRect.width - padding;
        }
        const maxX = Math.max(0, window.innerWidth - boxRect.width);
        x = Math.max(0, Math.min(x, maxX));
        const fitsBelow = e.clientY + padding + boxRect.height <= window.innerHeight;
        const fitsAbove = e.clientY - padding - boxRect.height >= 0;
        let isAbove = false;
        if (!fitsBelow && fitsAbove) {
            isAbove = true;
        }
        else if (!fitsBelow && !fitsAbove) {
            const spaceBelow = window.innerHeight - (e.clientY + padding);
            const spaceAbove = e.clientY - padding;
            if (spaceAbove > spaceBelow) {
                isAbove = true;
            }
        }
        let y = isAbove ? e.clientY - boxRect.height - padding : e.clientY + padding;
        const maxY = Math.max(0, window.innerHeight - boxRect.height);
        y = Math.max(0, Math.min(y, maxY));
        this.tooltipBox.classList.toggle('hs-tooltip-above', isAbove);
        this.tooltipBox.style.left = `${x}px`;
        this.tooltipBox.style.top = `${y}px`;
    }
    drawLeaderLine(subRect, rowRect) {
        if (!this.container)
            return;
        // Start point: EXACT CENTER of the sub-border
        const x1 = subRect.left + subRect.width / 2;
        const y1 = subRect.top + subRect.height / 2;
        // Check if start point is inside the tooltip box to avoid drawing over it
        let isInsideTooltip = false;
        let tooltipRect = null;
        if (this.tooltipBox && this.tooltipBox.style.display !== "none") {
            tooltipRect = this.tooltipBox.getBoundingClientRect();
            if (x1 >= tooltipRect.left &&
                x1 <= tooltipRect.right &&
                y1 >= tooltipRect.top &&
                y1 <= tooltipRect.bottom) {
                isInsideTooltip = true;
            }
        }
        if (!isInsideTooltip) {
            const svgNS = "http://www.w3.org/2000/svg";
            const svg = document.createElementNS(svgNS, "svg");
            svg.setAttribute("class", "hoversource-parent-svg");
            svg.setAttribute("width", "100%");
            svg.setAttribute("height", "100%");
            this.container.appendChild(svg);
            this.parentHighlightElements.push(svg);
            // Determine termination edge based on relative horizontal position
            let rx = rowRect.left;
            if (tooltipRect && x1 > (tooltipRect.left + tooltipRect.width / 2)) {
                rx = rowRect.right;
            }
            // Tooltip row target point: vertical center of rowRect
            const ry = rowRect.top + rowRect.height / 2;
            // Draw target dot
            const dotCircle = document.createElementNS(svgNS, "circle");
            dotCircle.setAttribute("cx", x1.toString());
            dotCircle.setAttribute("cy", y1.toString());
            dotCircle.setAttribute("r", "5");
            dotCircle.setAttribute("class", "hoversource-leader-dot");
            svg.appendChild(dotCircle);
            const dotInner = document.createElementNS(svgNS, "circle");
            dotInner.setAttribute("cx", x1.toString());
            dotInner.setAttribute("cy", y1.toString());
            dotInner.setAttribute("r", "1.5");
            dotInner.setAttribute("fill", "#ffffff");
            svg.appendChild(dotInner);
            // Draw leader line (diagonal then horizontal) with viewport bounds check
            const dx = rx - x1;
            const dir = dx > 0 ? 1 : -1;
            let x_mid = x1 + dir * 30;
            if (Math.abs(dx) <= 60) {
                x_mid = x1 + dx * 0.5;
            }
            x_mid = Math.max(10, Math.min(x_mid, window.innerWidth - 10));
            const path = document.createElementNS(svgNS, "path");
            path.setAttribute("d", `M ${x1} ${y1} L ${x_mid} ${ry} L ${rx} ${ry}`);
            path.setAttribute("class", "hoversource-leader-line");
            svg.appendChild(path);
        }
    }
    drawParentHighlight(fx, rowRect) {
        if (!this.container || fx?.element?.nodeType !== 1)
            return;
        // Filter properties to only visual modifier/scrolling ones
        const prop = fx.property;
        const isVisualEffect = prop === "mask-image" || prop === "clip-path" || prop.startsWith("overflow");
        if (!isVisualEffect)
            return;
        const parentEl = fx.element;
        const rect = parentEl.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0)
            return;
        // Calculate sub-border dimensions based on effect
        let subRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        if (prop === "mask-image") {
            const parsed = parseMaskGradient(fx.value, rect);
            if (parsed)
                subRect = parsed;
        }
        else if (prop === "clip-path") {
            const parsed = parseClipPathInset(fx.value, rect);
            if (parsed)
                subRect = parsed;
        }
        // 1. Outline frame
        const frame = document.createElement("div");
        frame.className = "hoversource-parent-outline";
        frame.style.width = `${subRect.width}px`;
        frame.style.height = `${subRect.height}px`;
        frame.style.left = `${subRect.left}px`;
        frame.style.top = `${subRect.top}px`;
        this.container.appendChild(frame);
        this.parentHighlightElements.push(frame);
        // 2. SVG overlay for leader line
        if (rowRect) {
            this.drawLeaderLine(subRect, rowRect);
        }
    }
    clearParentHighlights() {
        for (const el of this.parentHighlightElements) {
            el.remove();
        }
        this.parentHighlightElements = [];
    }
    clear() {
        if (this.outlineBox)
            this.outlineBox.style.display = "none";
        if (this.tooltipBox)
            this.tooltipBox.style.display = "none";
        this.clearParentHighlights();
    }
    async copyToClipboard(text) {
        await navigator.clipboard.writeText(text);
        if (this.isDestroyed)
            return;
        console.log("[HoverSource] Copied component metadata to clipboard!");
        if (this.uiVisible && this.tooltipBox) {
            const hint = this.tooltipBox.querySelector(".hoversource-shortcut-hint");
            if (hint) {
                if (this.copyHintTimer !== null) {
                    clearTimeout(this.copyHintTimer);
                    this.copyHintTimer = null;
                }
                const originalNodes = this.copyHintTarget === hint && this.copyHintOriginalNodes
                    ? this.copyHintOriginalNodes
                    : Array.from(hint.childNodes).map((n) => n.cloneNode(true));
                this.copyHintTarget = hint;
                this.copyHintOriginalNodes = originalNodes;
                const copiedSpan = el("span", { style: "color: #10b981; font-weight: bold;" }, ["Copied metadata"]);
                if (copiedSpan) {
                    hint.replaceChildren(copiedSpan);
                }
                this.copyHintTimer = setTimeout(() => {
                    this.copyHintTimer = null;
                    if (this.isDestroyed)
                        return;
                    if (this.copyHintTarget === hint) {
                        hint.replaceChildren(...originalNodes);
                        this.copyHintTarget = null;
                        this.copyHintOriginalNodes = null;
                    }
                }, 1500);
            }
        }
    }
    getConfig() { return this.config; }
    getProjectRoot() { return this.currentProject; }
    applyLocalConfigDelta(newConfig) {
        if (!this.config || typeof this.config !== "object") {
            this.config = {};
        }
        const mf = newConfig?.metadataFilter;
        if (!mf || typeof mf !== "object")
            return;
        if (!this.config.metadataFilter || typeof this.config.metadataFilter !== "object") {
            this.config.metadataFilter = {};
        }
        if (mf.panelPosition && typeof mf.panelPosition === "object") {
            this.config.metadataFilter.panelPosition = {
                ...(this.config.metadataFilter.panelPosition || {}),
                ...mf.panelPosition,
            };
        }
        if (typeof mf.preset === "string" && mf.preset.trim().length > 0) {
            this.config.metadataFilter.preset = mf.preset;
        }
        if (mf.filters && typeof mf.filters === "object") {
            if (!this.config.metadataFilter.filters || typeof this.config.metadataFilter.filters !== "object") {
                this.config.metadataFilter.filters = {};
            }
            for (const cat of Object.keys(mf.filters)) {
                this.config.metadataFilter.filters[cat] = {
                    ...(this.config.metadataFilter.filters[cat] || {}),
                    ...(mf.filters[cat] || {}),
                };
            }
        }
    }
    async saveConfig(newConfig, target = this.filterSaveTarget, options) {
        const seq = ++this.configSaveSeq;
        this.pendingSaveCount++;
        if (!options?.silentError) {
            this.filterSaveError = null;
            this.filterSaveWarning = null;
            this.retryLastFilterSave = null;
        }
        this.applyLocalConfigDelta(newConfig);
        const trySave = async (saveTarget) => {
            const data = await companionRequestJson("/config", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    config: newConfig,
                    target: saveTarget
                })
            });
            if (!data?.success || !data?.config) {
                throw new Error(data?.error || `Failed to save ${saveTarget} config`);
            }
            if (seq === this.configSaveSeq) {
                this.config = data.config;
                if (!options?.silentError &&
                    saveTarget === "global" &&
                    newConfig?.metadataFilter?.preset === "custom" &&
                    data.config?.metadataFilter?.preset !== "custom") {
                    this.filterSaveWarning = "Saved Global (Repo overrides)";
                }
            }
        };
        try {
            await trySave(target);
            if (!options?.silentError && seq === this.configSaveSeq && this.filterSaveWarning && this.isFilterPanelVisible) {
                this.renderFilterPanel();
            }
        }
        catch (e) {
            if (target === "local" && newConfig?.metadataFilter && !this.isAmbiguousSaveError(e)) {
                try {
                    await trySave("global");
                    if (!options?.silentError && seq === this.configSaveSeq && this.filterSaveWarning && this.isFilterPanelVisible) {
                        this.renderFilterPanel();
                    }
                    console.warn("[HoverSource] Local config save failed; persisted metadataFilter to global config instead.");
                    return;
                }
                catch (fallbackErr) {
                    console.error("[HoverSource] Failed to save config to local and global", fallbackErr);
                }
            }
            else {
                console.error("[HoverSource] Failed to save config", e);
            }
            if (!options?.silentError && seq === this.configSaveSeq) {
                this.filterSaveError = "Changes not saved";
                this.retryLastFilterSave = () => {
                    void this.saveConfig(newConfig, target, options);
                };
                if (this.isFilterPanelVisible) {
                    this.renderFilterPanel();
                }
            }
        }
        finally {
            this.pendingSaveCount = Math.max(0, this.pendingSaveCount - 1);
        }
    }
    isUIVisible() { return this.uiVisible; }
    setFreezeMode(frozen) {
        if (this.isFrozen === frozen)
            return;
        this.isFrozen = frozen;
        const events = [
            "pointerout", "mouseout", "pointerleave", "mouseleave",
            "pointerenter", "mouseenter", "mousedown", "mouseup", "click", "contextmenu",
            "mousemove", "mouseover"
        ];
        if (this.isFrozen) {
            events.forEach(event => globalThis.addEventListener(event, this.blockEvent, { capture: true }));
            this.freezeStyle = document.createElement("style");
            this.freezeStyle.id = "hoversource-freeze-styles";
            this.freezeStyle.textContent = `
        * { pointer-events: auto !important; }
        #hoversource-host { pointer-events: none !important; }
      `;
            (document.head ?? document.documentElement)?.appendChild(this.freezeStyle);
            if (this.shadowRoot) {
                this.freezeShadowStyle = document.createElement("style");
                this.freezeShadowStyle.id = "hoversource-freeze-shadow-styles";
                this.freezeShadowStyle.textContent = `
          .hoversource-container, .hoversource-outline { pointer-events: none !important; }
          .hoversource-tooltip, .hoversource-tooltip *, .hoversource-config-panel, .hoversource-config-panel *, .hoversource-parent-badge, .hoversource-parent-badge * { pointer-events: auto !important; }
        `;
                this.shadowRoot.appendChild(this.freezeShadowStyle);
            }
        }
        else {
            events.forEach(event => globalThis.removeEventListener(event, this.blockEvent, { capture: true }));
            if (this.freezeStyle) {
                this.freezeStyle.remove();
                this.freezeStyle = null;
            }
            if (this.freezeShadowStyle) {
                this.freezeShadowStyle.remove();
                this.freezeShadowStyle = null;
            }
        }
    }
    destroy() {
        if (this.isDestroyed)
            return;
        this.isDestroyed = true;
        this.launchAbortController?.abort();
        this.launchAbortController = null;
        this.activeDragCleanup?.();
        if (this.configEventSource) {
            try {
                this.configEventSource.close();
            }
            catch { }
            this.configEventSource = null;
        }
        disconnectInspectorMutationObserver();
        this.setFreezeMode(false);
        if (this.modeActivated) {
            this.activeMode.deactivate();
            this.modeActivated = false;
        }
        if (this.shortcutsAttached) {
            globalThis.removeEventListener("keydown", this.handleKeyDown);
            this.shortcutsAttached = false;
        }
        if (this.listenersAttached) {
            globalThis.removeEventListener("pointerover", this.handlePointerOver, { capture: true });
            globalThis.removeEventListener("pointermove", this.handlePointerMove, { capture: true });
            globalThis.removeEventListener("scroll", this.handleScroll, { capture: true });
            globalThis.removeEventListener("message", this.handleWindowMessage);
            this.listenersAttached = false;
        }
        if (typeof document !== "undefined") {
            document.onmouseup = null;
            document.onmousemove = null;
        }
        if (this.copyHintTimer !== null) {
            clearTimeout(this.copyHintTimer);
            this.copyHintTimer = null;
        }
        this.copyHintTarget = null;
        this.copyHintOriginalNodes = null;
        this.shadowHost?.remove();
        this.container?.remove();
        this.freezeStyle?.remove();
        this.freezeShadowStyle?.remove();
        this.shadowHost = null;
        this.shadowRoot = null;
        this.container = null;
        this.outlineBox = null;
        this.tooltipBox = null;
        this.filterPanel = null;
        this.freezeStyle = null;
        this.freezeShadowStyle = null;
        this.parentHighlightElements = [];
        if (OverlayEngine.activeInstance === this) {
            OverlayEngine.activeInstance = null;
        }
    }
}
function openFileInIde(file, line, col, tagName, classList) {
    let path = `/open-in-ide?file=${encodeURIComponent(file)}&line=${line}&column=${col}`;
    if (tagName)
        path += `&tagName=${encodeURIComponent(tagName)}`;
    if (classList)
        path += `&classList=${encodeURIComponent(classList)}`;
    companionRequestJson(path)
        .then(data => {
        if (data.success) {
            console.log(`[HoverSource] Opened file in editor: ${file}`);
        }
        else {
            console.error("[HoverSource] Editor open failed:", data.error);
        }
    })
        .catch(e => console.error("[HoverSource] Failed to reach companion server:", e));
}
globalThis.__HoverSourceOpen__ = openFileInIde;
if (typeof document !== "undefined" && !globalThis.__HoverSourceInitialized__) {
    globalThis.__HoverSourceInitialized__ = true;
    void OverlayEngine.launch().catch((err) => {
        console.error("[HoverSource] Overlay initialization failed:", err);
    });
    console.log("[HoverSource] Overlay injected.");
}
function calculateMaskBounds(direction, stopValue, stopUnit, rect) {
    let subLeft = rect.left;
    let subTop = rect.top;
    let subWidth = rect.width;
    let subHeight = rect.height;
    const rectBottom = rect.bottom === undefined ? rect.top + rect.height : rect.bottom;
    const rectRight = rect.right === undefined ? rect.left + rect.width : rect.right;
    if (direction === "to bottom") {
        const h = (stopUnit === "px") ? stopValue : rect.height * (stopValue / 100);
        subHeight = Math.min(h, rect.height);
    }
    else if (direction === "to top") {
        const h = (stopUnit === "px") ? stopValue : rect.height * (stopValue / 100);
        subHeight = Math.min(h, rect.height);
        subTop = rectBottom - subHeight;
    }
    else if (direction === "to right") {
        const w = (stopUnit === "px") ? stopValue : rect.width * (stopValue / 100);
        subWidth = Math.min(w, rect.width);
    }
    else if (direction === "to left") {
        const w = (stopUnit === "px") ? stopValue : rect.width * (stopValue / 100);
        subWidth = Math.min(w, rect.width);
        subLeft = rectRight - subWidth;
    }
    return { left: subLeft, top: subTop, width: subWidth, height: subHeight };
}
export function parseMaskGradient(value, rect) {
    if (!value?.includes("linear-gradient"))
        return null;
    const matches = Array.from(value.matchAll(/(\d{1,10}(?:\.\d{1,10})?)(px|%)/g));
    if (matches.length === 0)
        return null;
    let stopValue = 0;
    let stopUnit = "px";
    for (const m of matches) {
        const val = Number.parseFloat(m[1]);
        if (val > 0) {
            stopValue = val;
            stopUnit = m[2];
            break;
        }
    }
    if (stopValue === 0)
        return null;
    let direction = "to bottom";
    if (value.includes("to top"))
        direction = "to top";
    else if (value.includes("to right"))
        direction = "to right";
    else if (value.includes("to left"))
        direction = "to left";
    return calculateMaskBounds(direction, stopValue, stopUnit, rect);
}
export function parseClipPathInset(value, rect) {
    if (!value?.includes("inset("))
        return null;
    const insetMatch = /inset\(([^)]+)\)/.exec(value);
    if (!insetMatch)
        return null;
    let content = insetMatch[1].split("round")[0].trim();
    const tokens = content.split(/\s+/).filter(t => t.length > 0);
    if (tokens.length === 0)
        return null;
    const parseVal = (token, size) => {
        const num = Number.parseFloat(token);
        if (Number.isNaN(num))
            return 0;
        if (token.includes("%"))
            return size * (num / 100);
        return num;
    };
    let t = 0, r = 0, b = 0, l = 0;
    if (tokens.length === 1) {
        t = r = b = l = parseVal(tokens[0], Math.min(rect.width, rect.height));
    }
    else if (tokens.length === 2) {
        t = b = parseVal(tokens[0], rect.height);
        l = r = parseVal(tokens[1], rect.width);
    }
    else if (tokens.length === 3) {
        t = parseVal(tokens[0], rect.height);
        l = r = parseVal(tokens[1], rect.width);
        b = parseVal(tokens[2], rect.height);
    }
    else if (tokens.length >= 4) {
        t = parseVal(tokens[0], rect.height);
        r = parseVal(tokens[1], rect.width);
        b = parseVal(tokens[2], rect.height);
        l = parseVal(tokens[3], rect.width);
    }
    return {
        left: rect.left + l,
        top: rect.top + t,
        width: Math.max(0, rect.width - l - r),
        height: Math.max(0, rect.height - t - b)
    };
}
