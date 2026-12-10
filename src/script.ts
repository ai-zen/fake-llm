import type {
  FinishReason,
  PendingScriptTurn,
  PendingTurns,
  ScriptAssistantTurn,
  ScriptTextPart,
  ScriptToolCall,
  ScriptToolTurn,
  ScriptTurn,
  ScriptUserTurn,
} from "./types.js";

export function textOf(content: string | readonly ScriptTextPart[] | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  let text = "";
  for (const part of content) text += part.text;
  return text;
}

/** 工具参数原样上线路：给的是对象就先序列化，给的是字符串就照抄，坏 JSON 也照抄 */
export function argumentsText(args: string | Readonly<Record<string, unknown>>): string {
  return typeof args === "string" ? args : JSON.stringify(args);
}

export function toolId(call: ScriptToolCall, turnIndex: number, callIndex: number): string {
  return call.id ?? `call_${turnIndex + 1}_${callIndex + 1}`;
}

export function finishReasonOf(turn: ScriptAssistantTurn): FinishReason {
  if (turn.finishReason !== undefined) return turn.finishReason;
  return (turn.toolCalls?.length ?? 0) > 0 ? "tool_calls" : "stop";
}

export function isAssistant(turn: ScriptTurn): turn is ScriptAssistantTurn {
  return turn.role === "assistant";
}

/**
 * 把剧本按 assistant 轮切开：第 k 条 assistant 之前的 user / tool 轮，
 * 就是第 k 次请求理应带上的对话。客户端裁掉早期历史时只比尾部，所以这里攒下来的顺序不能乱。
 */
export function pendingTurnsByAssistant(script: readonly ScriptTurn[]): PendingTurns[] {
  const result: PendingTurns[] = [];
  let system: string | null = null;
  const turns: PendingScriptTurn[] = [];
  for (const [scriptIndex, turn] of script.entries()) {
    if (turn.role === "system") {
      system = turn.content;
      continue;
    }
    if (turn.role === "assistant") {
      result.push({ system, turns: [...turns] });
      continue;
    }
    turns.push(toPending(scriptIndex, turn));
  }
  return result;
}

function toPending(scriptIndex: number, turn: ScriptUserTurn | ScriptToolTurn): PendingScriptTurn {
  if (turn.role === "user") {
    return { scriptIndex, role: "user", text: textOf(turn.content) };
  }
  return {
    scriptIndex,
    role: "tool",
    text: turn.content,
    toolCallId: turn.toolCallId,
    isError: turn.isError,
  };
}
