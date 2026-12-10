/**
 * 剧本的类型。剧本就是一段对话：`user` / `tool` 轮是端点要断言收到的，
 * `assistant` 轮是端点要发出去的台词。
 */

/** 一段正文。切片发生在正文内部，段与段的边界不参与切分 */
export interface ScriptTextPart {
  readonly type: "text";
  readonly text: string;
}

export interface ScriptToolCall {
  /** 不给就按位置派生 `call_<轮次>_<序号>`；给了就原样上线路，两个协议同一个 id */
  readonly id?: string;
  readonly name: string;
  /** 对象先序列化成一串字符串再逐片发；字符串原样逐片发，因此可以是坏掉的 JSON */
  readonly arguments: string | Readonly<Record<string, unknown>>;
}

export interface ScriptUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

/** 两个协议都有的结束原因，映射各写各的 */
export type FinishReason = "stop" | "length" | "tool_calls" | "refusal";

export interface ScriptSystemTurn {
  readonly role: "system";
  readonly content: string;
}

export interface ScriptUserTurn {
  readonly role: "user";
  readonly content: string | readonly ScriptTextPart[];
}

/** 一次工具结果：OpenAI 的 `role:"tool"`，Anthropic 的 `tool_result` 块，归一化后都是这一条 */
export interface ScriptToolTurn {
  readonly role: "tool";
  readonly toolCallId: string;
  readonly content: string;
  readonly isError?: boolean;
}

export interface ScriptAssistantTurn {
  readonly role: "assistant";
  /** 字符串或正文段；段与段直接拼成一串再切 */
  readonly content?: string | readonly ScriptTextPart[];
  /** 思维链：OpenAI 的 `reasoning_content`，Anthropic 的 thinking 块 */
  readonly reasoning?: string;
  readonly toolCalls?: readonly ScriptToolCall[];
  /** 不给就由内容派生：带工具调用是 `tool_calls`，否则 `stop` */
  readonly finishReason?: FinishReason;
  readonly usage?: ScriptUsage;
}

export type ScriptTurn =
  | ScriptSystemTurn
  | ScriptUserTurn
  | ScriptToolTurn
  | ScriptAssistantTurn;

export type Protocol = "openai" | "anthropic" | "both";
export type ServedProtocol = "openai" | "anthropic";

export interface FailWith {
  /** HTTP 状态，不给是 500 */
  readonly status?: number;
  readonly message?: string;
  /** 只对这一轮生效（0 起，按到达顺序）；不给就是每一次 */
  readonly onRequest?: number;
}

export interface FakeLlmOptions {
  /** 剧本：`user` / `tool` 轮断言收到什么，`assistant` 轮决定发什么，第 n 次请求取第 n 条 */
  readonly script: readonly ScriptTurn[];
  /** 不给由系统分配 */
  readonly port?: number;
  /** 帧里回显的模型名，与请求里带的 model 无关 */
  readonly model?: string;
  /** 每片多少个字符 */
  readonly chunkSize?: number;
  /** 每段正文切成几片；与 chunkSize 只能给一个 */
  readonly chunks?: number;
  /** 两帧之间的间隔 */
  readonly chunkDelayMs?: number;
  /** 非流式回复之前的间隔 */
  readonly jsonDelayMs?: number;
  /** 写完这么多帧就收尾：没有收尾帧，也没有 `[DONE]`，客户端看见的是一个没说完就结束的流 */
  readonly breakAfter?: number;
  /** 写完这么多帧就把连接掐掉：客户端那边是抛错，而不是读到一个短流 */
  readonly resetAfter?: number;
  /** 缺省用量；某一轮自己给了就按它自己的 */
  readonly usage?: ScriptUsage;
  /** 对齐校验，默认开 */
  readonly verify?: boolean;
  /** 挂哪几个协议，默认两个都挂 */
  readonly protocol?: Protocol;
  /** Anthropic 流里插一条 `event: ping` */
  readonly ping?: boolean;
  readonly failWith?: FailWith;
}

/** 请求体里用得上的那几格，其余原样留着 */
export interface FakeLlmRequestBody {
  readonly model?: string;
  readonly stream?: boolean;
  readonly messages?: readonly unknown[];
  readonly stream_options?: { readonly include_usage?: boolean };
  readonly [key: string]: unknown;
}

export interface MismatchDetail {
  /** 出问题的是剧本里第几条（0 起）；系统提示词对不上时是 -1 */
  readonly scriptTurn: number;
  readonly reason: "system" | "role" | "text" | "toolCallId" | "isError" | "missing";
  readonly expected: string;
  readonly actual: string;
  readonly message: string;
}

export interface FakeLlmRequest {
  readonly index: number;
  readonly method: string;
  readonly path: string;
  readonly protocol: ServedProtocol | "unknown";
  /** 请求体，解析过但没有归一化 */
  readonly body: FakeLlmRequestBody | null;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** 这一轮的轮次；剧本用尽时是 null。校验没过的那一次也记在这一轮上 */
  readonly turnIndex: number | null;
  /** 客户端在响应写完之前挂断 */
  readonly aborted: boolean;
  /** 端点自己把流截断了（`breakAfter` / `resetAfter`） */
  readonly truncated: boolean;
  readonly mismatch: MismatchDetail | null;
}

export interface FakeLlm {
  /** 端口根地址，两个协议都在它下面 */
  readonly baseUrl: string;
  readonly port: number;
  /** 直接喂给 OpenAI SDK 的 baseURL */
  readonly openai: { readonly baseUrl: string };
  /** 直接喂给 Anthropic SDK 的 baseURL */
  readonly anthropic: { readonly baseUrl: string };
  readonly requests: readonly FakeLlmRequest[];
  /** 卡住开关：开着的时候到达的请求收下但不应答 */
  hold(value: boolean): void;
  close(): Promise<void>;
}

/** 两种协议的请求消息归一化之后的形状：对齐校验只在这上面比 */
export interface NormalTurn {
  readonly role: "user" | "tool";
  readonly text: string;
  readonly toolCallId?: string;
  readonly isError?: boolean;
}

export interface NormalRequest {
  readonly system: string | null;
  readonly turns: readonly NormalTurn[];
}

export interface PendingScriptTurn extends NormalTurn {
  /** 在剧本数组里的下标 */
  readonly scriptIndex: number;
}

/** 某条 assistant 轮之前累积下来的 user / tool 轮，就是这一轮请求该带的东西 */
export interface PendingTurns {
  readonly system: string | null;
  readonly turns: readonly PendingScriptTurn[];
}
