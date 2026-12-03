# AgentTB

**A local tool library for multiple AI coding assistants.** Manage Skills, MCP services, scripts and workflows in one place. Use them from the clients where you already work.

[Download the Windows x64 preview](https://github.com/heat-death/AgentTB/releases/download/v0.2.1-preview.2/AgentTB-0.2.1-preview.2-win-x64.zip) · [简体中文](README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

![AgentTB's local library with a storyboard Skill, reference assets, a script and a workflow](docs/library.png)

## Try the offline demo

The preview targets Windows x64 and has a Simplified Chinese interface. Extract the portable ZIP into a writable directory and start `AgentTB.exe`. The archive includes Node.js. The desktop window needs the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).

Open **Agents Workflow → 离线分镜清单** (offline storyboard), enter a product name, keep the sample shot and select **运行流程** (run). The workflow reads the shot, runs a local script and saves a Markdown list. This example runs offline with the bundled files.

![Four connected nodes in the sample storyboard workflow](docs/workflow.png)

## Connect a client

Open **软件接入** (client integrations), choose a client, select **接入工具箱** (connect) and refresh that client. Use **测试调用** to check the connection. For a first request, ask your assistant to compare the local tools for planning a storyboard and generating a numbered shot list.

- Codex, Claude Code and DeepSeek Harness can share eligible Skill files using directory links and hard links. Automatic sharing starts on initial connection through the desktop UI. Set access scopes before connecting if you need narrower access.
- The MCP bridge lists authorized executable tools and exposes a compact catalog. The desktop app also offers local setup for Hermes Agent and Devin, plus a generic configuration for other compatible clients. Capabilities and approval behavior vary by host.
- Tool flows combine reusable steps. Agent workflows can include model calls, multiple clients, rules, schedules and nested tool flows.
- Project packages, standalone directories and existing system installations have separate placement checks. GitHub snapshots, local edits and rollback history stay in the library.
- Memory books have independent read and append grants. Direct host filesystem reads may fall outside AgentTB's activity log.

In PowerShell, from the extracted folder, you can also use the bundled CLI.

```powershell
.\runtime\node.exe .\dist\cli.mjs catalog
.\runtime\node.exe .\dist\cli.mjs compare story_skill story_cli
.\runtime\node.exe .\dist\cli.mjs run storyboard_demo
```

## Run from source

Use Node.js 24.2 or later. Run these commands from the repository root, then open `http://127.0.0.1:4173`.

```powershell
node ./01-src/scripts/setup-workspace.mjs
npm --prefix ./90-依赖 ci
npm --prefix ./01-src run dev
```

See the [build and test instructions](CONTRIBUTING.md), [integration notes](docs/integrations.md) and [changelog](CHANGELOG.md).

## Data and license

The portable app creates `Library/` beside the executable. Stop the service and back up that directory before upgrading. Reconnect host integrations and verify external paths after moving machines. Share only sample data when reporting issues.

AgentTB is released under [Apache-2.0](LICENSE). [Third-party notices](THIRD_PARTY_NOTICES.md) cover bundled dependencies. Imported content and external tools retain their own licenses.
