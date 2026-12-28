# Deploy myRedis

Use the playground for a portfolio link. Use the private Compose service to connect a CLI or application to persistent data. The playground always launches a separate engine, so visitors cannot browse the private store.

## 1. Run the demo locally

Extract the archive. Open a terminal inside the folder containing `Dockerfile`, `compose.yaml`, and `render.yaml`. With Docker Desktop running in Linux containers mode, use PowerShell.

```powershell
docker compose up --build -d
docker compose ps
Invoke-RestMethod http://localhost:8080/healthz
Start-Process http://localhost:8080
```

Allow the first build to finish. Health returns `status = ok` after the gateway authenticates to the engine and receives PONG. Run **Atomic counter**. On a fresh session the result should be 128. Run **Expiring key** and wait for `token` to disappear. **Reset demo** restores the starting values.

For startup failures run `docker compose logs playground`. Stop with `docker compose down`. If port 8080 is busy, change only the host port in the first mapping, for example `127.0.0.1:8081:8080`, then open port 8081. Without Docker, follow [Build from source](README.md#build-from-source).

## 2. Put this version on GitHub

The following PowerShell steps assume your repository is [Nasibyun/myRedis](https://github.com/Nasibyun/myRedis). Start in the extracted project root. They clone a fresh copy into a new sibling directory and leave your existing working copies alone. They stop if the destination exists or Git detects an unexpected remote.

```powershell
$source = (Get-Location).Path
$dest = Join-Path (Split-Path $source -Parent) 'myRedis-review'
$repo = 'https://github.com/Nasibyun/myRedis.git'
if (!(Test-Path "$source\render.yaml") -or !(Test-Path "$source\src\server\main.cpp")) { throw 'Open the extracted project root first.' }
if (Test-Path $dest) { throw 'Choose a new, unused destination folder.' }
git clone $repo $dest
if ($LASTEXITCODE -ne 0) { throw 'Clone failed.' }
Set-Location $dest
if ((git remote get-url origin) -ne $repo) { throw 'Wrong remote.' }
git switch -c feature/myredis-playground
if ($LASTEXITCODE -ne 0) { throw 'Branch creation failed.' }
$files = @('.github','.clang-format','.dockerignore','.gitignore','CMakeLists.txt','Dockerfile','compose.yaml','render.yaml','README.md','DEPLOY.md','docs','src','include','tests','tools','web','deploy')
foreach ($item in $files) {
  Copy-Item -LiteralPath (Join-Path $source $item) -Destination $dest -Recurse -Force -ErrorAction Stop
}
git add -- $files
git diff --cached --stat
git status --short
```

Review the file list, especially if you edited GitHub after downloading the original archive. Confirm that `deploy/database.conf`, `.github/workflows/ci.yml` and `render.yaml` are staged. Keep passwords, dumps and build folders out of Git. Then publish the branch.

```powershell
git commit -m "Fix TCP transactions and add an isolated C++ database playground"
if ($LASTEXITCODE -ne 0) { throw 'Commit failed.' }
git push -u origin feature/myredis-playground
```

Open a pull request on GitHub. Review the changes and the Linux, Windows and Docker checks. Merge to the default branch when ready. No force push is needed.

## 3. Publish the browser playground on Render

1. Once the new files are on the default branch, open [Deploy to Render](https://render.com/deploy?repo=https://github.com/Nasibyun/myRedis). Alternatively, use **New → Blueprint** in the [Render dashboard](https://dashboard.render.com/) and connect your repository.
2. Review the single Docker web service, its name and the free plan. The root directory should contain `render.yaml`. The final image runs `node web/server.mjs`, and Render supplies `PORT`. No API keys or external Redis service are needed.
3. Approve the deployment. After it is live, visit the URL Render assigns and append `/healthz` to verify it. Share the root URL in your portfolio. Test a second session in a private window and confirm the two keyspaces differ after a write.

Keep the web service at one instance. Sessions are tied to open sockets in one process. A restart or redeploy clears all sessions. [Free Render services](https://render.com/docs/free) can spin down after 15 idle minutes and take time to wake up. The free filesystem is temporary. Do not add a public TCP port. If you fork the project, update the repository URLs in the README and web header.

[Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Deploy button](https://render.com/docs/deploy-to-render) · [Web services](https://render.com/docs/web-services)

## 4. Optional private, persistent database

This is independent of the web demo. Run it on your own computer or a private Docker host. Use a long random password kept in a password manager. In PowerShell 7, read it without writing it into the command history.

```powershell
$env:MYREDIS_PASSWORD = Read-Host 'Database password' -MaskInput
if (!$env:MYREDIS_PASSWORD) { throw 'Password required.' }
docker compose --profile private up --build -d database
docker compose logs database
docker compose exec database myredis-cli
```

At the CLI prompt enter `AUTH` followed by your password in double quotes. The CLI displays typed characters, so use a private terminal. Then try these commands.

```text
SET project myRedis
SAVE
QUIT
```

Run `docker compose restart database`, reconnect with `docker compose exec database myredis-cli`, authenticate, and run `GET project`. It should return "myRedis". The port mapping is host-loopback only. For a remote Docker host, keep the database private and use an SSH tunnel such as `ssh -L 6399:127.0.0.1:6399 user@host`.

Compose passes the password to the container through its environment. People with Docker administration access can inspect it. Keep it out of shell scripts and Git. You will need to supply the same password when recreating the service. To stop both services while keeping the named data volume, use `docker compose --profile private down`. Avoid the volume deletion flag.

### Persistence and recovery

The private container stores `/data/dump.mrdb` in the named volume. It saves every 60 seconds and during graceful shutdown. The standalone executable uses the working directory, loads an existing dump and defaults to manual SAVE. Configure it with `myredis-server --config path/to/file` using the keys below.

| Setting | Standalone default | Meaning |
|---|---|---|
| bind | 127.0.0.1 | IPv4 address. A non-loopback bind requires a password. |
| port | 6399 | A positional port overrides the file. |
| save | 0 | Seconds between snapshots. Zero disables automatic saves. |
| requirepass | empty | Prefer MYREDIS_PASSWORD in the environment, which overrides the file. |

Snapshot version 2 stores absolute expiry deadlines. Version 1 dumps are readable using their original relative TTLs. Back up old dumps before migration because older versions cannot read version 2. A failed checksum stops startup. Preserve the damaged file and recover from a verified backup in a separate directory before replacing it. A successful SAVE followed by `docker compose cp database:/data/dump.mrdb ./backup.mrdb` makes a local backup. Snapshots can lose recent writes after a crash and do not guarantee power-loss durability.
