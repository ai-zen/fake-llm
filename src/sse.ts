/** 一帧 SSE：可选的 `event:` 行加一行 data */
export interface SseFrame {
  readonly event?: string;
  readonly data: unknown;
  /** data 已经是原始文本（例如 `[DONE]`），不再 JSON 序列化 */
  readonly raw?: boolean;
}

export function serializeFrame(frame: SseFrame): string {
  const head = frame.event === undefined ? "" : `event: ${frame.event}\n`;
  const payload = frame.raw === true ? String(frame.data) : JSON.stringify(frame.data);
  return `${head}data: ${payload}\n\n`;
}

export function serializeFrames(frames: readonly SseFrame[]): string {
  return frames.map(serializeFrame).join("");
}
