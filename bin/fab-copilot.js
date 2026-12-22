#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";

const { values, positionals } = parseArgs({
  options: {
    model: { type: "string", short: "m", default: process.env.COPILOT_MODEL || "auto" },
    pattern: { type: "string", short: "p" },
    list: { type: "boolean", short: "l" },
    listpatterns: { type: "boolean" },
    models: { type: "boolean", short: "L" },
    listmodels: { type: "boolean" },
    stream: { type: "boolean", short: "s" },
    output: { type: "string", short: "o" },
    extract: { type: "boolean" },
    "extract-last": { type: "boolean" },
    readpattern: { type: "string" },
    "print-prompt": { type: "boolean" },
    "dry-run": { type: "boolean" },
    version: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
});

const patternsDir = path.join(os.homedir(), ".config/fabric/patterns");

function writeOutput(file, content) {
  const text = content.endsWith("\n") ? content : `${content}\n`;
  fs.writeFileSync(file, text, { flag: "wx", mode: 0o600 });
}

function extractCodeBlock(text, last) {
  let fence;
  let indent = 0;
  let body = [];
  let result;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) {
      if (match && (match[2][0] !== "`" || !match[3].includes("`"))) {
        fence = match[2];
        indent = match[1].length;
        body = [];
      }
    } else if (match && match[2][0] === fence[0] &&
               match[2].length >= fence.length && match[3].trim() === "") {
      result = body.join("\n");
      if (!last) return result;
      fence = undefined;
    } else {
      body.push(line.replace(new RegExp(`^ {0,${indent}}`), ""));
    }
  }
  if (fence) result = body.join("\n");
  return result ?? text;
}

if (values.help) {
  console.log(`Usage: echo 'text' | fab-copilot [options] <pattern>

Options:
  -p, --pattern <name>  Select a pattern (or pass it positionally)
  -m, --model <id>   Copilot model ID (default: $COPILOT_MODEL or "auto")
  -l, --listpatterns List installed Fabric patterns (--list is an alias)
  -L, --listmodels   List available GitHub Copilot models (--models is an alias)
  -s, --stream       Stream the response as it is generated
  -o, --output <file> Save the response to a file
      --extract       Return the first fenced code block from the response
      --extract-last  Return the last fenced code block from the response
      --readpattern <name> Print an installed pattern without running it
      --print-prompt  Print the prompt instead of running the model
      --dry-run       Show what would be sent without running the model
      --version       Show the fab-copilot version
  -h, --help         Show this help message`);
  process.exit(0);
}

if (values.version) {
  const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  console.log(version);
  process.exit(0);
}

if (values.list || values.listpatterns) {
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

if (!values.models && !values.listmodels && values.readpattern) {
  const patternPath = path.join(patternsDir, values.readpattern, "system.md");
  if (!fs.existsSync(patternPath)) {
    console.error(`Pattern not found: ${patternPath}`);
    process.exit(1);
  }
  process.stdout.write(fs.readFileSync(patternPath, "utf8"));
  process.exit(0);
}

let systemPrompt;
let userInput;
if (!values.models && !values.listmodels) {
  if (values.extract && values["extract-last"]) {
    console.error("Error: --extract and --extract-last cannot be used together.");
    process.exit(1);
  }
  if (positionals.length > 1 || (values.pattern && positionals.length > 0)) {
    console.error("Error: Specify the pattern once, either with --pattern or positionally.");
    process.exit(1);
  }
  if (values["print-prompt"] && values["dry-run"]) {
    console.error("Error: --print-prompt and --dry-run cannot be used together.");
    process.exit(1);
  }

  const pattern = values.pattern || positionals[0];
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
  if (values["print-prompt"] || values["dry-run"]) {
    const prompt = `System:\n${systemPrompt}\n\nUser:\n${userInput}`;
    if (values.output) writeOutput(values.output, prompt);
    else process.stdout.write(prompt);
    process.exit(0);
  }
}

const client = new CopilotClient({
  mode: "coding-agent",
  runtime: RuntimeConnection.forSpawnedStdio(),
});
await client.start();

try {
  if (values.models || values.listmodels) {
    const models = await client.listModels();
    models.forEach((m) => console.log(m.id));
  } else {
    const session = await client.createSession({
      model: values.model,
      tools: { availableTools: [] },
      events: { streaming: Boolean(values.stream) },
      systemMessage: { mode: "replace", content: systemPrompt },
    });

    try {
      const bufferOutput = values.extract || values["extract-last"];
      let streamed = false;
      if (values.stream && !bufferOutput) {
        session.on("assistant.message_delta", (e) => {
          streamed = true;
          process.stdout.write(e.data.deltaContent);
        });
      }
      const message = await session.sendAndWait({ prompt: userInput });
      if (!message) throw new Error("No response received from Copilot.");
      let response = message.data.content;
      if (bufferOutput) response = extractCodeBlock(response, values["extract-last"]);
      if (!streamed) process.stdout.write(response);
      process.stdout.write("\n");
      if (values.output) writeOutput(values.output, response);
    } finally {
      await session.disconnect();
    }
  }
} finally {
  await client.stop();
}
