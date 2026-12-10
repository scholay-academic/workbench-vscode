/**
 * The extension's link to the engine: one engine per data folder. It finds a running engine through the lock in the
 * data folder (`engine.lock`: pid, port, token), or starts one, and connects over door 1 with the protocol package's
 * socket client. It holds no rule: it calls operations by name and answers the engine's host requests.
 *
 * Nothing here imports `vscode`, so it is tested in plain Node against a real engine.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { EngineClient } from "@scholay-workbench/protocol/socket";
import type { HostHandlers } from "@scholay-workbench/protocol";
import type { EngineEvent, EngineLock } from "@scholay-workbench/protocol/wire";

export type LinkSettings = {
  /** The data folder; empty for the engine's default. */
  dataFolder: string;
  /**
   * The engine's script (`engine.mjs`), needed only when no engine runs for the data folder. Never guessed: a copy
   * found in a project's folder may be older than the engine that last ran for the data folder, and a folder from
   * someone else could carry any script under that name.
   */
  enginePath: string;
  /** The Node to start the engine with; empty to look in the usual places. */
  nodePath: string;
};

/** Whether something listens on the lock's port (a refusal is an answer of no; a wait that runs out is not). */
function doorAnswers(port: number, waitMs = 5000) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = (answers: boolean) => {
      socket.destroy();
      resolve(answers);
    };
    socket.setTimeout(waitMs, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", (e: NodeJS.ErrnoException) => done(e.code !== "ECONNREFUSED"));
  });
}

/**
 * The engine's default data folder, as the engine states it (`SCHOLAY_DATA_DIR`, else the system's application data
 * folder). It is configuration, not a rule: the engine started without a folder uses the same place.
 *
 * This mirrors `dataDirOf` in the main repository's `packages/core/platform.ts` (with `defaultDataDir` in
 * `packages/engine/engine.ts`), which no published package exports yet. Take it from the protocol or engine package
 * once one does; until then a change there must be made here too.
 */
export function defaultDataFolder(env: NodeJS.ProcessEnv = process.env, system: string = process.platform, home = os.homedir()) {
  if (env.SCHOLAY_DATA_DIR) return env.SCHOLAY_DATA_DIR;
  // Each system's answer with that system's path rules, and an environment folder only when it is absolute there.
  const P = system === "win32" ? path.win32 : path.posix;
  const folder = (v: string | undefined) => (v && (system === "win32" ? /^[A-Za-z]:[\\/]|^\\\\/.test(v) : v.startsWith("/")) ? v : null);
  if (system === "darwin") return P.join(home, "Library", "Application Support", "Scholay Workbench");
  if (system === "win32") return P.join(folder(env.APPDATA) ?? P.join(home, "AppData", "Roaming"), "Scholay Workbench");
  return P.join(folder(env.XDG_DATA_HOME) ?? P.join(home, ".local", "share"), "scholay-workbench");
}

export const dataFolderOf = (s: Pick<LinkSettings, "dataFolder">) => (s.dataFolder.trim() ? path.resolve(s.dataFolder.trim()) : defaultDataFolder());

const nodeCandidates = () =>
  process.platform === "win32"
    ? [
        path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
        ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "Programs", "nodejs", "node.exe")] : []),
      ]
    : process.platform === "darwin"
      ? ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
      : ["/usr/local/bin/node", "/usr/bin/node", path.join(os.homedir(), ".local", "node", "bin", "node")];

export function findNode(configured: string) {
  if (configured.trim()) return configured.trim();
  return nodeCandidates().find((p) => fs.existsSync(p)) ?? "node";
}

/** The engine's lock in a data folder, if the process it names is alive. */
export function readLock(dataDir: string): EngineLock | null {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dataDir, "engine.lock"), "utf8")) as EngineLock;
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
}

export class LinkError extends Error {
  constructor(
    message: string,
    readonly code: "no-engine" | "start-failed",
    readonly detail?: Record<string, string>,
  ) {
    super(message);
  }
}

export class EngineLink {
  private client: EngineClient | null = null;
  private connecting: Promise<EngineClient> | null = null;
  private listeners = new Set<(event: EngineEvent) => void>();
  private connectedListeners = new Set<() => void>();
  private closedListeners = new Set<() => void>();
  /** What the engine said of itself at the last connection (`engine.info`). */
  info: any = null;
  /** Whether the last connection started the engine (false: it attached to one already running). */
  started = false;
  lastError = "";

  constructor(
    private readonly settings: () => LinkSettings,
    private readonly host: HostHandlers,
    private readonly clientName = "vscode",
    /** Where a started engine's output goes; it outlives this process, so it is never piped to it. */
    private readonly logFile: () => string = () => path.join(os.tmpdir(), "scholay-workbench-engine.log"),
  ) {}

  get dataDir() {
    return dataFolderOf(this.settings());
  }

  get connected() {
    return this.client !== null;
  }

