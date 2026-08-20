# S12：Runtime Compatibility

本章为教学 Runtime 增加三类资源边界：

- Context files：从全局目录和项目祖先目录按稳定顺序读取 `AGENTS.md`、`CLAUDE.md`、`SYSTEM.md` 与 `APPEND_SYSTEM.md`。同目录的 `AGENTS.override.md` 覆盖 `AGENTS.md`，也可以用 `noContextFiles` 完全关闭。
- Agent Skills：递归发现 `SKILL.md` 的安全 frontmatter，启动时只返回 name、description 和来源哈希，调用 `expand` 时才读取正文并展开 `$ARGUMENTS`、`$1` 等参数。
- Project Trust：`ask`、`always`、`never` 与工具审批独立。未明确信任的项目不会加载项目级 skills、settings、extensions 或 packages；非交互模式中的 `ask` 默认关闭。

运行示例：

```bash
npm run s12 -- --help
npm run s12
npm test -- test/s12-resources.test.ts
```

所有示例使用临时 fixture，不需要 API Key 或网络。应用层的 trust 和路径检查不是操作系统或容器沙箱。
