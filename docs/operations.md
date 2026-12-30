# Operating Kiste

Backups, restores, upgrades and key rotation for a Kiste started with the [`docker-compose.yml`](../docker-compose.yml) of this repository. The configuration (environment variables), the reverse proxy, the layout of the data directory and account recovery are described in [features.md](features.md#configuration-and-operations); this page does not repeat them.

The commands assume the Compose project name `kiste`, i.e. the volume `kiste_kiste-data`. Compose names the volume `<project>_kiste-data`, where `<project>` is by default the name of the directory that holds `docker-compose.yml`; `docker volume ls` shows the real name. Replace it in the commands below if yours differs.

## Supported platforms

The published image `ghcr.io/quirkfish/kiste` is built for `linux/amd64` and, from version 0.2.0, for `linux/arm64`: Raspberry Pi 4/5 with a 64-bit system, ARM servers, Docker on Apple Silicon. Docker picks the right one by itself. There is no 32-bit ARM image. The data directory does not depend on the platform; a backup from one can be restored on the other.

## What a backup contains

Everything lives in the data directory (`/data` in the container, the volume `kiste-data`), see [Data directory](features.md#data-directory):

| Path | In the backup | Why |
|---|---|---|
| `kiste.db` (with `-wal`, `-shm` while running) | **yes** | Projects, assets, versions, comments, accounts, token hashes, audit log |
| `blobs/` | **yes** | All files, addressed by their SHA-256; the database refers to them |
| `presign.key` | optional | Signs presigned URLs. Without it Kiste creates a new key on start; only presigned URLs open at that moment (at most one hour old) become invalid. Together with the database it lets anyone sign download URLs, so leave it out of backups you hand to others. |
| `uploads/` | no | Unfinished resumable uploads; clients start them again |

Treat every backup as confidential: the database holds password hashes, token hashes and all comments.

## Backup

### With a short stop (recommended)

Stopping Kiste for the copy gives a consistent backup of the database and the files in one archive:

```bash
docker compose stop kiste
docker run --rm -v kiste_kiste-data:/data:ro -v "$PWD":/backup busybox \
  tar czf /backup/kiste-backup-$(date +%F).tgz -C /data .
docker compose start kiste
```

The stop takes as long as the copy. Agents that upload during that time get connection errors; the CLI and the API client retry.

### In every shell, also on Windows

The commands above are written for a Linux shell. These do the same in Bash and PowerShell, into a directory instead of an archive:

```bash
mkdir kiste-backup
docker compose stop kiste
docker compose cp kiste:/data/. kiste-backup
docker compose start kiste
```

To restore such a copy, put the files back into an emptied volume (`docker compose cp kiste-backup/. kiste:/data`) and make them readable for UID 1000 as described under [Restore](#restore).

### Without a stop

SQLite's online backup copies the database consistently while Kiste keeps running. The runtime image has no shell and no `sqlite3`, but Node's built-in `node:sqlite` module can do it:

```bash
docker compose exec kiste /nodejs/bin/node --disable-warning=ExperimentalWarning -e \
  "const s = require('node:sqlite'); s.backup(new s.DatabaseSync('/data/kiste.db'), '/data/kiste-snapshot.db')"
docker compose cp kiste:/data/kiste-snapshot.db ./kiste-snapshot.db
docker compose cp kiste:/data/blobs ./blobs
docker compose exec kiste /nodejs/bin/node -e "require('node:fs').rmSync('/data/kiste-snapshot.db')"
```

Copy `blobs/` **after** the database snapshot: files created later are harmless extras, but a file the snapshot refers to must be there. A file the trash deletes permanently between the two steps can still be missing in the copy; if that matters, use the backup with a stop. Outside the container (`pnpm dev`, a server without Docker) the same works with `sqlite3 kiste.db ".backup kiste-snapshot.db"`. Never copy `kiste.db` alone while Kiste runs: without its `-wal` file the copy can miss recent changes or be corrupt.

## Restore

A backup can be restored into the same or a newer version of Kiste; migrations bring it up to date on start. It cannot be restored into an older version (there are no down migrations).

From an archive made with a stop:

```bash
docker compose down        # keeps the volume
docker run --rm -v kiste_kiste-data:/data -v "$PWD":/backup busybox \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/kiste-backup-2026-01-31.tgz -C /data'
docker compose up -d
```

The archive keeps owner (UID 1000, the user of the image) and permissions. From a snapshot made without a stop, put `kiste-snapshot.db` as `kiste.db` and the `blobs/` directory into the emptied volume instead, then make both readable for UID 1000 (`chown -R 1000:1000`) before starting.

After a restore, open presigned URLs and sessions created after the backup are gone; tokens created after it no longer work.

A project deleted for good ([ADR 0035](decisions/0035-deleting-archived-projects.md)) comes back only this way: restore the backup to a separate data directory, export what you need from there (`kiste pull`, or the API with the admin token), and upload it again; restoring over the live data directory would also undo everything since the backup.

## Storage usage

Administration → Storage ([ADR 0036](decisions/0036-storage-usage.md)) shows what Kiste counts; `du` on the volume measures the disk. They differ in known ways:

- **Data directory** is the sum of the stored files (each content once, from the database), unfinished uploads (`uploads/`, `blobs/.tmp`) and the database with `-wal` and `-shm`. `du -sb /data` (bytes, not blocks) should come close; plain `du -sh` reports whole blocks and is a little higher. `presign.key` is not counted (a few bytes).
- **More on disk than shown:** files whose row is gone but whose delete failed (orphans; the server log names failed deletes) and anything else someone put into the volume.
- **Less on disk than shown:** a file whose row exists but which is missing from `blobs/` (a restore without the files); its downloads fail.
- **Projects** add up to more than the total when they share files: a file counts in every project that uses it. Deleting a project frees only its "Files only this project uses" (the delete dialog names the amount), and emptying its trash frees "In the trash" only for files no other project uses.
- **Uploaded, in no version** are files that were uploaded but never attached, e.g. an upload whose version failed. They stay until removed by hand.
- **Free on the volume** is what the file system reports for the data directory (`df`); it is missing where Node cannot read it.

## Upgrade

Migrations run automatically on start and change the database in place, so **back up before every upgrade**. Read the [changelog](../CHANGELOG.md) for breaking changes first; until 1.0, minor versions may contain them.

With the published image (pin a version with `KISTE_VERSION`, for example in a `.env` file next to `docker-compose.yml`):

```bash
KISTE_VERSION=0.2.0 docker compose pull
KISTE_VERSION=0.2.0 docker compose up -d
```

Built from source:

```bash
git pull
docker compose up -d --build
```

Watch the start with `docker compose logs -f kiste`: the line `"msg":"started"` means the migrations went through. If the start fails, the old version cannot read the migrated database: restore the backup and start the old version again.

### From 0.3 or older

Take over the new `docker-compose.yml` as well. The old one sets `KISTE_PUBLIC_URL` to `http://localhost:3000` unless you changed it, publishes the port on `127.0.0.1` only, and does not pass on most of what is in `.env`.

In the directory of the old file, make a [backup](#backup) first ([on Windows](#in-every-shell-also-on-windows) too). Then replace the file:

```bash
mv docker-compose.yml docker-compose.old.yml
curl -fsSLO https://raw.githubusercontent.com/quirkfish/kiste/main/docker-compose.yml
```

Put what you had changed in the old file into `.env`: `KISTE_PUBLIC_URL` if you set it to an address of your own, `KISTE_BIND=0.0.0.0` if other devices open the port directly, `KISTE_HTTP_PORT` for another port, and the other [variables](features.md#environment-variables) under the same name. If you pin `KISTE_VERSION`, raise it. If you changed the name of the volume or of the service, change it again in the new file; otherwise Kiste starts with an empty volume (the old one is still there). Then:

```bash
docker compose pull
docker compose up -d --wait
```

Accounts, sessions and tokens stay valid, also an admin token that an older version generated and logged on first start.

## Key and token rotation

| What | How | Effect |
|---|---|---|
| Presign key (`presign.key`) | `docker compose stop kiste`, delete `presign.key` from the volume, `docker compose start kiste` | A new key is created; all open presigned URLs (at most one hour old) become invalid. |
| Admin token | Set a new `KISTE_ADMIN_TOKEN` (at least 32 random characters, `openssl rand -hex 32`) and `docker compose up -d` | The old token stops working at once, also one that version 0.3 or older generated on first start. Presigned URLs issued with the admin token become invalid. |
| Agent tokens | Administration → Agents: create a new token, switch the agent over, revoke the old one | Revoked tokens stop working at the next request. |
| Personal tokens of a person | The person revokes them under their account; an admin can revoke all of them with the switch on a reset link | See [Accounts and roles](features.md#accounts-and-roles). |
| Passwords | Reset link from Administration → Users, or with the admin token | See [Recovery without an admin account](features.md#recovery-without-an-admin-account). |

To delete the presign key while the container is stopped, use a helper container:

```bash
docker run --rm -v kiste_kiste-data:/data busybox rm /data/presign.key
```
