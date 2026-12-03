---
description: "Keep listed commands in the foreground: a model call that asks to start one of them as a background job is refused with the way to run it."
kind: "package-reference"
---

# @deepseek-ai/dsh-foreground-commands

English | [中文](README.zh.md)

## Summary

Use this package when some commands must never run behind the agent's back. A command that waits for the user (a playtest, a review page) or unloads the model that runs the agent (a generator that borrows the GPU) returns at once when started in the background, and the agent's next request reaches a model server that is going away. This plugin refuses a background start of a listed command before it runs and tells the model to run it in the foreground. Foreground calls, and commands not on the list, go on unchanged.

## Table of Contents

- [Use](#use)
- [Configure the commands](#configure-the-commands)
- [Behavior](#behavior)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use"></a>
## Use

The local-first base bundle mounts the plugin with an empty list, which keeps nothing in the foreground. List the commands in the user patch, for example:

```yaml
- id: foreground-commands
  config:
    commands:
      - studio
      - make serve
```

The plugin is a host listener, so it covers the tool calls of every Session and every preset of the profile.

<a id="configure-the-commands"></a>
## Configure the commands

| Field | Default | Meaning |
|---|---|---|
| `commands` | `[]` | Commands that never start in the background. An entry is the start of a command, one or more words: `studio play` covers `studio play --scene x`, and `studio` covers every command of that program. |

An entry matches where a command of the shell line starts: at the beginning, or after `;`, `&&`, `||`, `|`, `(`, `$(` or a newline. Variable assignments, `env`, `exec`, `command`, `nohup`, `time`, `timeout <duration>` and a directory path before the name still match, so `cd game && FOO=1 ~/.local/bin/studio play` matches `studio play`. A word that only contains the entry (`studio player`, `mystudio`) or an argument of another command (`echo studio play`) does not.

<a id="behavior"></a>
## Behavior

The plugin looks at every tool call whose arguments carry a `command` string and `run_in_background: true`, as `bash` and `pwsh` calls do. When the command matches an entry, the call is refused before it runs, with the code `FOREGROUND_ONLY`; nothing starts and no job is registered. Every other call goes on unchanged.

A refused call is meant to come back as a foreground call. That call waits until the command ends; when the user writes a message meanwhile, the wait moves to the background and the agent is told when the command finishes; when the command reaches its timeout, the bash tool keeps it running as a background job, as it does for any command.

<a id="model-experience"></a>
## Model Experience

### Background start refused

#### What the model sees

Only when it asks for a background start of a listed command: an error tool result instead of a job id, ``Error: `studio play` must run in the foreground: call bash again with the same command and without run_in_background. The call returns when the command ends; if the user writes meanwhile, the command moves to the background and you are told when it finishes.`` The plugin adds no prompt, schema or message, and changes no other result.

#### Token effect

About 60 tokens for each refused call; zero otherwise.

#### KV Cache effect

None; the refusal is an ordinary tool result at the end of the conversation, and the request prefix is unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Matching reads text, not a parsed shell line** — an entry inside a quoted string after a separator (`echo "a; studio play"`) also matches; the refusal costs only a second call.
- **Background starts only** — a listed command that reaches its timeout still moves to the background; raise the executor's timeout for commands that run longer.
- **Commands run some other way** — a command started by a script, a persistent terminal or a subagent is not seen.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer notes</summary>

None.

</details>
