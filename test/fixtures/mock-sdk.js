import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { mock } from "node:test";

function log(event) {
  appendFileSync(process.env.MOCK_LOG, `${event}\n`);
}

class CopilotClient {
  constructor(options) {
    assert.equal(options.mode, "coding-agent");
    assert.deepEqual(options.runtime, { kind: "mock-stdio" });
  }

  async start() {
    log("start");
  }

  async listModels() {
    return [{ id: "model-one" }, { id: "model-two" }];
  }

  async createSession(options) {
    assert.equal(options.model, process.env.MOCK_EXPECTED_MODEL || "test-model");
    assert.deepEqual(options.tools, { availableTools: [] });
    assert.equal(typeof options.events.streaming, "boolean");
    assert.deepEqual(options.systemMessage, { mode: "replace", content: "Test pattern" });
    log("create");

    let onDelta;
    return {
      on(event, handler) {
        assert.equal(event, "assistant.message_delta");
        onDelta = handler;
      },
      async sendAndWait({ prompt }) {
        assert.equal(prompt, process.env.MOCK_EXPECTED_INPUT);
        if (process.env.MOCK_SEND_ERROR) throw new Error("mock send failed");
        const content = process.env.MOCK_RESPONSE ?? "mock response";
        if (options.events.streaming) {
          onDelta?.({ data: { deltaContent: content } });
        }
        if (process.env.MOCK_CHECK_STREAM) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          log("response-complete");
        }
        return { data: { content } };
      },
      async disconnect() {
        log("disconnect");
      },
    };
  }

  async stop() {
    log("stop");
  }
}

mock.module("@microsoft/copilot-sdk", {
  namedExports: {
    CopilotClient,
    RuntimeConnection: { forSpawnedStdio: () => ({ kind: "mock-stdio" }) },
  },
});
