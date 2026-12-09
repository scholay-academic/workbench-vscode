/**
 * The extension's link to the engine: one engine per data folder. It finds a running engine through the lock in the
 * data folder (`engine.lock`: pid, port, token), or starts one, and connects over door 1 with the protocol package's
 * socket client. It holds no rule: it calls operations by name and answers the engine's host requests.
 *
 * Nothing here imports `vscode`, so it is tested in plain Node against a real engine.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EngineClient } from "@scholay-workbench/protocol/socket";
import type { HostHandlers } from "@scholay-workbench/protocol";
import type { EngineEvent, EngineLock } from "@scholay-workbench/protocol/wire";

export type LinkSettings = {
  /** The data folder; empty for the engine's default. */
  dataFolder: string;
  /** The engine's script (`engine.mjs`); empty to use the one a project's vault carries. */
  enginePath: string;
  /** The Node to start the engine with; empty to look in the usual places. */
  nodePath: string;
};

/**
 * The engine's default data folder, as the engine states it (`SCHOLAY_DATA_DIR`, else the system's application data
 * folder). It is configuration, not a rule: the engine started without a folder uses the same place.
 */
export function defaultDataFolder(env: NodeJS.ProcessEnv = process.env, system: string = process.platform, home = os.homedir()) {
  if (env.SCHOLAY_DATA_DIR) return env.SCHOLAY_DATA_DIR;
  if (system === "darwin") return path.join(home, "Library", "Application Support", "Scholay Workbench");
  if (system === "win32") return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "Scholay Workbench");
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "scholay-workbench");
}

export const dataFolderOf = (s: Pick<LinkSettings, "dataFolder">) => (s.dataFolder.trim() ? path.resolve(s.dataFolder.trim()) : defaultDataFolder());

const nodeCandidates = () =>
  process.platform === "win32"
    ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe")]
    : process.platform === "darwin"
      ? ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]
      : ["/usr/local/bin/node", "/usr/bin/node", path.join(os.homedir(), ".local", "node", "bin", "node")];

export function findNode(configured: string) {
  if (configured.trim()) return configured.trim();
  return nodeCandidates().find((p) => fs.existsSync(p)) ?? "node";
}

/** The engine a project's vault carries, put there by the engine when it made the project. */
export const vaultEngineOf = (projectRoot: string) => path.join(projectRoot, ".obsidian", "plugins", "scholay-workbench", "engine.mjs");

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
    /** The project folder, whose vault may carry an engine when none is set. */
    private readonly projectRoot: () => string | null = () => null,
    private readonly clientName = "vscode",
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

  enginePath() {
    const set = this.settings().enginePath.trim();
    if (set) return path.resolve(set);
    const root = this.projectRoot();
    if (root && fs.existsSync(vaultEngineOf(root))) return vaultEngineOf(root);
    return null;
  }

  private async start(dataDir: string): Promise<EngineLock> {
    const engine = this.enginePath();
    if (!engine) throw new LinkError("No engine is set: set Scholay's engine path in the settings", "no-engine");
    if (!fs.existsSync(engine)) throw new LinkError("The engine file is not there: {path}", "no-engine", { path: engine });
    fs.mkdirSync(dataDir, { recursive: true });
    const child = spawn(findNode(this.settings().nodePath), ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", engine, dataDir], {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let errors = "";
    child.stderr?.on("data", (d) => (errors += String(d)));
    return await new Promise<EngineLock>((resolve, reject) => {
      const done = (fn: () => void) => {
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => reject(new LinkError(errors.trim() || "The engine did not start within 15 seconds", "start-failed")), 15_000);
      let out = "";
      child.stdout?.on("data", (d) => {
        out += String(d);
        if (!out.includes("\n")) return;
        const lock = readLock(dataDir);
        // The engine is left to run by itself; it stops once no client has been connected for a while. What it
        // prints later is read and dropped (a closed pipe would fail its next write), without holding this process.
        child.stdout?.removeAllListeners("data");
        child.stderr?.removeAllListeners("data");
        for (const s of [child.stdout, child.stderr]) {
          s?.resume();
          (s as unknown as { unref?: () => void })?.unref?.();
        }
        child.unref();
        done(() => (lock ? resolve(lock) : reject(new LinkError(errors.trim() || out.trim(), "start-failed"))));
      });
      child.on("exit", (code) => {
        const lock = readLock(dataDir);
        done(() => (lock ? resolve(lock) : reject(new LinkError(errors.trim() || `The engine exited with code ${code}`, "start-failed"))));
      });
      child.on("error", (e) => done(() => reject(new LinkError(e.message, "start-failed"))));
    });
  }

  private async connect(): Promise<EngineClient> {
    const dataDir = this.dataDir;
    let lock = readLock(dataDir);
    this.started = false;
    if (!lock) {
      lock = await this.start(dataDir);
      this.started = true;
    }
    const { client, engine } = await EngineClient.connect(lock.port, lock.token, this.host, this.clientName);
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
