# LLM 连通性测试样例

> 不要提交真实 API Key。以下只用于手工测试配置页反馈、日志复制和错误提示。

## 1. 未填写配置

- endpoint 为空，或 API key / model 为空。
- 点击“测试连通性”。
- 预期：提示缺少 API 地址、API key 或模型。

## 2. 明显错误 endpoint

```text
https://api.example.invalid/v1/chat/completions
```

- 预期：测试失败，日志可复制。

## 3. 404 endpoint

```text
https://api.openai.com/v1
```

- 预期：HTTP 404 或非 chat/completions 错误，并提示应填写完整 `/chat/completions` 地址。

## 4. OpenAI-compatible endpoint

```text
https://api.openai.com/v1/chat/completions
```

- 需要有效 API key 和模型名。
- 预期：HTTP 200，并验证 OpenAI-compatible chat completion 响应。

## 5. Reasoning / 空 content 模型

- 使用会把内容放在 reasoning_content、message.content 为空的模型。
- 预期：只要 object/choices/message 结构兼容，即使 content 为空，也不应误判失败。
