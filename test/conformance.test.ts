import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";

import { startFakeLlm } from "../src/index.js";

/**
 * 这一份只干一件事：让官方解析器自己说我们的帧对不对。
 * 协议形状写错的时候，裸 fetch 只能证明「我们符合自己的理解」，SDK 才会当场抛。
 */
describe("官方 SDK 验收", () => {
  it("OpenAI SDK：流式正文拼得回来", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "你好，我是假模型。" },
      ],
      chunks: 4,
    });
    try {
      const client = new OpenAI({ apiKey: "test-key", baseURL: llm.openai.baseUrl, maxRetries: 0 });
      const stream = await client.chat.completions.create({
        model: "fake-model",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      });

      let text = "";
      let finish: string | null = null;
      for await (const chunk of stream) {
        text += chunk.choices[0]?.delta?.content ?? "";
        finish = chunk.choices[0]?.finish_reason ?? finish;
      }
      expect(text).toBe("你好，我是假模型。");
      expect(finish).toBe("stop");
    } finally {
      await llm.close();
    }
  });

  it("OpenAI SDK：非流式整包与工具调用", async () => {
    const llm = await startFakeLlm({
      script: [
        {
          role: "assistant",
          content: "读一下",
          toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.json" } }],
        },
      ],
      verify: false,
    });
    try {
      const client = new OpenAI({ apiKey: "test-key", baseURL: llm.openai.baseUrl, maxRetries: 0 });
      const completion = await client.chat.completions.create({
        model: "fake-model",
        messages: [],
      });
      const message = completion.choices[0]?.message;
      expect(message?.content).toBe("读一下");
      const call = message?.tool_calls?.[0];
      expect(call?.type).toBe("function");
      const fn = call?.type === "function" ? call.function : undefined;
      expect(fn?.name).toBe("read_file");
      expect(JSON.parse(fn?.arguments ?? "{}")).toEqual({ path: "a.json" });
      expect(completion.choices[0]?.finish_reason).toBe("tool_calls");
    } finally {
      await llm.close();
    }
  });

  it("Anthropic SDK：流式最后能拼成一条完整 message", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "你好，我是假模型。", usage: { inputTokens: 4, outputTokens: 9 } },
      ],
      chunks: 3,
    });
    try {
      const client = new Anthropic({ apiKey: "test-key", baseURL: llm.anthropic.baseUrl, maxRetries: 0 });
      const message = await client.messages
        .stream({ model: "fake-model", max_tokens: 64, messages: [{ role: "user", content: "hi" }] })
        .finalMessage();

      expect(message.content).toEqual([{ type: "text", text: "你好，我是假模型。" }]);
      expect(message.stop_reason).toBe("end_turn");
      expect(message.role).toBe("assistant");
    } finally {
      await llm.close();
    }
  });

  it("Anthropic SDK：非流式与 tool_use 块", async () => {
    const llm = await startFakeLlm({
      script: [
        {
          role: "assistant",
          toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.json" } }],
        },
      ],
      verify: false,
    });
    try {
      const client = new Anthropic({ apiKey: "test-key", baseURL: llm.anthropic.baseUrl, maxRetries: 0 });
      const message = await client.messages.create({ model: "fake-model", max_tokens: 64, messages: [] });
      expect(message.content[0]).toMatchObject({
        type: "tool_use",
        id: "c1",
        name: "read_file",
        input: { path: "a.json" },
      });
      expect(message.stop_reason).toBe("tool_use");
    } finally {
      await llm.close();
    }
  });
});
