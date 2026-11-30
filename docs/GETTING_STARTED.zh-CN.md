# 从安装到持续研究

ProblemUnderstander 面向研究初期的问题理解与思路形成。研究者提供研究问题、实验背景、已有观察和可用材料，系统围绕同一问题调查证据、准备分析能力，并在持续对话中帮助研究者明确下一步。

## 1. 准备运行环境

- Node.js 22.19 或更新版本，安装后可运行 `node --version` 和 `npm --version`。
- Python 3.11 或更新版本，Windows 中可运行 `python --version`。macOS 和 Linux 通常使用 `python3`。
- Git。Windows 安装 Git for Windows 时保留 Git Bash，Pi 的 shell 工具会使用它。
- 支持工具调用的模型账户或兼容 API，配置在自己的电脑上。
- 使用论文计算方法时，安装并启动 Docker，切换为 Linux containers。`docker info` 应正常返回服务信息。

资料检索需要访问对应公开数据库和论文网站。模型接口、论文站点与 Docker 镜像仓库是不同的网络连接。

## 2. 下载和安装

下载项目 ZIP 并解压，或进入已克隆的项目目录。以下命令从包含 `package.json` 的项目根目录运行。

```powershell
cd C:\path\to\ProblemUnderstander
npm ci
npm run setup
```

ZIP 用户进入解压后的、包含 `package.json` 的目录，再执行最后两条命令。Windows 若 PowerShell 提示禁止运行 `npm.ps1`，使用 `npm.cmd ci`、`npm.cmd run setup`，无需修改系统执行策略。

`npm ci` 安装锁定的 Node 依赖。`npm run setup` 创建 `.bioproblem/paper-prep-env`，安装论文读取和数据库访问依赖，然后运行环境检查。已有环境会复用，个人模型配置不受影响。指定其他 Python 路径的示例：

```powershell
npm run setup -- "C:/Python311/python.exe"
```

启动时自动使用这个虚拟环境，不需要每次激活。安装后的检查命令为 `npm run check`。其中 Docker 不可用表示当前尚不能构建或运行容器方法，其他通过项仍可用于资料工作。

## 3. 配置模型和项目权限

```powershell
npm run pi
```

首次启动时允许加载当前项目的扩展与技能。在 Pi 中运行 `/trust`，保存对当前目录的信任。该设置按目录生效，移动项目后需要重新确认。

对于 Pi 内置支持的服务：

1. 输入 `/login`，选择服务并完成认证。使用服务的环境变量认证时可跳过登录。
2. 输入 `/model`，选择支持工具调用的模型。
3. 在模型选择界面按 `Ctrl+S`，将它保存为新会话默认模型。
4. 在命令补全中应能看到 `/skill:problem-understander-workflow`。正常研究时无需手动调用这条命令。

### 配置兼容 API

Pi 的个人配置目录默认为 `~/.pi/agent`，Windows 通常为 `%USERPROFILE%/.pi/agent`。如果设置了 `PI_CODING_AGENT_DIR`，以该目录为准。

在个人目录的 `models.json` 中加入提供方配置。若文件已有其他服务，将新项合并到 `providers`，不要覆盖整个文件。以下地址和模型名需要替换为服务提供方给出的实际值，容量参数也应按模型规格填写：

```json
{
  "providers": {
    "my-research-api": {
      "baseUrl": "https://your-provider.example/v1",
      "api": "openai-completions",
      "apiKey": "$PROBLEM_UNDERSTANDER_API_KEY",
      "models": [{
        "id": "your-model-id",
        "name": "Research model",
        "reasoning": false,
        "input": ["text"],
        "contextWindow": 131072,
        "maxTokens": 8192
      }]
    }
  }
}
```

这是 Chat Completions 接口配置。不要把 Responses 或 Anthropic 接口地址直接套入此配置。`apiKey` 中的 `$PROBLEM_UNDERSTANDER_API_KEY` 是环境变量引用。

PowerShell 可以隐藏输入密钥，将其放入当前终端环境，然后启动：

```powershell
$secret = Read-Host "API key" -AsSecureString
$env:PROBLEM_UNDERSTANDER_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
Remove-Variable secret
npm run pi
```

这个变量仅保留在当前终端及其子进程，重新打开终端后需重新设置。也可以使用 Pi 支持的本地凭证管理方式。不要把真实密钥写进仓库、研究问题或附件。模型列表看不到新服务时，检查变量已设置，再重新进入 `/model`。

## 4. 选择使用入口

CLI 可直接在 `npm run pi` 中研究。网页入口为：

```powershell
npm start
```

打开 `http://127.0.0.1:8787`。CLI 和 Web 使用相同的个人模型配置；通过环境变量提供密钥时，要从设置了变量的终端启动 Web。

确认当前工作目录为本项目，选择正常执行模式。只规划模式会阻止资料准备和状态写入，不能用于完整研究流程。首次运行没有已发布的论文 Agent；系统会根据研究问题选择并准备适用资源。

端口被其他程序使用时，可在 PowerShell 设置 `$env:PROBLEM_UNDERSTANDER_PORT = '8788'` 后启动；页面地址相应改为 `http://127.0.0.1:8788`。服务始终监听本机地址。

