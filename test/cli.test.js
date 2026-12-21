import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "bin", "fab-copilot.js");
const mockSdk = path.join(root, "test", "fixtures", "mock-sdk.js");

async function setup(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), "fab-copilot-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const patterns = path.join(home, ".config", "fabric", "patterns");
  await mkdir(path.join(patterns, "summarize"), { recursive: true });
  await writeFile(path.join(patterns, "summarize", "system.md"), "Test pattern");
  return {
    home,
    log: path.join(home, "sdk.log"),
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      COPILOT_MODEL: "test-model",
      MOCK_LOG: path.join(home, "sdk.log"),
    },
  };
}

function run(args, env, input = (stdin) => stdin.end()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--no-warnings",
      "--experimental-test-module-mocks",
      "--import", mockSdk,
      cli,
      ...args,
    ], { env, stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    input(child.stdin);
  });
}

test("reads delayed input and split UTF-8 before streaming the response", async (t) => {
  const { env, log } = await setup(t);
  env.MOCK_EXPECTED_INPUT = "Delayed café transcript\n";
  const result = await run(["summarize"], env, (stdin) => {
    setTimeout(() => {
      stdin.write(Buffer.from("Delayed caf\xc3", "latin1"));
      setTimeout(() => stdin.end(Buffer.from("\xa9 transcript\n", "latin1")), 50);
    }, 300);
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "mock response\n");
  assert.equal(await readFile(log, "utf8"), "start\ncreate\ndisconnect\nstop\n");
});

test("cleans up session and client when sending fails", async (t) => {
  const { env, log } = await setup(t);
  env.MOCK_EXPECTED_INPUT = "input";
  env.MOCK_SEND_ERROR = "1";
  const result = await run(["summarize"], env, (stdin) => stdin.end("input"));
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /mock send failed/);
  assert.equal(await readFile(log, "utf8"), "start\ncreate\ndisconnect\nstop\n");
});

test("lists models and stops the client", async (t) => {
  const { env, log } = await setup(t);
  const result = await run(["--models"], env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "model-one\nmodel-two\n");
  assert.equal(await readFile(log, "utf8"), "start\nstop\n");
});

test("reports a missing pattern without starting the client", async (t) => {
  const { env, log } = await setup(t);
  const result = await run(["missing"], env);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Pattern not found/);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});
