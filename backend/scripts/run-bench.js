/**
 * Boots a throwaway mongod, runs the latency benchmark against it, and tears it
 * down. Reuses the same lifecycle helpers as the Jest global setup so the
 * benchmark measures the same database configuration the tests do.
 */

const { spawnSync } = require("child_process");
const path = require("path");

const backendRoot = path.resolve(__dirname, "..");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET =
  process.env.JWT_SECRET || "bench-secret-value-at-least-32-characters-long";
process.env.LOG_LEVEL = "silent";

const register = require("ts-node").register;
register({ transpileOnly: true, project: path.join(backendRoot, "tsconfig.json") });

const globalSetup = require(path.join(backendRoot, "tests/globalSetup.ts")).default;
const globalTeardown = require(path.join(backendRoot, "tests/globalTeardown.ts")).default;

(async () => {
  await globalSetup();

  const result = spawnSync(
    process.execPath,
    [
      "-r",
      require.resolve("ts-node/register/transpile-only"),
      path.join(backendRoot, "tests/latency.bench.ts"),
    ],
    { stdio: "inherit", env: process.env, cwd: backendRoot },
  );

  await globalTeardown();
  process.exit(result.status ?? 1);
})().catch(async (error) => {
  console.error(error);
  await globalTeardown().catch(() => undefined);
  process.exit(1);
});
