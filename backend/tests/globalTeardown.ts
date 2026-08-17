import fs from "fs";
import os from "os";
import path from "path";

const stateFile = path.join(os.tmpdir(), "spotify-test-mongo.json");

export default async function globalTeardown(): Promise<void> {
  if (!fs.existsSync(stateFile)) return;

  const { pid, dbPath } = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
    pid: number;
    dbPath: string;
  };

  try {
    // SIGTERM lets mongod flush and close cleanly.
    process.kill(pid, "SIGTERM");

    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0); // signal 0 only probes for existence
        await new Promise((resolve) => setTimeout(resolve, 200));
      } catch {
        break; // process is gone
      }
    }
  } catch {
    // Already exited.
  }

  fs.rmSync(dbPath, { recursive: true, force: true });
  fs.rmSync(stateFile, { force: true });
}
