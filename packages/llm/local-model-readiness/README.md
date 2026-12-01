---
description: "Ask the local model server which model it serves, so a Session on a local route reads Ready only while the server serves that route's model."
kind: "package-reference"
---

# @deepseek-ai/dsh-local-model-readiness

English | [中文](README.zh.md)

## Summary

Use this package when several local provider routes share one model server that serves one model at a time, so a configured route is not necessarily loaded. For each live Session on a configured local route, this Service asks the server which model it serves: when the Session opens, on every model change, and again while the answer differs. It announces each change through `model-readiness/changed` and answers the remote `modelReadiness.get`; the TUI status line and the line above the Web composer show it. Nothing reaches the Session log or a model request.

## Table of Contents

- [Use](#use)
- [Configure the routes](#configure-the-routes)
- [Behavior](#behavior)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use"></a>
## Use

The local-first base bundle mounts the Service and gives it the routes of the `local-models` row, the server at `DSH_LOCAL_LLM_URL` (default `http://127.0.0.1:8080/v1`) and the key in `DSH_LOCAL_LLM_API_KEY`. A route whose server reports another id for its model, or lists models it has not loaded, says so in the user patch:

```yaml
- id: local-models
  config:
    routes:
      - { provider: my-route, model: my-model, served: My-Model-Folder, probe: model }
```

<a id="configure-the-routes"></a>
## Configure the routes

| Field | Default | Meaning |
|---|---|---|
| `endpoint` | required | OpenAI-compatible base URL of the local model server. |
| `apiKey` | none | Sent as a bearer token with every probe. |
| `routes` | `[]` | Local routes: `provider`, `model`, optional `served` (the id the server reports for this model) and optional `probe` (path below `endpoint` that reports the served model, default `models`). |
| `pollMs` | `3000` | Milliseconds between two probes while a Session is not ready. |
| `timeoutMs` | `2000` | Milliseconds after which a probe without an answer counts as unreachable. |

<a id="behavior"></a>
## Behavior

A probe is `GET <endpoint>/<probe>`. It reads every `data[].id` of a list reply, or the `id` of a single-model reply. The route is ready when one of them equals `served`, or `model` when `served` is absent. The state is:
- `loading` until the first answer and while the server answers 503;
- `mismatch` for any other 2xx answer, with the reported ids and the configured route that matches them, when one does;
- `unreachable` without an answer within `timeoutMs`;
- `refused` for any other status.

A custom `probe` path that answers 404 means another kind of server is running; its `models` listing then gives the `mismatch` ids.

Polling stops once the Session is ready and starts again on the next model change. A Session on any other route has no readiness.

<a id="model-experience"></a>
## Model Experience

### No model-visible change

#### What the model sees

Nothing. The Service only reads model selections and emits `model-readiness/changed` for user interfaces. It adds no prompt, schema, message or tool result, and it appends nothing to the Session log.

#### Token effect

Zero tokens.

#### KV Cache effect

None; requests are unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One server for every route** — all configured routes are probed at `endpoint`; a route served at another address is reported as whatever that one server answers.
- **Exact ids** — a reported id must equal `served` or `model` exactly; the comparison ignores no case or spacing.
- **Route changes need a restart** — the routes are read when the plugin starts; a `served` or `probe` added to the user patch applies after dsh restarts.
- **A ready route is not watched** — once ready, a Session is not probed again until its model changes, so a server that unloads the model later is noticed only by the failing request.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
