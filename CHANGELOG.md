# Changelog

Every notable change to this package is recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.0.1] - 2026-12-11

First cut: the whole surface below is what this package was built to have, written from scratch rather than carried over from anything earlier.

### Added

- `startFakeLlm(options)` — a `node:http` endpoint that answers request *n* with assistant turn *n* of `script`, serving `/v1/chat/completions` and `/v1/messages` at the same time.
- SSE for both protocols: `chat.completion.chunk` frames closed by `data: [DONE]`, and `message_start` → `content_block_*` → `message_delta` → `message_stop` events. Reasoning becomes `reasoning_content` or a `thinking` block with `signature_delta`; tool calls become `tool_calls` increments or a `tool_use` block with `input_json_delta`.
- Non-streamed replies (`stream: false`) in both shapes, plus `GET …/models`.
- Script alignment, on by default: `user` / `tool` turns are compared against the arriving request from the tail, and a mismatch answers 400 `script_mismatch` carrying the turn index, the expected text and the received text. A request that fails alignment keeps its turn, so a corrected retry gets the same line.
- `script_exhausted` (400) for a request past the last assistant turn.
- Splitting controls `chunkSize` / `chunks`; pacing `chunkDelayMs` / `jsonDelayMs`; failure injection `breakAfter` (stream ends early), `resetAfter` (connection killed), `failWith` (`{ status, message, onRequest }`).
- Observation: `llm.requests` in arrival order with parsed `body`, `headers`, `turnIndex`, `aborted`, `truncated`, `mismatch`; `llm.hold(value)`; `llm.openai.baseUrl` and `llm.anthropic.baseUrl`.
- Pure builders that need no server: `buildOpenAiFrames`, `buildAnthropicFrames`, `buildOpenAiMessage`, `buildAnthropicMessage`, `serializeFrame`, `serializeFrames`, `splitText`, `resolveChunking`, `compareRequest`, `normalizeOpenAi`, `normalizeAnthropic`.
- 38 tests, of which four run end to end through the official `openai` and `@anthropic-ai/sdk` clients.
- Zero runtime dependencies: the compiled output imports `node:http` and nothing else.

[0.0.1]: https://github.com/ai-zen/fake-llm/releases/tag/v0.0.1
