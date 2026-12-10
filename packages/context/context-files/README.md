---
description: "Keep listed workspace files in the model's context: added when a session starts, and again after compaction removed them."
kind: "package-reference"
---

# @deepseek-ai/dsh-context-files

English | [中文](README.zh.md)

## Summary

Use this package when the model must always see some files of the workspace, such as the map of a project's code. The model does not know when compaction or a dropped history took a file out of its context, so a rule asking it to read the file again does not work. This plugin adds the listed files as durable context at the first step of a session, and again at the next step after their copy is no longer in the visible history. A file that changed is shown again at the start of the next turn, in the place of the older copy, so the history holds one copy.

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
| `mode` | `content` | `content`: the files' text enters the context. `pointer`: only a fixed note that names the files and tells the model to read them with its file tool, at the start of a session and after compaction; the note is never replaced while it is visible. |
| `note` | `''` | Lines added to the pointer note, such as who keeps which file up to date. Pointer mode only. |
| `snapshot` | `[]` | Files whose text enters with the pointer note, as they are when the note is added (start of a session, after compaction), and is not replaced while the note is visible: a file a program rewrites with what the current work needs comes back after compaction as it is then. In `content` mode they are kept like `files`. |

<a id="behavior"></a>
## Behavior

Before each step the plugin looks for its latest message in the Session's visible history. When there is none (the first step of a session, a step after compaction replaced the history, a history that dropped it), it reads the listed files and appends them to the step's messages as one durable context message. When a copy is visible, it reads the files only at the first step of a turn; when their text changed, the new copy replaces the older one where it stands (after a `compaction/prune` event with the older copy's price, as for every replacement), so the history never holds two copies. In pointer mode a visible note (or a copy left by content mode) is never read again or replaced: only a step with no visible message adds the note. A step that sends nothing, or a workspace with none of the files, gets nothing.

<a id="model-experience"></a>
## Model Experience

### Files kept in context

#### What the model sees

A user-role message wrapped in `<system-reminder>`: one line saying the files are added again after compaction and that the file on disk is the latest version, then each file as `<file path="…">…</file>`, with `[cut: the file is longer; read <path> for the rest]` when it passed `maxBytes`.

In pointer mode: the same frame with the paths of the files that exist, the instruction to read each now and again after compaction or whenever it is needed, and the configured `note`; no file text. Then the text of the `snapshot` files that exist, each as `<file path="…">…</file>`, after a line saying it is the text as it was when the note was written.

#### Token effect

The size of the listed files, once: a changed file replaces its older copy instead of adding to it. Zero when no listed file exists. Pointer mode: a few dozen tokens for the note, plus what the model's own reads of the files cost.

#### KV Cache effect

The first copy, and the copy after a compaction, is appended at the end of the request, so the prefix before it stays cached. A changed copy replaces the older one where it stands: the request differs from the cached prefix from that point, and the model server processes everything after it again, once per turn that starts after a file changed. Keep listed files that change often (such as a state file rewritten by every command) in mind: each change costs that reprocessing. Pointer mode never rewrites the history: its note (with the `snapshot` text taken when it was added) is never replaced while visible, so a changed file costs no reprocessing (a hybrid model such as Qwen4-35B-A3B served by Abyss otherwise reads the whole prompt again).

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
