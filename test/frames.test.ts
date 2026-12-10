import { describe, expect, it } from "vitest";

import {
  buildAnthropicFrames,
  buildAnthropicMessage,
  buildOpenAiFrames,
  compareRequest,
  resolveChunking,
  serializeFrame,
  serializeFrames,
  splitText,
  type PendingTurns,
} from "../src/index.js";

interface Chunk {
  choices: { delta: { content?: string }; finish_reason: string | null }[];
  usage?: Record<string, number>;
}

describe("切分", () => {
  it("按片数或字符数切，拼回去一字不差", () => {
    expect(splitText("abcdefghij", { size: 4 })).toEqual(["abcd", "efgh", "ij"]);
    expect(splitText("abcdefghij", { count: 3 })).toEqual(["abcd", "efgh", "ij"]);
    expect(splitText("", { size: 1 })).toEqual([]);
    expect(splitText("ab", { size: 5 })).toEqual(["ab"]);
  });

  it("两样都给就没有道理可讲，直接报错", () => {
    expect(() => resolveChunking({ chunkSize: 2, chunks: 3 })).toThrow(/Pass either chunkSize or chunks/);
    expect(() => resolveChunking({ chunkSize: 0 })).toThrow(/positive integer/);
    expect(() => resolveChunking({ chunks: 1.5 })).toThrow(/positive integer/);
  });
});

describe("帧构造（不起服务）", () => {
  it("OpenAI：一条 assistant 轮换成帧，正文按 chunkSize 切", () => {
    const frames = buildOpenAiFrames(
      { role: "assistant", content: "abcdef" },
      { chunking: { size: 2 }, turnIndex: 2, usage: { inputTokens: 1, outputTokens: 2 } },
    );
    expect(frames.map((frame) => frame.data)).toMatchObject([
      { choices: [{ delta: { role: "assistant", content: "" } }] },
      { choices: [{ delta: { content: "ab" } }] },
      { choices: [{ delta: { content: "cd" } }] },
      { choices: [{ delta: { content: "ef" } }] },
      { choices: [{ finish_reason: "stop" }], usage: { total_tokens: 3 } },
      "[DONE]",
    ]);
    expect((frames[1]?.data as Chunk & { id: string }).id).toBe("chatcmpl-fake-3");
  });

  it("序列化：data 行加空行，event 行可省", () => {
    expect(serializeFrame({ data: "[DONE]", raw: true })).toBe("data: [DONE]\n\n");
    expect(serializeFrame({ event: "ping", data: { type: "ping" } })).toBe(
      'event: ping\ndata: {"type":"ping"}\n\n',
    );
    expect(
      serializeFrames([
        { event: "a", data: 1 },
        { data: 2 },
      ]),
    ).toBe('event: a\ndata: 1\n\ndata: 2\n\n');
  });

  it("Anthropic：正文块与工具块共用一套 index", () => {
    const frames = buildAnthropicFrames({
      role: "assistant",
      content: "a",
      reasoning: "t",
      toolCalls: [{ name: "read", arguments: "{}" }],
    });
    const starts = frames.filter((frame) => frame.event === "content_block_start");
    expect(starts.map((frame) => (frame.data as { index: number }).index)).toEqual([0, 1, 2]);
    expect(frames.at(-1)?.event).toBe("message_stop");
  });

  it("Anthropic 非流式：坏 JSON 参数只能走流式，这里直接报错", () => {
    expect(() =>
      buildAnthropicMessage({ role: "assistant", toolCalls: [{ name: "read", arguments: "{" }] }),
    ).toThrow(/Broken JSON can only be streamed/);
    // 流式不解析，坏 JSON 照样能发完
    expect(() =>
      buildAnthropicFrames({ role: "assistant", toolCalls: [{ name: "read", arguments: "{" }] }),
    ).not.toThrow();
  });

  it("工具调用缺 id 时按位置派生，两个协议同一个", () => {
    const openai = buildOpenAiFrames({ role: "assistant", toolCalls: [{ name: "read", arguments: "" }] });
    const anthropic = buildAnthropicFrames(
      { role: "assistant", toolCalls: [{ name: "read", arguments: "" }] },
      { turnIndex: 0 },
    );
    const openaiId = JSON.stringify(openai[1]?.data);
    const anthropicId = JSON.stringify(anthropic[1]?.data);
    expect(openaiId).toContain("call_1_1");
    expect(anthropicId).toContain("call_1_1");
  });
});

describe("对齐校验", () => {
  const expected: PendingTurns = {
    system: null,
    turns: [
      { scriptIndex: 0, role: "user", text: "第一句" },
      { scriptIndex: 2, role: "tool", text: "结果", toolCallId: "c1" },
    ],
  };

  it("客户端裁掉早期历史、只带最新一轮，也能对上", () => {
    const mismatch = compareRequest(expected, {
      system: null,
      turns: [{ role: "tool", text: "结果", toolCallId: "c1" }],
    });
    expect(mismatch).toBeNull();
  });

  it("工具 id 不同就红", () => {
    const mismatch = compareRequest(expected, {
      system: null,
      turns: [
        { role: "user", text: "第一句" },
        { role: "tool", text: "结果", toolCallId: "c2" },
      ],
    });
    expect(mismatch?.reason).toBe("toolCallId");
    expect(mismatch?.scriptTurn).toBe(2);
  });

  it("剧本写了 system 就要比对", () => {
    const mismatch = compareRequest({ ...expected, system: "你是助手" }, { system: null, turns: [] });
    expect(mismatch?.reason).toBe("system");
  });
});
