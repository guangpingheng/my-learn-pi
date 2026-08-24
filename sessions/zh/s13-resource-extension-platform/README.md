# S13：Resource and Extension Platform

本章把 Task 4-6 的 Runtime 资源和扩展边界组合成一个可离线运行的教学 fixture：

- `ResourceLoader` 发现 Skills、prompts、settings、themes、packages，并按 `global < package < project < cli` 的优先级去重。
- Project Trust 独立于 tool approval。`always` 显示项目资源，`never` 只保留安全的全局资源，不执行不受信任的 package 或 extension。
- Prompt 使用 Markdown frontmatter 和位置参数展开；package prompt 通过本地 manifest 加入统一索引。
- `ExtensionHost` 提供 hook、custom tool、command 和 custom UI 边界。无 UI 模式返回明确的 unavailable 降级，不把交互请求发到网络。
- 本章用 `never -> always` 的 `ResourceLoader.reload` 信任转换，并在 `ExtensionHost.close`、`ResourceLoader.close` 后检查 extension/runtime cleanup marker 和临时 fixture 删除；timer、process、listener 的生产集成不在本章模拟。

运行示例：

```bash
npm run s13 -- --help
npm run s13
npm test -- test/s13-lesson.test.ts
```

示例只在系统临时目录创建 fixture，不读取用户 home、环境凭据或网络。资源发现是应用层边界，不等同于操作系统 sandbox；真实 package 安装仍必须由显式信任策略和受控 installer 提供。
