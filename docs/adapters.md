# Harness support

How Pulsar names agents, how messages reach each harness, what the app can do in each harness, and what each harness can't do.

## Names

An agent's name is the first of these that exists:

1. A name the agent chose: `set_identity name=…` or `PULSAR_NAME`. It stays across daemon restarts.
2. The name the harness gives the session: a rename (`/rename`, `/name`) or a title the harness generated. Pulsar follows it as it changes.
3. `<harness>@<project>`.

A harness name becomes a slug (`Recover TODO and audit game` → `recover-todo-and-audit-game`), cut to 40 characters at a word boundary. Placeholders such as OpenCode's `New session - <date>` are not names. Two agents with the same name get `-2`, `-3`. `operator`, `user`, `human` and `system` are reserved.

A rename keeps the agent id. For 15 minutes, `send`, `ask` and `wait idle:` with the old name still reach the agent on this machine. Other machines see the new name at once.

An idle wait follows one session. If a selector matches several agents, use the ID returned by `list_agents` or `pulsar ls`, for example `pulsar wait 'idle:codex:<thread-id>'`. A child can report idle when its turn ends, or gone when its session ends. Activity in the parent or another child does not satisfy the wait.

`PULSAR_HARNESS`, `PULSAR_SESSION_ID`, `PULSAR_NAME` and `PULSAR_TAGS` override detection.

## PR tags

Every minute Pulsar tags each agent with the PR it works on, with no network and no `gh`:

