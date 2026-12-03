# Changelog

## [0.2.1-preview.2](https://github.com/heat-death/AgentTB/releases/tag/v0.2.1-preview.2) · 2026-12-04

- Use the Unicode Windows Shell Link API when creating folder shortcuts. Category and tool names can include characters outside the computer's default code page.
- 在英文 Windows 环境中，中文分类、工具名称与安装路径现在通过 Unicode 接口创建快捷方式。

## [0.2.1-preview.1](https://github.com/heat-death/AgentTB/releases/tag/v0.2.1-preview.1) · 2026-12-04

First public preview for Windows x64. 首个 Windows x64 公开预览版。

- Local catalog with built-in and custom categories, GitHub sources, version snapshots and rollback.
- Scoped MCP discovery, CLI access and native Skill sharing for Codex, Claude Code and DeepSeek Harness.
- Compact, paginated browsing and comparison of up to five authorized entries.
- Tool flows, agent workflows, scheduling, run history, knowledge libraries and role configuration.
- Required and optional components, project dependency installation and external location checks.
- Portable Windows build with a bundled Node.js runtime, a sample library and an offline storyboard workflow.

### Preview scope

The interface is currently in Simplified Chinese. Host support varies by integration. Native Skill sharing requires compatible filesystem links. Recheck host connections and machine-specific paths after moving a library. The shipped examples use sample data. External harnesses, accounts, model subscriptions and third-party tools are provided separately.
