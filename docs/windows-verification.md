# Rust verification on Windows

Run unattended Rust server checks in Docker with disposable databases. Publish host-facing ports on `127.0.0.1`, for example `-p 127.0.0.1:48083:3000`. Keep Postgres on the container network when only the application needs it. Windows Firewall can prompt whenever a new native executable path opens a listener. Keep the existing firewall settings.

For attended browser checks, run [`scripts/start-dev.ps1`](../scripts/start-dev.ps1). The [development Compose stack](../compose.yaml) publishes Vite on loopback and keeps Rust and Postgres on its internal network. Inspect the port mappings with `docker compose config --no-interpolate`. For a disposable production-image check, publish the image on loopback and run `npm run verify:live -- --origin http://127.0.0.1:48083` while the image is running. It checks the public asset generation and anonymous endpoints. Verify the deployed commit separately through Railway when checking a release.

Unit tests that need no server listener can run natively. Set `CARGO_TARGET_DIR` to an isolated directory and use the locked crate manifest. Database-backed tests need a migrated, disposable PostgreSQL 17 fixture. Follow the [native CI job](../.github/workflows/ci.yml) and [Rust architecture audit](rust-architecture-audit.md) for the fixture setup.

For Windows-only listener tests, use a native loopback bind when the target supports it. Start a freshly built executable during an attended run and confirm it opens without a firewall prompt. Verify its actual bind with `Get-NetTCPConnection -State Listen -OwningProcess <PID>`. The Wartaq web executable currently binds to `0.0.0.0` and needs an attended host-native run. Record any Windows-only coverage that remains pending.

After verification, stop the processes and remove the task's containers. Omit `-v` when bringing down the stack, then verify the task's containers are gone and its named volumes remain with `docker ps -a` and `docker volume ls`.
