import type { FakeLlm } from "../src/index.js";

export interface ParsedFrame {
  readonly event: string | undefined;
  /** 原始 data 文本，`[DONE]` 这类不是 JSON 的也在里面 */
  readonly data: string;
  /** data 解析出来的 JSON；解析不开是 undefined */
  readonly json: unknown;
}

export function parseSse(text: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
  for (const block of text.split("\n\n")) {
    if (block.trim() === "") continue;
    let event: string | undefined;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice("event:".length).trim();
      else if (line.startsWith("data:")) data.push(line.slice("data:".length).replace(/^ /, ""));
    }
    const joined = data.join("\n");
    frames.push({ event, data: joined, json: tryParse(joined) });
  }
  return frames;
}

export async function readSse(response: Response): Promise<ParsedFrame[]> {
  return parseSse(await response.text());
}

export function postOpenAi(llm: FakeLlm, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${llm.openai.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "fake-model", ...body }),
  });
}

export function postAnthropic(llm: FakeLlm, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${llm.anthropic.baseUrl}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: "fake-model", max_tokens: 1024, ...body }),
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
