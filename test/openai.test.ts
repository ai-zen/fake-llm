import { describe, expect, it } from "vitest";

import { startFakeLlm } from "../src/index.js";
import { parseSse, postOpenAi, readSse, sleep, type ParsedFrame } from "./helpers.js";

interface ToolCallDelta {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface Chunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    delta: { content?: string; reasoning_content?: string; role?: string; tool_calls?: ToolCallDelta[] };
    finish_reason: string | null;
  }[];
  usage?: Record<string, number>;
}

function chunksOf(frames: ParsedFrame[]): Chunk[] {
  const chunks: Chunk[] = [];
  for (const frame of frames) {
    const chunk = frame.json as Chunk | undefined;
    if (chunk !== undefined && Array.isArray(chunk.choices)) chunks.push(chunk);
  }
  return chunks;
}

function contentPieces(frames: ParsedFrame[]): string[] {
  return chunksOf(frames).flatMap((chunk) =>
    chunk.choices.flatMap((choice) =>
      choice.delta.content === undefined || choice.delta.content === ""
        ? []
        : [choice.delta.content],
    ),
  );
}

function contentOf(frames: ParsedFrame[]): string {
  return contentPieces(frames).join("");
}

function argumentPieces(frames: ParsedFrame[]): string[] {
  return chunksOf(frames).flatMap((chunk) =>
    chunk.choices.flatMap((choice) =>
      (choice.delta.tool_calls ?? []).flatMap((call) => call.function?.arguments ?? []),
    ),
  );
}

describe("OpenAI 流", () => {
  it("正文按片发完，拼回去一字不差", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "你好，我是假模型。" },
      ],
      chunks: 4,
    });
    try {
      const response = await postOpenAi(llm, {
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");

      const frames = parseSse(await response.text());
      expect(frames.at(-1)?.data).toBe("[DONE]");

      const chunks = chunksOf(frames.slice(0, -1));
      expect(chunks[0]?.choices[0]?.delta).toEqual({ role: "assistant", content: "" });
      expect(chunks[0]?.object).toBe("chat.completion.chunk");
      expect(chunks[0]?.model).toBe("fake-llm");
      expect(contentOf(frames)).toBe("你好，我是假模型。");

      const closing = chunks.at(-1);
      expect(closing?.choices[0]?.finish_reason).toBe("stop");
      expect(closing?.choices[0]?.delta).toEqual({});
      expect(closing?.usage).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
    } finally {
      await llm.close();
    }
  });

  it("chunkSize 决定每一片的长度", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "abcdefghij" }],
      chunkSize: 3,
      verify: false,
    });
    try {
      const frames = await readSse(await postOpenAi(llm, { stream: true, messages: [] }));
      expect(contentPieces(frames)).toEqual(["abc", "def", "ghi", "j"]);
    } finally {
      await llm.close();
    }
  });

  it("工具调用：首帧带 id 与名字，参数逐片拼回原串", async () => {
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
      const frames = await readSse(await postOpenAi(llm, { stream: true, messages: [] }));
      const chunks = chunksOf(frames.slice(0, -1));
      const calls = chunks.flatMap((chunk) =>
        chunk.choices.flatMap((choice) => choice.delta.tool_calls ?? []),
      );

      expect(calls[0]).toEqual({
        index: 0,
        id: "c1",
        type: "function",
        function: { name: "read_file", arguments: "" },
      });
      expect(calls.slice(1).every((call) => call.id === undefined)).toBe(true);
      expect(argumentPieces(frames).join("")).toBe('{"path":"a.json"}');
      expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe("tool_calls");
    } finally {
      await llm.close();
    }
  });

  it("思维链在正文之前，两者各自切片", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "答案", reasoning: "先想想" }],
      chunkSize: 1,
      verify: false,
    });
    try {
      const frames = await readSse(await postOpenAi(llm, { stream: true, messages: [] }));
      const order = chunksOf(frames)
        .flatMap((chunk) => chunk.choices.map((choice) => choice.delta))
        .filter((delta) => (delta.reasoning_content ?? "") !== "" || (delta.content ?? "") !== "")
        .map((delta) => (delta.reasoning_content === undefined ? "content" : "reasoning"));
      expect(order).toEqual(["reasoning", "reasoning", "reasoning", "content", "content"]);
    } finally {
      await llm.close();
    }
  });

  it("include_usage：用量单独一帧，choices 为空", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "好", usage: { inputTokens: 5, outputTokens: 2 } }],
      verify: false,
    });
    try {
      const frames = await readSse(
        await postOpenAi(llm, { stream: true, stream_options: { include_usage: true }, messages: [] }),
      );
      const chunks = chunksOf(frames.slice(0, -1));
      expect(chunks.at(-1)?.choices).toEqual([]);
      expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
      expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe("stop");
    } finally {
      await llm.close();
    }
  });

  it("非流式：一句话整包返回", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "整包", usage: { inputTokens: 3, outputTokens: 1 } }],
      verify: false,
    });
    try {
      const response = await postOpenAi(llm, { stream: false, messages: [] });
      const body = (await response.json()) as Chunk & { choices: { message: unknown }[] };
      expect(body.object).toBe("chat.completion");
      expect(body.choices[0]?.message).toEqual({ role: "assistant", content: "整包", refusal: null });
      expect(body.usage).toEqual({ prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    } finally {
      await llm.close();
    }
  });
});

