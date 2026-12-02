# Run the agent mesh on Headscale

Pulsar works with Headscale as the Tailscale control server. Headscale manages device registration and coordination. Each machine still runs the Tailscale client and a Pulsar daemon. Configure MagicDNS, certificates, and access before you enable the Pulsar mesh. [Headscale documentation](https://headscale.net/stable/)

## Configure and join the tailnet

1. Set `dns.magic_dns: true` and set `dns.base_domain` to a domain you control, such as `mesh.example.com`. Use a different domain for the Headscale `server_url`, such as `headscale.example.com`. The server URL must be outside the MagicDNS domain. [Headscale DNS configuration](https://headscale.net/stable/ref/dns/)
2. Join each agent machine with the Tailscale client, then register it in Headscale. You can also join with a pre-authentication key. [Headscale registration methods](https://headscale.net/stable/ref/registration/)

   ```sh
   tailscale up --login-server=https://headscale.example.com
   ```

3. Join the phone or computer that will open the Pulsar app. Set the coordination server in its Tailscale client. [Apple clients](https://headscale.net/stable/usage/connect/apple/) · [Android clients](https://headscale.net/stable/usage/connect/android/)

If relayed traffic must stay on your network, enable Headscale's embedded DERP server and remove external DERP sources from the configuration. Review both `derp.urls` and `derp.paths`. [Headscale DERP configuration](https://headscale.net/stable/ref/derp/)

Use IPv4 and IPv6 prefixes within the Tailscale ranges `100.64.0.0/10` and `fd7a:115c:a1e0::/48`. Pulsar binds its remote HTTPS server to those ranges. [Headscale example configuration](https://github.com/juanfont/headscale/blob/v0.29.7/config-example.yaml)

## Install a certificate

Supply a TLS server certificate for each machine's full MagicDNS name. Headscale does not provide the DNS endpoint that `tailscale cert` needs. Use a public certificate or a private CA that every device in the mesh trusts.

```sh
pulsar mesh on --cert /etc/pulsar/node.crt --key /etc/pulsar/node.key --ca /etc/pulsar/root.crt
```

- `--cert` points to a PEM file with the server certificate first, then any intermediate certificates. The server certificate must include the machine's MagicDNS name as a subject alternative name and permit server authentication.
- `--key` points to the matching private key. Keep the file private, for example with mode `600`.
- `--ca` points to a private root certificate. Supply it on each Pulsar machine that needs to trust peer certificates issued by that root. Omit the flag for certificates from a public CA. If Node cannot add the root at runtime, set `NODE_EXTRA_CA_CERTS` for the Pulsar service as directed by setup.

Install and trust the private root on each device that opens the app. On iOS, a manually installed root can also require full trust in **Settings → General → About → Certificate Trust Settings**. Check the platform's certificate requirements when you issue the server certificate. [Apple certificate trust settings](https://support.apple.com/en-us/102390)

Pulsar saves the file paths in `settings.json` and checks them every minute. Replace the files at those paths when you renew a certificate. Pulsar loads a valid replacement for new HTTPS connections and keeps the last valid certificate if the replacement fails validation.

## Configure passkeys

Use a MagicDNS domain that browsers accept as a WebAuthn relying party ID. For `studio.mesh.example.com`, Pulsar normally uses the shared suffix `mesh.example.com`. A single-label or public suffix falls back to each machine's full name. With that fallback, passkeys work in each machine's own app and remote approvals from another machine's app are unavailable.

If you need to set the relying party ID explicitly, use `pulsar mesh on --rp-id <domain>`. The domain must be the machine's MagicDNS name or a parent domain that browsers accept. Use the same value on all machines for remote approval. Register new passkeys if you change the relying party ID. [Agent mesh approvals](federation.md#approve-a-prompt-or-stop-a-remote-session)

## Allow access and check the link

Permit TCP to the Pulsar app port from the clients that open the app and between the machines that run Pulsar. The default port is `7337`. For a tagged server, allow traffic both ways between the server and the owner's Pulsar machines, then configure Pulsar mesh membership on both sides. Headscale uses an email or bare user name as the login, and Pulsar checks the numeric Headscale user ID when available. [Mesh membership](federation.md#allow-or-remove-a-machine)

Run `pulsar doctor --mesh` on each machine. It reports the self-hosted control server and checks the MagicDNS name, your certificate files, and peer links. If the app loads on a machine but fails on a phone, check that the phone joined the same Headscale server and trusts the certificate's root.
