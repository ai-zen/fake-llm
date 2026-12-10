# @ai-zen/fake-llm

A scripted stand-in for an LLM provider in tests. Hand it a conversation script and it serves each assistant turn back as an OpenAI- or Anthropic-shaped SSE stream, and rejects any request whose messages drifted from the script. `node:http` only: no network, no API key, no model.

[![npm](https://img.shields.io/npm/v/@ai-zen/fake-llm)](https://www.npmjs.com/package/@ai-zen/fake-llm)
[![node](https://img.shields.io/node/v/@ai-zen/fake-llm)](https://www.npmjs.com/package/@ai-zen/fake-llm)
[![types](https://img.shields.io/npm/types/@ai-zen/fake-llm)](https://github.com/ai-zen/fake-llm/blob/main/src/types.ts)
[![runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](https://github.com/ai-zen/fake-llm/blob/main/package.json)
[![license](https://img.shields.io/npm/l/@ai-zen/fake-llm)](https://github.com/ai-zen/fake-llm/blob/main/LICENSE)

English · [简体中文](https://github.com/ai-zen/fake-llm/blob/main/README.cn.md)

## Install

```bash
npm install -D @ai-zen/fake-llm
```

## Quick start

```ts
import { startFakeLlm } from "@ai-zen/fake-llm";

const llm = await startFakeLlm({
  script: [
    { role: "user", content: "What is in package.json?" },
    { role: "assistant", content: "The name is demo." },
  ],
});

const response = await fetch(`${llm.openai.baseUrl}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "fake-model",
    stream: true,
    messages: [{ role: "user", content: "What is in package.json?" }],
  }),
});

console.log(await response.text());
await llm.close();
```

```text
data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"The na"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"me is "},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"demo."},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{},"finish_reason":"stop","logprobs":null}],"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}

data: [DONE]
```

Two addresses, so neither SDK needs a hand-built path: `llm.openai.baseUrl` is `http://127.0.0.1:<port>/v1` (the OpenAI SDK appends `/chat/completions`), `llm.anthropic.baseUrl` is `http://127.0.0.1:<port>` (the Anthropic SDK appends `/v1/messages`). Both are served at once.

```ts
const openai = new OpenAI({ apiKey: "unused", baseURL: llm.openai.baseUrl });
const anthropic = new Anthropic({ apiKey: "unused", baseURL: llm.anthropic.baseUrl });
```

## Why this one

- **The script is the assertion.** Every `user` / `tool` turn states what the agent under test must send; a request that deviates gets a 400 naming the turn instead of quietly receiving the next line. Silent misalignment is the failure mode that costs the most time later.
- **One script, two protocols.** The same turn becomes `chat.completion.chunk` frames or `message_start` / `content_block_delta` / `message_stop` events. The official SDKs parse both — that is a test in this repo, not a claim.
- **Split points are yours.** `chunkSize` (characters per frame) or `chunks` (frames per turn) decide where the stream is cut, so a concatenation bug has somewhere to show up. `created` is pinned to `0`, so whole frames can be compared by equality.
- **The failure modes an agent must survive are switches**: stream cut early, connection reset, HTTP error on one turn, slow stream, request held until the test is ready.
- **Deterministic and offline.** Port assigned by the system, listens on `127.0.0.1`, sequence decided by arrival order, no timers beyond the delays you ask for.

## Writing a script

| Turn | Meaning |
|---|---|
| `user` | What the endpoint expects to receive (text, or text parts) |
| `tool` | A tool result it expects to receive: `toolCallId` plus `content` |
| `assistant` | What it sends back: `content`, `reasoning`, `toolCalls`, `finishReason`, `usage` |
| `system` | Optional. When present, the request's system prompt is compared too |

Request *n* (counted from 0 in arrival order) is answered with the *n*-th `assistant` turn — the request body does not choose the line. Alignment is compared from the tail, so a client that trims early history still matches; the newest turn must be there and must be identical. Assistant messages inside the request are never compared: that history is what the client rebuilt from our frames, and trimming it is its right.

Requests beyond the script get a 400 with code `script_exhausted`. A request that fails verification does not consume its turn: fix the messages, retry, and the same line is still waiting (an arrival in between claims the ordering, and then the turn is spent).

## What one turn becomes

| Script | OpenAI (`/v1/chat/completions`) | Anthropic (`/v1/messages`) |
|---|---|---|
| opening | `delta: {role:"assistant", content:""}` | `message_start`, then one `content_block_start` per block |
| `content` | one `delta: {content}` per piece | `text` block with `text_delta` per piece |
| `reasoning` | one `delta: {reasoning_content}` per piece | `thinking` block: `thinking_delta` per piece, then `signature_delta` |
| `toolCalls` | first frame carries `index` / `id` / `type` / `function.name`, then `arguments` increments | `tool_use` block (`input: {}`) with `input_json_delta.partial_json` per piece |
| closing | `delta: {}` with `finish_reason` and `usage`, then `data: [DONE]` | `content_block_stop` per block, `message_delta` (`stop_reason`, `usage`), `message_stop` |

`stream: false` returns the whole message in one body instead (`chat.completion` / `message`). Finish reasons map one-to-one: `stop`→`end_turn`, `tool_calls`→`tool_use`, `length`→`max_tokens`, `refusal`→`refusal`. Tool call ids are the same in both protocols; a call without `id` gets `call_<turn>_<n>`.

## When the agent drifts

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

The same details land on `llm.requests[n].mismatch`, so a test can assert on the record without parsing a response body. Set `verify: false` to accept any request — the case where the test *wants* the agent to send something wrong.

## Options

| Option | Default | Effect |
|---|---|---|
| `script` | — | The turns, as above |
| `port` | assigned | Listening port |
| `model` | `fake-llm` | Model name echoed in every frame |
| `chunkSize` / `chunks` | 3 pieces | Split every text and every argument string; giving both throws |
| `chunkDelayMs` | `0` | Gap between frames — the window to look at a stream mid-flight |
| `jsonDelayMs` | `0` | Gap before a non-streamed reply — the window to cancel one |
| `breakAfter` | — | End the stream after that many frames: no closing frame, no `[DONE]` |
| `resetAfter` | — | Kill the connection after that many frames: the client throws |
| `failWith` | — | `{ status, message, onRequest }` — an HTTP error, optionally on one turn only |
| `usage` | `0` / `0` | Fallback usage; a turn's own `usage` wins |
| `verify` | `true` | Compare each request against the script |
| `protocol` | `both` | Serve `openai`, `anthropic`, or both |
| `ping` | `false` | Insert `event: ping` after `message_start` |

While it runs: `llm.requests` keeps every arrival in order (`protocol`, parsed `body`, `headers`, `turnIndex`, `aborted`, `truncated`, `mismatch`), `llm.hold(true)` receives requests without answering them, and `await llm.close()` releases everything and stops listening. A test that forgets `close()` keeps the process alive — the listening socket is the reason, and in a test runner it looks like a suite that never exits.

## Without a server

`buildOpenAiFrames(turn, { chunkSize: 2 })` and `buildAnthropicFrames(turn, { ping: true })` turn one turn into frames with no HTTP involved — for tests that assert on split points. `serializeFrame` renders a frame the way it goes on the wire, `splitText` and `resolveChunking` are exported for the same reason.

## Documentation

- [`docs/scripting.md`](https://github.com/ai-zen/fake-llm/blob/main/docs/scripting.md) — every field of a script turn, how splitting works, and the rules alignment follows
- [`docs/protocols.md`](https://github.com/ai-zen/fake-llm/blob/main/docs/protocols.md) — the exact frame sequence one turn becomes in each protocol, streamed and not, copied from real runs
- [`CHANGELOG.md`](https://github.com/ai-zen/fake-llm/blob/main/CHANGELOG.md) — what changed, per version
- [`CONTRIBUTING.md`](https://github.com/ai-zen/fake-llm/blob/main/CONTRIBUTING.md) · [`SECURITY.md`](https://github.com/ai-zen/fake-llm/blob/main/SECURITY.md)

## What it does not do

- **It does not generate anything.** Every reply comes from the script; nothing is sampled, scored or counted.
- **It is not a full API implementation.** Chat completions and messages, streaming and not; plus a `GET …/models` list because clients probe it. No embeddings, no token counting, no auth check.
- **It never leaves the machine.** It listens on `127.0.0.1` with a system-assigned port.
- **It does not validate tool arguments.** They are cut as text, so a half-written JSON string survives the round trip; the non-streamed Anthropic reply is the one place they must parse, and it throws if they do not.

## License

MIT
