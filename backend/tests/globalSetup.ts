import { spawn } from "child_process";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";

/**
 * Starts a throwaway `mongod` for the test run.
 *
 * Tests run against a real MongoDB rather than a mock so index behaviour,
 * aggregation pipelines and duplicate-key semantics are actually exercised —
 * those are exactly the places the production defects lived.
 */

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

const waitForPort = async (port: number, timeoutMs = 30000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = net
        .connect(port, "127.0.0.1")
        .on("connect", () => {
          socket.end();
          resolve(true);
        })
        .on("error", () => resolve(false));
      socket.setTimeout(500, () => {
        socket.destroy();
        resolve(false);
      });
    });

    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error(`mongod did not accept connections on port ${port} in time`);
};

export default async function globalSetup(): Promise<void> {
  // Honour an externally provided database (CI service container, developer's
  // own instance) instead of starting a second one.
  if (process.env.TEST_MONGO_URL) {
    process.env.MONGO_URL = process.env.TEST_MONGO_URL;
    return;
  }

  const port = await freePort();
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), "spotify-test-mongo-"));

  const child = spawn(
    "mongod",
    [
      "--dbpath",
      dbPath,
      "--port",
      String(port),
      "--bind_ip",
      "127.0.0.1",
      // Keep the cache small: this instance holds a handful of test documents,
      // and the default reserves a large slice of system memory.
      // (`--nojournal` is deliberately absent — removed in MongoDB 7.0.)
      "--wiredTigerCacheSizeGB",
      "0.25",
    ],
    { stdio: ["ignore", "pipe", "pipe"], detached: false },
  );

  // Capture output so a startup failure reports mongod's own message rather
  // than an opaque connection timeout.
  let output = "";
  const capture = (chunk: Buffer) => {
    output += chunk.toString();
    if (output.length > 8000) output = output.slice(-8000);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);

  // Held in an object because TypeScript cannot see the callback assignment and
  // would otherwise narrow a plain `let` to `never` after the null check.
  const exit: { info: { code: number | null; signal: string | null } | null } = {
    info: null,
  };
  child.on("exit", (code, signal) => {
    exit.info = { code, signal };
  });
  child.on("error", (error) => {
    throw new Error(
      `Failed to start mongod (is it installed and on PATH?): ${error.message}`,
    );
  });

  try {
    await waitForPort(port);
  } catch (error) {
    const detail = exit.info
      ? `mongod exited (code=${exit.info.code}, signal=${exit.info.signal})`
      : "mongod is running but never accepted connections";
    throw new Error(
      `${detail}\n--- mongod output ---\n${output.trim() || "(no output)"}`,
    );
  }

  process.env.MONGO_URL = `mongodb://127.0.0.1:${port}/spotify-test`;

  // Handed to globalTeardown, which runs in a different module instance.
  (globalThis as Record<string, unknown>).__MONGOD__ = child;
  fs.writeFileSync(
    path.join(os.tmpdir(), "spotify-test-mongo.json"),
    JSON.stringify({ pid: child.pid, dbPath, port }),
  );
}
