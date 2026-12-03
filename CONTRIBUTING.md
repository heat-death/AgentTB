# Contributing · 参与开发

English and Chinese issues and pull requests are welcome. 欢迎使用中文或英文提交问题与改动。

## Local setup

Use Windows x64 and Node.js 24.2 or later. The portable build is tested with Node.js 24.22.3. Start in a fresh clone of this repository.

```powershell
node ./01-src/scripts/setup-workspace.mjs
npm --prefix ./90-依赖 ci
npm --prefix ./01-src run build
npm --prefix ./01-src test
```

The setup script copies the two dependency manifests into `90-依赖/`. Rerun it after changing dependencies in `01-src/`. Edit the tracked manifests in `01-src/` and keep both the package declaration and the lockfile in sync.

Run `npm --prefix ./01-src run dev` to rebuild and serve the workbench on `http://127.0.0.1:4173`. The default development library lives in `02-产物/23-构建与归档/dev-library/`. Use demo content while testing. The build supplies the MCP and CLI entry points used by the test suite, so run the build before the tests.

## Repository layout

| Directory | Responsibility |
| --- | --- |
| `01-src/server/` | Local service, SQLite, permissions, runtime, MCP bridge and CLI |
| `01-src/shared/` | Catalog types, classification and workflow rules shared with the UI |
| `01-src/ui/` | React workbench and workflow editor |
| `01-src/integrations/` | Client-specific plug-in assets |
| `01-src/scripts/` | Build scripts, WebView2 setup and Windows launcher |
| `01-src/tests/` | Isolated regression suite and portable-package smoke test |
| `00-文档/`, `docs/` | User and architecture guides, integration notes and demo screenshots |

## Windows packaging

Use Node.js 24.22.3 for the included runtime license. The packager needs the .NET Framework C# compiler and downloads the pinned WebView2 SDK from NuGet on its first run. The developer build uses the installed Node runtime. The resulting ZIP bundles it.

```powershell
npm --prefix ./01-src run build
npm --prefix ./01-src run release
```

The final JSON gives the launcher and ZIP paths. From `01-src/`, supply the directory containing the ZIP to this smoke test.

```powershell
node --import ./scripts/workspace-dependencies.mjs ./tests/portable.mjs "<absolute path to the candidate directory>"
```

Add `--desktop` for a WebView2 window check on an interactive Windows desktop. Test output belongs under `02-产物/` and is ignored by Git.

## Pull requests

1. Open an issue first for changes to persisted data, authorization defaults, or existing host configurations.
2. Keep the diff scoped. Include a regression test for changed behavior. For a UI change, show the result with synthetic data.
3. Run the build and tests. Describe what you tested and any remaining limitations.
4. Use a separate development library. Keep local runtime data, identity keys, private notes, installed third-party tools and binary packages out of Git.

## 中文说明

在仓库根目录按上方顺序初始化依赖、构建并运行测试。开发界面使用独立的示例库，桌面打包由 Windows 启动器、固定版本的 WebView2 SDK 和本机 Node.js 共同完成。

提交 PR 时请写清变更目的、影响范围和验证方法。修改存储结构、授权或宿主配置前，建议先在 Issue 里约定兼容方案。涉及安全问题请查看 [SECURITY.md](SECURITY.md)。
