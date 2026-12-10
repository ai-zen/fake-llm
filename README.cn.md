# @ai-zen/fake-llm

测试用的假模型提供方。给它一份台词本，它把每一条 assistant 轮按 OpenAI 或 Anthropic 的形状重放成 SSE 流；哪个请求的 messages 偏离了台词本，它就拒绝那一次。只用 `node:http`：不联网、不要密钥、不跑模型。

[![npm](https://img.shields.io/npm/v/@ai-zen/fake-llm)](https://www.npmjs.com/package/@ai-zen/fake-llm)
[![node](https://img.shields.io/node/v/@ai-zen/fake-llm)](https://www.npmjs.com/package/@ai-zen/fake-llm)
[![types](https://img.shields.io/npm/types/@ai-zen/fake-llm)](https://github.com/ai-zen/fake-llm/blob/main/src/types.ts)
[![runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen)](https://github.com/ai-zen/fake-llm/blob/main/package.json)
[![license](https://img.shields.io/npm/l/@ai-zen/fake-llm)](https://github.com/ai-zen/fake-llm/blob/main/LICENSE)

[English](https://github.com/ai-zen/fake-llm/blob/main/README.md) · 简体中文

## 安装

```bash
npm install -D @ai-zen/fake-llm
```

## 最小示例

```ts
import { startFakeLlm } from "@ai-zen/fake-llm";

const llm = await startFakeLlm({
  script: [
    { role: "user", content: "package.json 里是什么？" },
    { role: "assistant", content: "包名是 demo。" },
  ],
});

const response = await fetch(`${llm.openai.baseUrl}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: "fake-model",
    stream: true,
    messages: [{ role: "user", content: "package.json 里是什么？" }],
  }),
});

console.log(await response.text());
await llm.close();
```

```text
data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"包名是"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":" dem"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{"content":"o。"},"finish_reason":null,"logprobs":null}]}

data: {"id":"chatcmpl-fake-1","object":"chat.completion.chunk","created":0,"model":"fake-llm","choices":[{"index":0,"delta":{},"finish_reason":"stop","logprobs":null}],"usage":{"prompt_tokens":0,"completion_tokens":0,"total_tokens":0}}

data: [DONE]
```

两个地址，两家 SDK 都不用自己拼路径：`llm.openai.baseUrl` 是 `http://127.0.0.1:<port>/v1`（OpenAI SDK 自己接 `/chat/completions`），`llm.anthropic.baseUrl` 是 `http://127.0.0.1:<port>`（Anthropic SDK 自己接 `/v1/messages`）。两个协议同时挂着。

```ts
const openai = new OpenAI({ apiKey: "unused", baseURL: llm.openai.baseUrl });
const anthropic = new Anthropic({ apiKey: "unused", baseURL: llm.anthropic.baseUrl });
```

## 为什么用它

- **台词本就是断言。** 每条 `user` / `tool` 轮都写明了被测 agent 该发什么；偏离的请求拿到 400 并指出是第几条，而不是闷声收下一句。悄悄错位是回头最难查的那种坏。
- **一份台词，两种协议。** 同一条 assistant 轮变成 `chat.completion.chunk` 帧或 `message_start` / `content_block_delta` / `message_stop` 事件。两家官方 SDK 都吃得下——这在仓库里是一条用例，不是一句声明。
- **切分点由你定。** `chunkSize`（每片字符数）或 `chunks`（每条切几片）决定流在哪里断开，拼接的 bug 于是有地方露头。`created` 固定成 `0`，整帧可以按相等断言。
- **agent 必须活下来的现场都是开关**：流被提前截断、连接被掐、某一轮回 500、慢流、请求先卡住等测试准备好再放行。
- **确定且离线。** 端口由系统分配，只监听 `127.0.0.1`，顺序按到达顺序，除你要求的延时外没有任何计时器。

## 剧情怎么排

| 轮次 | 含义 |
|---|---|
| `user` | 端点期待收到的正文（字符串或正文段） |
| `tool` | 端点期待收到的工具结果：`toolCallId` 加 `content` |
| `assistant` | 端点要发出去的一句：`content`、`reasoning`、`toolCalls`、`finishReason`、`usage` |
| `system` | 可选。写了就连请求的系统提示词一起比对 |

第 *n* 次请求（按到达顺序从 0 数）用第 *n* 条 `assistant` 轮应答——请求体不参与挑台词。对齐从尾部比：裁掉了早期历史的客户端照样对得上，但最新那一轮必须在、必须一模一样。请求里的 assistant 历史一律不比：那是客户端从我们发出去的帧里拼回来的，裁剪与改写是它的自由。

剧本用完之后再来请求，回 400 `script_exhausted`。校验没过的那一次不占用台词，改对重试还是同一句；若中间已插入别的请求，顺序已定，这一轮就算用掉。

## 一条 assistant 轮会变成什么

| 剧本 | OpenAI（`/v1/chat/completions`） | Anthropic（`/v1/messages`） |
|---|---|---|
| 开场 | `delta: {role:"assistant", content:""}` | `message_start`，然后每个 block 一条 `content_block_start` |
| `content` | 每片一条 `delta: {content}` | `text` 块，每片一条 `text_delta` |
| `reasoning` | 每片一条 `delta: {reasoning_content}` | `thinking` 块：逐片 `thinking_delta`，收尾 `signature_delta` |
| `toolCalls` | 首帧带 `index` / `id` / `type` / `function.name`，之后是 `arguments` 增量 | `tool_use` 块（`input: {}`），逐片 `input_json_delta.partial_json` |
| 收尾 | `delta: {}` 带 `finish_reason` 与 `usage`，然后 `data: [DONE]` | 每个 block 一条 `content_block_stop`，再 `message_delta`（`stop_reason`、`usage`）与 `message_stop` |

`stream: false` 则整包返回（`chat.completion` / `message`）。结束原因一一映射：`stop`→`end_turn`、`tool_calls`→`tool_use`、`length`→`max_tokens`、`refusal`→`refusal`。工具调用 id 两个协议一致；没给 `id` 的按 `call_<轮次>_<序号>` 派生。

## 错位长什么样

```json
{
  "error": {
    "message": "script turn 1 (user) does not match request turn 1 (user): text differs, expected \"package.json 里是什么？\", got \"README 里是什么？\"",
    "type": "fake_llm_error",
    "code": "script_mismatch",
    "details": { "scriptTurn": 0, "reason": "text", "expected": "…", "actual": "…" }
  }
}
```

同一份详情也落在 `llm.requests[n].mismatch` 上，测试可以直接断言记录、不必解析响应体。要演练“agent 发错请求”本身，用 `verify: false` 关掉校验。

## 选项

| 选项 | 缺省 | 作用 |
|---|---|---|
| `script` | — | 台词本，见上表 |
| `port` | 系统分配 | 监听端口 |
| `model` | `fake-llm` | 每帧里回显的模型名 |
| `chunkSize` / `chunks` | 3 片 | 切正文与切工具参数；同时给会抛错 |
| `chunkDelayMs` | `0` | 两帧之间的间隔——用来在中途观察流 |
| `jsonDelayMs` | `0` | 非流式回复之前的间隔——用来取消请求 |
| `breakAfter` | — | 写完这么多帧就收尾：没有收尾帧，没有 `[DONE]` |
| `resetAfter` | — | 写完这么多帧就掐连接：客户端那边是抛错 |
| `failWith` | — | `{ status, message, onRequest }`，可只对某一轮生效 |
| `usage` | `0` / `0` | 缺省用量；某一轮自己给了就按它自己的 |
| `verify` | `true` | 把每次请求与台词本比一遍 |
| `protocol` | `both` | 只挂 `openai`、只挂 `anthropic`，或都挂 |
| `ping` | `false` | `message_start` 之后插一条 `event: ping` |

运行期间：`llm.requests` 按到达顺序留着每一次（`protocol`、解析后的 `body`、`headers`、`turnIndex`、`aborted`、`truncated`、`mismatch`），`llm.hold(true)` 收下请求但不应答，`await llm.close()` 放开一切并停止监听。忘了 `close()` 进程不会退出——原因就是那个监听中的 socket，在测试运行器里表现为一套永远结束不了的用例。

## 不起服务也能用

`buildOpenAiFrames(turn, { chunkSize: 2 })` 与 `buildAnthropicFrames(turn, { ping: true })` 把一条 assistant 轮变成帧，全程不碰 HTTP——给那些要断言切分点的测试。`serializeFrame` 把一帧渲染成上线时的样子，`splitText`、`resolveChunking` 出于同样理由导出。

## 它不做什么

- **不生成任何东西。** 每一句都来自台词本，没有采样、没有打分、没有计数。
- **不是完整 API 实现。** 只做 chat completions 与 messages，流式与非流式；外加一个 `GET …/models`，因为客户端会来探。没有 embeddings、没有 token 计数、没有鉴权校验。
- **不出这台机器。** 只监听 `127.0.0.1`，端口由系统分配。
- **不校验工具参数。** 参数按文本切，半截 JSON 也能原样过一遍流；只有 Anthropic 的非流式回复必须解析得开，解析不开就抛错。

## 文档

- [`docs/scripting.md`](https://github.com/ai-zen/fake-llm/blob/main/docs/scripting.md)——剧本每个字段、切分规则、对齐规则
- [`docs/protocols.md`](https://github.com/ai-zen/fake-llm/blob/main/docs/protocols.md)——两种协议下一条轮次的真实帧序（含非流式）
- [`CHANGELOG.md`](https://github.com/ai-zen/fake-llm/blob/main/CHANGELOG.md)——每个版本改了什么
- [`CONTRIBUTING.md`](https://github.com/ai-zen/fake-llm/blob/main/CONTRIBUTING.md) · [`SECURITY.md`](https://github.com/ai-zen/fake-llm/blob/main/SECURITY.md)

## 许可证

MIT
