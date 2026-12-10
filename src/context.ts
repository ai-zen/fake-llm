import { resolveChunking, type Chunking, type ResolvedChunking } from "./split.js";
import type { ScriptUsage } from "./types.js";

/** 帧构造器的入参：只给要改的那几格 */
export interface FrameOptions {
  readonly chunking?: Chunking | ResolvedChunking;
  /** 第几轮，0 起：决定帧里的 id 与缺省的工具调用 id */
  readonly turnIndex?: number;
  readonly model?: string;
  readonly createdAt?: number;
  readonly usage?: ScriptUsage;
  /** OpenAI：用量单独一帧，`choices` 为空（对应 `stream_options.include_usage`） */
  readonly includeUsage?: boolean;
  /** Anthropic：`message_start` 之后插一条 `event: ping` */
  readonly ping?: boolean;
}

export interface FrameContext {
  readonly turnIndex: number;
  readonly model: string;
  readonly createdAt: number;
  readonly chunking: ResolvedChunking;
  readonly usage: Required<ScriptUsage>;
  readonly includeUsage: boolean;
  readonly ping: boolean;
}

const DEFAULT_MODEL = "fake-llm";
/** 帧里的 created 固定成 0：整帧快照能直接比对，不用给断言留一格时间戳 */
const DEFAULT_CREATED_AT = 0;

export function resolveFrameContext(options: FrameOptions = {}): FrameContext {
  const chunking = options.chunking;
  return {
    turnIndex: options.turnIndex ?? 0,
    model: options.model ?? DEFAULT_MODEL,
    createdAt: options.createdAt ?? DEFAULT_CREATED_AT,
    chunking:
      chunking === undefined
        ? resolveChunking({})
        : isResolved(chunking)
          ? chunking
          : resolveChunking(chunking),
    usage: {
      inputTokens: options.usage?.inputTokens ?? 0,
      outputTokens: options.usage?.outputTokens ?? 0,
    },
    includeUsage: options.includeUsage === true,
    ping: options.ping === true,
  };
}

function isResolved(chunking: Chunking | ResolvedChunking): chunking is ResolvedChunking {
  return "size" in chunking || "count" in chunking;
}
