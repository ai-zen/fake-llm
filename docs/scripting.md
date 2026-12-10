# Writing a script

A script is a conversation written down in advance: the turns the endpoint expects to *receive*, and the turns it will *send*. Request *n*, counted from 0 in arrival order, is answered with the *n*-th `assistant` turn.

```ts
const script = [
  { role: "user", content: "What is in package.json?" },
  {
    role: "assistant",
    content: "Let me read it.",
    toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "package.json" } }],
  },
  { role: "tool", toolCallId: "c1", content: '{"name":"demo"}' },
  { role: "assistant", content: "The name is demo." },
];
```

## The four kinds of turn

| `role` | Meaning | Compared against the request? |
|---|---|---|
| `user` | What the agent must send: text, or an array of `{ type: "text", text }` parts (joined) | yes |
| `tool` | A tool result it must send back: `toolCallId` plus `content`, optional `isError` | yes |
| `assistant` | What the endpoint sends: the line for this turn | no |
| `system` | Optional. When present, the request's system prompt must equal it | yes |

## Assistant fields

| Field | Type | Behaviour |
|---|---|---|
| `content` | `string` or `{ type: "text", text }[]` | Parts are joined, then split. Empty or absent means no text block at all |
| `reasoning` | `string` | `reasoning_content` deltas, or a `thinking` block closed by `signature_delta` |
| `toolCalls` | `{ id?, name, arguments }[]` | `arguments` is a string or an object; an object is serialised first. Each call gets its own frame group, in array order |
| `finishReason` | `"stop" \| "length" \| "tool_calls" \| "refusal"` | Derived from the content when absent: tool calls mean `tool_calls`, otherwise `stop` |
| `usage` | `{ inputTokens?, outputTokens? }` | Wins over the endpoint-level `usage`; both missing means `0` / `0` |

A tool call without `id` gets `call_<turn number>_<position>`, with both counters starting at 1. The same id is used in both protocols, so one script drives an OpenAI agent and an Anthropic agent without edits — and the `toolCallId` a script turn expects is that id.

Finish reasons map one-to-one onto Anthropic's: `stop`→`end_turn`, `length`→`max_tokens`, `tool_calls`→`tool_use`, `refusal`→`refusal`.

## Splitting

`chunkSize` (characters per frame) or `chunks` (frames per turn), never both — giving both throws at startup. With neither, every text and every argument string is cut into 3 pieces. Empty text produces no frame at all.

Splitting is positional only: pieces concatenate back to the original byte for byte, including whitespace and key order inside tool arguments. That property is what makes an assertion on split points worth writing.

## How a request is matched

```
request 0  ──▶  script turn 0 (user)   ← compared
                script turn 1 (assistant) ← sent back
request 1  ──▶  script turns 0..2 (user, assistant, tool) ← the user/tool ones are compared
                script turn 3 (assistant) ← sent back
```

Rules the picture does not show:

- **Comparison runs from the tail.** A client that trims early history still matches; the newest `user` / `tool` turn must be present and must be identical in role, text, tool call id and `is_error`.
- **Assistant messages in the request are skipped.** That history is what the client rebuilt from the frames it received; trimming or rewriting it is legitimate.
- **The request may carry more history than the script.** Only the overlapping tail is compared.
- **`verify: false`** turns all of this off, for the tests that want the agent to send something wrong.
- **A failed request keeps its turn.** Fix the messages and retry, and the same line is still waiting. If another request arrives in between, ordering is already decided and the turn is spent.
- **Past the last assistant turn** the endpoint answers 400 `script_exhausted`: a fourth request against a three-turn script is the bug under test.

## What a mismatch returns

```json
{
  "error": {
    "message": "script turn 1 (user) does not match request turn 1 (user): text differs, expected \"What is in package.json?\", got \"What is in README?\"",
    "type": "fake_llm_error",
    "code": "script_mismatch",
    "details": { "scriptTurn": 0, "reason": "text", "expected": "…", "actual": "…" }
  }
}
```

`reason` is one of `system`, `role`, `text`, `toolCallId`, `isError`, `missing`. `scriptTurn` is the index in the script array (0-based), so `script[details.scriptTurn]` is the turn to look at. The same object lands on `llm.requests[n].mismatch`, which is usually easier to assert on than the response body.

## Edge cases, stated once

| Situation | What happens |
|---|---|
| Script with no `assistant` turn | `startFakeLlm` throws: nothing to say |
| Empty `content` | No text block, only the role frame or the closing frame |
| Several `toolCalls` | One frame group each, `index` = position in the array |
| `arguments` that is broken JSON | Streams fine, piece by piece; a non-streamed Anthropic reply throws, since `input` must be an object |
| `system` turn anywhere in the script | Applied from that point on, compared against the whole request system prompt |
| Request with no `user` / `tool` message | `script_mismatch`, `reason: "missing"` |
| Two requests racing | Turn index is claimed on arrival, so the order is the order the sockets opened |
| Client hangs up mid-stream | `llm.requests[n].aborted` is `true`; `truncated` stays `false` |
| Endpoint cuts the stream (`breakAfter` / `resetAfter`) | `truncated` is `true`; `aborted` stays `false` |