## 5. 提出第一个研究问题

用自然语言说明研究对象、现象、已知条件、手头材料和希望理解的问题。无需加入内部工具名、构建步骤或评分要求。

示例：

> 我正在研究刺激后成纤维细胞的基因表达差异。我们观察到不同细胞的响应强弱不同，但还不清楚哪些差异来自生物学过程，哪些可能与测量有关。实验对象是人原代成纤维细胞，处理组接受刺激，对照组未处理，采样时间为处理后四小时。目前有计数矩阵和样本说明。请帮我理解这个问题，梳理值得检验的解释，并形成下一步分析思路。

只保留与你真实研究相符的条件。尚不明确的信息可以说明未知。没有数据时先说明已有观察和资料，系统可先开展文献与问题梳理。

网页中通过附件按钮提供资料。CLI 可在问题中给出明确文件路径，或按 Pi 支持的 `@路径` 方式附加可读文本。大型计数矩阵、H5AD 等文件提供路径即可，不要把二进制内容粘贴到聊天中。

系统应建立一个问题记录，保存研究背景，调查数据库和论文，将适用资源绑定到该问题。需要计算时，它会评估论文方法的实现、数据要求和运行环境，验证后再用于当前输入。研究者可以查看工具进度、来源链接和输出文件，并补充缺失条件。

部分论文方法还会调用独立的预测服务，其账户和依赖不等同于聊天模型。例如 AlphaGenome 方法需要主机上的相应 SDK、gRPC 依赖和 `ALPHAGENOME_API_KEY`；可用 `BIOPROBLEM_GATEWAY_PYTHON` 指定该方法准备的 Python 环境。系统会按选中的方法检查这些条件，初始安装不附带所有论文方法的环境和服务凭证。

## 6. 连续协作

在同一对话中继续提问，例如：

> 哪些解释已经得到当前证据支持，哪些需要额外验证？

> 请根据现有矩阵选择合适的分析方法，并说明结果怎样影响下一步研究。

> 我们准备把研究对象改为小鼠。请重新评估已有解释和分析方案的适用性。

补充新数据时说明它对应的实验条件。系统读取已有问题状态、更新发生变化的背景，并重新核查相关依据。无需重复完整初始问题，也无需手动构建每篇论文的 Agent。

## 7. 保存与恢复

网页中重新打开原会话。CLI 恢复最近会话：

```powershell
npm run pi -- --continue
```

选择其他会话：

```powershell
npm run pi -- --resume
```

若从全新会话恢复已有研究，明确提供原问题 ID。ID 可从此前建档的工具结果或 `.bioproblem/workspaces/` 下的问题目录找到。不要只给一个相似标题，系统不会自动匹配其他研究。

研究状态、原始来源、方法能力与输出保存在项目的 `.bioproblem/`。对话历史位于 Pi 个人目录的 `sessions/`。备份进行中的研究时同时保留这两部分以及外部原始数据。报告只是一个快照，不能代替研究状态。跨机器迁移时，数据路径和 Docker 镜像需要单独核对。

## 8. 常见问题

| 现象 | 检查与处理 |
|---|---|
| Preparation Python not found | 在项目目录运行 `npm run setup`。若设置了失效的 `BIOPROBLEM_PYTHON`，删除该变量或改为有效解释器的完整路径 |
| 页面打开但没有研究工作流 | 回到 CLI 用 `/trust` 保存当前项目的信任，确认工作目录，然后重启 Web |
| No model / no API key | 检查 `/login` 或环境变量，进入 `/model` 选模型并保存默认值；重启时保持相同的个人配置目录 |
| 能聊天但工具调用失败 | 确认提供方支持工具调用及所选 API 协议；保留原错误，检查服务可用性，不要切换到不支持工具的模型 |
| shell 找不到 bash | Windows 安装 Git for Windows 并重开终端；Linux 安装 bash |
| 方法构建显示 Docker unavailable | 启动 Docker Desktop 或 Docker Engine，确认 Linux containers，运行 `docker info` |
| 数据文件找不到 | 使用正确路径或重新上传，确认路径指向本次研究数据；计算时按工具要求放入当前问题的 inputs 目录 |
| 论文返回 403/429 或无法获得全文 | 使用有权访问的公开全文或上传自己的合法副本，保留来源信息 |
| 模型网络中断 | 查看本轮完成到哪个阶段，恢复原会话继续；不要另建相同问题并重复启动已有计算 |

## 9. 本地验证

`npm test` 运行工程测试。`tests/user-journey.test.mjs` 用本地模拟模型响应驱动真实 Pi 和 Web 服务，检查工作流读取、shell 与 Python、论文子 Agent 启动、建档、追问、背景更新和跨入口恢复；没有调用外部模型。来源索引、论文登记、方法调用契约与输出绑定由其余测试覆盖。Docker 集成项需要 Docker 环境。

实际研究还依赖所选模型、可访问的论文、方法实现和当前数据。首次研究建议先提交一个范围明确的问题，检查来源与产物，再继续扩展研究任务。
