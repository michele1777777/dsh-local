---
description: "在 Web 输入框上方显示本地模型服务器是否正在提供会话的模型,以及原因。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-model-readiness

[English](README.md) | 中文

## 概述

在本地优先的 Web 层中使用此包,在输入框上方显示会话本地模型路由的就绪状态。它先读取一次 `modelReadiness.get`,然后跟随 `@deepseek-ai/dsh-local-model-readiness` 转发的 `model-readiness/changed` 事件。服务器加载期间显示"正在加载模型…"。当服务器提供其他模型、没有响应或拒绝检查时,警告行会一直说明情况,直到会话就绪。已就绪的会话或远程路由不显示任何内容。

## 目录

- [使用](#use)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use"></a>
## 使用

`@deepseek-ai/dsh-local-web` 挂载此插件。它自行挂载 `@deepseek-ai/dsh-local-model-readiness` 的 `modelReadiness` Remote,因此没有本地优先层的配置文件永远不会加载它;它还注册 `conversation.input.dock` 条目 `model-readiness`。Host 端来自 `@deepseek-ai/dsh-local-base`。警告会指出服务器正在提供的已配置路由;若没有匹配的路由,则给出需要添加到用户补丁中的 `served:` 行。

<a id="model-experience"></a>
## 模型体验

### 无模型可见变化

#### 模型看到的内容

无。该行读取 `modelReadiness.get`,并在浏览器中渲染转发的 `model-readiness/changed` 负载;任何内容都不会进入模型请求。

#### Token 影响

零 token。

#### KV Cache 影响

无;请求不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **没有操作按钮** — 警告提示用户用 `/model` 选择模型或编辑用户补丁;它本身不执行这些操作。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者说明</summary>

无。

</details>
