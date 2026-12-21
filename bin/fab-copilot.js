#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";

const { values, positionals } = parseArgs({
  options: {
    model: { type: "string", short: "m", default: process.env.COPILOT_MODEL || "auto" },
    list: { type: "boolean", short: "l" },
    models: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});

const patternsDir = path.join(os.homedir(), ".config/fabric/patterns");

if (values.help) {
  console.log(`Usage: echo 'text' | fab-copilot [options] <pattern>

Options:
  -m, --model <id>   Copilot model ID (default: $COPILOT_MODEL or "auto")
  -l, --list         List installed Fabric patterns
      --models       List available GitHub Copilot models
  -h, --help         Show this help message`);
  process.exit(0);
}

if (values.list) {
  if (!fs.existsSync(patternsDir)) {
    console.error(`Patterns directory not found: ${patternsDir}`);
    process.exit(1);
  }
  fs.readdirSync(patternsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .forEach((name) => console.log(name));
  process.exit(0);
}

let systemPrompt;
let userInput;
if (!values.models) {
  const pattern = positionals[0];
  if (!pattern) {
    console.error("Error: Missing <pattern> argument. Use -l to list patterns or -h for help.");
    process.exit(1);
  }

  const patternPath = path.join(patternsDir, pattern, "system.md");
  if (!fs.existsSync(patternPath)) {
    console.error(`Pattern not found: ${patternPath}`);
    process.exit(1);
  }

  if (process.stdin.isTTY) {
    console.error("Error: No input piped via stdin.");
    process.exit(1);
  }

  systemPrompt = fs.readFileSync(patternPath, "utf8");
  const chunks = [];
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  userInput = chunks.join("");
}

const client = new CopilotClient({
  mode: "coding-agent",
  runtime: RuntimeConnection.forSpawnedStdio(),
});
await client.start();

try {
  if (values.models) {
    const models = await client.listModels();
    models.forEach((m) => console.log(m.id));
  } else {
    const session = await client.createSession({
      model: values.model,
      tools: { availableTools: [] },
      events: { streaming: true },
      systemMessage: { mode: "replace", content: systemPrompt },
    });

    try {
      session.on("assistant.message_delta", (e) => process.stdout.write(e.data.deltaContent));
      await session.sendAndWait({ prompt: userInput });
      process.stdout.write("\n");
    } finally {
      await session.disconnect();
    }
  }
} finally {
  await client.stop();
}
