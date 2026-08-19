# S10：Agent 的可靠性边界

本章只实现 Agent 运行中的可靠性策略，不实现 S11 最终应用的恢复、审批或工作区安全。可靠性不是“所有错误都再试一次”，而是先分类，再对少数明确的瞬态故障做有上限的补救。

## 学习目标

- 把配置、认证、限流、网络、协议、工具、权限、上下文、取消和未知错误区分开。
- 只为 `rate-limit` 和 `transient-network` 等配置的瞬态类别重试。
- 用注入的 `sleep`、时钟和定时器写不依赖真实等待的测试。
- 组合超时、AbortSignal、预算和命名串行 lane。
- 让重试成为 `StreamEvent`，而不是隐藏在日志里的副作用。

## 运行与测试

```bash
npm ci
npm test -- test/s10-resilience.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s10 -- --help
npm run s10
```

示例注入了一个固定的 503 故障和立即完成的 `sleep`，所以不需要 API Key，也不会访问网络。运行 `npm run s10` 会看到第一次失败、一次 retry event 和最终成功。

## 三层边界

可靠性策略应该在三个边界上分别做决定：

1. **Provider retry：** `retry()` 处理 HTTP 429、暂时性的 5xx 或网络断开。它有 `maxAttempts`、指数退避和 `maxDelayMs`，并在每次重试前发布：

   ```ts
   {
     type: "retry",
     attempt: 1,
     maxAttempts: 3,
     delayMs: 100,
     errorKind: "rate-limit",
     message: "请求过多",
   }
   ```

2. **Context recovery：** 上下文预算耗尽不是网络问题。它应该由 S05 的压缩或新一轮上下文准备解决，不能把同一份过大的请求无限发送。`Budget` 只负责在操作前拒绝超限。

3. **Tool-loop termination：** 工具失败可能已经产生了副作用。工具循环要有 turn、tool、command 和 output 上限，遇到未知、权限或认证错误直接终止，并把结构化结果返回给 Agent，而不是盲目重试。

## 错误分类

`classifyError(error)` 会保留原始 `cause`，并从 `status`、`statusCode`、`response.status`、错误名和代码提取元数据：

| 类别 | 默认是否重试 | 典型处理 |
| --- | --- | --- |
| `configuration` | 否 | 修正配置后重新运行 |
| `authentication` | 否 | 检查凭据和权限 |
| `rate-limit` | 是 | 尊重限流策略并有限退避 |
| `transient-network` | 是 | 有上限地重试或切换提供方 |
| `protocol` | 否 | 修复响应解析或协议适配 |
| `tool` | 否 | 检查工具输入和执行结果 |
| `permission` | 否 | 请求批准或改变目标 |
| `context` | 否 | 压缩或减少上下文 |
| `cancelled` | 否 | 立即传播用户取消 |
| `unknown` | 否 | 保守终止，保留 cause 调查 |

未知错误默认是 terminal，这是安全边界，不是缺少想象力。错误分类也不是凭错误消息猜一切；生产提供方应抛出带有 HTTP 状态、错误代码和 cause 的错误。

## 超时、取消与预算

`withTimeout()` 给操作一个子 `AbortSignal`。超时时先 abort 操作，再以 `TimeoutError` 拒绝；调用方取消时传播调用方的 abort reason。这样即使底层操作不及时 resolve，外层 Agent 也不会无限等待。

`Budget` 支持 `turn`、`request`、`tool`、`command`、`token` 和 `output` 六类计数。`consume()` 在写入计数前检查新值，失败不会部分消耗预算。预算是 loop termination 的护栏，不是重试次数的替代品。

## 串行 lane

副作用操作可以使用 `new SerialLane("mutations")`，只读操作则使用另一个 `new SerialLane("reads")`。每个 lane 内部按 FIFO 执行；任务失败后队列仍会继续，因此一次失败不会永久锁死后续任务。不同 lane 互不阻塞，但同一 lane 不会并发修改状态。

## 失败注入实验

测试使用可控故障而不连接真实服务：

```ts
let attempts = 0;
const result = await retry(
  async () => {
    attempts += 1;
    if (attempts === 1) {
      throw Object.assign(new Error("模拟 503"), { status: 503 });
    }
    return "ok";
  },
  { maxAttempts: 2, sleep: async () => undefined },
);
```

可以把 `status` 改成 401，观察它只执行一次；把 `sleep` 改成永不完成的 Promise，再触发 `AbortController.abort()`，观察等待立即结束；让第一个 lane 任务抛错，观察第二个任务仍然执行。

## 为什么重试不是普适安全

读取请求通常可以安全重试，因为重复读取没有额外副作用。创建订单、写文件、发送邮件或执行 shell 命令可能已经成功，只是响应丢失；再次执行可能产生重复副作用。只有在操作具备幂等键、明确的事务语义或调用方能证明“失败发生在副作用之前”时，才应扩展重试类别。S10 提供策略积木，S11 才决定具体应用如何使用它们。
