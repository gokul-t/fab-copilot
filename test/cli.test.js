import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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

function run(args, env, input = (stdin) => stdin.end(), onOutput = () => {}) {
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
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      onOutput(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    input(child.stdin);
  });
}

test("reads delayed input and split UTF-8 before generating the response", async (t) => {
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

for (const streaming of [false, true]) {
  test(`${streaming ? "streams" : "buffers"} output until response completion`, async (t) => {
    const { env, log } = await setup(t);
    env.MOCK_EXPECTED_INPUT = "input";
    env.MOCK_CHECK_STREAM = "1";
    let completedAtFirstOutput;
    const args = streaming ? ["--stream", "summarize"] : ["summarize"];
    const result = await run(args, env, (stdin) => stdin.end("input"), () => {
      completedAtFirstOutput ??= readFileSync(log, "utf8").includes("response-complete");
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "mock response\n");
    assert.equal(completedAtFirstOutput, !streaming);
  });
}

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

test("supports Fabric pattern, extraction, and output flags", async (t) => {
  const { env, home } = await setup(t);
  const output = path.join(home, "result.txt");
  env.MOCK_EXPECTED_INPUT = "input";
  env.MOCK_RESPONSE = "before\n```js\nfirst\n```\n```txt\nlast\n```\nafter";

  const result = await run(["--pattern", "summarize", "--extract-last", "--output", output], env, (stdin) => {
    stdin.end("input");
  });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "last\n");
  assert.equal(await readFile(output, "utf8"), "last\n");
});

test("streaming with extraction waits for the full response", async (t) => {
  const { env, log } = await setup(t);
  env.MOCK_EXPECTED_INPUT = "input";
  env.MOCK_CHECK_STREAM = "1";
  env.MOCK_RESPONSE = "before\n~~~js\ncode\n~~~\nafter";
  let completedAtFirstOutput;
  const result = await run(["-s", "-p", "summarize", "--extract"], env, (stdin) => stdin.end("input"), () => {
    completedAtFirstOutput ??= readFileSync(log, "utf8").includes("response-complete");
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "code\n");
  assert.equal(completedAtFirstOutput, true);
});

test("exports the prompt to a file without starting Copilot", async (t) => {
  const { env, home, log } = await setup(t);
  const output = path.join(home, "prompt.txt");
  const result = await run(["-p", "summarize", "--print-prompt", "-o", output], env, (stdin) => stdin.end("input"));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(await readFile(output, "utf8"), "System:\nTest pattern\n\nUser:\ninput\n");
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("reports a missing pattern without starting the client", async (t) => {
  const { env, log } = await setup(t);
  const result = await run(["missing"], env);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /Pattern not found/);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("lists and reads installed patterns without starting Copilot", async (t) => {
  const { env, home, log } = await setup(t);
  const patterns = path.join(home, ".config", "fabric", "patterns");
  await mkdir(path.join(patterns, "analyze"));
  await writeFile(path.join(patterns, "not-a-directory"), "ignored");
  for (const flag of ["-l", "--list", "--listpatterns"]) {
    const result = await run([flag], env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "analyze\nsummarize\n");
  }
  const read = await run(["--readpattern", "summarize"], env);
  assert.equal(read.code, 0, read.stderr);
  assert.equal(read.stdout, "Test pattern");
  const missing = await run(["--readpattern", "missing"], env);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /Pattern not found/);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("supports all model listing aliases", async (t) => {
  const { env } = await setup(t);
  for (const flag of ["-L", "--models", "--listmodels"]) {
    const result = await run([flag], env);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "model-one\nmodel-two\n");
  }
});

test("passes explicit and default model selection to the SDK", async (t) => {
  const { env } = await setup(t);
  env.MOCK_EXPECTED_INPUT = "input";
  for (const flag of ["-m", "--model"]) {
    env.MOCK_EXPECTED_MODEL = "selected-model";
    const result = await run([flag, "selected-model", "-p", "summarize"], env, (stdin) => stdin.end("input"));
    assert.equal(result.code, 0, result.stderr);
  }
  delete env.COPILOT_MODEL;
  env.MOCK_EXPECTED_MODEL = "auto";
  const result = await run(["summarize"], env, (stdin) => stdin.end("input"));
  assert.equal(result.code, 0, result.stderr);
});

test("prints help and package version without starting Copilot", async (t) => {
  const { env, log } = await setup(t);
  for (const flag of ["-h", "--help"]) {
    const result = await run([flag], env);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /--pattern/);
    assert.match(result.stdout, /--stream/);
  }
  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const result = await run(["--version"], env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, `${version}\n`);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("prints both offline prompt modes without starting Copilot", async (t) => {
  const { env, log } = await setup(t);
  for (const flag of ["--print-prompt", "--dry-run"]) {
    const result = await run([flag, "summarize"], env, (stdin) => stdin.end("input"));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, "System:\nTest pattern\n\nUser:\ninput");
  }
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("writes streamed output securely and refuses to overwrite", async (t) => {
  const { env, home } = await setup(t);
  const output = path.join(home, "result.txt");
  env.MOCK_EXPECTED_INPUT = "input";
  const args = ["-s", "-o", output, "-p", "summarize"];
  const result = await run(args, env, (stdin) => stdin.end("input"));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "mock response\n");
  assert.equal(await readFile(output, "utf8"), "mock response\n");
  if (process.platform !== "win32") assert.equal((await stat(output)).mode & 0o777, 0o600);
  const again = await run(args, env, (stdin) => stdin.end("input"));
  assert.notEqual(again.code, 0);
  assert.match(again.stderr, /EEXIST/);
  assert.equal(await readFile(output, "utf8"), "mock response\n");
});

test("extracts fenced blocks and falls back to the full response", async (t) => {
  const { env } = await setup(t);
  env.MOCK_EXPECTED_INPUT = "input";
  const cases = [
    ["--extract", "before\n  ````js\n  first\n  ````\nafter", "first\n"],
    ["--extract-last", "~~~\nfirst\n~~~\n```\nlast\n```", "last\n"],
    ["--extract", "no fences", "no fences\n"],
    ["--extract", "~~~\nunclosed", "unclosed\n"],
  ];
  for (const [flag, response, expected] of cases) {
    env.MOCK_RESPONSE = response;
    const result = await run([flag, "summarize"], env, (stdin) => stdin.end("input"));
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test("rejects conflicting and unknown options without starting Copilot", async (t) => {
  const { env, log } = await setup(t);
  const cases = [
    [["--extract", "--extract-last", "summarize"], /cannot be used together/],
    [["--print-prompt", "--dry-run", "summarize"], /cannot be used together/],
    [["-p", "summarize", "summarize"], /Specify the pattern once/],
    [["--temperature", "0.5", "summarize"], /Unknown option/],
  ];
  for (const [args, error] of cases) {
    const result = await run(args, env);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, error);
  }
  await assert.rejects(readFile(log), { code: "ENOENT" });
});
