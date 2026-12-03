# AgentTB

**一个本地工具库，给多个 AI 编程助手共用。** 在 AgentTB 管理 Skill、MCP、脚本和工作流，在你常用的客户端里直接描述任务。

[下载 Windows x64 便携预览版](https://github.com/heat-death/AgentTB/releases/download/v0.2.1-preview.2/AgentTB-0.2.1-preview.2-win-x64.zip) · [English](README.en.md) · [使用指南](00-文档/产品文档.md) · [贡献与构建](CONTRIBUTING.md) · [更新日志](CHANGELOG.md)

![AgentTB 工具库，显示按用途分组的分镜 Skill、镜头素材、脚本和工作流](docs/library.png)

## 先跑通一个离线示例

1. 从[发布页](https://github.com/heat-death/AgentTB/releases/tag/v0.2.1-preview.2)下载文件名含 `win-x64` 的 ZIP，解压到有写入权限的文件夹，双击 `AgentTB.exe`。桌面窗口需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。
2. 打开 **Agents Workflow → 离线分镜清单**。输入一个产品名，保留内置镜头素材，点击 **运行流程**。
3. 打开运行结果里的 `分镜清单.md`。这一轮依次读取素材、运行本地脚本并写出 Markdown，便携包已带 Node.js。

![离线分镜清单的四个节点，产品资料和开场镜头汇入清单生成器，结果写入 Markdown](docs/workflow.png)

## 把工具带到正在用的客户端

在 **软件接入** 选择本机软件，点击 **接入工具箱**，刷新客户端后点击 **测试调用**。可以用这句话试一下：

> 我想把一段产品介绍拆成六个镜头。请从本地工具库挑两个合适的工具，比较哪个给方法、哪个能直接生成清单。

内置示例里的「分镜策划」是提供方法的 Skill，「分镜清单生成器」是能运行的脚本。Agent 可以直接选中获准执行的工具，也能先查目录，再对比少量候选。每个客户端有独立授权。

| 接入方式 | 可用范围 |
| --- | --- |
| 原生 Skill 共享 | Codex、Claude Code、DeepSeek Harness。通过目录链接和文件硬链接共享同一版本，兼容性和同名冲突会影响可见性 |
| MCP 接入 | 为上述客户端以及 Hermes Agent、Devin 提供本机配置入口。其他支持 MCP 的客户端可使用「通用接入」 |
| CLI | 查询、比较、运行工具和工作流，适合本地自动化与自研客户端 |
| Codex 本地插件 | 提供目录使用指导。可在 `/skills` 中选择 `agenttb:agenttb`，也可在任务文字里点名 `@AgentTB` |

第一次接入支持共享的客户端时会启用自动共享。需要限制范围时，先在条目详情设置授权。原生共享要求文件系统支持链接，已存在的同名原件会跳过。宿主可能需要重开会话才能发现新入口。

## 在哪里维护什么

- **工具库** 支持 GitHub 来源、版本锁定、差异预览和回滚。展开组件树可以区分必需依赖与可选组件。
- **安装位置** 可以把 Three.js 一类的依赖装到实际项目，或记录厂商引擎已有路径。工具库收录的源码与项目里已安装的版本分别核验。
- **工作流** 提供步骤和画布视图。Tools Use Flow 串联具体工具，Agent Workflow 编排模型、多个客户端、子流程、条件和定时任务。
- **知识与记忆** 支持按客户端授权读取、追加和检索。调用记录覆盖经 AgentTB 执行的操作，宿主直接读取共享文件时的行为由宿主记录。

## 在终端里试用

在便携版目录打开 PowerShell。下面的命令使用当前用户的本地所有者权限。

```powershell
.\命令行入口.cmd catalog
.\命令行入口.cmd catalog "把产品介绍拆成六个镜头"
.\命令行入口.cmd compare story_skill story_cli
.\命令行入口.cmd run storyboard_demo
```

最后一条命令返回运行 ID，可用 `run-status <运行ID>` 查看结果。对接外部 Agent 时，请使用「软件接入」发放的客户端配置。[接入与权限说明](docs/integrations.md)

## 从源码运行

安装 Node.js 24.2 或更高版本。从仓库根目录运行以下命令，本地开发服务默认使用 `http://127.0.0.1:4173`。

```powershell
node ./01-src/scripts/setup-workspace.mjs
npm --prefix ./90-依赖 ci
npm --prefix ./01-src run dev
```

桌面打包、自动化测试和源码结构见[贡献指南](CONTRIBUTING.md)和[技术说明](00-文档/技术文档.md)。本次公开预览以 Windows x64 为验证平台，界面为简体中文。

## 数据与许可

便携版默认把工具、历史版本、记忆和运行产物保存在应用旁的 `Library/`。升级前关闭本地服务并备份这个目录。外部安装和宿主配置在换机后需要重新核对。完整迁移步骤见[使用指南](00-文档/产品文档.md)。

AgentTB 采用 [Apache-2.0](LICENSE)。第三方依赖和用户另行导入的工具各自遵循其授权条款。[第三方声明](THIRD_PARTY_NOTICES.md) · [安全报告](SECURITY.md)
