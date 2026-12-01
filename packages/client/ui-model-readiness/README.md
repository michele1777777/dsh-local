---
description: "Show above the Web composer whether the local model server serves the session's model, and why not."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-model-readiness

English | [中文](README.zh.md)

## Summary

Use this package in the local-first Web layer to show the readiness of a Session's local model route above the composer. It reads `modelReadiness.get` once and then follows the forwarded `model-readiness/changed` event of `@deepseek-ai/dsh-local-model-readiness`. While the server is loading the line reads "Loading model…". When the server serves another model, does not answer or refuses the check, a warning line says so until the Session is ready. A ready Session or a remote route shows nothing.

## Table of Contents

- [Use](#use)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use"></a>
## Use

`@deepseek-ai/dsh-local-web` mounts the plugin, and it registers the `conversation.input.dock` entry `model-readiness`. The Host side comes from `@deepseek-ai/dsh-local-base`; without it the line stays empty. The warning names the configured route that the server serves, or the `served:` line to add to the user patch when no route matches.

<a id="model-experience"></a>
## Model Experience

### No model-visible change

#### What the model sees

Nothing. The line renders the forwarded `model-readiness/changed` payload in the browser and sends nothing to the Host.

#### Token effect

Zero tokens.

#### KV Cache effect

None; requests are unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No action buttons** — the warning tells the user to pick a model with `/model` or to edit the user patch; it does not do either.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