describe("剧本对齐", () => {
  it("用户文案被改写：400，并指出是第几条", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "看一下 a.json" },
        { role: "assistant", content: "好" },
      ],
    });
    try {
      const response = await postOpenAi(llm, {
        stream: true,
        messages: [{ role: "user", content: "看一下 b.json" }],
      });
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: { code: string; message: string; details: { scriptTurn: number; reason: string } };
      };
      expect(body.error.code).toBe("script_mismatch");
      expect(body.error.details.scriptTurn).toBe(0);
      expect(body.error.details.reason).toBe("text");
      expect(body.error.message).toContain("看一下 a.json");
      expect(llm.requests[0]?.mismatch?.reason).toBe("text");
    } finally {
      await llm.close();
    }
  });

  it("工具结果漏带：400", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "读文件" },
        { role: "assistant", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
        { role: "tool", toolCallId: "c1", content: "内容" },
        { role: "assistant", content: "完了" },
      ],
    });
    try {
      const first = await postOpenAi(llm, { stream: true, messages: [{ role: "user", content: "读文件" }] });
      expect(first.status).toBe(200);
      await first.text();

      const second = await postOpenAi(llm, {
        stream: true,
        messages: [
          { role: "user", content: "读文件" },
          { role: "assistant", content: null, tool_calls: [] },
        ],
      });
      expect(second.status).toBe(400);
      const body = (await second.json()) as { error: { details: { scriptTurn: number; reason: string } } };
      expect(body.error.details.scriptTurn).toBe(2);
      expect(body.error.details.reason).toBe("role");
    } finally {
      await llm.close();
    }
  });

  it("工具结果带上就对得上，id 按剧本回指", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "读文件" },
        { role: "assistant", toolCalls: [{ id: "c1", name: "read", arguments: "{}" }] },
        { role: "tool", toolCallId: "c1", content: "内容" },
        { role: "assistant", content: "完了" },
      ],
    });
    try {
      const history = [{ role: "user", content: "读文件" }];
      const first = await postOpenAi(llm, { stream: true, messages: history });
      await first.text();

      const second = await postOpenAi(llm, {
        stream: true,
        messages: [
          ...history,
          { role: "assistant", content: null, tool_calls: [{ id: "c1" }] },
          { role: "tool", tool_call_id: "c1", content: "内容" },
        ],
      });
      expect(second.status).toBe(200);
      const frames = await readSse(second);
      expect(contentOf(frames)).toBe("完了");
    } finally {
      await llm.close();
    }
  });

  it("校验失败不消耗剧本：改对之后重试拿到同一轮", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "答" },
      ],
    });
    try {
      const wrong = await postOpenAi(llm, { stream: true, messages: [{ role: "user", content: "错的" }] });
      expect(wrong.status).toBe(400);
      await wrong.text();

      const right = await postOpenAi(llm, { stream: true, messages: [{ role: "user", content: "hi" }] });
      expect(right.status).toBe(200);
      expect(contentOf(parseSse(await right.text()))).toBe("答");
      expect(llm.requests[1]?.turnIndex).toBe(0);
    } finally {
      await llm.close();
    }
  });

  it("verify:false 放行任何请求", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "user", content: "说好的" }, { role: "assistant", content: "好" }],
      verify: false,
    });
    try {
      const response = await postOpenAi(llm, {
        stream: true,
        messages: [{ role: "user", content: "完全不同的文案" }],
      });
      expect(response.status).toBe(200);
      expect(llm.requests[0]?.mismatch).toBeNull();
    } finally {
      await llm.close();
    }
  });

  it("剧本用尽：400 script_exhausted", async () => {
    const llm = await startFakeLlm({ script: [{ role: "assistant", content: "只有一句" }] });
    try {
      await (await postOpenAi(llm, { stream: true, messages: [] })).text();
      const second = await postOpenAi(llm, { stream: true, messages: [] });
      expect(second.status).toBe(400);
      const body = (await second.json()) as { error: { code: string } };
      expect(body.error.code).toBe("script_exhausted");
      expect(llm.requests[1]?.turnIndex).toBeNull();
    } finally {
      await llm.close();
    }
  });
});

