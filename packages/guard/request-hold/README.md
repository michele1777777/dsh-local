---
description: "Hold every model request while a listed file shows that another program has lent the local model server's GPU, so the server does not load its model back."
kind: "package-reference"
---

# @deepseek-ai/dsh-request-hold

English | [中文](README.zh.md)

## Summary

Use this package when the model server shares its GPU with other programs. A program that needs the GPU (a game being played, an image or music generator) unloads the model, works, and loads the model again. A server that loads its model again on the next request undoes that as soon as the agent sends one. The program marks its work with a file that it touches while it runs; this plugin makes every model request wait while one of the listed files is fresh. It changes no request and adds nothing the model sees.

## Table of Contents

- [Use](#use)
- [Configure the files](#configure-the-files)
- [Behavior](#behavior)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use"></a>
## Use

The local-first base bundle mounts the plugin with an empty list, which holds nothing. List the files that mark a lent GPU in the user patch, for example:

```yaml
- id: request-hold
  config:
    files:
      - .some-tool/gpu-lease.json
```

The plugin waits before every model request of the profile: the requests of agent steps, compaction summaries, Session titles and reviews. It also waits at the start of each step, before context pruning and compaction, which can reach the model server themselves.

<a id="configure-the-files"></a>
## Configure the files

| Field | Default | Meaning |
|---|---|---|
| `files` | `[]` | Files that hold requests while they are fresh. A path is absolute, starts with `~/` for the home directory, or is relative to the working directory of the Session that sends the request; a request no Session owns reads only the absolute and home paths. |
| `freshMs` | `10000` | A file holds requests only while it was modified less than this many milliseconds ago. |
| `pollMs` | `1000` | Milliseconds between two looks at the files while a request waits. |

The program that writes a file must touch it more often than `freshMs` while it works and remove it when it is done.

<a id="behavior"></a>
## Behavior

A request whose files are all missing or older than `freshMs` goes out at once. Otherwise it waits, looks at the files every `pollMs`, and goes out when none is fresh: the file was removed, or the program stopped touching it because it ended or died. A cancelled request stops waiting and fails as it would without the plugin. The log records when requests are held and released. A message the user writes meanwhile waits in the queue like any other input.

<a id="model-experience"></a>
## Model Experience

### No model-visible change

#### What the model sees

Nothing. The plugin delays the `llm/stream` and `agent/pre-step` waterfalls before it calls `next()`; it never changes a request's content, and it adds no prompt, schema, message or tool result.

#### Token effect

Zero tokens.

#### KV Cache effect

None; the request prefix is unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only requests from this harness** — another client of the same model server still makes it load its model.
- **No status in the interface** — a held request looks like a request that has not answered yet; only the log names the file that holds it.
- **Polling** — a released request can wait up to `pollMs` more, and a program that died holds requests for up to `freshMs`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
