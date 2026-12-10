/** 切分规则：字符数或片数，二选一 */
export interface Chunking {
  readonly chunkSize?: number;
  readonly chunks?: number;
}

export type ResolvedChunking = { readonly size: number } | { readonly count: number };

/** 两样都不给时的片数：一片看不出调用方是拼出来的，太多片断言又难写 */
const DEFAULT_CHUNKS = 3;

export function resolveChunking(chunking: Chunking = {}): ResolvedChunking {
  const { chunkSize, chunks } = chunking;
  if (chunkSize !== undefined && chunks !== undefined) {
    throw new Error("Pass either chunkSize or chunks: with both there is no defensible answer to which wins");
  }
  if (chunkSize !== undefined) {
    assertPositiveInteger(chunkSize, "chunkSize");
    return { size: chunkSize };
  }
  const count = chunks ?? DEFAULT_CHUNKS;
  assertPositiveInteger(count, "chunks");
  return { count };
}

/**
 * 切分只动位置不动内容：拼回去必须一字不差。
 * 空正文一片都不切 —— 发一条空字符串的正文增量，调用方只会多一次无意义的回调。
 */
export function splitText(text: string, chunking: ResolvedChunking): string[] {
  if (text === "") return [];
  const size =
    "size" in chunking ? chunking.size : Math.max(1, Math.ceil(text.length / chunking.count));
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += size) pieces.push(text.slice(at, at + size));
  return pieces;
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${String(value)}`);
  }
}
