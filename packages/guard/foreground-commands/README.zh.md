---
description: "让列出的命令始终在前台运行：模型请求把其中一个命令作为后台 job 启动时，调用会被拒绝，并说明应如何运行它。"
kind: "package-reference"
---

# @deepseek-ai/dsh-foreground-commands

[English](README.md) | 中文

## 摘要

当某些命令绝不能在 agent（智能体）背后运行时使用此包。等待用户的命令（试玩、评审页面），或卸载运行 agent 的模型的命令（借用 GPU 的生成器），以后台方式启动时会立即返回，于是 agent 的下一个请求会发往一个正在卸载的模型服务器。此插件在列出的命令运行前拒绝其后台启动，并告诉模型在前台运行它。前台调用以及列表之外的命令都照常执行。

## 目录

- [使用](#use)
- [配置命令](#configure-the-commands)
- [行为](#behavior)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发说明](#dev-note)

-----

<a id="use"></a>
## 使用

本地优先的基础 bundle 以空列表挂载此插件，此时不会让任何命令留在前台。在用户补丁中列出命令，例如：

```yaml
- id: foreground-commands
  config:
    commands:
      - studio
      - make serve
```

此插件是 Host 监听器，因此覆盖该配置文件中每个 Session 和每个预设的工具调用。

<a id="configure-the-commands"></a>
## 配置命令

| 字段 | 默认值 | 含义 |
|---|---|---|
| `commands` | `[]` | 绝不在后台启动的命令。每一项是命令的开头，由一个或多个单词组成：`studio play` 覆盖 `studio play --scene x`，`studio` 覆盖该程序的所有命令。 |

条目在 shell 行中某个命令开始的位置匹配：行首，或 `;`、`&&`、`||`、`|`、`(`、`$(` 或换行之后。名称前的变量赋值、`env`、`exec`、`command`、`nohup`、`time`、`timeout <时长>` 和目录路径不影响匹配，因此 `cd game && FOO=1 ~/.local/bin/studio play` 匹配 `studio play`。仅包含该条目的单词（`studio player`、`mystudio`）或其他命令的参数（`echo studio play`）不匹配。

<a id="behavior"></a>
## 行为

此插件检查每个参数中带有 `command` 字符串和 `run_in_background: true` 的工具调用，`bash` 和 `pwsh` 的调用即是如此。命令匹配某个条目时，调用在运行前被拒绝，错误码为 `FOREGROUND_ONLY`；不会启动任何进程，也不会注册 job。其他调用照常执行。

被拒绝的调用应以前台调用的形式重新发出。该调用会等待命令结束；如果用户在此期间发送消息，等待会转入后台，命令结束时 agent 会收到通知；如果命令达到超时，bash 工具会像对待任何命令一样，让它作为后台 job 继续运行。

<a id="model-experience"></a>
## 模型体验

### 后台启动被拒绝

#### 模型看到什么

仅当模型请求以后台方式启动列出的命令时：模型得到一个错误工具结果，而不是 job id：``Error: `studio play` must run in the foreground: call bash again with the same command and without run_in_background. The call returns when the command ends; if the user writes meanwhile, the command moves to the background and you are told when it finishes.``。此插件不添加提示、schema 或消息，也不修改其他结果。

#### Token 影响

每次被拒绝的调用约 60 个 token；其他情况为零。

#### KV Cache 影响

无；拒绝是对话末尾的一个普通工具结果，请求前缀不变。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **匹配读取文本，而不是解析后的 shell 行**——位于分隔符之后的引号字符串中的条目（`echo "a; studio play"`）也会匹配；拒绝的代价只是多一次调用。
- **只针对后台启动**——列出的命令达到超时后仍会转入后台；对运行更久的命令，请提高执行器的超时。
- **以其他方式运行的命令**——由脚本、持久终端或子 agent 启动的命令不在检查范围内。

<a id="dev-note"></a>
### 开发说明

<details>
<summary>维护者说明</summary>

无。

</details>
