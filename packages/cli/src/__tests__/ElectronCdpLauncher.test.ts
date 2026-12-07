import { describe, it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  createElectronCdpCleanup,
  buildElectronAllowedOrigins,
  ElectronCdpLauncher,
} from "../launcher/ElectronCdpLauncher.js";

describe("createElectronCdpCleanup", () => {
  it("invokes watchAbort.abort(), closeSessions(), and exit() once on SIGINT and detaches listeners", () => {
    const processEvents = new EventEmitter();
    const child = new EventEmitter();
    const watchAbort = new AbortController();
    const closeSessions = vi.fn();
    const exit = vi.fn();

    createElectronCdpCleanup({
      watchAbort,
      closeSessions,
      exit,
      processEvents,
      child,
    });

    expect(processEvents.listenerCount("SIGINT")).toBe(1);
    expect(processEvents.listenerCount("SIGTERM")).toBe(1);
    expect(child.listenerCount("exit")).toBe(1);

    processEvents.emit("SIGINT");
    processEvents.emit("SIGTERM");
    child.emit("exit", 0);

    expect(watchAbort.signal.aborted).toBe(true);
    expect(closeSessions).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(processEvents.listenerCount("SIGINT")).toBe(0);
    expect(processEvents.listenerCount("SIGTERM")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("triggers cleanup idempotently on SIGTERM or child exit", () => {
    const processEvents = new EventEmitter();
    const child = new EventEmitter();
    const watchAbort = new AbortController();
    const closeSessions = vi.fn();
    const exit = vi.fn();

    createElectronCdpCleanup({
      watchAbort,
      closeSessions,
      exit,
      processEvents,
      child,
    });

    child.emit("exit", 1);
    processEvents.emit("SIGTERM");

    expect(watchAbort.signal.aborted).toBe(true);
    expect(closeSessions).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(processEvents.listenerCount("SIGINT")).toBe(0);
    expect(processEvents.listenerCount("SIGTERM")).toBe(0);
    expect(child.listenerCount("exit")).toBe(0);
  });
});

describe("buildElectronAllowedOrigins", () => {
  it("returns only file:// when devPort is omitted or invalid, and adds local origins for valid devPort", () => {
    expect(buildElectronAllowedOrigins(undefined)).toEqual(["file://"]);
    expect(buildElectronAllowedOrigins(0)).toEqual(["file://"]);
    expect(buildElectronAllowedOrigins(-1)).toEqual(["file://"]);
    expect(buildElectronAllowedOrigins(65536)).toEqual(["file://"]);
    expect(buildElectronAllowedOrigins(5173)).toEqual([
      "file://",
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://[::1]:5173",
    ]);
  });
});

describe("ElectronCdpLauncher.launch", () => {
  it("forwards buildElectronAllowedOrigins(config.devPort) to startCdpInjectionWatchFn without leaking listeners", async () => {
    const processEvents = new EventEmitter();
    const fakeChild = new EventEmitter();
    const exit = vi.fn();
    const startCdpInjectionWatchFn = vi.fn().mockResolvedValue(undefined);
    const resolveDevServerPortFn = vi.fn().mockResolvedValue({
      port: 5173,
      env: { PORT: "5173" },
      extraArgs: [],
    });
    const detectDevServerPortFn = vi.fn().mockReturnValue(3000);
    const spawnFn = vi.fn().mockReturnValue(fakeChild as any);
    const findScriptPathFn = vi.fn().mockReturnValue("D:/Projects/fake/overlay.bundle.js");
    const readFileSyncFn = vi.fn().mockReturnValue("globalThis.__OVERLAY__ = 1;");
    const loadMergedConfigFn = vi.fn().mockReturnValue({
      include: undefined,
      ignore: [],
      respectGitignore: true,
    } as any);
    const generateStaticHtmlMapFn = vi.fn().mockReturnValue({});

    const launcher = new ElectronCdpLauncher({
      detectDevServerPortFn,
      resolveDevServerPortFn,
      spawnFn,
      findScriptPathFn,
      readFileSyncFn,
      loadMergedConfigFn,
      generateStaticHtmlMapFn,
      startCdpInjectionWatchFn,
      processEvents,
      exit,
    });

    await launcher.launch({
      execCommand: "npm run dev",
      projectRoot: "D:/Projects/fake",
      serverPort: 7300,
      debugPort: 9222,
      devPort: 5173,
      args: {},
    });

    expect(detectDevServerPortFn).not.toHaveBeenCalled();
    expect(startCdpInjectionWatchFn).toHaveBeenCalledWith(
      9222,
      expect.stringContaining("globalThis.__HOVERSOURCE_PORT__ = 7300;"),
      expect.objectContaining({
        companionPort: 7300,
        allowedOrigins: [
          "file://",
          "http://localhost:5173",
          "http://127.0.0.1:5173",
          "http://[::1]:5173",
        ],
        signal: expect.any(AbortSignal),
      })
    );
    expect(processEvents.listenerCount("SIGINT")).toBe(1);
    expect(processEvents.listenerCount("SIGTERM")).toBe(1);

    fakeChild.emit("exit", 0);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(processEvents.listenerCount("SIGINT")).toBe(0);
    expect(processEvents.listenerCount("SIGTERM")).toBe(0);
  });

  it("falls back to detectDevServerPortFn when config.devPort is omitted", async () => {
    const processEvents = new EventEmitter();
    const fakeChild = new EventEmitter();
    const exit = vi.fn();
    const startCdpInjectionWatchFn = vi.fn().mockResolvedValue(undefined);
    const detectDevServerPortFn = vi.fn().mockReturnValue(4173);
    const resolveDevServerPortFn = vi.fn().mockResolvedValue({
      port: 4173,
      env: { PORT: "4173" },
      extraArgs: [],
    });

    const launcher = new ElectronCdpLauncher({
      detectDevServerPortFn,
      resolveDevServerPortFn,
      spawnFn: vi.fn().mockReturnValue(fakeChild as any),
      findScriptPathFn: vi.fn().mockReturnValue("D:/Projects/fake/overlay.bundle.js"),
      readFileSyncFn: vi.fn().mockReturnValue("globalThis.__OVERLAY__ = 1;"),
      loadMergedConfigFn: vi.fn().mockReturnValue({} as any),
      generateStaticHtmlMapFn: vi.fn().mockReturnValue({}),
      startCdpInjectionWatchFn,
      processEvents,
      exit,
    });

    await launcher.launch({
      execCommand: "npm run dev",
      projectRoot: "D:/Projects/fake",
      serverPort: 7300,
      debugPort: 9222,
      args: {},
    });

    expect(detectDevServerPortFn).toHaveBeenCalledWith("D:/Projects/fake", "npm run dev");
    expect(startCdpInjectionWatchFn).toHaveBeenCalledWith(
      9222,
      expect.any(String),
      expect.objectContaining({
        allowedOrigins: [
          "file://",
          "http://localhost:4173",
          "http://127.0.0.1:4173",
          "http://[::1]:4173",
        ],
      })
    );

    fakeChild.emit("exit", 0);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(processEvents.listenerCount("SIGINT")).toBe(0);
    expect(processEvents.listenerCount("SIGTERM")).toBe(0);
  });
});
