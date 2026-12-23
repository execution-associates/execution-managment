# Run Execution Managment on an Ubuntu VM

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

**Already have a server?** Follow the [existing VM guide](existing-vm.md) to reuse your login and keep current websites and services running.

This installs one company's CRM at a public HTTPS address. The VM holds the database and files. Cloudflare is optional for this hosting path. Stripe, email and AI connections can wait until the workspace is running.

Use a **fresh Ubuntu 24.04 LTS server**, a static public IPv4 address, access to your domain's DNS records and an account with `sudo` on the VM. This guide uses `ubuntu` as the server user, `192.0.2.10` as the server address and `crm.example.org` as the hostname. Substitute your own values throughout. Run commands one at a time and stop if a step fails.

For guided help, open the [desktop agent setup prompt](ai-setup.md). If someone already invited you to their workspace, follow the invitation instead of creating a server.

**Recommended first step** — Have your desktop agent [set up a private GitHub repository](github.md) for your company’s code on your computer. If a CRM already exists, use the existing-installation path there.

## 1. Create your SSH key on your computer

SSH lets you run commands on the server. Pick **one** block for your computer. Set a passphrase when prompted and save it in your password manager. If a key with that filename already exists, decline the overwrite and use a new filename throughout.

**Windows PowerShell**

```powershell
New-Item -ItemType Directory -Force -Path "$HOME/.ssh" | Out-Null
ssh-keygen -t ed25519 -f "$HOME/.ssh/execution_crm" -C "crm-admin"
Get-Content "$HOME/.ssh/execution_crm.pub"
```

If Windows can't find `ssh-keygen`, install the [OpenSSH Client](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse) in Optional Features and reopen PowerShell.

**macOS or Linux operator commands**

```sh
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
ssh-keygen -t ed25519 -f "$HOME/.ssh/execution_crm" -C "crm-admin"
cat "$HOME/.ssh/execution_crm.pub"
```

Copy the single public line beginning with `ssh-ed25519` into the hosting provider's **SSH keys** field. Select this key when creating the VM. Keep the file named `execution_crm` without the `.pub` extension on your computer. It is your private key. Keep it and its passphrase out of chats and support tickets. See [OpenSSH key generation](https://man.openbsd.org/ssh-keygen) and [Microsoft's key guide](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_keymanagement).

## 2. Connect to the right server

1. In the provider's firewall, allow TCP port 22 from your trusted IP or network. Allow TCP 80 and 443 for the website. Keep port 8787 private. Apply the same rules to any firewall running on the VM. Keep console access available in case your IP changes.
2. In your provider's authenticated **server console**, obtain the VM's Ed25519 host fingerprint. If the provider doesn't display it, run the following in that console.

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

3. Back **on your computer**, run this in PowerShell or Terminal with the login name and address your provider supplied.

```sh
ssh -o IdentitiesOnly=yes -i "$HOME/.ssh/execution_crm" ubuntu@192.0.2.10
```

