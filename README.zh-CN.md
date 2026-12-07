# Gemini Codex Handoff

**和 Gemini 沟通，让本机 Codex 实现，审查通过后再应用修改。**

通过带 OAuth 认证的 MCP 服务，把 **Gemini 桌面应用**接到本机 **Codex**。Gemini 负责规划、提问和验收；Codex 在独立 Git 工作区执行，再返回进度、结果和修改差异。

[English](README.md) · [连接指南](docs/connect-gemini.md) · [安全与数据](SECURITY.md) · [验证记录](docs/validation.md)

> 已在 Windows 跑通真实链路：Gemini 网页对话通过 HTTPS 和 OAuth 派工给本机 Codex，并取回完成结果。桌面应用的自定义连接入口已确认；本次实际派工在浏览器中完成。完整验证范围见[验证记录](docs/validation.md)。

## 可以做什么

- 每个新任务都明确选择 Codex 模型和推理档位，模型列表来自本机 CLI。
- 同一任务返工沿用原选择、Codex 会话和工作区。
- 修改从 Git 已提交的 HEAD 开始，验收后通过 `task_apply` 应用到原项目。
- 短轮询返回实际进度，大差异可分页读取，不必让一次 HTTP 请求等待整个任务。
- 支持 Windows 取消任务、请求重试去重、项目白名单和 OAuth 连接撤销。

这是 **Gemini → Codex** 版本，不要求安装 Gemini CLI 或 Antigravity。原来的双向 Antigravity 项目独立保留。

## 本地安装

需要 Node.js 22.13+、Git、已登录并可正常使用的 Codex。Gemini 应用中应当有“创建自定义应用”或开发者模式的远程 MCP 入口。

在存放项目的目录下打开 PowerShell，执行：

```powershell
git clone https://github.com/ule0p/gemini-codex-handoff.git
cd gemini-codex-handoff
npm ci
node bin/handoff.js project add my-app E:\projects\my-app
node bin/handoff.js models
node bin/handoff.js serve
```

项目路径必须是有至少一次提交的 **Git 仓库根目录**。工作区不会复制原项目尚未提交的文件。

默认数据目录为本项目内的 **`.local`**。项目放在 E 盘，桥接数据库、日志和隔离工作区也就放在 E 盘。Codex 自身仍使用原有登录和存储位置。可用环境变量 `GEMINI_CODEX_HOME` 或每条命令的 `--home` 参数更改桥接数据位置。

此时服务只监听 `127.0.0.1:43187`，适合本地测试。程序不会自动创建公网通道。

## 连接 Gemini 桌面应用

Google 的远程 MCP 入口要求可访问的 **HTTPS 地址**。需要用自己控制的反向代理或通道转发到本机服务，然后运行：

```powershell
node bin/handoff.js serve --public-url https://your-bridge.example
```

在 Gemini 中打开 **设置 → 个性化智能服务 → 关联的应用 → 创建自定义应用**，填写 `https://your-bridge.example/mcp`。不同版本的文字可能略有差别，也可以使用 [Gemini 开发者模式](https://gemini.google.com/devmode)。

连接支持 OAuth 动态客户端注册，不用把 Codex 密钥或 token 填进 URL。在授权页面核对客户端与回调地址，然后在运行桥接的电脑上执行：

```powershell
node bin/handoff.js auth pending
node bin/handoff.js auth approve <request-id>
```

回到授权页面点击“继续”，将应用命名为 **Gemini Codex Handoff**，确认工具列表出现。详细步骤见[连接指南](docs/connect-gemini.md)和 [Google 官方说明](https://developers.google.com/connected-apps/mcp/dev-mode/usage)。

## 给 Gemini 的示例

> 使用 Gemini Codex Handoff 检查 my-app 项目。先列出 Codex 可用的模型和推理档位让我选。选择后派发只读任务，等实际完成再汇报结果。

> 让 Codex 在隔离工作区实现刚才的方案。你检查结果和差异，不合格就续接同一任务返工，沿用这次选定的模型和档位。把验收结果给我看，再按我的授权应用修改。

这套规则通过 MCP 初始化说明提供，新对话启用该应用后也能获取。服务会拒绝缺少模型或档位的派工；是否先向用户询问，仍由 Gemini 按规则执行。

## 工具与日常维护

| 工具 | 用途 |
| --- | --- |
| `project_list` / `codex_models` | 获取允许的项目及模型档位 |
| `ask_codex` | 只读分析或隔离实现 |
| `task_wait` / `task_list` | 查进度和结果 |
| `task_diff` | 分页审查完整差异 |
| `task_followup` | 同会话返工 |
| `task_apply` / `task_discard` | 应用或丢弃修改 |
| `task_cancel` | 取消任务并核查状态 |

用 `node bin/handoff.js tasks` 在本机看任务，`auth revoke-all` 撤销全部连接。撤销连接、移除项目或停止桥接服务不会自动取消已经运行的 Codex 任务。先通过 `task_cancel` 确认任务停止。

每个修改操作使用独立的 `request_id`，网络重试时保持原 ID 和参数。服务最多同时运行 4 个 Codex 任务；同一任务自动返工 5 轮后需要用户同意继续。

## 测试与边界

```powershell
npm test
# 可选：会调用真实 Codex，消耗该账号额度；显式选择模型和档位。
node scripts/smoke-local.js --model <可用模型> --effort <支持的档位>
```

自动测试使用模拟 Codex；真实冒烟测试通过本机 HTTP 调用已登录的 Codex，仅读取专用演示仓库。它们均不能代替 Gemini 桌面端的实际连接验收。

项目白名单控制桥接接受的仓库，Git 工作区隔离修改；两者都不能代替操作系统沙箱。执行权限由 Codex 自己的沙箱及现有配置决定。公网通道服务商可能接触经过其 HTTPS 终止的流量。认证数据库和 `.local` 不应提交到 Git；临时通道地址变化后需要重新连接。详见 [SECURITY.md](SECURITY.md)。

## 致谢

执行引擎复用固定版本的 [Codex Antigravity Handoff](https://github.com/ule0p/codex-antigravity-handoff)，其上游为 [RealFoye/codex-antigravity-duet](https://github.com/RealFoye/codex-antigravity-duet)。本项目新增远程 MCP、OAuth 本机批准及 Gemini 协作流程，保留上游 MIT 许可和署名，见 [NOTICE](NOTICE)。

本项目为社区项目，与 Google、OpenAI 无隶属关系。