  onEvent(fn: (event: EngineEvent) => void) {
    this.listeners.add(fn);
    return { dispose: () => void this.listeners.delete(fn) };
  }

  /** Each time a connection is made: an engine that restarted has forgotten what it held in memory. */
  onConnected(fn: () => void) {
    this.connectedListeners.add(fn);
    return { dispose: () => void this.connectedListeners.delete(fn) };
  }

  onClosed(fn: () => void) {
    this.closedListeners.add(fn);
    return { dispose: () => void this.closedListeners.delete(fn) };
  }

  /** The engine to start: only the one the settings name. */
  enginePath() {
    const set = this.settings().enginePath.trim();
    return set ? path.resolve(set) : null;
  }

  /**
   * Start the engine and wait for its lock. `stale`: a lock left by an engine that is gone, whose process number
   * another process now has (Windows gives numbers out again soon); only a lock with another token is the new one's.
   */
  private async start(dataDir: string, stale: EngineLock | null = null): Promise<{ lock: EngineLock; started: boolean }> {
    const engine = this.enginePath();
    if (!engine) throw new LinkError("No engine runs for {folder}, and none is set: set Scholay's engine path in the settings", "no-engine", { folder: dataDir });
    if (!fs.existsSync(engine)) throw new LinkError("The engine file is not there: {path}", "no-engine", { path: engine });
    fs.mkdirSync(dataDir, { recursive: true });
    // The engine outlives this process (it stops once no client has been connected for a while), so its output goes
    // to a file of its own, not to pipes whose reader goes away with VS Code's window.
    const logFile = this.logFile();
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const log = fs.openSync(logFile, "a");
    let child;
    try {
      child = spawn(findNode(this.settings().nodePath), ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", engine, dataDir], {
        detached: true,
        // On Windows a detached process gets a console window of its own: the engine runs with none shown.
        windowsHide: true,
        stdio: ["ignore", log, log],
      });
    } finally {
      fs.closeSync(log);
    }
    child.unref();
    const told = () => {
      try {
        return fs.readFileSync(logFile, "utf8").trim().split("\n").slice(-5).join("\n");
      } catch {
        return "";
      }
    };
    // The engine writes its lock once door 1 listens.
    let exited: number | null | undefined;
    let failed: Error | null = null;
    child.on("exit", (code) => (exited = code));
    child.on("error", (e) => (failed = e));
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      const lock = readLock(dataDir);
      if (lock && lock.token !== stale?.token) return { lock, started: lock.pid === child.pid };
      if (failed) throw new LinkError((failed as Error).message, "start-failed");
      if (exited !== undefined) {
        // The engine found one running and said so ({"state":"running"}): the lock taken for one left behind was a
        // live engine's after all (its door had refused for a moment). That engine is the answer.
        const now = readLock(dataDir);
        if (now && (await doorAnswers(now.port))) return { lock: now, started: false };
        throw new LinkError(told() || `The engine exited with code ${exited}`, "start-failed");
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new LinkError(told() || "The engine did not start within 15 seconds", "start-failed");
  }

  private async connect(): Promise<EngineClient> {
    const dataDir = this.dataDir;
    this.started = false;
    const found = readLock(dataDir);
    let connected: Awaited<ReturnType<typeof EngineClient.connect>> | null = null;
    // A live engine writes its lock only once its door listens, so a door that refuses the connection belongs to an
    // engine that is gone: its lock was left behind (an engine ended by the system writes no goodbye) and its process
    // number is in use again. The engine started now takes the lock's place.
    let stale: EngineLock | null = null;
    if (found) {
      try {
        connected = await EngineClient.connect(found.port, found.token, this.host, this.clientName);
      } catch (e: any) {
        if (e?.code !== "ECONNREFUSED") throw e;
        stale = found;
      }
    }
    if (!connected) {
      const { lock, started } = await this.start(dataDir, stale);
      this.started = started;
      connected = await EngineClient.connect(lock.port, lock.token, this.host, this.clientName);
    }
    const { client, engine } = connected;
    this.info = engine;
    client.onEvent((e) => {
      for (const l of this.listeners) l(e);
    });
    client.onClose(() => {
      if (this.client !== client) return;
      this.client = null;
      for (const fn of this.closedListeners) fn();
    });
    this.client = client;
    this.lastError = "";
    for (const fn of this.connectedListeners) queueMicrotask(fn);
    return client;
  }

  /** Connect now if not connected (starting the engine when none runs for the data folder). */
  async ensure() {
    if (this.client) return this.client;
    this.connecting ??= this.connect().finally(() => (this.connecting = null));
    try {
      return await this.connecting;
    } catch (e: any) {
      this.lastError = e?.message ?? String(e);
      throw e;
    }
  }

  /** Call an operation by its catalogue name. */
  async call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const client = await this.ensure();
    return client.call<T>(method, params);
  }

  close() {
    const c = this.client;
    this.client = null;
    c?.close();
  }
}
