# Agent Client Protocol sessions

Run `pulsar acp <provider>` in your project to start a managed session. Install the provider's CLI or adapter and put its executable on the launching machine's PATH. Sign in with the provider before starting the session. Most providers use ACP over stdio. For new sessions with the standard Kimi Code 2.8.1 CLI, Pulsar starts a private local Kimi Agent Protocol (KAP) server. The launch command is still `pulsar acp kimi`. Resume uses the same protocol that opened the saved session.

For Google Antigravity, install Antigravity CLI 1.5.0 or later and run these commands from a terminal on the machine that will run the agent. [Google Antigravity ACP documentation](https://antigravity.google/docs/cli/acp/)

```sh
agy acp --login
cd /path/to/project
pulsar acp antigravity
```

New sessions started from the Pulsar app use managed ACP when the provider's ACP executable and `pulsar` are on the launch machine's PATH. Claude Code, Codex, OpenCode, and pi also have direct integrations. If the app cannot find the ACP executable, it starts the original terminal harness. The picker shows the preferred mode that the machine's login shell found. OMP starts natively for direct subagent messaging. Use `pulsar acp omp` for a managed OMP session.

**New agent** can set the model and reasoning effort before the first prompt on a managed launch. If the provider rejects the selection, Pulsar keeps the draft. Tests with Antigravity 1.5.18 and OpenCode 2.2.5 confirmed the selected settings on the first conversational request. Each provider also sent the prompt to its own title generator using a separate model.

Managed mode choices come from the adapter. OpenCode 2.2.5 switched between Build and Plan, and OMP 19.1.1 switched between Default and Plan. OMP's Vibe control is available in its native interactive extension. pi-acp 0.0.35 reports reasoning effort through both ACP fields, so Pulsar offers it once through `/effort`. Codex ACP 2.12.1 confirmed Read-only and Auto review on Linux. Those settings control approval and sandbox policy. When Codex also advertises collaboration settings, use `/collaboration` to choose Default or Plan and see the active setting. Codex's own `/plan` still switches collaboration mode. [Codex ACP permission modes](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/permission-profiles.md) · [Codex ACP collaboration settings](https://github.com/agentclientprotocol/codex-acp/blob/v2.12.1/src/CollaborationModeConfig.ts)

Use `pulsar acp <provider> --resume <session-id>` when the provider supports reopening ACP sessions. Run it from the original project directory. If Pulsar has no saved transcript and the provider supports loading history, Pulsar imports the provider’s replay. An existing Pulsar transcript keeps its recorded turns. Resume existing native sessions with their harness's own resume command. See [Harness support](adapters.md).

OpenCode 2.2.5 and Antigravity CLI 1.5.20 both restored the original messages and file-read results from a provider session into a fresh Pulsar archive. The session stayed idle throughout. Antigravity CLI 1.5.18 returned the file-read event without its successful result text. Pulsar marks the restored history as partial if a provider entry exceeds the size limit or the import reaches 16 MiB.

The slash menu in a managed Antigravity session includes commands from the provider and skills installed on the session machine. Select a skill and enter any arguments. When the provider has no corresponding slash command, Pulsar asks Antigravity to read and apply the installed skill. [Antigravity skill locations](https://antigravity.google/docs/skills)

Managed sessions can ask questions in the Pulsar app through ACP forms. Supported fields include text, choices, multiple selections, numbers, and yes/no. Pulsar also recognizes older Antigravity question requests. Stop closes any unanswered question for the current turn. [T3 Code Antigravity protocol reference](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/provider/acp/AntigravityProtocol.ts)

Antigravity can send a reply or ask a question after the original prompt ends. Pulsar records that activity in the same transcript and shows the session as working until the reply ends. Late tool results keep their original tool names. [T3 Code Antigravity adapter reference](https://github.com/pingdotgg/t3code/blob/37d3d199/apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts#L250-L261)

Mistral Vibe can start scheduled work after the chat becomes idle. Pulsar shows the scheduled prompt, reply, and any permission request in the same conversation. In a live test with Vibe 3.1.5, **Stop** cancelled a scheduled write before Vibe created the file.

When a managed provider announces ACP child sessions, Pulsar shows the child tree and a separate transcript for each child. Permission requests and questions appear in the child’s conversation and in Needs You. The child chat shows its own model when the provider reports one. When the provider permits cancellation, Stop interrupts that child. From another machine, confirm Stop with the passkey enrolled on the session machine. Managed Claude and Antigravity children that have used a Pulsar tool can receive messages in their own inboxes and contact siblings under their own IDs. Antigravity requires MCP tools to be enabled for the child. A message to its inbox does not start a turn. For children without a direct inbox, the composer can address the parent. [ACP subagents](https://agentclientprotocol.com/protocol/v1/subagents)

With **Send via parent**, Pulsar gives the Antigravity parent the exact child conversation ID for its native messaging tool. Antigravity 1.5.20 forwarded text to both a running child and an idle child in live tests. To send an image or file, choose **Attach via parent** in the child chat. Confirm the upload and send the message. The parent forwards the file path. The child can then open the file and request approval in its own chat. This also works when the session runs on another Pulsar machine.

For managed Claude Code, **Send via parent** asks Claude's native SendMessage tool to reach the verified child agent ID. In tests with Claude ACP 0.113.0, a running child received the message at a tool boundary. A completed child resumed its saved history, including after Pulsar reopened the managed parent. For managed Codex, the same control asks the parent's collaboration tool to continue the verified child thread. The receipt confirms delivery to the parent. **Attach via parent** also works for these two providers. The parent forwards the uploaded file path and the child opens the file with its own tools and permissions.

OpenCode can wake an idle child by its session ID. On 2.3.0 and 2.4.3, urgent input also reached a running child, while ordinary input waited for its next turn. The addressed child received the message once. The parent and sibling did not receive a copy. Codex ACP permits cancellation of a child’s active turn and rejects direct child prompts. [OpenCode ACP steering](https://github.com/anomalyco/opencode/pull/54394) · [Codex ACP child-session contract](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/subagent-sessions.md)

Normal messages wait for the current turn to finish. FYI messages stay in the inbox. An urgent message can join a running turn when the adapter advertises steering and supports returning unconsumed input to Pulsar. This is available with Codex ACP 2.12.0+, Claude Agent ACP 0.110.0+, OpenCode 2.3.0+, and OMP 19.1.1+. If the adapter returns the input, Pulsar sends it as a regular prompt once the current turn ends. [ACP steering contract](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/steering.md)

Managed Mistral Vibe 3.1.5 supports in-turn urgent messages with the Python `vibe-acp` console script. Pulsar uses the app server already owned by the ACP session and names the exact running turn. If that turn ends before Vibe accepts the message, Pulsar submits it once as a new prompt. A loopback model received the urgent text and the exact bytes of an uploaded PNG in the held turn with vision enabled. Other Vibe installations still use standard ACP and deliver urgent messages on the next turn. Legacy Kimi Code 2.8.1 ACP also delivers urgent messages on the next turn. [Vibe app server session](https://github.com/mistralai/mistral-vibe/blob/v3.1.5/vibe/app_server/session.py) · [Kimi ACP steering request](https://github.com/MoonshotAI/kimi-code/issues/2370)

Managed Kilo uses a temporary provider plugin to identify the session making each Pulsar tool call. The plugin checks Kilo’s native parent chain. In a Kilo 7.8.38 session, the root and two Task children set their own activity, and one child sent a message to the other’s inbox. Pulsar shows each child’s native task title, running or idle state, public messages, and tool results. A message to an idle child resumes its exact session. The recipient’s reply appears in its own transcript. Reopening a saved root restores the native child tree, history, and idle children’s direct delivery before a new turn. Pure mode disables the plugin and its tools. Kilo shells do not inherit an agent identity. [Kilo plugin hooks](https://kilo.ai/docs/automate/extending/plugins)

In new Kimi Code 2.8.1 sessions, open a child chat to send directly to that child, including after it finishes. **Stop** cancels the selected agent’s active turn. Urgent input to the root or a child can reach its active turn or Kimi’s immediate continuation. The root and children can exchange private Pulsar messages. A child’s command approval appears in that child’s chat. The root can also ask questions. Kimi’s default coder child does not offer the question tool. The root chat offers model, effort, mode, and skill controls. Use `/usage` or `/tasks` in a child chat to inspect that agent.

Kimi 2.8.1 sends an attached image to the selected agent’s vision model. Its original image also appears in the chat after Pulsar rebuilds a missing transcript from Kimi's history. For a PDF, Kimi gives the agent a file path. Kimi’s Read and ReadMediaFile tools cannot extract PDF pages. If `pdftotext` is installed on the session machine, the agent can use its Bash tool to read the text. The usual tool permissions apply.

Existing Kimi ACP sessions, other CLI versions, and custom ACP commands continue to use the vendor ACP adapter. In this mode, choose **Send via parent** to ask the root to resume a finished child it created. The receipt confirms delivery to the parent. The resumed reply appears in the child transcript. Kimi 2.8.1 ACP does not support direct child input, Stop, or mode changes. Its shared MCP connection and shell environment do not identify the child making a request, so Pulsar withholds its tools and shell identity. Pulsar also refuses a permission request when it cannot identify the agent that issued it.

OpenCode 2.3.0 and 2.4.3 accepted one urgent input on a running session. The next model request consumed it with the original turn's history, and steering against an idle session returned `promptRequired` without starting a model request. If the turn ends between OpenCode's activity check and acceptance, OpenCode retains the input for its next prompt. Pulsar does not resend an accepted input. OpenCode 2.2.5 does not expose this ACP method. [OpenCode ACP steering release](https://github.com/anomalyco/opencode/pull/54394)

OMP 19.1.1 and 19.3.0 advertise the shared ACP steering extension. Goose 1.61.1 uses a provider-specific request that verifies the active run ID. Both accepted urgent input while a loopback model request was active. The urgent input reached the next model call for that run, the normal input waited, and FYI stayed in the inbox. Idle requests did not start a turn. Pulsar starts a regular prompt only after the provider explicitly refuses the steering request as idle or stale. [goose steering request](https://github.com/aaif-goose/goose/blob/v1.61.1/crates/goose-acp-types/src/custom_requests.rs#L220-L241)

Managed Antigravity 1.5.18 and later can accept an urgent prompt while another prompt is active. In loopback tests on 1.5.18 and 1.5.20, the original reply completed and the next model invocation in the same turn received the urgent message. When completion races the urgent request, Antigravity can accept it as a new turn in the same session. Pulsar sends it once and waits for the provider response before starting any queued normal prompt. [Antigravity ACP steering](https://antigravity.google/docs/ide/extensions/acp/)

OpenCode 2.2.5 and 2.4.3 delivered an uploaded PNG to the addressed child’s model. The parent and sibling received no copy. The same check passed when the upload crossed two Pulsar machines on 2.4.3.

OpenCode 2.2.5 returned the original PNG bytes for an uploaded image and a file-read tool result. Both previews also opened after Pulsar restored the session into an empty archive. Antigravity 1.5.18 and 1.5.20 delivered an uploaded PNG to the model and returned the original bytes after Pulsar restored the session into an empty archive. Their ACP history replay returned only the prompt text. Pulsar recovered the image from the matching user turn in the native session database. For file reads in Antigravity 1.5.18 and 1.5.20, Pulsar matches the tool call ID to the result saved in the native session database. The original PNG and PDF both opened in the live chat and after a fresh archive restore.

Pulsar shows a PDF card when a provider includes the document bytes in a message or tool result. OpenCode 2.2.5 restored an embedded PDF from its session history, and Pulsar served the original bytes. OpenCode’s file-read tool returned only a confirmation for a PDF. Crow CLI 0.1.51 returned both PDFs and PNGs through its MCP file tools. Each preview opened with the original bytes both live and after restoring the session.

On November 26, 2026, 10 managed providers available on the test Mac initialized over ACP v1 in clean workspaces. Claude Agent ACP 0.110.0 and Codex ACP 2.12.0 advertised steering. Antigravity 1.5.16, OpenCode 2.2.5, Kiro 3.6.0, goose 1.61.0, Droid 1.20.0, Grok Build, Mistral Vibe 3.1.5, and pi-acp 0.0.35 did not advertise it. A live Claude Agent ACP test delivered an urgent message through Pulsar during an active turn against a local model fixture. A Linux test of Codex ACP 2.12.0 held a local model request open, sent an urgent message through Pulsar, and received an `acp-steer` delivery receipt before releasing the request. The model consumed the message and answered within the same native turn ID. The test Mac had failed to synchronize managed preferences during session creation. [Linux steering qualification](https://github.com/yocontra/pulsar/actions/runs/45973972669) OMP 19.1.1 also opened a managed session and answered a Pulsar message using a local model with the native Pulsar extension installed.

When an ACP agent or adapter reports its context window or a cumulative amount in US dollars, the session header shows those values. The cost label identifies the amount reported through ACP. An invoice comes from the provider. The Usage page groups token records from supported session logs by the time of each response. ACP context counters and cumulative session cost stay in the session header.

To check a local installation from this checkout, use `bun scripts/live/acp-smoke.ts <provider> --session-only`. Omit `--session-only` to send a normal Pulsar message to the idle session and verify its reply.

Managed OpenCode and Kilo report token totals after a prompt. Mistral Vibe 3.1.5 reports cumulative totals. Pulsar compares the readings before and after each native turn. For the managed Python adapter it also checks each foreground stats update and matches any steered input by its native message ID. This preserves usage when Vibe makes multiple model calls during one turn. Pulsar adds these to **Usage** as **Unattributed ACP usage**, including separately reported cache reads and writes. When the provider omits the cache write lifetime, Pulsar counts those tokens without applying a cache price. These providers do not name the models for these totals, so Pulsar leaves those rows unpriced. The chat can still show a session amount when the provider reports one. Native usage sources such as Claude and Antigravity continue to supply their own token history. In a live Kilo 7.8.38 test, the prompt totals stayed separate after changing models and reopening the session. Kimi Code 2.8.1 records per-step model usage in separate Wire journals for the parent and its children. The parent total includes each verified child step once. Each child’s total shows its own steps. Pulsar matches each usage record to the completed step so that tool calls within a turn and model switches retain the correct counts. Cache writes have no lifetime in the journal and remain unpriced. Auxiliary requests without a matching completed model step are omitted. Qwen Code 0.29.1 stores per-response model and usage counters in its local monthly ledger. Pulsar reads the ledger for the configured Qwen directory, counts both main and auxiliary responses when they report tokens, and keeps the exact session and model. Cached reads count once. For Anthropic through Qwen, the ledger does not separate cache writes from the remaining input, so Pulsar leaves that input unpriced. Goose 1.61.0 returns only its last model response’s counters on prompt completion. Pulsar reads the local Goose usage ledger for each recorded response, including earlier tool steps, its model, and any cache counts that Goose reports. Input with an incomplete cache breakdown stays in a separate, unpriced total. When Goose supplies a cumulative session cost over ACP, the chat labels it a provider estimate. This amount includes recorded descendants and stays separate from Usage model totals.

## Provider commands

The table lists the executable for each ACP adapter. For a new Kimi Code 2.8.1 session, Pulsar selects the local KAP server automatically.

<!-- acp-catalog:start -->
| Provider ID | Local command | Integration | Reference |
| --- | --- | --- | --- |
| `codewhale` | `codewhale serve --acp` | native | [CodeWhale](https://github.com/codewhale-hq/CodeWhale/blob/v0.10.4/docs/MCP.md) |
| `antigravity` | `agy acp` | native | [Google Antigravity](https://antigravity.google/docs/cli/acp/) |
| `cursor` | `cursor-agent acp` | native | [Cursor](https://cursor.com/docs/cli/acp) |
| `copilot` | `copilot --acp --stdio` | native | [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) |
| `omp` | `omp acp` | native | [Oh My Pi](https://github.com/can1357/oh-my-pi/tree/main/packages/coding-agent/src/modes/acp) |
| `opencode` | `opencode acp` | native | [OpenCode](https://opencode.ai/docs/cli/acp/) |
| `autohand` | `autohand --acp` | native | [Autohand Code](https://docs.autohand.ai/integrations/acp-mode) |
| `fx` | `fx acp` | native | [fx](https://fx.sh/docs/using-fx/acp) |
| `hermes` | `hermes acp` | native | [Hermes Agent](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp) |
| `gjc` | `gjc acp` | native | [Gajae Code](https://github.com/Yeachan-Heo/gajae-code/blob/main/docs/acp-local-development.md) |
| `kiro` | `kiro-cli acp` | native | [Kiro CLI](https://kiro.dev/docs/cli/acp/) |
| `cline` | `cline --acp` | native | [Cline](https://github.com/agentclientprotocol/registry/tree/main/cline) |
| `goose` | `goose acp` | native | [goose](https://github.com/agentclientprotocol/registry/tree/main/goose) |
| `auggie` | `auggie --acp` | native | [Auggie CLI](https://github.com/agentclientprotocol/registry/tree/main/auggie) |
| `droid` | `droid exec --output-format acp-daemon` | native | [Factory Droid](https://github.com/agentclientprotocol/registry/tree/main/factory-droid) |
| `grok` | `grok agent stdio` | native | [Grok Build](https://docs.x.ai/build/cli/reference) |
| `kilo` | `kilo acp` | native | [Kilo](https://github.com/agentclientprotocol/registry/tree/main/kilo) |
| `kimi` | `kimi acp` | native | [Kimi Code](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp) |
| `mistral-vibe` | `vibe-acp` | native | [Mistral Vibe](https://github.com/mistralai/mistral-vibe) |
| `qwen` | `qwen --acp --experimental-skills` | native | [Qwen Code](https://github.com/agentclientprotocol/registry/tree/main/qwen-code) |
| `codebuddy` | `codebuddy --acp` | native | [Tencent CodeBuddy](https://github.com/agentclientprotocol/registry/tree/main/codebuddy-code) |
| `qoder` | `qodercli --acp` | native | [Qoder CLI](https://github.com/agentclientprotocol/registry/tree/main/qoder) |
| `claude` | `claude-agent-acp` | adapter | [Claude Code](https://github.com/agentclientprotocol/claude-agent-acp) |
| `codex` | `codex-acp` | adapter | [Codex](https://github.com/agentclientprotocol/codex-acp) |
| `pi` | `pi-acp` | adapter | [pi](https://github.com/svkozak/pi-acp) |
| `amp` | `amp-acp` | adapter | [Amp](https://github.com/tao12345666333/amp-acp) |
| `bob` | `bob acp` | native | [IBM Bob](https://github.com/agentclientprotocol/registry/tree/main/bob) |
| `corust-agent` | `corust-agent-acp` | native | [Corust Agent](https://github.com/agentclientprotocol/registry/tree/main/corust-agent) |
| `deepagents` | `deepagents-acp` | adapter | [DeepAgents](https://github.com/agentclientprotocol/registry/tree/main/deepagents) |
| `deepagents-code` | `dcode --acp` | native | [Deep Agents Code](https://github.com/langchain-ai/deepagents/tree/main/libs/code) |
| `dimcode` | `dimcode acp` | native | [DimCode](https://github.com/agentclientprotocol/registry/tree/main/dimcode) |
| `dirac` | `dirac --acp` | native | [Dirac](https://github.com/agentclientprotocol/registry/tree/main/dirac) |
| `fast-agent` | `fast-agent-acp -x` | native | [fast-agent](https://github.com/agentclientprotocol/registry/tree/main/fast-agent) |
| `glm-acp-agent` | `glm-acp-agent` | native | [GLM Agent](https://github.com/agentclientprotocol/registry/tree/main/glm-acp-agent) |
| `kimchi` | `kimchi --mode acp` | native | [Kimchi](https://github.com/agentclientprotocol/registry/tree/main/kimchi) |
| `sigit` | `sigit` | native | [siGit Code](https://github.com/agentclientprotocol/registry/tree/main/sigit) |
| `stakpak` | `stakpak acp` | native | [Stakpak](https://github.com/agentclientprotocol/registry/tree/main/stakpak) |
| `poolside` | `pool acp` | native | [Poolside](https://github.com/poolsideai/pool) |
| `cortex-code` | `cortex acp serve` | native | [Snowflake Cortex Code](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-acp) |
| `minimax-code` | `code-acp acp` | adapter | [MiniMax Code](https://www.npmjs.com/package/@minimax-ai/code-acp) |
| `crow-cli` | `crow-cli acp` | native | [Crow CLI](https://github.com/crow-cli/crow-cli) |
| `muse-code` | `muse acp` | native | [Muse Code](https://github.com/agentclientprotocol/registry/tree/main/muse-code) |
<!-- acp-catalog:end -->

The Cursor CLI installer also provides the `cursor-agent` alias. Kiro uses the ACP engine selected in its settings. For Claude and Codex, install `@agentclientprotocol/claude-agent-acp` or `@agentclientprotocol/codex-acp`. The Codex adapter package includes a compatible Codex CLI. For pi or Amp, install the community adapter and put the provider CLI on PATH.

Direct managed OpenCode children use their own advertised ACP command catalog. Select a command or skill from the child's composer to run it in that child. Pulsar requires both an attached child and a catalog reported for that exact session. A child that can only receive messages through its parent has no command menu. OpenCode 2.4.3 advertised and ran a disposable workspace command and skill. OpenCode 2.2.5 advertised and ran the command but omitted the skill. [OpenCode ACP commands](https://opencode.ai/docs/cli/acp/#commands)

## Provider verification

Fast-agent ACP 0.10.66 completed two turns with a loopback model, stopped an active turn, and restored history after restart. An approved `list_agents` call returned the fast-agent session’s own Pulsar ID. DeepAgents ACP 0.1.7 and 0.1.45 completed two turns and stopped an active turn. Both adapters keep sessions in process memory and omit client-supplied MCP servers. Pulsar keeps their transcript available after exit and hides Resume.

Deep Agents Code is a separate, opt-in provider. Install `deepagents-code` and select `deepagents-code` in Pulsar to start the official `dcode --acp` CLI with its existing profile, model, and workspace. Deep Agents Code 0.1.88 completed two managed turns with a loopback model, used Pulsar's `set_identity` on its own exact session, and reopened that session in a fresh process with the earlier model history. The CLI reads the Pulsar MCP server from a private launch config and still discovers its usual MCP configuration. Stop takes effect when the provider receives its next model stream event. The JavaScript adapter and Deep Agents Code use separate session stores. The bridge removes the launch config at exit. [Deep Agents Code ACP](https://github.com/langchain-ai/deepagents/blob/main/libs/acp/README.md)

Qwen Code 0.28.7 and goose 1.61.0 each completed two turns through Pulsar on macOS arm64 with a loopback OpenAI-compatible test server. The second reply required the first turn’s history. Both accepted `/status`, changed and restored the model and permission mode, and stopped an active turn. After a bridge restart, each resumed the same session ID and answered with its earlier history. Qwen also changed and restored reasoning effort. Goose offered only `off` for effort with `gpt-4o`.

Qwen Code 0.29.1 identifies the calling session through its native tool hook. In a real session, the root and two same-name children used their own Pulsar identities, and a message from the second child reached the first child's mailbox. Pulsar keeps existing tool permissions and user hooks. If a system settings file is present, hooks are disabled, or the provider cannot identify the caller, its shared connection cannot perform agent operations. Reopen older sessions to enable scoped tools. [Qwen Code hooks](https://qwenlm.github.io/qwen-code-docs/en/users/features/hooks/)

Qwen Code 0.29.1 accepts urgent input through its native ACP queue. With a held model request, the same turn received both the urgent text and the uploaded PNG on a vision model. Normal input waited for the next turn, and FYI stayed in the inbox. Pulsar confirms the exact user record in Qwen's local session journal before reporting delivery. If Qwen takes an input but does not record it, Pulsar reports the delivery as unconfirmed. [Qwen Code ACP implementation](https://github.com/QwenLM/qwen-code/blob/v0.29.1/packages/cli/src/acp-integration/acpAgent.ts#L10751-L10760)

Managed pi also accepts urgent text during the same turn when pi-acp loads the Pulsar extension and both report the same native session ID. With pi 1.5.0 and pi-acp 0.0.35, a held model request received the urgent text on its next inference, before the normal prompt. Idle urgent messages use a regular ACP prompt, and messages with images use the regular queue. Pulsar confirms the native message event before it reports in-turn delivery. If Stop cancels the turn before Pi consumes the message, it stays visible in the queue under Pi's ownership. Pulsar reports delivery when Pi consumes it in a later turn, or an unknown outcome if the bridge loses that session. [Pi extension API](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#pisendmessagemessage-options)

Autohand Code 0.9.12 completed two managed turns with a local OpenAI-compatible endpoint. Its native ACP process retried the Pulsar MCP connection with newline framing, listed Pulsar tools, and called `list_agents`. The second model request contained the first answer.

fx 0.0.18, Hermes Agent 0.23.4 and Gajae Code 0.22.2 each accepted a message from Pulsar, returned a reply from local Qwen2.5-0.5B-Instruct through llama.cpp, and connected to Pulsar’s MCP server. For fx, configure your local model connection before starting the session. For Hermes, install the ACP and MCP extras and configure a model with a context window of at least 64K. With `hermes gateway run` active in the same profile, Hermes also completed two turns, stopped an active turn, and reopened the exact session after a bridge restart with the earlier model history. Gajae Code used its local provider configuration with permission prompts enabled. [Gajae Code provider setup](https://github.com/Yeachan-Heo/gajae-code/blob/main/docs/models.md) · [fx local model setup](https://fx.sh/docs/configure-fx/custom-model-connections) · [Hermes ACP setup](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp)


Every listed executable initialized over ACP v1 on macOS arm64. In disposable sessions, Pulsar dispatched a slash command and returned a permission denial through five installed providers with a loopback model.

| Provider | Version | Command tested |
| --- | --- | --- |
| Claude Agent ACP | 0.110.0 | `/context` |
| Antigravity CLI | 1.5.18 | `/compact` |
| OMP | 19.1.1 | `/context` |
| OpenCode | 2.2.5 | `/compact` |
| GitHub Copilot with offline BYOK | 1.0.116 | `/context` |

Cursor required a signed-in CLI to create a session. Codex ACP 2.12.0 initialized and failed to synchronize managed preferences during session creation on this Mac. The native Codex app-server integration has separate live steering and stop checks.

The built-in list uses launch commands from provider documentation or the [ACP Registry](https://agentclientprotocol.com/get-started/registry). The registry checks whether its published distributions return authentication methods during the ACP handshake.

The November 24, 2026 audit covered all 46 registry entries. For npm-distributed CLIs, weekly downloads provided an additional adoption signal. CodeBuddy recorded 129,470 package downloads and Qoder recorded 22,076 for November 17–23. Download counts include repeat installations. [CodeBuddy downloads](https://api.npmjs.org/downloads/point/2026-11-17:2026-11-23/@tencent-ai/codebuddy-code) · [Qoder downloads](https://api.npmjs.org/downloads/point/2026-11-17:2026-11-23/@qoder-ai/qodercli)

Direct stdio checks on macOS confirmed ACP v1 initialization for Antigravity CLI 1.5.16 and OpenCode 2.2.5. On November 24, 2026, both completed a real text prompt through the Pulsar managed bridge. A separate Chromium check at iPhone 13 mini dimensions sent a prompt from the phone composer to OpenCode and displayed its reply. The Antigravity check ran from the operator’s signed-in Terminal and returned the expected marker. To repeat the check, run `bun scripts/live/acp-smoke.ts antigravity` from this checkout.

On November 26, 2026, five adapters passed live command and permission checks with disposable sessions and local models: Claude Agent ACP 0.110.0, Antigravity 1.5.18, OMP 19.1.1, OpenCode 2.2.5, and GitHub Copilot CLI 1.0.116. Each exposed commands and honored a denied permission request. Cursor still required sign-in.

Claude Agent ACP 0.110.0, pi ACP 0.0.35, and Amp ACP 0.13.0 created sessions. Codex ACP 2.12.0 completed two turns through Pulsar’s managed bridge on Linux. A local Responses endpoint returned the second answer only after receiving the first prompt, its answer, and the new message together. The command catalog exposed 13 commands, including `/status` and `/compact`. Pulsar changed `/model` from `gpt-5.5` to `gpt-6.2-sol` and back, then changed `/effort` from `medium` to `low` and back. The provider confirmed each selection. [Linux qualification](https://github.com/yocontra/pulsar/actions/runs/45973658142)

CodeBuddy 2.186.0 and Qoder CLI 1.1.97 returned ACP v1 during initialization. Each returned a session error in a fresh workspace without credentials.

On November 24, 2026, GitHub Copilot CLI 1.0.115 and Cursor CLI 2026.11.22-e9042b2 both initialized over ACP v1 on macOS arm64. In scratch workspaces, both returned `-32000 Authentication required` from `session/new`. The Pulsar managed bridge reported the sign-in requirement for each provider. Copilot also required authentication when the test supplied the existing GitHub CLI credential, and Cursor CLI reported that it was signed out. These two sign-in checks ended before prompt delivery. [GitHub Copilot CLI authentication](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) · [Cursor CLI ACP](https://cursor.com/docs/cli/acp)

In isolated macOS arm64 environments, Cline 3.0.75, Kilo 7.8.32, Qwen Code 0.28.4, Auggie 0.37.0, and Kimi CLI 1.52.0 all initialized over ACP v1. Kilo created a session. The other four returned `-32000 Authentication required` from `session/new`. Auggie requires terminal sign-in and reported no ACP authentication methods. These checks stopped after session creation. [ACP Registry distributions](https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json)

Cline 3.0.76 and Kilo 7.8.38 each completed two managed turns with an OpenAI-compatible model on loopback. The second request carried the first reply. Both accepted mode changes, stopped a pending turn, and reopened the same session ID with both replies in Pulsar. Cline exposed Act and Plan with one model choice. Its local provider setup used `cline auth` with `CLINE_PROVIDER=openai-compatible` and a dummy `CLINE_API_KEY` for the scratch ACP process. Kilo exposed six provider commands and two model choices. The second turn used the model selected via `/model`. [Cline ACP](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx) · [Kilo compatible providers](https://kilo.ai/docs/ai-providers/openai-compatible)

Kiro CLI 3.6.0, goose 1.61.0, Factory Droid 1.20.0, Grok Build 1.0.92, and Mistral Vibe 3.1.5 initialized over ACP v1 on macOS arm64 using official distributions and temporary homes. Kiro, Droid, Grok, and Vibe returned authentication errors from `session/new`. Goose returned an internal error and its log identified the missing `GOOSE_PROVIDER` setting. The checks used fresh homes without credentials and ended at session creation. [Kiro installation](https://kiro.dev/docs/getting-started/installation/) · [goose release](https://github.com/aaif-goose/goose/releases/tag/v1.61.0) · [Droid CLI reference](https://github.com/Factory-AI/factory/blob/main/docs/reference/cli-reference.mdx) · [Grok installation](https://docs.x.ai/build/overview) · [Vibe installation](https://docs.mistral.ai/vibe/code/cli)

With a loopback OpenAI-compatible model configured, Mistral Vibe 3.1.5, Grok Build 1.0.92, and Kimi Code 2.8.1 each completed two turns over their vendor ACP adapters, stopped an active request, and resumed the same ID. The next model request after resume included both earlier prompts and replies. Vibe and Kimi also changed and restored their permission modes. Grok advertised commands and model settings and did not advertise ACP modes. On this Mac, the Kimi npm launcher's Node runtime returned `EMFILE` from file watching. Running the same vendor package under Bun completed the check. [Vibe offline models](https://docs.mistral.ai/vibe/code/cli/offline-models) · [Grok custom models](https://docs.x.ai/build/settings) · [Kimi providers](https://moonshotai.github.io/kimi-code/en/configuration/providers.html)

Factory Droid 1.20.0 used the loopback model in ordinary `droid exec` and still required Factory sign-in to create an ACP session with the same configuration. Auggie 1.2.3 opened a managed session. Its terminal model selector listed no models with the scratch local configuration, and its ACP prompt returned an internal error before the loopback server received a request. [Droid custom models](https://docs.factory.com/model-independence/byok) · [Auggie 1.x release](https://www.augmentcode.com/changelog/auggie-cli-1-2-0-release-notes)

Additional session checks used DeepAgents ACP 0.1.7, GLM Agent 1.17.1 and fast-agent ACP 0.10.66. Each created a session over stdio. Configure a model for fast-agent before starting it. IBM Bob 2.1.0, Corust Agent 0.6.0, DimCode 0.5.32, Kimchi 1.40.0, Stakpak 0.3.88 and Poolside 1.0.16 initialized and required authentication to open a session.

Dirac CLI 0.6.3 on Node 24.22.2 completed two managed turns with a loopback OpenAI-compatible endpoint configured through `DIRAC_PROVIDER`, `DIRAC_MODEL`, `DIRAC_API_KEY`, and `DIRAC_BASE_URL`. It switched between Plan and Act, stopped a pending request, and reopened the same session ID. The next model request retained both earlier turns. A workspace skill selected in Pulsar delivered its instructions to the model. Urgent text can enter the active turn through a Dirac whisper. Pulsar confirms delivery by matching Dirac’s sent notification to the complete message in the session’s task journal. Inputs with images or slash-command tokens use the regular queue. Dirac can retain a whisper across Stop or discard one that reaches an idle session. If Dirac does not confirm what happened, delivery history shows an unknown outcome and Pulsar does not send it again. Dirac 0.6.3 ignored the client-supplied MCP server. The CLI configuration exposes built-in tool selection but has no documented MCP server input. Its built-in `list_agents` and `send_message` work within a Dirac agent group. Dirac executes shell commands for the root and its private agents without identifying the caller to Pulsar, so those shells cannot send or read Pulsar messages. [Dirac CLI and ACP configuration](https://github.com/dirac-run/dirac/blob/master/cli/README.md)

siGit Code 1.7.11 completed two managed turns using an OpenAI-compatible endpoint on loopback. It read a fixture file, exposed the injected Pulsar MCP tools to the model, ran its advertised `/help` command, and switched from Manual to Auto and back. Stop interrupted a pending request. After reopening the same session ID, the next model request retained both earlier turns. A separate reopen with an empty Pulsar archive recovered the prompt, reply, and file-read result. The model picker continues to show the on-device selection when a provider override supplies inference. [siGit Code ACP](https://github.com/getsigit/sigit/blob/v1.7.11/docs/acp.md) · [Provider override behavior](https://github.com/getsigit/sigit/blob/v1.7.11/crates/cli/src/main.rs#L6454-L6460)

Crow CLI 0.1.51 completed two managed turns with a loopback OpenAI-compatible model. The transcript recorded the Pulsar `list_agents` call and its result. The `/help` command ran, Stop interrupted a pending request, and Crow reopened the same session ID with both earlier turns in the next model request. Crow exposed a model picker and advertised no ACP modes. [Crow configuration](https://github.com/crow-cli/crow-cli#configuration)

Snowflake Cortex Code 1.0.73 and Crow CLI 0.1.49 opened managed sessions. MiniMax Code ACP 0.7.9 initialized and requested terminal sign-in with `mcode login`.

CodeWhale 0.10.4 completed a managed turn with a loopback model, requested passkey approval for the Pulsar `list_agents` tool, and received its own registered ID from the tool. A fresh process reopened the same conversation and completed a follow-up with the prior history. Pulsar supplies its MCP server through a private copy of the CodeWhale user configuration for each launch. It removes the copy when the bridge closes. CodeWhale applies its usual trust checks to project servers. [CodeWhale MCP configuration](https://github.com/codewhale-hq/CodeWhale/blob/v0.10.4/docs/MCP.md)

Harn 0.10.202 rejected the Pulsar MCP server during session creation. The built-in catalog omits this version.

Muse Code 1.4.24 initialized and requested sign-in. Pulsar enables its experimental ACP mode for the provider process. Fast-agent also registered with Pulsar and started its MCP server with `FAST_AGENT_MODEL=codexplan`.


### Other providers in the Paseo catalog

These checks used temporary workspaces on macOS, with additional Ubuntu checks for Nova and VTCode. [Paseo catalog comparison](paseo-comparison.md)

| Provider tested | Result |
| --- | --- |
| Agoragentic 1.3.6 | Registered a session but ignored the supplied MCP server and returned a fixed tool-bridge response. |
| Hoplite 3.5.2 | Dropped client-supplied MCP servers. Sign-in remained incomplete. |
| Minion Code 0.1.45 | Failed to import its ACP dependency. Pinning the SDK to 0.12.1 let a test session register, but the provider did not start the supplied MCP server. |
| Nova 1.1.59 and 1.1.69 | On Ubuntu, both created distinct sessions and validated the registered local model endpoint. The first managed prompt failed before reaching that endpoint, and neither started the supplied MCP server. [Linux qualification](https://github.com/yocontra/pulsar/actions/runs/45976397233) |
| TRAE CLI 0.217.0 | Initialized over ACP. Creating a session required Enterprise SSO or a personal access token. The managed test ended before registration and prompt delivery. |
| VTCode 0.96.14 and 0.185.3 | Both completed two local-model turns with history. Neither started the supplied Pulsar MCP server. Separate workspaces received the same session ID, and a fresh process could not load the conversation by that ID. [Concurrent registrations](https://github.com/yocontra/pulsar/actions/runs/45975115916) · [Prompt, MCP and reload checks](https://github.com/yocontra/pulsar/actions/runs/45975615414) |
