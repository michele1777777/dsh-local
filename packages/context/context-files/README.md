---
description: "Keep listed workspace files in the model's context: added when a session starts, and again after compaction removed them."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-files

English | [中文](README.zh.md)

## Summary

Use this package when the model must always see some files of the workspace, such as the map of a project's code. The model does not know when compaction or a dropped history took a file out of its context, so a rule asking it to read the file again does not work. This plugin adds the listed files as durable context at the first step of a session, and again at the next step after their copy is no longer in the visible history. A file that changed is added again at the start of the next turn.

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

The local-first base bundle mounts the plugin with an empty list, which adds nothing. List the files in the user patch, for example:

```yaml
- id: context-files
  config:
    files:
      - docs/architecture.md
    onlyIn:
      - .studio/state.json
```

The plugin is a host listener, so it covers every Session and every preset of the profile. A path is read in the Session's working directory, so the same list serves every project that has the file.

<a id="configure-the-files"></a>
## Configure the files

| Field | Default | Meaning |
|---|---|---|
| `files` | `[]` | Files kept in the context, relative to the Session's working directory or absolute. A file that does not exist in a workspace is left out there. |
| `onlyIn` | `[]` | Paths that mark the workspaces where the files are added, such as `.studio/state.json`. When the list is not empty, a workspace with none of them gets nothing, even when it has a listed file. |
| `maxBytes` | `32768` | Most bytes of one file that enter the context; a longer file is cut there, with a note that names the file. |

<a id="behavior"></a>
## Behavior

Before each step the plugin looks for its latest message in the Session's visible history. When there is none (the first step of a session, a step after compaction replaced the history, a history that dropped it), it reads the listed files and appends them to the step's messages as one durable context message. When a copy is visible, it reads the files only at the first step of a turn, and adds them again only when their text changed. A step that sends nothing, or a workspace with none of the files, gets nothing.

<a id="model-experience"></a>
## Model Experience

### Files kept in context

#### What the model sees

A user-role message wrapped in `<system-reminder>`: one line saying the files are added again after compaction and that the file on disk is the latest version, then each file as `<file path="…">…</file>`, with `[cut: the file is longer; read <path> for the rest]` when it passed `maxBytes`.

#### Token effect

The size of the listed files, once per session, once after each compaction, and once for each turn that starts after a file changed. Zero when no listed file exists.

#### KV Cache effect

The message is appended at the end of the request, so the prefix before it stays cached; later requests extend it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Whole files** — a file is added whole up to `maxBytes`; keep listed files short.
- **Changes wait for the next turn** — a file changed during a turn is shown again only when the next turn starts; the model that changed it already knows the change.
- **Visible history only** — the plugin checks the Session's visible history, not what a request-time projection drops later.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
