# Client integration · 客户端接入

## 桌面接入

1. 在「软件接入」选中当前客户端。确认要开放的 Skill 和工具范围，再点击「接入工具箱」。
2. 重新载入客户端的 MCP 配置，必要时开启新会话。在 AgentTB 点击「测试调用」，确认客户端能访问当前库。
3. 在普通会话中请它比较本地的两种分镜工具，再查看「调用记录」。首次执行脚本前检查命令、工作目录、依赖和授权。

Codex 可启用随包提供的本地插件。文字点名可以写 `@AgentTB`，在支持原生 Skill 菜单的客户端可选择 `agenttb:agenttb`。不同宿主的补全菜单和确认行为可能不同。

### 按需查询

| 想获取什么 | 调用 `agenttb_catalog` 的示例参数 |
| --- | --- |
| 大类与可见数量 | `{}` |
| 工具与扩展的小类 | `{"group":"tools"}` |
| Skill 的用途 | `{"shelf":"skill"}` |
| 视频 Skill | `{"shelf":"skill","purpose":"video"}` |
| 按任务查找 | `{"q":"把产品介绍拆成六个镜头","limit":5}` |
| 比较候选 | `{"ids":["story_skill","story_cli"]}` |
| 按需看短摘录 | `{"ids":["story_skill"],"excerpts":true}` |

查询结果含 `nextOffset` 时，将它作为下一次的 `offset`。比较上限是五项。已知工具可直接使用客户端发现的具体工具名。读取文件使用 `agenttb_read_asset`。编排前用 `agenttb_workflow_design` 获取当前版本的节点约束，再用 `agenttb_validate_flow` 校验。

## Generic MCP clients

Use **软件接入 → 通用接入** to generate a client identity and its configuration. Keep the client key in the host's private configuration or secret store. The example below illustrates the process layout. Replace the executable, arguments and client ID with the values from your own installation. Make `AGENTTB_CLIENT_KEY` available to the child process using the host's environment settings.

```json
{
  "mcpServers": {
    "agenttb": {
      "command": "C:\\AgentTB\\runtime\\node.exe",
      "args": [
        "C:\\AgentTB\\dist\\mcp.mjs",
        "--data", "C:\\AgentTB\\Library",
        "--client", "YOUR_CLIENT_ID"
      ]
    }
  }
}
```

The transport is stdio. The bridge can start the local service when the desktop window is closed. Each client sees only the entries allowed for that identity. If a host requires explicit approval, its own policy still applies. Configure a separate identity for each client. The local owner's CLI has broader permissions.

## External installs and migration

- For Obsidian, set `AGENTTB_OBSIDIAN_VAULT` to the absolute vault directory in the environment that launches the service. By default the integration looks under `Documents/Obsidian` in the user's home directory.
- The placement preview distinguishes source files from packages installed in a project. It can verify existing installations. Native dependency operations run only when the owner applies a plan.
- When moving the app, stop the old service first. Move the complete app directory with its library, verify host paths, and reconnect integrations as needed. Recheck external engines and client grants.
- A remote client needs a reachable, authorized connection to the machine holding the library. Local filesystem links and loopback services are machine-specific.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No new tools in a chat | Confirm **测试调用**, the active Library path, and client scope. Refresh the host's tool list or start a fresh session. |
| Skill name conflict | Inspect the existing Skill. AgentTB preserves the original when it detects a conflict. |
| Desktop window fails to load | Check WebView2 Runtime and write access to the extracted folder. Launch `AgentTB.exe --browser` to try the browser surface. |
| GitHub request fails | Verify network access, upstream URL and GitHub rate limits. Keep any optional GitHub token in the service environment. |
| A downloaded tool will not run | Review its execution entry, approval, required components, host compatibility and project path. |
