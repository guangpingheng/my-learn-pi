# S03：Tool Use、Schema 与 Dispatch Table

本章把模型发出的 `tool-call` 变成一个受约束的本地函数调用。模型只能声明“想调用哪个工具以及参数是什么”；真正的 handler 仍由宿主程序在 `ToolRegistry` 中注册，绝不执行模型生成的 JavaScript。

## 学习目标

- 使用 JSON Schema 描述工具参数，并在执行前用确定性的规则校验 JSON。
- 用 dispatch table 把模型工具名映射到显式注册的 TypeScript handler。
- 保留每个 tool-call 的原始 `id`，让 tool result 能准确回到对应调用。
- 处理未知工具、重复注册、畸形 JSON 和 handler 失败。
- 让工具结果回到消息历史，再请求模型完成下一轮。

## 模型到 handler 的映射

```text
model tool-call: { id, name, arguments }
              │
              ▼
ToolRegistry.execute(name, arguments, context)
              │
       ┌──────┴──────┐
       │             │
 calculator       weather
       │             │
       └──────┬──────┘
              ▼
tool message: { role: "tool", toolCallId: id, content }
```

`schemas()` 只导出 `name`、`description` 和 `parameters`，用于模型请求；`execute()` 才拥有 handler。声明工具不会自动赋予模型执行权限，工具执行始终发生在本地显式注册表中。

## 参数校验

注册表实现了本章需要的 JSON Schema 子集：对象、必填字段、禁止额外字段、字符串/数字/整数/布尔/null/数组类型、数组元素，以及简单长度、范围和 enum 约束。错误路径固定使用 `$`、`$.field` 和 `$[index]`，因此同一份坏参数每次都会得到相同错误。

可以运行一个故意失败的实验：

```ts
await registry.execute("calculator", '{"expression":', context);
// InvalidToolArgumentsError: malformed JSON

await registry.execute("weather", '{"city":"北京","debug":true}', context);
// InvalidToolArgumentsError: $.debug: is not allowed
```

未知工具和重复名称是注册表边界错误；handler 抛出的异常则会转成结构化的 tool error，仍然携带原始 `toolCallId` 回传模型。生产应用还应在工具内部增加工作区权限、超时和审批策略。

## 运行

```bash
npm ci
npm test -- test/s03-tool-use.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s03 -- --help
npm run s03 -- "北京天气怎么样？"
```

`--help` 不读取 API Key，也不会发起网络请求。真实请求需要在 `.env` 或环境变量中设置 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL`。测试使用 fake/scripted provider，不依赖网络。

## Calculator 与 Weather

calculator 只接受数字、括号和四则运算符，使用手写递归下降解析器，不使用 `eval`、`Function` 或 shell。weather 是固定表驱动的教学工具，不访问网络，因此同一个城市输入总是得到同一个结果。

```ts
const registry = createDefaultToolRegistry();
const result = await registry.execute(
  "calculator",
  '{"expression":"(2 + 3) * 4"}',
  context,
);
// { content: "20", isError: false }
```

## 关键实验

1. 把 `expression` 改成 `process.exit()`，观察它只产生工具错误，不会执行进程代码。
2. 删除 calculator 的 `expression`，观察确定性的必填字段错误。
3. 增加未声明的 `debug` 字段，观察 `additionalProperties: false` 拒绝它。
4. 让 provider 连续发出工具调用和最终文本，观察第二次请求包含带有原始 id 的 tool message。

## 与 Pi 概念的对应关系

本章的 `ToolRegistry` 是 Agent Loop 与工具能力之间的显式边界：provider 负责协议，loop 负责编排，registry 负责参数校验和 dispatch，handler 负责单个能力。后续章节可以在同一边界上增加文件、搜索和命令工具，但权限和副作用必须由宿主程序控制。
