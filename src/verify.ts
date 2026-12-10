import type {
  MismatchDetail,
  NormalRequest,
  NormalTurn,
  PendingScriptTurn,
  PendingTurns,
} from "./types.js";

/** 报错里的一句话别太长：正文动辄上千字，截一段能认出是哪句就够 */
const SNIPPET = 80;

/**
 * 把一轮请求和剧本对一遍。
 *
 * 从尾部对齐：客户端可能裁掉早期历史，所以只要求两边末尾对得上，能对几轮对几轮；
 * 最新那一轮必须在，而且必须一模一样 —— 漏带工具结果、改写用户文案，都栽在这一次比对里。
 * 剧本里没写 system 就不看请求的 system。
 */
export function compareRequest(expected: PendingTurns, actual: NormalRequest): MismatchDetail | null {
  if (expected.system !== null && expected.system !== actual.system) {
    const got = actual.system === null ? "(missing)" : snippet(actual.system);
    return {
      scriptTurn: -1,
      reason: "system",
      expected: expected.system,
      actual: actual.system ?? "(missing)",
      message: `system prompt mismatch: expected ${snippet(expected.system)}, got ${got}`,
    };
  }

  const want = expected.turns;
  if (want.length === 0) return null;

  const got = actual.turns;
  if (got.length === 0) {
    const last = want[want.length - 1];
    const where = last === undefined ? "script" : `script turn ${last.scriptIndex + 1}${describe(last)}`;
    return {
      scriptTurn: last?.scriptIndex ?? -1,
      reason: "missing",
      expected: describe(last),
      actual: "(no user/tool message in the request)",
      message: `the request carries no user/tool message, so ${where} has nothing to match`,
    };
  }

  const pairs = Math.min(want.length, got.length);
  for (let back = 1; back <= pairs; back += 1) {
    const scriptTurn = want[want.length - back];
    const requestTurn = got[got.length - back];
    if (scriptTurn === undefined || requestTurn === undefined) continue;
    const detail = compareTurn(scriptTurn, requestTurn, got.length - back);
    if (detail !== null) return detail;
  }
  return null;
}

function compareTurn(
  scriptTurn: PendingScriptTurn,
  requestTurn: NormalTurn,
  requestIndex: number,
): MismatchDetail | null {
  const head = `script turn ${scriptTurn.scriptIndex + 1}${describe(scriptTurn)} does not match request turn ${
    requestIndex + 1
  }${describe(requestTurn)}`;

  if (scriptTurn.role !== requestTurn.role) {
    return detail(scriptTurn, "role", scriptTurn.role, requestTurn.role, `${head}: different kind of turn`);
  }
  if (scriptTurn.role === "tool") {
    const expectedId = scriptTurn.toolCallId ?? "";
    const actualId = requestTurn.toolCallId ?? "";
    if (expectedId !== actualId) {
      return detail(
        scriptTurn,
        "toolCallId",
        expectedId,
        actualId === "" ? "(missing)" : actualId,
        `${head}: the tool result points at a different call`,
      );
    }
    if (scriptTurn.isError !== undefined && scriptTurn.isError !== (requestTurn.isError ?? false)) {
      return detail(
        scriptTurn,
        "isError",
        String(scriptTurn.isError),
        String(requestTurn.isError ?? false),
        `${head}: is_error differs`,
      );
    }
  }
  if (scriptTurn.text !== requestTurn.text) {
    return detail(scriptTurn, "text", scriptTurn.text, requestTurn.text, `${head}: text differs`);
  }
  return null;
}

function detail(
  scriptTurn: PendingScriptTurn,
  reason: MismatchDetail["reason"],
  expected: string,
  actual: string,
  head: string,
): MismatchDetail {
  return {
    scriptTurn: scriptTurn.scriptIndex,
    reason,
    expected,
    actual,
    message: `${head}, expected ${snippet(expected)}, got ${snippet(actual)}`,
  };
}

function describe(turn: { role: string; toolCallId?: string } | undefined): string {
  if (turn === undefined) return "";
  if (turn.role === "tool") return ` (tool ${turn.toolCallId ?? ""})`;
  return ` (${turn.role})`;
}

function snippet(text: string): string {
  const flat = text.replaceAll("\n", "\\n");
  return flat.length > SNIPPET ? `${JSON.stringify(flat.slice(0, SNIPPET))}…` : JSON.stringify(flat);
}
