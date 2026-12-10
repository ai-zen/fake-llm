import type { FakeLlmRequestBody, NormalRequest, NormalTurn } from "./types.js";

/**
 * 两种协议的请求消息归一化成同一份：`user` 轮是正文，`tool` 轮是工具结果。
 * 剧本只有一份，两个协议都要能对着它比对，所以差异都在这里吃掉 ——
 * Anthropic 把工具结果放在 `user` 消息的 `tool_result` 块里，OpenAI 另起一条 `role:"tool"`。
 */
export function normalizeOpenAi(body: FakeLlmRequestBody | null): NormalRequest {
  let system: string | null = null;
  const turns: NormalTurn[] = [];
  for (const raw of messagesOf(body)) {
    const role = raw.role;
    if (role === "system" || role === "developer") {
      system = joinSystem(system, textOfContent(raw.content));
      continue;
    }
    if (role === "user") {
      turns.push({ role: "user", text: textOfContent(raw.content) });
      continue;
    }
    if (role === "tool") {
      turns.push({
        role: "tool",
        toolCallId: typeof raw.tool_call_id === "string" ? raw.tool_call_id : "",
        text: textOfContent(raw.content),
      });
      continue;
    }
    // assistant 历史不比：它是客户端从我们发出去的帧里拼出来的，裁剪与改写都是它的自由
  }
  return { system, turns };
}

export function normalizeAnthropic(body: FakeLlmRequestBody | null): NormalRequest {
  const system =
    body?.system === undefined || body.system === null ? null : textOfContent(body.system);
  const turns: NormalTurn[] = [];
  for (const raw of messagesOf(body)) {
    const content = raw.content;
    if (raw.role !== "user") continue;
    if (typeof content === "string") {
      turns.push({ role: "user", text: content });
      continue;
    }
    if (!Array.isArray(content)) continue;

    let text: NormalTurn | null = null;
    for (const block of content) {
      const record = asRecord(block);
      if (record === null) continue;
      if (record.type === "tool_result") {
        turns.push({
          role: "tool",
          toolCallId: typeof record.tool_use_id === "string" ? record.tool_use_id : "",
          text: textOfContent(record.content),
          isError: record.is_error === true,
        });
        text = null;
        continue;
      }
      if (typeof record.text === "string") {
        // 同一条消息里连着几段正文并成一轮；碰上工具结果就断，顺序按消息里出现的先后
        if (text === null) {
          text = { role: "user", text: record.text };
          turns.push(text);
        } else {
          turns[turns.length - 1] = { role: "user", text: text.text + record.text };
          text = turns[turns.length - 1] ?? null;
        }
      }
    }
  }
  return { system, turns };
}

function messagesOf(body: FakeLlmRequestBody | null): Record<string, unknown>[] {
  const messages = body?.messages;
  if (!Array.isArray(messages)) return [];
  const result: Record<string, unknown>[] = [];
  for (const message of messages) {
    const record = asRecord(message);
    if (record !== null) result.push(record);
  }
  return result;
}

/** 正文取文本：字符串照抄，内容段取 `text`，`tool_result` 之类嵌套的往 `content` 里再走一层 */
function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const block of content) {
    if (typeof block === "string") {
      text += block;
      continue;
    }
    const record = asRecord(block);
    if (record === null) continue;
    if (typeof record.text === "string") {
      text += record.text;
      continue;
    }
    if (record.content !== undefined) text += textOfContent(record.content);
  }
  return text;
}

/** 多条 system 消息拼成一段：OpenAI 允许一条会话里出现好几条 */
function joinSystem(current: string | null, next: string): string {
  return current === null ? next : `${current}\n${next}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}
