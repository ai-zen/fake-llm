import { resolveFrameContext, type FrameContext, type FrameOptions } from "./context.js";
import { argumentsText, finishReasonOf, textOf, toolId } from "./script.js";
import { splitText } from "./split.js";
import type { SseFrame } from "./sse.js";
import type { ScriptAssistantTurn } from "./types.js";

/**
 * OpenAI 的 `chat.completion.chunk` 帧序：
 * 先一条只报 role 的开场，再 reasoning、正文、工具调用三组增量，最后收尾帧配用量，外加 `[DONE]`。
 */
export function buildOpenAiFrames(
  turn: ScriptAssistantTurn,
  options: FrameOptions = {},
): SseFrame[] {
  return openAiFrames(turn, resolveFrameContext(options));
}

export function openAiFrames(turn: ScriptAssistantTurn, context: FrameContext): SseFrame[] {
  const base = {
    id: `chatcmpl-fake-${context.turnIndex + 1}`,
    object: "chat.completion.chunk",
    created: context.createdAt,
    model: context.model,
  };
  const choice = (delta: Record<string, unknown>, finish: string | null) => ({
    index: 0,
    delta,
    finish_reason: finish,
    logprobs: null,
  });
  const frames: SseFrame[] = [];

  frames.push({ data: { ...base, choices: [choice({ role: "assistant", content: "" }, null)] } });

  for (const piece of splitText(turn.reasoning ?? "", context.chunking)) {
    frames.push({ data: { ...base, choices: [choice({ reasoning_content: piece }, null)] } });
  }

  for (const piece of splitText(textOf(turn.content), context.chunking)) {
    frames.push({ data: { ...base, choices: [choice({ content: piece }, null)] } });
  }

  for (const [callIndex, call] of (turn.toolCalls ?? []).entries()) {
    const id = toolId(call, context.turnIndex, callIndex);
    frames.push({
      data: {
        ...base,
        choices: [
          choice(
            {
              tool_calls: [
                { index: callIndex, id, type: "function", function: { name: call.name, arguments: "" } },
              ],
            },
            null,
          ),
        ],
      },
    });
    for (const piece of splitText(argumentsText(call.arguments), context.chunking)) {
      frames.push({
        data: {
          ...base,
          choices: [choice({ tool_calls: [{ index: callIndex, function: { arguments: piece } }] }, null)],
        },
      });
    }
  }

  const finish = finishReasonOf(turn);
  const usage = usageOf(context);
  if (context.includeUsage) {
    // 带 include_usage 的时候用量单独一帧、choices 为空：客户端按「有 choices 才是正文」来解析
    frames.push({ data: { ...base, choices: [choice({}, finish)] } });
    frames.push({ data: { ...base, choices: [], usage } });
  } else {
    frames.push({ data: { ...base, choices: [choice({}, finish)], usage } });
  }
  frames.push({ data: "[DONE]", raw: true });
  return frames;
}

/** 非流式：一句话整包返回，形状是 `chat.completion` */
export function buildOpenAiMessage(
  turn: ScriptAssistantTurn,
  options: FrameOptions = {},
): Record<string, unknown> {
  const context = resolveFrameContext(options);
  const text = textOf(turn.content);
  const calls = turn.toolCalls ?? [];
  const message: Record<string, unknown> = {
    role: "assistant",
    content: text === "" && calls.length > 0 ? null : text,
    refusal: null,
  };
  if (turn.reasoning !== undefined) message.reasoning_content = turn.reasoning;
  if (calls.length > 0) {
    message.tool_calls = calls.map((call, callIndex) => ({
      id: toolId(call, context.turnIndex, callIndex),
      type: "function",
      function: { name: call.name, arguments: argumentsText(call.arguments) },
    }));
  }
  return {
    id: `chatcmpl-fake-${context.turnIndex + 1}`,
    object: "chat.completion",
    created: context.createdAt,
    model: context.model,
    choices: [{ index: 0, message, finish_reason: finishReasonOf(turn), logprobs: null }],
    usage: usageOf(context),
  };
}

function usageOf(context: FrameContext): Record<string, number> {
  return {
    prompt_tokens: context.usage.inputTokens,
    completion_tokens: context.usage.outputTokens,
    total_tokens: context.usage.inputTokens + context.usage.outputTokens,
  };
}
