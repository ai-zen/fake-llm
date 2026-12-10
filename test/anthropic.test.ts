import { describe, expect, it } from "vitest";

import { startFakeLlm } from "../src/index.js";
import { postAnthropic, readSse, type ParsedFrame } from "./helpers.js";

interface AnthropicEvent {
  type: string;
  index?: number;
  message?: Record<string, unknown>;
  content_block?: Record<string, unknown>;
  delta?: Record<string, unknown>;
  usage?: Record<string, number>;
}

function eventsOf(frames: ParsedFrame[]): AnthropicEvent[] {
  return frames.map((frame) => frame.json as AnthropicEvent);
}

function textOf(frames: ParsedFrame[]): string {
  return eventsOf(frames)
    .filter((event) => event.delta?.type === "text_delta")
    .map((event) => String(event.delta?.text ?? ""))
    .join("");
}

describe("Anthropic 流", () => {
  it("事件序与正文都按协议来，每帧带 event 行", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "你好，我是假模型。", usage: { inputTokens: 4, outputTokens: 9 } },
      ],
      chunks: 3,
    });
    try {
      const response = await postAnthropic(llm, {
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(response.status).toBe(200);
      const frames = await readSse(response);

      expect(frames.map((frame) => frame.event)).toEqual([
        "message_start",
        "content_block_start",
        "content_block_delta",
        "content_block_delta",
        "content_block_delta",
        "content_block_stop",
        "message_delta",
        "message_stop",
      ]);
      // 每帧的 data.type 与 event 行必须一致，客户端只认其中一处就会踩空
      for (const frame of frames) {
        expect((frame.json as AnthropicEvent).type).toBe(frame.event);
      }

      const start = frames[0]?.json as AnthropicEvent;
      expect(start.message?.id).toBe("msg_fake_1");
      expect(start.message?.role).toBe("assistant");
      expect(start.message?.content).toEqual([]);
      expect(start.message?.usage).toEqual({ input_tokens: 4, output_tokens: 0 });
      expect(textOf(frames)).toBe("你好，我是假模型。");
      expect((frames.at(-2)?.json as AnthropicEvent).delta).toEqual({
        stop_reason: "end_turn",
        stop_sequence: null,
      });
      expect((frames.at(-2)?.json as AnthropicEvent).usage).toEqual({ output_tokens: 9 });
    } finally {
      await llm.close();
    }
  });

  it("工具调用是 tool_use 块，参数逐片发 input_json_delta", async () => {
    const llm = await startFakeLlm({
      script: [
        {
          role: "assistant",
          toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.json" } }],
        },
      ],
      chunks: 3,
      verify: false,
    });
    try {
      const frames = await readSse(await postAnthropic(llm, { stream: true, messages: [] }));
      const events = eventsOf(frames);
      const start = events.find((event) => event.content_block?.type === "tool_use");
      expect(start?.content_block).toEqual({ type: "tool_use", id: "c1", name: "read_file", input: {} });

      const partial = events
        .filter((event) => event.delta?.type === "input_json_delta")
        .map((event) => String(event.delta?.partial_json ?? ""))
        .join("");
      expect(JSON.parse(partial)).toEqual({ path: "a.json" });
      expect(events.at(-2)?.delta).toEqual({ stop_reason: "tool_use", stop_sequence: null });
    } finally {
      await llm.close();
    }
  });

  it("思维链是 thinking 块，收尾带 signature_delta", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "答案", reasoning: "先想想" }],
      chunkSize: 1,
      verify: false,
    });
    try {
      const events = eventsOf(await readSse(await postAnthropic(llm, { stream: true, messages: [] })));
      expect(events.find((event) => event.content_block?.type === "thinking")?.index).toBe(0);
      expect(events.find((event) => event.content_block?.type === "text")?.index).toBe(1);
      expect(events.some((event) => event.delta?.type === "signature_delta")).toBe(true);
      expect(events.filter((event) => event.type === "content_block_stop").map((event) => event.index)).toEqual([
        0, 1,
      ]);
    } finally {
      await llm.close();
    }
  });

  it("ping：要才有，紧跟在 message_start 后面", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "好" }],
      ping: true,
      verify: false,
    });
    try {
      const frames = await readSse(await postAnthropic(llm, { stream: true, messages: [] }));
      expect(frames.map((frame) => frame.event).slice(0, 3)).toEqual([
        "message_start",
        "ping",
        "content_block_start",
      ]);
    } finally {
      await llm.close();
    }
  });

  it("非流式：message 一条整包，工具参数是解析好的对象", async () => {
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
      const response = await postAnthropic(llm, { stream: false, messages: [] });
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.type).toBe("message");
      expect(body.content).toEqual([
        { type: "text", text: "读一下" },
        { type: "tool_use", id: "c1", name: "read_file", input: { path: "a.json" } },
      ]);
      expect(body.stop_reason).toBe("tool_use");
      expect(body.usage).toEqual({ input_tokens: 0, output_tokens: 0 });
    } finally {
      await llm.close();
    }
  });
});

describe("Anthropic 剧本对齐", () => {
  const script = [
    { role: "user" as const, content: "读文件" },
    { role: "assistant" as const, toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
    { role: "tool" as const, toolCallId: "c1", content: "内容" },
    { role: "assistant" as const, content: "完了" },
  ];

  it("tool_result 块归一化之后与剧本的 tool 轮对得上", async () => {
    const llm = await startFakeLlm({ script });
    try {
      const first = await postAnthropic(llm, {
        stream: true,
        messages: [{ role: "user", content: "读文件" }],
      });
      await first.text();

      const second = await postAnthropic(llm, {
        stream: true,
        messages: [
          { role: "user", content: "读文件" },
          { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "read", input: {} }] },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "内容" }] },
        ],
      });
      expect(second.status).toBe(200);
      expect(textOf(await readSse(second))).toBe("完了");
    } finally {
      await llm.close();
    }
  });

  it("正文对不上：错误体是 Anthropic 的形状", async () => {
    const llm = await startFakeLlm({ script });
    try {
      const response = await postAnthropic(llm, {
        stream: true,
        messages: [{ role: "user", content: "读别的" }],
      });
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        type: string;
        error: { type: string; message: string; details: { scriptTurn: number } };
      };
      expect(body.type).toBe("error");
      expect(body.error.type).toBe("invalid_request_error");
      expect(body.error.details.scriptTurn).toBe(0);
    } finally {
      await llm.close();
    }
  });
});
