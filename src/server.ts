import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { anthropicFrames, buildAnthropicMessage } from "./anthropic.js";
import { openAiFrames, buildOpenAiMessage } from "./openai.js";
import { normalizeAnthropic, normalizeOpenAi } from "./normalize.js";
import { isAssistant, pendingTurnsByAssistant } from "./script.js";
import { resolveChunking } from "./split.js";
import { serializeFrame } from "./sse.js";
import type {
  FakeLlm,
  FakeLlmOptions,
  FakeLlmRequestBody,
  FakeLlmRequest,
  MismatchDetail,
  ServedProtocol,
  ScriptAssistantTurn,
  ScriptUsage,
} from "./types.js";
import { compareRequest } from "./verify.js";

const DEFAULT_MODEL = "fake-llm";
const DEFAULT_USAGE: Required<ScriptUsage> = { inputTokens: 0, outputTokens: 0 };
const DEFAULT_FAIL_STATUS = 500;
const DEFAULT_FAIL_MESSAGE = "fake-llm failed here on purpose";

const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-transform",
  connection: "keep-alive",
  // 反代才认的关缓冲头：走 nginx 的时候不加它，帧会被攒成一坨再发
  "x-accel-buffering": "no",
} as const;

type Route = ServedProtocol | "models";

interface MutableRequest {
  index: number;
  method: string;
  path: string;
  protocol: FakeLlmRequest["protocol"];
  body: FakeLlmRequestBody | null;
  headers: Record<string, string | string[] | undefined>;
  turnIndex: number | null;
  aborted: boolean;
  truncated: boolean;
  mismatch: MismatchDetail | null;
}

/**
 * 起一个假模型端点：剧本里每一条 assistant 轮，按到达顺序一轮一轮发出去。
 * 只监听 127.0.0.1，端口由系统分配 —— 它替的是同机上的模型提供方，不是远端服务。
 */