describe("故障注入", () => {
  it("breakAfter：流发到一半就结束，没有收尾帧也没有 [DONE]", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "一二三四五六七八九十" }],
      chunkSize: 2,
      breakAfter: 3,
      verify: false,
    });
    try {
      const response = await postOpenAi(llm, { stream: true, messages: [] });
      expect(response.status).toBe(200);
      const frames = parseSse(await response.text());

      // 开场一帧加两片正文，之后就没有了
      expect(frames).toHaveLength(3);
      expect(frames.map((frame) => frame.data)).not.toContain("[DONE]");
      expect(contentOf(frames)).toBe("一二三四");
      expect(llm.requests[0]?.truncated).toBe(true);
      expect(llm.requests[0]?.aborted).toBe(false);
    } finally {
      await llm.close();
    }
  });

  it("resetAfter：连接被掐断，客户端那边是抛错", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "一二三四五六七八九十" }],
      chunkSize: 2,
      resetAfter: 2,
      verify: false,
    });
    try {
      let threw = false;
      try {
        const response = await postOpenAi(llm, { stream: true, messages: [] });
        await response.text();
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(llm.requests[0]?.truncated).toBe(true);
      expect(llm.requests[0]?.aborted).toBe(false);
    } finally {
      await llm.close();
    }
  });

  it("failWith：指定那一轮回 500", async () => {
    const llm = await startFakeLlm({
      script: [
        { role: "assistant", content: "第一轮" },
        { role: "assistant", content: "第二轮" },
      ],
      verify: false,
      failWith: { status: 503, message: "上游炸了", onRequest: 1 },
    });
    try {
      const first = await postOpenAi(llm, { stream: true, messages: [] });
      expect(first.status).toBe(200);
      await first.text();

      const second = await postOpenAi(llm, { stream: true, messages: [] });
      expect(second.status).toBe(503);
      const body = (await second.json()) as { error: { message: string; code: string } };
      expect(body.error.message).toBe("上游炸了");
      expect(body.error.code).toBe("fake_llm_failure");
    } finally {
      await llm.close();
    }
  });

  it("hold：卡住时连响应头都不给，放开后照常应答", async () => {
    const llm = await startFakeLlm({ script: [{ role: "assistant", content: "放行" }], verify: false });
    try {
      llm.hold(true);
      const pending = postOpenAi(llm, { stream: true, messages: [] });
      let answered = false;
      void pending.then(() => {
        answered = true;
      });
      await sleep(80);
      expect(llm.requests).toHaveLength(1);
      expect(answered).toBe(false);

      llm.hold(false);
      const response = await pending;
      expect(response.status).toBe(200);
      expect(contentOf(parseSse(await response.text()))).toBe("放行");
    } finally {
      await llm.close();
    }
  });

  it("客户端取消：requests[i].aborted 记下来", async () => {
    const llm = await startFakeLlm({
      script: [{ role: "assistant", content: "一二三四五六七八九十" }],
      chunkDelayMs: 20,
      verify: false,
    });
    try {
      const controller = new AbortController();
      const response = await fetch(`${llm.openai.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fake-model", stream: true, messages: [] }),
        signal: controller.signal,
      });
      expect(response.status).toBe(200);

      const reader = response.body?.getReader();
      await reader?.read();
      controller.abort();

      for (let attempt = 0; attempt < 50 && llm.requests[0]?.aborted !== true; attempt += 1) {
        await sleep(10);
      }
      expect(llm.requests[0]?.aborted).toBe(true);
      expect(llm.requests[0]?.truncated).toBe(false);
    } finally {
      await llm.close();
    }
  });
});
