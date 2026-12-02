# Presence checks

Pulsar asks you to confirm these commands before applying the change.

- `pulsar mesh allow|deny|forget <node>`
- `pulsar mesh owner <login>`
- `pulsar passkeys remove <id>`

Read the action and requester in the prompt. If both the system prompt and the app card are available, the first answer takes effect. A denial refuses the change. The request times out after three minutes.

## Answer a request

- On the machine, answer the system prompt with Touch ID, Apple Watch, or your login password on macOS, Windows Hello on Windows, or polkit on Linux.
- In the app, open the confirmation card in **Needs You**. Use a passkey for the machine that requested confirmation or a browser already confirmed there. Keep confirmed devices locked when unattended. [Prove Human](app.md#prove-human)
- At a real terminal, including over SSH, run the command yourself if neither the system prompt nor the app can ask. On a supported terminal, Pulsar displays a word for you to type back. Requests from agents cannot use this fallback.

## If no prompt appears

Check the app on the machine where the command ran. A terminal request appears under **operator** there. An agent's request appears with that agent. To enable app confirmation on that machine, register a passkey using `pulsar mesh on --prove`, or use **Prove Human** in its app.

Only one check can wait at a time. Denials, timeouts, and cancellations can delay the next check. If Pulsar gives a retry time, wait until it passes. The daemon records requests and outcomes in its audit log. See the [same-user security boundary](../SECURITY.md).

## Per platform

| Platform | When the system prompt is available |
| --- | --- |
| macOS | The daemon runs in a login session that can show the system prompt. |
| Windows | Windows Hello is set up for the daemon's user. |
| Linux | The daemon has a graphical session and you installed the polkit action below. |
| Headless or SSH session | Use the app, or use the terminal word if Pulsar offers it. |

Set `PULSAR_NATIVE_PRESENCE=off` in the daemon environment to use the app or terminal confirmation without the system prompt.

### The polkit action (Linux, optional)

Save as `/usr/share/polkit-1/actions/dev.pulsar.confirm.policy` (needs root):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE policyconfig PUBLIC "-//freedesktop//DTD PolicyKit Policy Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/PolicyKit/1/policyconfig.dtd">
<policyconfig>
  <action id="dev.pulsar.confirm">
    <description>Confirm a Pulsar change</description>
    <message>Pulsar: $(action)</message>
    <defaults>
      <allow_any>no</allow_any>
      <allow_inactive>no</allow_inactive>
      <allow_active>auth_self</allow_active>
    </defaults>
  </action>
</policyconfig>
```

`auth_self` asks for your own password (or fingerprint, with fprintd's PAM module). It does not ask for the administrator's.
