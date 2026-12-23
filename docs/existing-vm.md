# Install Execution Managment on an existing VM

**Installing with a desktop agent?** Use a local session in Codex desktop or Claude Code and follow [First sign-in](first-sign-in.md). The commands below are for your agent or deployment operator. The agent asks permission before saving your password in a text file. You sign in through your browser.

Use this [interactive walkthrough](https://execution.associates/crm/?host=vm&setup=existing) to add a new CRM to a Linux VM you manage. The example uses Docker Compose and a reverse proxy. If your company already has an installation here, use its sign-in address or invitation. Stop before creating another instance or regenerating its keys.

**Recommended first step** — Have your desktop agent [set up a private GitHub repository](github.md) for your company’s code on your computer. If a CRM already exists, use the existing-installation path there.

## 1. Reuse your access

Connect with your usual SSH command, VPN or hosting console. If you need an example, run the following on your computer with your existing key path, login and server address.

```sh
ssh -i "$HOME/.ssh/my_key" user@server.example.org
```

On first connection, [verify the host fingerprint](vm.md#2-connect-to-the-right-server). If the fingerprint changed unexpectedly, stop and check with the server administrator. If you have no key, [generate one locally](vm.md#1-create-your-ssh-key-on-your-computer) and ask the administrator to authorize the public half for your account. Skip the new-server instructions.

Run the remaining commands **on the VM**. Confirm your account, host and operating system.

```sh
whoami
hostname
cat /etc/os-release
```

You need permission to deploy on this host. For a managed server, follow the provider's process for application access and domain configuration.

## 2. Check capacity and existing services

Review available storage, memory and listeners privately. Include the filesystem where Docker stores its data if it is separate.

```sh
df -h
free -h
sudo ss -ltnp
```

Identify the service handling ports 80 and 443. Check port 8787 as well. If Docker is installed, inspect active and stopped projects, containers and volumes.

```sh
sudo docker version
sudo docker compose version
sudo docker compose ls --all
sudo docker ps -a
sudo docker volume ls
```

Choose an unused hostname, directory, [Compose project name](https://docs.docker.com/compose/how-tos/project-name/) and loopback port. The example uses `crm.example.org`, `~/exa-crm`, `exa-crm` and `8787`. Check that `exa-crm_execution-data` is unused too. If anything conflicts, choose new values throughout. Leave existing services running.

Check that current sites work and record how to verify them again. Confirm capacity for a build, the running CRM and growing uploads. Back up affected services and proxy configuration and verify the recovery procedure before making changes. If capacity or permissions are uncertain, pause and involve the server administrator.

## 3. Install in a separate directory

Use the server's existing Git, Docker Engine and Compose plugin. If software is missing, review [Docker's instructions for your distribution](https://docs.docker.com/engine/install/) with your administrator before installing anything. Check firewall and networking effects on the current workloads. On Ubuntu, [native Node with systemd](vm.md#native-node-with-systemd-alternative) is another option if the service name and app port are available.

Replace OWNER/company-crm with the verified private repository. Use a dedicated read-only deploy key for this repository and leave existing SSH identities alone. Never copy a personal key or GitHub token to the server. If you declined GitHub, substitute the [official release checkout](github.md#new-installation). Verify the checked-out commit before configuring the CRM.

Run one line at a time. Stop on any error, including an existing directory. Replace the example hostname with your planned address. The temporary Node container generates a new private `.env` inside this directory.

```sh
mkdir -m 700 ~/exa-crm
cd ~/exa-crm
git clone git@github.com:OWNER/company-crm.git .
sudo docker run --rm --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$PWD,dst=/app" --workdir /app \
  node:24-bookworm-slim node scripts/setup.mjs https://crm.example.org
chmod 600 .env
```

Back up `.env` securely. Never paste it into chat. If 8787 is busy, edit only this checkout's `compose.yaml`. For example, to use a free host port 8788, change `127.0.0.1:8787:8787` to `127.0.0.1:8788:8787`. Keep the container port at 8787. Use your chosen host port for the local check and the proxy. Review [Docker's loopback publishing guidance](https://docs.docker.com/engine/network/port-publishing/) and keep the app port private.

Use the same `-p exa-crm` project name for every Compose command. Keep your port choice with your deployment notes for future updates.

```sh
sudo docker compose -p exa-crm config --quiet
sudo docker compose -p exa-crm up --build -d
sudo docker compose -p exa-crm ps
curl -fsS http://127.0.0.1:8787/api/health
```

Expect `{"ok":true}`. Recheck existing sites before proceeding.

## 4. Connect your existing web server

1. Create just the new CRM hostname in DNS. For a direct VM connection, use an A record pointing to its public IPv4 address. If traffic flows through an existing gateway, use that gateway's established DNS process.
2. Add a route for this hostname in the current proxy or hosting panel. Enable HTTPS. A proxy on the host can forward to `http://127.0.0.1:8787` using your chosen port. A containerized proxy has its own loopback interface. Use the administrator's private container network and routing procedure in that case. Keep the app port closed to public traffic.
3. Preserve the original hostname and HTTPS scheme, allow file uploads and bypass caching for `/api/*` and `/mcp`. Follow the [VM proxy guidance](../DEPLOYMENT.md#vm-or-docker-compose). If no web server is installed and ports 80 and 443 are free, follow the [Caddy instructions](vm.md#5-verify-the-app-and-enable-https).
4. Validate the proxy configuration before reloading. Test `https://crm.example.org/api/health` with your hostname. Check for a valid certificate and `{"ok":true}`, then verify the other sites again.

If checks fail, revert only the new route and DNS change. If needed, stop this new project from its directory with `sudo docker compose -p exa-crm stop`. Preserve its volume and keys. Verify the original sites again.

Continue to [first sign-in](vm.md#6-sign-in-and-test-a-workspace) and [backups](vm.md#7-protect-your-data-before-going-live). Use your chosen project name with `-p` in the backup commands too.
