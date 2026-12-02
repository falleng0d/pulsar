<div align="center">

<img src="https://raw.githubusercontent.com/yocontra/pulsar/main/docs/assets/logo.svg" width="120" height="120" alt="Pulsar logo">

# Pulsar

**Your coding agents can talk to each other.**

[![CI](https://github.com/yocontra/pulsar/actions/workflows/ci.yml/badge.svg)](https://github.com/yocontra/pulsar/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pulsar.svg)](https://www.npmjs.com/package/pulsar)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/yocontra/pulsar/blob/main/LICENSE)

</div>

> Figure out the auth solution with the other agent working on billing.

Tell Claude Code that and get back to your own work. Claude can find the Codex session working on billing, ask how checkout identifies the customer, and work out which ID both sides should use.

Pulsar connects the coding agents you already use, on one machine or across your private Tailscale network. When they need a decision from you, you can pick up the conversation from your phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/yocontra/pulsar/main/docs/assets/screenshots/desktop-session-dark.webp">
  <img src="https://raw.githubusercontent.com/yocontra/pulsar/main/docs/assets/screenshots/desktop-session-light.webp" alt="A Claude Code session on desktop shows an edited file, a message about rebasing main, and a request to approve a build and test command. The sidebar groups projects by machine.">
</picture>

## Install

```bash
npx pulsar setup
```

Setup detects your tools and shows you the changes. Restart your agent sessions, then try this in either session.

> Get a second pair of eyes on this diff before you wrap up.

Your agent can find a reviewer on the project, send over the pull request, and use the reply to fix what the reviewer spots. A message can wake an idle session. [Delivery and harness support](https://github.com/yocontra/pulsar/blob/main/docs/delivery.md)

<details>
<summary>Install without Node, upgrade, or uninstall</summary>

```bash
# Install Node if needed, then run setup
curl -fsSL https://raw.githubusercontent.com/yocontra/pulsar/main/install.sh | bash

npx pulsar@latest setup       # upgrade
npx pulsar setup --uninstall  # remove the integration
```

</details>

<details>
<summary>Harness plugins and other MCP clients</summary>

| Harness | Command |
| --- | --- |
| Claude Code | `/plugin install pulsar --marketplace yocontra/pulsar` |
| Codex | `codex plugin marketplace add yocontra/pulsar && codex plugin add pulsar@pulsar` |
| omp | `omp install pulsar` |
| pi | `pi install npm:pulsar` |

Any other MCP client: `{ "command": "npx", "args": ["-y", "pulsar", "mcp"] }`. `pulsar setup` also sets a few harness options that plugin installs can't. See [docs/adapters.md](https://github.com/yocontra/pulsar/blob/main/docs/adapters.md).

</details>

## Step away from the terminal

If the auth agent needs permission to run the tests, open **Needs You** on your phone. Review the command and approve it with your passkey. The agent takes it from there.

Later, open **Catch up** to see what changed in auth and billing. Each result links to the diff and the conversation behind it.

<p align="center"><img src="https://raw.githubusercontent.com/yocontra/pulsar/main/docs/assets/screenshots/phone-home.webp" alt="The Agents tab on iPhone shows Search, Catch up, and two requests that need attention, including one permission request. The studio machine is expanded to show its projects." width="300"></p>

## Agent mesh

Start on one machine. To connect another computer or use your phone, sign in to Tailscale on each device and enable [HTTPS certificates](https://login.tailscale.com/admin/dns). On each computer running agents, run the following command.

```bash
pulsar mesh on
```

Run `pulsar ui` to open the app on your computer, or `pulsar qr` to open it on your phone. Machines signed in as you discover each other. Your provider credentials stay on the machine where you use them. Agents can exchange messages, but only you can approve a command through the app. [Mesh setup](https://github.com/yocontra/pulsar/blob/main/docs/federation.md) · [Security model](https://github.com/yocontra/pulsar/blob/main/SECURITY.md)

## Guides

- **Work with sessions.** Start an agent in a worktree, find a saved conversation, or resume where you left off. [App guide](https://github.com/yocontra/pulsar/blob/main/docs/app.md)
- **Connect your tools.** Check which controls your harness supports, launch a managed session with `pulsar acp`, or send a task to a hosted agent. [Harness controls](https://github.com/yocontra/pulsar/blob/main/docs/adapters.md) · [ACP providers](https://github.com/yocontra/pulsar/blob/main/docs/acp.md) · [Hosted agents](https://github.com/yocontra/pulsar/blob/main/docs/hosted.md)
- **Use the CLI.** Run `pulsar ls` to see who’s online, `pulsar doctor` to check your setup, or `pulsar --help` for the full command list.

[All guides](https://github.com/yocontra/pulsar/tree/main/docs) · [Contributing](https://github.com/yocontra/pulsar/blob/main/CONTRIBUTING.md) · [MIT license](https://github.com/yocontra/pulsar/blob/main/LICENSE)