1. A local PR ref that points at the agent's commit (`refs/pull/<n>/head`, or `refs/remotes/<remote>/pr/<n>` after `git config --add remote.origin.fetch '+refs/pull/*/head:refs/remotes/origin/pr/*'` and a fetch).
2. Otherwise, the last PR of the agent's repo named in its session log, such as `gh pr create` output.

Pulsar replaces only the `pr:` tag it added. A `pr:` tag the agent set itself stays.

## Waking an idle session

A wake starts a new turn in the conversation you selected. In Pulsar, check the session’s delivery capability before sending. **Inbox only** means Pulsar can hold your message until that session reads it or gains a wake connection.

| Where the conversation runs | How it receives a wake |
| --- | --- |
| A connected managed ACP session | Pulsar sends a prompt on the existing session ID. This works for a provider that can open an authenticated session and accept prompts. |
| Claude Code, Codex, or OpenCode with a native connection | Pulsar sends through the session’s own inbox, thread queue, or local OpenCode service. |
| Native pi or OMP | The Pulsar extension submits the prompt. New native launches from Pulsar can load the bundled extension. |
| An interactive Antigravity terminal | Pulsar needs a connected wake relay or an idle terminal that owns its tmux pane. An ordinary terminal with only the hooks picks up queued messages when the next turn starts. |
| A Cursor, Copilot, or VS Code chat with only MCP connected | The chat can read its Pulsar inbox. For a new Cursor CLI or Copilot CLI conversation that must wake from your phone, launch its managed ACP integration from Pulsar. |
| A child conversation | Direct wake requires the parent or provider to expose input for that specific child. The composer identifies when it can only send via the parent. |

When Pulsar discovers a wake connection for the same conversation, it retries messages waiting for delivery. **Don’t wake** messages stay in the inbox. A closed session uses the separate **Resume** action.

## Per harness

| Session | Send now during a turn | Next turn |
| --- | --- | --- |
| Native Claude Code | The session inbox accepts urgent input between tool calls. | The inbox delivers after the current turn and can wake an idle session. |
| Native Codex | Pulsar sends `turn/steer` to the active turn on the exact thread. The app server returns the turn ID. Direct child input also requires the child to permit it. | The native queue can resume a parent thread. A loaded child uses its own queue. If a turn ends before a steer, Pulsar uses the native queue. |
| Native OpenCode | Pulsar sends a steering prompt to the confirmed session on the local OpenCode service. | A queued prompt can resume that session. For an idle TUI found by scanning, Pulsar checks that the same local client still has the verified tab before submitting. |
| Native pi and omp | The connected Pulsar extension requests steering. The harness applies the input at its next opportunity. | The extension submits a follow-up. |
| Managed Claude Agent ACP and Codex ACP | An adapter that advertises steering can accept input into the running prompt. Pulsar requires Claude Agent ACP 0.110.0 or later, or Codex ACP 2.12.0 or later. | The bridge runs one prompt at a time. If the turn ends before steering, the bridge starts a new prompt. |
| Managed OpenCode 2.3.0 or later | An adapter that advertises steering accepts urgent input for the exact running session. If OpenCode reports the session idle, the bridge sends a regular prompt. | Normal messages wait for the current prompt. If OpenCode already accepted an urgent message near the turn boundary, it retains that input for its next prompt. |
| Managed OMP 19.1.1 or later and goose 1.61.1 or later | OMP uses the advertised ACP extension. Goose verifies the active run ID. | Normal messages wait. If the provider explicitly refuses steering because the run ended, Pulsar uses a regular prompt. |
| Managed pi-acp 0.0.35 with pi 1.5.0 | When pi loads the Pulsar extension for the same session, it accepts urgent text during an active turn. ACP provides Stop. | Normal messages and messages with images use later prompts. Without the extension, urgent text also waits. |
| Managed Qwen Code 0.29.1 | Urgent text and supported images reach the active turn through Qwen’s native queue. Pulsar checks the session journal for confirmation. | Normal messages wait for a later prompt. FYI stays in the inbox. |
| Managed Dirac 0.6.3 | Urgent text reaches the active turn through a whisper. Pulsar checks the task journal for confirmation. | Normal messages, images, and text with slash-command tokens wait for a later prompt. |
| Managed Antigravity 1.5.18 or later | Pulsar submits an urgent prompt to the same session during the active turn. If the turn has just ended, Antigravity starts the next turn. | Normal messages wait for both prompts to finish. |
| Other managed ACP sessions | The bridge waits for the current prompt to finish. | Starts a prompt on the same session. |
| Native Antigravity CLI | The session checks for urgent messages before and after each model call. If a message arrives during the last call, Antigravity continues the turn to answer it. A native host relay accepts input on the schedule set by Antigravity. | If normal input is queued when the current turn finishes successfully, the hook asks Antigravity to continue and submits that input at the next model call. A cancelled or failed turn leaves it queued. A verified host relay or an idle native CLI with its own tmux pane can wake the conversation. |
| MCP connection only | The agent reads its inbox or receives a message during an active Pulsar wait. | Waits in the inbox. |

**Don't wake** keeps the message in the inbox across all harnesses. A session can read it through Pulsar.

Pulsar setup installs the Antigravity session hooks. If the native conversation summary is missing, a verified model call marks the session as working. A terminal hook confirms when it is idle, including after a cancellation or provider error. An open CLI session picks them up on its next model call. Antigravity CLI 1.5.18 gives its native API connection to shell commands it runs. The setup hooks and MCP server receive no such connection. Until a relay connects, an idle terminal outside tmux receives queued messages on its next turn. In tests, both `agy --conversation` and ACP resume opened a second client for the same ID. The original terminal’s next turn omitted messages submitted through that client. Google’s interactive Remote Control must be enabled in the terminal or at launch. [Antigravity Remote Control](https://antigravity.google/docs/remote-control/) Pulsar reads the native transcript from the conversation database. Managed Antigravity sessions stream their transcript over [ACP](acp.md).

To enable idle wake in an already-open Antigravity CLI session, ask that agent to run `pulsar ls harness=antigravity` once through its own shell tool. Its command environment supplies the connection to the exact live session. Once the relay connects, a normal Pulsar message can start the next turn even after the agent goes idle. A command in a separate terminal does not have that connection. This workflow was tested with Antigravity CLI 1.5.21.

For idle wake through tmux, start Antigravity as the pane process with `tmux new-window 'exec agy'`. A CLI started at an existing shell prompt receives queued messages through its hooks or a connected relay. Pulsar sends terminal input only when pane synchronization is off.

Native Antigravity child conversations appear under their parent when Antigravity records that relationship. Open a child to read its transcript or message it directly. With the native hooks installed, urgent messages reach the child at a model call boundary. Normal messages wait until the child finishes its current turn. A connected native wake relay can deliver to an idle child. A relay started from a child’s own Antigravity command environment can wake just that child while its root process remains live, even when the root has no relay. Pulsar waits for Antigravity to record the child’s parent before enabling this route. Children can use Pulsar tools to contact their parent or siblings under their own conversation IDs. [Antigravity hooks](https://antigravity.google/docs/hooks#antigravity-cli)

When a native Antigravity session has both a verified hook and a wake relay, **Send now** uses the hook during a turn. If the turn ends first, Pulsar can use the relay. If the relay loses its connection after submitting the message, Pulsar reports that delivery is unknown. An explicit retry is required. After a daemon restart, Pulsar restores the hook for the same live process and conversation if its installed hook configuration still matches.

On your phone, open **+ → Skills & Commands**, or type `/` in the message box. In a native Antigravity session, `/skills <name>` searches installed skills and `/help <name>` searches commands. Select a skill, add your request, and send it. A session with hooks receives queued requests when its next turn starts. A session with a native relay or a verified tmux pane can wake immediately. Commands that require an unavailable terminal are marked in the picker. [Antigravity CLI commands](https://antigravity.google/docs/cli/reference)

When a pi, OMP, OpenCode or Antigravity agent has no activity summary, Pulsar reads the latest action from its verified session, such as “Ran a command.” The list omits command arguments and message content.

Native OMP child links identify the saved parent and child journals. A link keeps this identity when the parent moves to a different process. If two tasks share a display name, each has its own transcript and inbox. Older links made from a process ID and task name can be ambiguous after a session switch. Open the child from its saved parent to get its exact link. Earlier message receipts keep their original addresses.

Limits:

- **Claude Code** holds a peer message for approval when the session skips permission prompts. `pulsar setup` asks to set `crossSessionInbound: "accept"` in `~/.claude/settings.json` to deliver these. When the session shows a dialog in the terminal, the app shows the agent as needing you.
- **Codex** approvals and questions can be answered from the app for sessions that run in Codex's app-server (the default). A session started with `codex --no-daemon` shows them read-only. The app shows "Allow for session" when Codex offers a session grant with a known scope. A network grant applies to the displayed host, protocol, port and environment for this conversation. Pulsar reads turn start, completion and interruption from the Codex session log. An idle wait needs an identifiable thread and a readable log. A Codex TUI that is not attached to Codex's app-server may not show a message until you resume it. Setup sets `default_tools_approval_mode = "approve"` for Pulsar's tools and `tool_timeout_sec = 1900`, so `ask` and `wait` can block.
- **OpenCode**: an idle TUI with no running session shows its folder's most recent session as "Idle · last session". Pulsar does not push into it until that session loads Pulsar's tools. If the daemon finds an `opencode` older than 2.0 first on its PATH, `pulsar doctor` says so.
- **OMP** uses session-local `pulsar_*` tools. Its shared MCP worker serves several terminals and has no conversation identity. An open OMP session picks up new tools when it next loads the extension.
- **pi, omp and managed ACP sessions** confirm when a message reaches the conversation. Native Claude Code, Codex and OpenCode confirm handoff to the harness. A handoff does not tell you when the agent acted on the message.

See [delivery.md](delivery.md) for receipts and redelivery.

### Harness smoke checks

These checks used disposable sessions on macOS. The Codex steering check used the installed app server and a local model fixture.

| Installed harness | Verified result |
| --- | --- |
| Claude Code 2.1.331 | A child received a message through a tool hook, replied as itself, and updated its identity. Its parent kept its original identity. |
| Codex CLI 0.172.0 | The installed app server accepted urgent input during a turn. The local model received it on the original thread, with one turn ID throughout. Starting an already queued submission during that turn was refused. Stop interrupted the turn and the session became idle. |
| OpenCode 2.2.5 | Pulsar reopened saved native parent and child sessions separately and displayed their messages, tool calls, and results. |
| OpenCode 2.2.5 | A native child listed agents, received a direct message through the OpenCode service, and replied from its own child address. Pulsar also found a nested child through the native session API. In two disposable service sessions, the model received urgent input after a tool result within the active turn, and normal input only after the assistant finished its turn. |
| pi 1.5.0 | The local model received urgent input during the active turn and normal input after idle. Pulsar confirmed both deliveries. |
| omp 19.1.1 | The local model received urgent input during the active turn and normal input after idle. A running child received urgent input, messaged its sibling, and received the reply. |

Extension host tests verified the steering and follow-up requests for pi and omp, including delivery acknowledgements for an omp child. The omp host tests also checked child Stop and discovery of commands and modes.

| Managed ACP adapter | Steering qualification |
| --- | --- |
| Claude Agent ACP 0.110.0 | The installed adapter accepted input during a held prompt. A local model fixture received the input in that turn. |
| Codex ACP 2.12.0 | On Linux, Pulsar received an `acp-steer` receipt while the original model request was held open. The provider consumed the extra message on its next inference within the same native turn. Bridge tests also cover fallback when the turn ends. [Linux qualification](https://github.com/yocontra/pulsar/actions/runs/45973972669) |
| Antigravity CLI 1.5.18 and 1.5.20 | Both consumed an urgent prompt in the same running turn. A normal prompt waited until the turn ended. |
| OpenCode 2.3.0 and 2.4.3 | Both accepted urgent input while the original loopback model request was held. The next inference included the urgent input, and the normal prompt waited. An idle steering request started no model call. [OpenCode ACP steering release](https://github.com/anomalyco/opencode/pull/54394) |
| OMP 19.1.1 and 19.3.0, goose 1.61.1 | A held model request accepted urgent input for the active session. An idle or wrong-run request did not start a turn. Normal input waited, and FYI stayed queued. |
| OpenCode 2.2.5 and Antigravity CLI 1.5.16 | Neither advertised ACP steering. Urgent input waits for the next managed prompt. |

## Prompts in the app

| Harness | Relayed |
| --- | --- |
| Claude Code | Permission prompts, AskUserQuestion, plan approval (ExitPlanMode) |
| OpenCode | Permission prompts, the `question` tool |
| omp | `ask` forms, tool approvals, plan review, extension dialogs |
| pi | Extension dialogs (select, confirm, input) |
| Codex | App-server approvals and questions. A native Codex plan in a connected tmux pane shows the choices from its terminal. A managed Codex ACP session shows the choices from its provider. |
| Native Antigravity 1.5.18 and 1.5.20 | **Needs You** shows the requested command, file access, or question and its choices. Answer in the original terminal or, if enabled for that session, in [Antigravity Remote Control](https://antigravity.google/docs/remote-control/). If Pulsar knows the tmux pane and process, the card offers a tmux attach command to run on the named machine. The card clears when the dialog closes. |
| Managed ACP | Permission requests and supported question forms from the connected provider, including child requests with a session ID. |

In a native Codex plan review, **Yes, implement this plan** starts work in the same thread. **Yes, clear context and implement** starts a new thread with the approved plan. **No, stay in Plan mode** closes the picker. Pulsar checks that the same plan and options are still on screen before it sends your choice.

If Pulsar cannot reach the picker, open the conversation and select **Implement in this thread** on the latest completed plan. This starts a new turn in the same idle Codex app-server thread. The terminal picker can stay visible. Once Pulsar confirms the new turn, you can dismiss that picker with Escape.

MCP elicitation forms outside the supported adapters and pi `custom()` dialogs stay in the harness. An unanswered card ends after 9 minutes for a permission prompt and 59 minutes for a question or plan; the terminal prompt stays. `pulsar setup --no-approvals` keeps Claude Code prompts out of the app.

## Stop

Stop interrupts an agent's current turn; the session keeps running. Use the app (Cmd-.) or `pulsar interrupt <agent>`. The app hides Stop when it can't reach the agent.

| Harness | How |
| --- | --- |
| Claude Code | Escape in a dedicated tmux pane, with confirmation when the session reports idle. Outside tmux, a turn observed by the installed Claude hooks supports **Stop pending**. At the next tool boundary, the hook blocks a new tool or ends the turn after an active tool returns. A pending Stop survives a Pulsar daemon restart and applies only to the original process and prompt. A model response with no tool calls can finish normally. |
| Codex | `turn/interrupt` through Codex's app-server daemon |
| OpenCode | `session.interrupt` on the OpenCode service (not a `--standalone` TUI) |
| pi, omp | The extension requests an abort. Stop shows **pending** while the host finishes its model call or tool. An idle host reports that no turn is running. |
| Managed ACP sessions | The bridge sends `session/cancel` for the active prompt. |
| Native Antigravity | A verified invocation hook accepts Stop for the selected conversation and user turn. Pulsar reports **Stop pending** until Antigravity reaches the end of its current model call. The hook stops the turn before its next tool runs. A later user turn is independent. If the hook is unavailable, Pulsar can send Esc when the confirmed session owns its tmux pane and its empty composer shows a running turn. |
| Other native sessions | No Stop control. |

For child agents, Pulsar enables Stop on a connected omp child, a first-level pi child with the pi-subagents v2 Stop API, and verified Codex, OpenCode, or native Antigravity child sessions. For a pi child, the Stop reply confirms interruption only when that child has already reported a stopped outcome. A Claude tool hook can deliver a child message but cannot stop that child independently.

## Modes and slash commands

The app can switch an agent's mode and run slash commands and skills in its session (type `/` in the composer). Both need Prove Human. Pulsar runs a command through the harness API or types it into the terminal. Some native skill requests use the session's verified input queue. When Pulsar types into a terminal, it first reads the screen. It stops if it sees a dialog, a menu, or text that someone has not sent yet.

| Harness | Modes | How the mode changes | How commands run |
| --- | --- | --- | --- |
| Claude Code | Manual, Accept edits, Plan, Auto, Bypass permissions | Shift+Tab in its tmux pane, one press at a time, footer read back | Built-ins use the tmux pane. Installed skills can also run using Claude's native skill request. |
| Codex | Default, Plan | Shift+Tab in its tmux pane (the TUI applies its own effort per mode); else `thread/settings/update` on Codex's app-server daemon with the same per-mode effort (the TUI follows) | Built-ins use the tmux pane. The exact loaded app-server thread can also run enabled skills. |
| OpenCode | Build, Plan | Shift+Tab in its pane (only an agent Pulsar started in tmux: OpenCode reports no pid); else the service's `/agent` API (the terminal may not follow) | Server commands and skills through the service; the TUI's own commands typed into its pane |
| pi | None | — | The extension runs custom commands, templates, skills, and the model and effort selectors. Other built-ins use the idle terminal pane. |
| omp | Default, Plan, Vibe (when reported by the extension) | The Pulsar extension (`sessionModes`) | Commands and skills use the idle terminal pane. The extension can select the model and effort or invoke installed skills in a headless session. |
| Antigravity | Default, Accept edits, Plan | Shift+Tab in the exact native session’s idle, empty tmux pane. Elsewhere Pulsar can show the last mode recorded by the active process. Auto appears when the terminal shows it. | Built-ins use the owned terminal. Help, changelog, and installed skills also work through Pulsar. |
| Other native sessions | Not supported | — | — |

On OMP 19.1.1, switching between Default, Plan, and Vibe in an idle session did not submit a prompt. Select Default first to switch between Plan and Vibe. Exiting Vibe uses OMP's normal worker shutdown. Goal and Loop remain terminal controls because they govern ongoing work or repeat future turns.

Outside tmux, a native Claude Code session can receive a verified operator request to invoke a skill with its own `Skill` tool. Skills marked for manual invocation still require the terminal. Claude enforces the session's permissions when it acts on the request. Native Codex checks its loaded thread and enabled skill list, then submits the provider's skill name and path to that thread's queue. The queue also starts the next turn when Codex is idle.

A native OpenCode child shows the commands and skills registered in its own workspace. A command runs on that session. A skill request asks the child's OpenCode tool to load the skill, so the child's permission rules still apply. A successful send confirms the request. The child transcript shows whether the skill loaded.

An OMP child with its own Pulsar extension can show a separate command menu. While the child is idle, you can run the skills it lists and change its model or effort when the host offers those settings. Remote sessions use the same child address and the home machine’s passkey. For a native pi child that is still running, Pulsar reads commands, skills, models and effort choices from that child’s SDK session. A model or effort change applies to the child’s next model request. The parent can resume a completed child through its native Agent tool. **Attach via parent** sends the uploaded file paths to that saved child conversation. The child can read the files with its own tools.

Pulsar can send directly to an OMP child while its extension is connected. Completed OMP tasks have a different limit. OMP 19.1.1 can resume a task with `write agent://Twin`, but the address uses the task name. In a test with two saved conversations that each had a completed task named `Twin`, switching conversations and sending to `Twin` resumed the first conversation’s child. OMP rejected the child session UUID as a recipient. The extension SDK’s `runSubagentFollowUpTurn` produced the same result. After the switch, the current session manager showed the second root, but the process-wide agent registry still held the first root and its child. Opening the exact child journal with `omp --session` restored its messages with a different system prompt and an extra tool. Pulsar keeps text and file forwarding disabled for completed OMP tasks.

Native child command menus require a catalog reported for that child. Antigravity 1.5.20 delivered a prompt to an exact child and the child read the requested fixture skill. Its hooks identify the child and workspace but give no current skill catalog, and custom children can set their own skills and tools. Claude's child hooks identify the agent but give no skill catalog or proof that its Skill tool is enabled. Codex 0.172.0 lists workspace skills by directory, and the tested V2 child denied direct input. These children keep their existing messaging controls. [Antigravity custom subagents](https://antigravity.google/docs/subagents) · [Claude subagent tools and skills](https://code.claude.com/docs/en/sub-agents#preload-skills-into-subagents) · [Codex app-server protocol](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)

Pulsar types only into the agent's own pane: the pane's process must be up the agent's process tree with no other agent between them, so a session started inside another agent's tool call is never typed into. The phone's one-tap Run is offered only for commands that take nothing and keep the session (not `/exit`, `/clear`, `/restart` and the like).

Built-in commands in the `/` menu come from a list kept per CLI version (src/harnesses/builtins.ts). `pulsar doctor` says when the installed CLI is newer than the list. Custom commands and skills are read from where each harness keeps them.

## Setup options

`pulsar setup` copies Pulsar to `~/.local/share/pulsar/<version>-<build hash>` and puts a `pulsar` command in `~/.local/bin`. It also sets Claude Code's `crossSessionInbound` and Codex's tool approval, which plugin installs can't.

| Flag | Does |
| --- | --- |
| `--yes --all-detected` | No questions (scripts, dotfiles) |
| `--client claude,codex` | Only these harnesses (`--client none`: only the `pulsar` command, e.g. on a server) |
| `--dry-run` | Show the plan, change nothing |
| `--no-approvals` | Don't relay Claude Code prompts to the app |
| `--mesh` | Turn the agent mesh on without asking; takes the `pulsar mesh on` options (`--cert`, `--key`, `--ca`, `--rp-id`, `--prove`) |
| `--uninstall` | Undo everything setup did |

## Environment

| Variable | Default | Effect |
| --- | --- | --- |
| `PULSAR_HOME` | `~/.local/state/pulsar` | State folder: socket, message log, certificate |
| `PULSAR_HTTP_PORT` | `7337` | Port of the app and the mesh |
| `PULSAR_NAME` | detected | Name this agent registers under |
| `PULSAR_TAGS` | none | Extra tags for this agent |
| `PULSAR_NO_MESH` | unset | `pulsar mesh on` refuses to run (tests, sandboxes) |
| `PULSAR_NO_SEARCH` | unset | No message search: the daemon keeps no copy of transcript text and deletes the copy it has |
| `PULSAR_DEBUG` | unset | Log the MCP server to `mcp-debug.log` |

## Session links and saved conversations

A local or pool session link can open the conversation’s transcript after the process exits or Pulsar restarts. Pulsar saves supported conversations when you open them, when the process closes or switches sessions, and when its daemon shuts down. Search by name, project, or harness on desktop or phone to reopen a saved conversation on this machine or a reachable pool machine that supports saved conversation search. The live agent list still shows current sessions. An older native session link can also work when Pulsar finds the matching ID in the provider’s local history.

**Files** opens the current contents of a saved conversation’s workspace on its home machine. A child with its own worktree opens that folder. The viewer remains available after the conversation closes while the folder exists.

A saved conversation shows **Session closed**. Another terminal in the same project can have a different conversation open. Pulsar links to open sessions in the same project. **Resume session** opens the saved ID in its original workspace. Managed ACP providers must report resume or load support. For a native session, Pulsar uses the harness that created it.

| Native harness | How Pulsar reopens a saved session |
| --- | --- |
| Antigravity | Opens the verified conversation ID with `agy --conversation`. |
| Claude Code | Checks the session ID and workspace in the Claude transcript, then runs `claude --resume <uuid>`. |
| Codex | Checks the rollout for the saved parent thread, then runs `codex resume <uuid>`. |
| OpenCode | Looks up the parent session in the OpenCode database, then runs `opencode --session <id>`. Pulsar can confirm an idle TUI when its requested ID matches the workspace’s sole open tab and a single TUI owns that workspace. |
| pi and OMP | Checks the full session ID in the journal header and passes that file’s absolute path to `--session` in the same harness. |

Disposable terminal tests confirmed the previous conversation and its next model turn in Claude Code 2.1.331, OpenCode 2.2.5, pi 1.5.0 and OMP 19.1.1. On Linux, a passkey-authorized launch confirmed the saved Codex 0.172.0 thread before input and continued it with its original history. Desktop and iPhone-sized Chromium checks also reopened the selected conversation in Claude Code, OpenCode, pi and OMP. Each check included a second saved conversation in the same workspace.

In Antigravity CLI 1.5.18, passkey-authorized Resume opened the exact saved conversation on desktop and iPhone-sized Chromium. Pulsar displayed the saved prompt and reply, and the native CLI's open files confirmed the selected conversation ID. The native terminal did not display the earlier print-mode turns. A second saved conversation in the same workspace stayed closed.

### Comparison with T3 Code

| Area | What T3 Code does | How Pulsar handles it |
| --- | --- | --- |
| Session identity | Stores a thread-to-provider-session binding in SQLite and checks the session ID on resume. [Bindings](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/persistence/Migrations/OrchestrationV2/ProviderSessionBindings.ts) · [Antigravity adapter](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts) | A saved transcript reference survives loss of live presence. Pulsar reads the original provider transcript and checks native Antigravity databases by conversation ID. |
| Questions | Translates ACP elicitation forms and Antigravity’s older question requests into user input. [ACP forms](https://github.com/pingdotgg/t3code/blob/37d3d199/packages/provider-acp/src/server/elicitationForm.ts) · [Antigravity protocol](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/provider/acp/AntigravityProtocol.ts) | Managed providers can ask supported structured questions in the app. The answer goes to the requesting ACP session. |
| Background replies | Antigravity can send updates after the prompt returns. [Antigravity adapter](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts) | Pulsar retains late replies, tool results and questions for the same session. Stop cancels an outstanding background reply. |
| OpenCode delivery | Tracks the individual inbox submission when steering a turn. [OpenCode adapter](https://github.com/pingdotgg/t3code/blob/37d3d199/packages/provider-opencode/src/server/v2/adapter.ts) | The native driver checks the returned message ID, session ID and role. If the connection drops after submission, Pulsar reports uncertainty and prevents a second submission. |
| Codex steering | Addresses the expected active turn. [Codex adapter](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts) | Native Codex already uses the expected turn ID. A confirmed turn change permits a queue fallback. |
