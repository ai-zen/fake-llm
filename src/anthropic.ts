import { resolveFrameContext, type FrameContext, type FrameOptions } from "./context.js";
import { argumentsText, finishReasonOf, textOf, toolId } from "./script.js";
import { splitText } from "./split.js";
import type { SseFrame } from "./sse.js";
import type { FinishReason, ScriptAssistantTurn } from "./types.js";

/** Anthropic 的结束原因与 OpenAI 不是一一对应，四个各映射一个 */
const STOP_REASONS: Record<FinishReason, string> = {
  stop: "end_turn",
  length: "max_tokens",
  tool_calls: "tool_use",
  refusal: "refusal",
};

/** thinking 块收尾要带签名，这里给一个固定值：内容不重要，位置重要 */
const SIGNATURE = "fake-llm-signature";

/**
 * Anthropic 的 `/v1/messages` 流：每帧都带 `event:` 行。
 * 序是 message_start → 每个 content block 三段（start / delta… / stop）→ message_delta → message_stop。
 * 正文和工具参数都是 block，所以它们共用一套 index。
 */
export function buildAnthropicFrames(
  turn: ScriptAssistantTurn,
  options: FrameOptions = {},
): SseFrame[] {
  return anthropicFrames(turn, resolveFrameContext(options));
}

export function anthropicFrames(turn: ScriptAssistantTurn, context: FrameContext): SseFrame[] {
  const frames: SseFrame[] = [];
  const push = (event: string, data: Record<string, unknown> = {}): void => {
    frames.push({ event, data: { type: event, ...data } });
  };

  push("message_start", {
    message: {
      id: `msg_fake_${context.turnIndex + 1}`,
      type: "message",
      role: "assistant",
      model: context.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: context.usage.inputTokens, output_tokens: 0 },
    },
  });
  if (context.ping) push("ping");

  let index = 0;
  if (turn.reasoning !== undefined && turn.reasoning !== "") {
    push("content_block_start", {
      index,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
    for (const piece of splitText(turn.reasoning, context.chunking)) {
      push("content_block_delta", { index, delta: { type: "thinking_delta", thinking: piece } });
    }
    push("content_block_delta", { index, delta: { type: "signature_delta", signature: SIGNATURE } });
    push("content_block_stop", { index });
    index += 1;
  }

  const text = textOf(turn.content);
  if (text !== "") {
    push("content_block_start", { index, content_block: { type: "text", text: "" } });
    for (const piece of splitText(text, context.chunking)) {
      push("content_block_delta", { index, delta: { type: "text_delta", text: piece } });
    }
    push("content_block_stop", { index });
    index += 1;
  }

  for (const [callIndex, call] of (turn.toolCalls ?? []).entries()) {
    push("content_block_start", {
      index,
      content_block: {
        type: "tool_use",
        id: toolId(call, context.turnIndex, callIndex),
        name: call.name,
        input: {},
      },
    });
    for (const piece of splitText(argumentsText(call.arguments), context.chunking)) {
      push("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: piece } });
    }
    push("content_block_stop", { index });
    index += 1;
  }

  push("message_delta", {
    delta: { stop_reason: STOP_REASONS[finishReasonOf(turn)], stop_sequence: null },
    usage: { output_tokens: context.usage.outputTokens },
  });
  push("message_stop");
  return frames;
}

/** 非流式：`message` 一条整包，工具参数是解析好的对象 */
export function buildAnthropicMessage(
  turn: ScriptAssistantTurn,
  options: FrameOptions = {},
): Record<string, unknown> {
  const context = resolveFrameContext(options);
  const content: Record<string, unknown>[] = [];

  if (turn.reasoning !== undefined && turn.reasoning !== "") {
    content.push({ type: "thinking", thinking: turn.reasoning, signature: SIGNATURE });
  }
  const text = textOf(turn.content);
  if (text !== "") content.push({ type: "text", text });
  for (const [callIndex, call] of (turn.toolCalls ?? []).entries()) {
    content.push({
      type: "tool_use",
      id: toolId(call, context.turnIndex, callIndex),
      name: call.name,
      input: parseArguments(call),
    });
  }

  return {
    id: `msg_fake_${context.turnIndex + 1}`,
    type: "message",
    role: "assistant",
    model: context.model,
    content,
    stop_reason: STOP_REASONS[finishReasonOf(turn)],
    stop_sequence: null,
    usage: { input_tokens: context.usage.inputTokens, output_tokens: context.usage.outputTokens },
  };
}

/**
 * 流里工具参数是一段一段的字符串，不必是合法 JSON；非流式要填 `input` 对象，
 * 这时候才必须解析得开 —— 解析不开就说明剧本里那段坏 JSON 没法走非流式。
 */
function parseArguments(call: { arguments: string | Readonly<Record<string, unknown>> }): unknown {
  if (typeof call.arguments !== "string") return call.arguments;
  try {
    return JSON.parse(call.arguments) as unknown;
  } catch {
    throw new Error(
      `A non-streamed reply needs tool arguments as an object, and these do not parse: ${call.arguments}. Broken JSON can only be streamed.`,
    );
  }
}