export async function startFakeLlm(options: FakeLlmOptions): Promise<FakeLlm> {
  const script = options.script;
  const assistants = script.filter(isAssistant);
  if (assistants.length === 0) {
    throw new Error("The script has no assistant turn, so the endpoint has nothing to say");
  }
  if (options.breakAfter !== undefined && options.resetAfter !== undefined) {
    throw new Error(
      "Pass either breakAfter or resetAfter: one ends the stream early, the other kills the connection",
    );
  }
  const pending = pendingTurnsByAssistant(script);
  const chunking = resolveChunking(options);
  const model = options.model ?? DEFAULT_MODEL;
  const allowed = options.protocol ?? "both";

  const requests: MutableRequest[] = [];
  /** 到达顺序就是轮次：先到的那一次拿第一条台词，不看请求体 */
  let reserved = 0;
  let holding = false;
  const held: (() => void)[] = [];
  const release = (): void => {
    holding = false;
    while (held.length > 0) held.shift()?.();
  };

  const server = createServer((request, response) => {
    void handle(request, response);
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 调用方在响应写完之前挂断时再写会抛 ERR_STREAM_DESTROYED；那是它取消了这次请求
    response.on("error", () => {});

    const index = reserved;
    reserved += 1;
    /** 响应是我们这边写完的；不然 close 就意味着客户端提前挂了 */
    let finished = false;
    const record: MutableRequest = {
      index,
      method: request.method ?? "",
      path: request.url ?? "",
      protocol: "unknown",
      body: null,
      headers: { ...request.headers },
      turnIndex: null,
      aborted: false,
      truncated: false,
      mismatch: null,
    };
    requests.push(record);
    response.on("close", () => {
      if (!finished) record.aborted = true;
    });

    const answerJson = (status: number, payload: unknown): void => {
      finished = true;
      response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(payload));
    };

    record.body = parseJson(await readBody(request));
    const route = routeOf(record.path);
    const protocol: ServedProtocol = route === "anthropic" ? "anthropic" : "openai";
    if (route === "openai" || route === "anthropic") record.protocol = route;

    if (route === null || (route !== "models" && allowed !== "both" && allowed !== route)) {
      answerJson(404, errorPayload(protocol, 404, `No route for ${record.path}`, "not_found"));
      return;
    }
    if (route === "models") {
      answerJson(200, {
        object: "list",
        data: [{ id: model, object: "model", created: 0, owned_by: "fake-llm" }],
      });
      return;
    }

    const turn = assistants[index];
    if (turn === undefined) {
      answerJson(
        400,
        errorPayload(
          protocol,
          400,
          `The script has ${assistants.length} assistant turn(s); this is request ${index + 1}`,
          "script_exhausted",
        ),
      );
      return;
    }
    record.turnIndex = index;

    if (options.verify !== false) {
      const actual = route === "anthropic" ? normalizeAnthropic(record.body) : normalizeOpenAi(record.body);
      const expected = pending[index];
      const mismatch = expected === undefined ? null : compareRequest(expected, actual);
      if (mismatch !== null) {
        record.mismatch = mismatch;
        // 这一轮没拿到台词，把指针退回去：改对之后重试，拿到的还是同一轮。
        // 中间已经有别的请求到达时退不了（那时谁拿哪一条已经定了），这一轮就算用掉
        if (reserved === index + 1) reserved = index;
        answerJson(400, errorPayload(protocol, 400, mismatch.message, "script_mismatch", mismatch));
        return;
      }
    }

    const failure = options.failWith;
    if (failure !== undefined && (failure.onRequest === undefined || failure.onRequest === index)) {
      const status = failure.status ?? DEFAULT_FAIL_STATUS;
      answerJson(
        status,
        errorPayload(protocol, status, failure.message ?? DEFAULT_FAIL_MESSAGE, "fake_llm_failure"),
      );
      return;
    }

    // 卡在写头之前：开着的时候调用方连响应头都还没拿到，看起来就是「发出去没动静」
    if (holding) await new Promise<void>((resolve) => held.push(resolve));
    if (response.destroyed) return;

    const usage = resolveUsage(turn.usage, options.usage);
    const context = { turnIndex: index, model, createdAt: 0, usage, chunking };

    if (record.body?.stream !== true) {
      await sleep(options.jsonDelayMs ?? 0);
      if (response.destroyed) return;
      answerJson(
        200,
        route === "openai" ? buildOpenAiMessage(turn, context) : buildAnthropicMessage(turn, context),
      );
      return;
    }

    // 只有 OpenAI 有 include_usage 这一格：用量单独一帧，choices 为空
    const includeUsage = record.body?.stream_options?.include_usage === true;
    const frames =
      route === "openai"
        ? openAiFrames(turn, { ...context, includeUsage, ping: false })
        : anthropicFrames(turn, { ...context, includeUsage: false, ping: options.ping === true });

    /** 截断是我们自己干的，不算客户端取消 */
    const truncate = (how: "end" | "reset"): void => {
      record.truncated = true;
      finished = true;
      if (how === "reset") response.destroy();
      else response.end();
    };

    response.writeHead(200, SSE_HEADERS);
    let written = 0;
    for (const frame of frames) {
      if (options.breakAfter !== undefined && written >= options.breakAfter) {
        truncate("end");
        return;
      }
      if (options.resetAfter !== undefined && written >= options.resetAfter) {
        truncate("reset");
        return;
      }
      if (options.chunkDelayMs !== undefined) {
        await sleep(options.chunkDelayMs);
        if (response.destroyed) return;
      }
      response.write(serializeFrame(frame));
      written += 1;
    }
    finished = true;
    response.end();
  }

  return {
    baseUrl,
    port,
    openai: { baseUrl: `${baseUrl}/v1` },
    anthropic: { baseUrl },
    requests,
    hold: (value) => {
      if (value) holding = true;
      else release();
    },
    close: () => {
      // 卡着的请求不放开，那些连接不会自己走到头，close 就得一直等
      release();
      return new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}

function routeOf(url: string): Route | null {
  // 按后缀认：客户端把 baseURL 拼成 /v1/v1/chat/completions 也照样落到这里
  const path = url.split("?")[0] ?? "";
  if (path.endsWith("/chat/completions")) return "openai";
  if (path.endsWith("/messages")) return "anthropic";
  if (path.endsWith("/models")) return "models";
  return null;
}

function resolveUsage(
  turnUsage: ScriptUsage | undefined,
  optionUsage: ScriptUsage | undefined,
): Required<ScriptUsage> {
  return {
    inputTokens: turnUsage?.inputTokens ?? optionUsage?.inputTokens ?? DEFAULT_USAGE.inputTokens,
    outputTokens: turnUsage?.outputTokens ?? optionUsage?.outputTokens ?? DEFAULT_USAGE.outputTokens,
  };
}

function errorPayload(
  protocol: ServedProtocol,
  status: number,
  message: string,
  code: string,
  details?: MismatchDetail,
): Record<string, unknown> {
  if (protocol === "anthropic") {
    return {
      type: "error",
      error: {
        type: status >= 500 ? "api_error" : "invalid_request_error",
        message,
        ...(details === undefined ? {} : { details }),
      },
    };
  }
  return {
    error: {
      message,
      type: "fake_llm_error",
      param: null,
      code,
      ...(details === undefined ? {} : { details }),
    },
  };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => resolve(body));
    request.on("error", () => resolve(body));
  });
}

function parseJson(text: string): FakeLlmRequestBody | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as FakeLlmRequestBody) : null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}
