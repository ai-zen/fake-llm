# What the wire looks like

One script turn, written out as both protocols actually send it. Every block below is copied from a real run of this package, not from its documentation: the turn is `{ reasoning: "先看文件", content: "我读一下。", toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "package.json" } }] }`, split with `chunkSize: 4`.

## OpenAI, streamed

`POST /v1/chat/completions` with `stream: true`.

```text
data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"reasoning_content":"先看"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"reasoning_content":"文件"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"我读"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"一下"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"。"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"read_file","arguments":""}}]},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"path\":"}}]},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"package"}}]},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":".json\"}"}}]},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls","logprobs":null}],"usage":{"prompt_tokens":12,"completion_tokens":7,"total_tokens":19}}

data: [DONE]
```

## Anthropic, streamed

`POST /v1/messages` with `stream: true`. Every frame carries an `event:` line, and `data.type` repeats it — a client that reads only one of the two still works, a client that reads both agrees.

```text
event: message_start
data: {"type":"message_start","message":{"id":"msg_fake_1","type":"message","role":"assistant","model":"fake-llm","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":12,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先看"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"文件"}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"fake-llm-signature"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"我读"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"一下"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"。"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: content_block_start
data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"c1","name":"read_file","input":{}}}

event: content_block_delta
data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"path\":"}}

event: content_block_delta
data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\"package"}}

event: content_block_delta
data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":".json\"}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":2}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":7}}

event: message_stop
data: {"type":"message_stop"}
```

## Differences worth knowing before writing an assertion

| | OpenAI | Anthropic |
|---|---|---|
| End of stream | a `data: [DONE]` line, not JSON | `message_stop`, no sentinel |
| Where text lives | `choices[0].delta.content`, repeatable | a `text` block with its own `index` |
| Tool arguments | `tool_calls[].function.arguments`, a JSON *string* cut into pieces | `tool_use` block, `partial_json` pieces that concatenate into the JSON |
| Reasoning | `delta.reasoning_content` | `thinking` block, closed by `signature_delta` |
| Usage | on the closing frame, or a separate `choices: []` frame when the request asked for `stream_options.include_usage` | `input_tokens` on `message_start`, `output_tokens` on `message_delta` |
| Keep-alive | — | `{"type":"ping"}` after `message_start` when `ping: true` |

## Both, unstreamed

`stream: false` puts the same turn in one body:

```json
{
  "id": "chatcmpl-fake-1",
  "object": "chat.completion",
  "created": 0,
  "model": "fake-llm",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "我读一下。",
        "refusal": null,
        "reasoning_content": "先看文件",
        "tool_calls": [
          { "id": "c1", "type": "function", "function": { "name": "read_file", "arguments": "{\"path\":\"package.json\"}" } }
        ]
      },
      "finish_reason": "tool_calls",
      "logprobs": null
    }
  ],
  "usage": { "prompt_tokens": 12, "completion_tokens": 7, "total_tokens": 19 }
}
```

```json
{
  "id": "msg_fake_1",
  "type": "message",
  "role": "assistant",
  "model": "fake-llm",
  "content": [
    { "type": "thinking", "thinking": "先看文件", "signature": "fake-llm-signature" },
    { "type": "text", "text": "我读一下。" },
    { "type": "tool_use", "id": "c1", "name": "read_file", "input": { "path": "package.json" } }
  ],
  "stop_reason": "tool_use",
  "stop_sequence": null,
  "usage": { "input_tokens": 12, "output_tokens": 7 }
}
```

The unstreamed Anthropic body is the one place tool arguments must be valid JSON, since `input` is an object rather than a string.