4. Compare the displayed key type and `SHA256` fingerprint with the trusted console. Type `yes` only when both match. If they differ, stop and check the VM identity through your provider. Enter your key passphrase when asked. See [OpenSSH host key verification](https://man.openbsd.org/ssh#VERIFYING_HOST_KEYS).

**Checkpoint.** Run `whoami` and `hostname` to confirm the account and machine. Use a regular user with `sudo` for the remaining steps. If the provider issued a root login, create a regular administrator using the provider's instructions, add your public key and verify a second SSH session before closing the console.

## 3. Prepare the hostname and VM

At your DNS provider, create an **A** record named `crm` pointing to the VM's public IPv4 address. If you use Cloudflare DNS, choose **DNS only** during setup. Only add an AAAA record if this VM also serves that hostname over IPv6. Leave your existing website and mail records unchanged.

Run the rest of the shell commands **in the SSH session on the VM**. Install updates and check DNS. Reboot and reconnect if Ubuntu requests it.

```sh
sudo apt update
sudo apt upgrade
sudo apt install -y git curl ca-certificates
getent ahostsv4 crm.example.org
```

Replace OWNER/company-crm with the verified private repository. Use a dedicated read-only deploy key for this repository and leave existing SSH identities alone. Never copy a personal key or GitHub token to the server. If you declined GitHub, substitute the [official release checkout](github.md#new-installation). Verify the checked-out commit before configuring the CRM.

Check that the returned IP matches the VM. Then get the application as your regular user.

```sh
git clone git@github.com:OWNER/company-crm.git execution-managment
cd execution-managment
git rev-parse HEAD
```

Keep the commit ID with your deployment notes. After reconnecting, return to this directory with `cd ~/execution-managment`.

## 4. Start the CRM

Choose **one** method. Both use the same HTTPS and first-login steps below.

### Docker Compose (recommended)

Follow the [Docker Engine instructions for Ubuntu](https://docs.docker.com/engine/install/ubuntu/#install-using-the-apt-repository) through the apt repository and package installation steps. Include the Compose and Buildx plugins. Verify the installation.

```sh
sudo docker version
sudo docker compose version
```

From the cloned directory, use the [official Node 24 image](https://hub.docker.com/_/node) to generate your private `.env`. This one-time container runs as your Linux user. The VM itself needs no separate Node installation.

```sh
sudo docker run --rm --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD,dst=/app" --workdir /app \
  node:24-bookworm-slim node scripts/setup.mjs https://crm.example.org
```

The script creates the administrator token and encryption keys. It refuses to overwrite an existing file. If that happens, verify the existing `PUBLIC_URL` privately and preserve the keys. Use an origin like `https://crm.example.org` without a path.

```sh
chmod 600 .env
sudo docker compose up --build -d
sudo docker compose ps
```

The [included Compose file](../compose.yaml) runs one `workspace` service. The [Dockerfile](../Dockerfile) installs dependencies and builds the app. Compose maps the host's loopback port 8787 to the service, restarts it unless stopped and mounts the `execution-data` volume at `/data`. Leave the project directory name unchanged so Compose finds that volume on future runs. See [Compose startup](https://docs.docker.com/reference/cli/docker/compose/up/) and [Docker volumes](https://docs.docker.com/engine/storage/volumes/).

### Native Node with systemd (alternative)

Skip this section if you chose Compose. Install [Node.js](https://nodejs.org/en/download) with npm for your Linux user. Use a maintained Node 24 release at least 24.15. The service below uses the absolute path to that Node binary. Recheck the path after upgrading Node.

```sh
node --version
npm --version
npm ci
npm run setup -- https://crm.example.org
chmod 600 .env
npm run build
```

For a quick foreground check, run `npm start`. Stop it with Ctrl+C before enabling the service. From the cloned directory, create a [systemd service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) to keep the app running after SSH disconnects.

```sh
sudo tee /etc/systemd/system/execution-crm.service >/dev/null <<UNIT
[Unit]
Description=Execution Managment
After=network.target

[Service]
User=$(id -un)
WorkingDirectory=$PWD
ExecStart=$(command -v node) --env-file=$PWD/.env build/server.mjs
Restart=on-failure
RestartSec=5
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now execution-crm
sudo systemctl status execution-crm --no-pager
```

The native app listens on loopback by default and keeps its data in `./data`. Keep one running instance per data directory.

## 5. Verify the app and enable HTTPS

On the VM, confirm the app is running before configuring the public website.

```sh
curl -fsS http://127.0.0.1:8787/api/health
```

Expect `{"ok":true}`. If startup is still in progress, retry once. For Docker, check `sudo docker compose logs --tail=50 workspace`. For native Node, check `sudo journalctl -u execution-crm -n 50 --no-pager`.

Install the [stable Caddy package for Ubuntu](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Caddy handles the public HTTPS certificate and forwards requests to the private app. Edit the configuration with `sudoedit /etc/caddy/Caddyfile`. On a new VM replace the sample site with the following block using your own hostname. Preserve any existing real sites.

```caddyfile
crm.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

Validate and reload the [Caddy service](https://caddyserver.com/docs/running#using-the-service).

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl -fsS https://crm.example.org/api/health
```

Check for the same JSON response from your computer by opening `https://crm.example.org/api/health` in a browser. Wait for the certificate to become valid before entering credentials. If the local health check passes but the public check fails, verify DNS and ports 80 and 443, then inspect `sudo journalctl -u caddy -n 50 --no-pager`. See the [Caddy HTTPS reverse proxy guide](https://caddyserver.com/docs/quick-starts/reverse-proxy#https-from-client-to-proxy).

## 6. Sign in and test a workspace

Have your desktop agent follow [First sign-in](first-sign-in.md). It should ask permission to save your password locally. Your permanent recovery token stays in the vault.

1. Follow the link to **First sign-in**. Enter your work email and the saved password. You can change it whenever you want from your profile.
2. Choose **Guide me through setup**, **Use my AI agent** or **Start blank**. See [AI assistant setup](ai-setup.md) if you want an agent to propose a pipeline.
3. Create a test contact and task. Refresh the page and confirm both records are still there. Use **Team** to invite others with their own logins.
4. Add [mail or optional providers](../DEPLOYMENT.md#connect-providers) when ready. The VM needs a separate [mail relay](../DEPLOYMENT.md#mail-for-employees) for incoming Cloudflare email. Keep automated delivery and social publishing disabled until tested.

## 7. Protect your data before going live

- Back up the private `.env` in encrypted storage separate from the database backup. Losing `CREDENTIALS_KEY` prevents decryption of saved provider credentials. Protect `ADMIN_TOKEN` and `MCP_TOKEN` independently. Never commit the file or paste its contents into a prompt.
- Configure recurring encrypted off-server backups. For a consistent first snapshot, stop writes using `sudo docker compose stop workspace` or `sudo systemctl stop execution-crm`. Snapshot the entire persistent volume or native data directory, including `workspace.sqlite`, its sidecar files and `blobs/`. Ensure your backup service covers the disk holding that volume. Resume with `sudo docker compose start workspace` or `sudo systemctl start execution-crm`, then repeat both health checks.
- Rehearse a restore on an isolated VM with external delivery blocked, the matching encryption key and both sending flags disabled. Verify test records and file downloads. Repeat the backup before updates. Avoid `docker compose down -v` because it removes the data volume.
- Apply OS and application patches. Keep SSH access restricted. When adding a proxy or CDN, bypass caching for `/api/*` and `/mcp` and apply per-client login rate limits at the edge. The VM sees the proxy as the connecting client.
