---
description: "询问本地模型服务器正在提供哪个模型,使本地路由上的会话仅在服务器提供该路由的模型时显示 Ready。"
kind: "package-reference"
---

# @deepseek-ai/dsh-local-model-readiness

[English](README.md) | 中文

## 概述

当多个本地提供方路由共用一个每次只提供一个模型的模型服务器时使用此包,因此已配置的路由不一定已加载。对于每个使用已配置本地路由的活动会话,此服务会询问服务器当前提供哪个模型:在会话打开时、每次切换模型时,以及回答不符时再次询问。它通过 `model-readiness/changed` 公布每次变化,并响应远程方法 `modelReadiness.get`;TUI 状态栏和 Web 输入框上方的提示行会显示它。任何内容都不会进入会话日志或模型请求。

## 目录

- [使用](#use)
- [配置路由](#configure-the-routes)
- [行为](#behavior)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use"></a>
## 使用

本地优先基础包挂载此服务,并向它提供 `local-models` 行的路由、`DSH_LOCAL_LLM_URL` 指向的服务器(默认 `http://127.0.0.1:8080/v1`)以及 `DSH_LOCAL_LLM_API_KEY` 中的密钥。若某路由的服务器为其模型报告另一个 id,或列出尚未加载的模型,在用户补丁中注明:

```yaml
- id: local-models
  config:
    routes:
      - { provider: my-route, model: my-model, served: My-Model-Folder, probe: model }
```

<a id="configure-the-routes"></a>
## 配置路由

| 字段 | 默认值 | 含义 |
|---|---|---|
| `endpoint` | 必填 | 本地模型服务器的 OpenAI 兼容基础 URL。 |
| `apiKey` | 无 | 每次探测时作为 bearer 令牌发送。 |
| `routes` | `[]` | 本地路由:`provider`、`model`、可选的 `served`(服务器为此模型报告的 id)以及可选的 `probe`(`endpoint` 下报告所提供模型的路径,默认 `models`)。 |
| `pollMs` | `3000` | 会话未就绪时两次探测之间的毫秒数。 |
| `timeoutMs` | `2000` | 探测在此毫秒数内未得到回答即视为无法访问。 |

<a id="behavior"></a>
## 行为

探测为 `GET <endpoint>/<probe>`。它读取列表回复中的每个 `data[].id`,或单模型回复的 `id`。当其中之一等于 `served`(缺省时为 `model`)时,路由就绪。状态为:
- `loading`:首次回答之前,以及服务器回答 503 期间;
- `mismatch`:其他任何 2xx 回答,附带报告的 id,以及与之匹配的已配置路由(若有);
- `unreachable`:`timeoutMs` 内没有回答;
- `refused`:其他任何状态码。

自定义 `probe` 路径回答 404 表示正在运行的是另一种服务器;此时用它的 `models` 列表给出 `mismatch` 的 id。

会话就绪后停止轮询,下一次切换模型时重新开始。使用其他路由的会话没有就绪状态。

<a id="model-experience"></a>
## 模型体验

### 无模型可见变化

#### 模型看到的内容

无。此服务只读取模型选择,并为用户界面发出 `model-readiness/changed`。它不添加任何提示词、模式、消息或工具结果,也不向会话日志追加任何内容。

#### Token 影响

零 token。

#### KV Cache 影响

无;请求不变。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **所有路由共用一个服务器** — 所有已配置路由都在 `endpoint` 探测;在其他地址提供的路由,其状态取决于这一个服务器的回答。
- **精确 id** — 报告的 id 必须与 `served` 或 `model` 完全相同;比较不忽略大小写或空格。
- **修改路由需要重启** — 路由在插件启动时读取;添加到用户补丁中的 `served` 或 `probe` 在 dsh 重启后生效。
- **就绪的路由不再被监视** — 会话就绪后,在模型切换之前不会再次探测,因此服务器之后卸载模型只会在请求失败时被发现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者说明</summary>

无。

</details>
