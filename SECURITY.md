# Security policy · 安全说明

## Private reports

Please use [GitHub private vulnerability reporting](https://github.com/heat-death/AgentTB/security/advisories/new) for security issues. Include the affected release or commit, Windows version, the relevant feature, expected behavior, and a minimal reproduction using synthetic data. The initial preview line receives fixes on `main`.

Keep real credentials, exported libraries, local runtime files, private prompts, and personal memories out of issue reports. For ordinary bugs, use [Issues](https://github.com/heat-death/AgentTB/issues).

## Trust model

- The desktop launcher starts a loopback service. Treat the OS account, its files, the local owner CLI, and access to the desktop UI as trusted. Keep the local service private to the machine.
- AgentTB checks the client identity and library permissions for requests through its bridge. A host that can read shared files directly also has the filesystem permissions of its OS account. A host may retain material already loaded in a conversation.
- Local scripts and external engines run with the user's rights. Review the source, command, arguments, environment variables and expected network access before authorizing execution. An unapproved proposal requires owner review.
- Offline mode applies to AgentTB-managed requests. A separate runtime or model provider may use its own network connection.
- The library and host configuration can contain personal data and client keys. Use a separate demo library for diagnostics. Revoke a compromised client grant and replace the affected credentials in their original provider.

## 中文说明

涉及安全问题，请通过上方 GitHub 私密通道提交版本、系统、涉及功能和最小复现步骤。普通缺陷请使用 Issues。提交截图和日志前，遮盖路径、客户端令牌、模型凭据和私人内容。

本机服务和本地所有者 CLI 属于受信任的操作入口。授权的脚本与外部引擎使用当前系统账户权限。原生共享目录的访问范围还取决于操作系统和宿主的文件读取能力。完整工具包可能包含记忆和引用文档，请在单独的示例库中复现问题。
