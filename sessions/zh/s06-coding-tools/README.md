# S06：安全的 Coding Tools

本章把“模型可以调用工具”推进到“工具只能在明确的工作区边界内工作”。实现仍然保持在章节目录中，方便逐段阅读，不把安全规则藏进最终应用。

## 学习目标

- 用 `realpath` 后的路径比较阻止 `../`、绝对路径和逃逸的符号链接。
- 显式拒绝环境变量、凭据和私钥文件。
- 默认忽略 `.git`、`node_modules`、`coverage` 和 `dist`。
- 对读取、搜索结果和命令输出设置上限。
- 用临时文件加同目录 `rename` 实现原子文本替换，并可用 `expectedContent` 防止覆盖并发修改。
- 用不经过 shell 的 `spawn` 执行命令，处理超时、取消、stderr 和非零退出码。

## 工具边界

`WorkspaceGuard` 先解析真实工作区根目录，再解析每一个目标。判断是否越界使用 `path.relative`，而不是只比较字符串前缀。目标不存在时，会检查最近的已存在父目录，因此新文件也不能通过外部符号链接逃逸。

默认拒绝 `.env`、`.env.*`、`.aws`、`.ssh`、`credentials*`、`secrets*`、`id_rsa`、`id_ed25519` 以及常见的 `.pem`、`.key`、`.p12`、`.pfx` 文件。读取和写入都会经过同一条规则。

工具返回的是结构化数据：读取包含 `content`、字节数和截断标记，列表和搜索包含结果上限标记，命令包含 `stdout`、`stderr`、`exitCode`、`timedOut` 和耗时。命令的非零退出不是被吞掉的异常，诊断仍在 `stderr` 中。

## 运行

```bash
npm ci
npm test -- test/s06-coding-tools.test.ts
npm run typecheck
npm run lint
npm run format:check
npm run s06 -- --help
npm run s06
```

示例会依次演示安全读取、允许的编辑、被拒绝的 `../` 越界，以及一个被超时终止的 Node 命令。示例使用临时目录，不读取 API Key，也不修改当前仓库。

## 关键实验

1. 在测试临时工作区中创建指向工作区外的符号链接，观察 `WorkspaceGuard` 在 `realpath` 后拒绝它。
2. 把搜索文件放进 `.git` 或 `node_modules`，观察默认列表和搜索结果都不会返回它。
3. 给 `writeFileAtomically` 传入错误的 `expectedContent`，确认文件保持原样；再传入正确内容完成替换。
4. 让命令写入 stderr 并退出 3，观察 `exitCode: 3` 和 stderr 仍然返回。
5. 设置很小的 `maxBytes`、`maxResults` 或 `maxOutputBytes`，观察结果的 `truncated` 或输出上限。

## 重要限制

这些检查是教学用的工作区边界，不是容器沙箱。进程仍然拥有 Node 进程本身的操作系统权限；显式设置 `shell: true` 也会改变命令解析方式。生产 Agent 还需要审批策略、审计、资源隔离、并发协调和更强的操作系统级沙箱，本章不实现这些最终应用能力。

## 与 Pi 的对应关系

Pi 风格的 Agent 只负责决定何时调用工具，工具负责把副作用限制在自己的接口内。本章的 `ToolDefinition` 延续 S03 的 schema 和 `ToolExecutionContext`，但把文件系统和进程的安全检查放在实际执行前。后续章节可以在不改变这些结果结构的情况下增加审批和恢复策略。
