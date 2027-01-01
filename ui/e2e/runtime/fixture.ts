import { expect, test as base, type APIRequestContext } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { model, startModel } from "./model";

export class Runtime {
  private child?: ChildProcess;
  private log = "";
  url = "";

  constructor(
    private readonly dir: string,
    private readonly binary: string,
    readonly upstream: Awaited<ReturnType<typeof startModel>>,
    private readonly request: APIRequestContext,
  ) {}

  async start() {
    // No inherited provider keys, configuration file, personal home or live database.
    const child = spawn(this.binary, ["serve"], {
      cwd: this.dir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: this.dir,
        USERPROFILE: this.dir,
        TMPDIR: this.dir,
        TEMP: this.dir,
        TMP: this.dir,
        HECATE_DATA_DIR: this.dir,
        HECATE_ADDRESS: "127.0.0.1:0",
        HECATE_AGENT_ADAPTER_DEV_OVERRIDES: "all=missing",
        PROVIDER_FAKE_PRECONFIGURED: "1",
        PROVIDER_FAKE_KIND: "local",
        PROVIDER_FAKE_MODELS: model,
        PROVIDER_FAKE_BASE_URL: this.upstream.url,
        PROVIDER_FAKE_API_KEY: "fixture",
      },
    });
    this.child = child;
    const capture = (chunk: Buffer) => {
      this.log = (this.log + chunk).slice(-2000);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    await once(child, "spawn");
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null || child.signalCode)
            throw new Error("Hecate exited: " + this.log);
          // Hecate writes this file during startup, so a first read may be partial.
          const state = await readFile(join(this.dir, "hecate.runtime.json"), "utf8")
            .then((raw) => JSON.parse(raw))
            .catch(() => null);
          if (!state) return false;
          const { pid, base_url } = state;
          if (pid !== child.pid || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base_url)) return false;
          this.url = base_url;
          return (await this.request.get(this.url + "/healthz")).ok();
        },
        { timeout: 15000 },
      )
      .toBe(true);
    const probe = await this.request.post(this.url + "/hecate/v1/model-capabilities/tool-probes", {
      data: { provider: "fake", model },
    });
    expect(await probe.json()).toMatchObject({ data: { verification: { status: "supported" } } });
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  async stop() {
    const child = this.child;
    this.child = undefined;
    if (!child?.pid) return;
    if (child.exitCode !== null || child.signalCode)
      throw new Error("Hecate exited unexpectedly: " + this.log);
    const done = once(child, "exit");
    child.kill("SIGTERM");
    // Let the gateway finish its ten-second drain, but never leak a stuck process.
    const force = setTimeout(() => child.kill("SIGKILL"), 12000);
    try {
      const [code, signal] = await done;
      // Windows terminates the child directly rather than delivering POSIX signals.
      if (code !== 0 && !(process.platform === "win32" && signal === "SIGTERM"))
        throw new Error("Hecate shutdown failed (" + (signal ?? code) + "): " + this.log);
    } finally {
      clearTimeout(force);
    }
  }
}

export const test = base.extend<{ runtime: Runtime }>({
  runtime: async ({ request }, use) => {
    const dir = await mkdtemp(join(tmpdir(), "hecate-journey-"));
    // just build explicitly writes "hecate" even on Windows.
    const built = resolve("..", "hecate");
    const binary = process.platform === "win32" ? join(dir, "hecate.exe") : built;
    try {
      if (binary !== built) await copyFile(built, binary);
      const upstream = await startModel();
      const runtime = new Runtime(dir, binary, upstream, request);
      try {
        await runtime.start();
        await use(runtime);
      } finally {
        upstream.close();
        await runtime.stop();
      }
      expect(upstream.errors).toEqual([]);
      expect(upstream.replies).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
});
export { expect };
