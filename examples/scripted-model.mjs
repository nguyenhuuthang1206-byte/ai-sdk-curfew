import { MockLanguageModelV4 } from "ai/test";

/** A stand-in for a language model: makes the given tool calls in order, then answers. No API key needed. */
export function scriptedModel(calls) {
  let i = 0;
  const usage = {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  };
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const call = calls[i++];
      return call
        ? {
            content: [{ type: "tool-call", toolCallId: `call-${i}`, toolName: call.toolName, input: JSON.stringify(call.input) }],
            finishReason: { unified: "tool-calls", raw: undefined }, usage, warnings: [],
          }
        : { content: [{ type: "text", text: "done" }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
    },
  });
}
