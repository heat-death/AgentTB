# Changelog

## Unreleased

- Declare a `type` for every `enum` parameter in the MCP tool schemas this bridge publishes. Strict gateways such as Moonshot reject a tool whose schema leaves an `enum` untyped and fail the whole request with `400 ... type is not defined`.
- 为 MCP 工具中只写了 `enum` 的参数补上 `type`。Moonshot 等严格网关会拒绝未声明类型的工具 schema，使整条请求返回 400。


## [0.2.1-preview.2](https://github.com/heat-death/AgentTB/releases/tag/v0.2.1-preview.2) 路 2026-12-04

- Use the Unicode Windows Shell Link API when creating folder shortcuts. Category and tool names can include characters outside the computer's default code page.
- 鍦ㄨ嫳鏂?Windows 鐜涓紝涓枃鍒嗙被銆佸伐鍏峰悕绉颁笌瀹夎璺緞鐜板湪閫氳繃 Unicode 鎺ュ彛鍒涘缓蹇嵎鏂瑰紡銆?
## [0.2.1-preview.1](https://github.com/heat-death/AgentTB/releases/tag/v0.2.1-preview.1) 路 2026-12-04

First public preview for Windows x64. 棣栦釜 Windows x64 鍏紑棰勮鐗堛€?
- Local catalog with built-in and custom categories, GitHub sources, version snapshots and rollback.
- Scoped MCP discovery, CLI access and native Skill sharing for Codex, Claude Code and DeepSeek Harness.
- Compact, paginated browsing and comparison of up to five authorized entries.
- Tool flows, agent workflows, scheduling, run history, knowledge libraries and role configuration.
- Required and optional components, project dependency installation and external location checks.
- Portable Windows build with a bundled Node.js runtime, a sample library and an offline storyboard workflow.

### Preview scope

The interface is currently in Simplified Chinese. Host support varies by integration. Native Skill sharing requires compatible filesystem links. Recheck host connections and machine-specific paths after moving a library. The shipped examples use sample data. External harnesses, accounts, model subscriptions and third-party tools are provided separately.
