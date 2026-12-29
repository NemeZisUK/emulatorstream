# Putting EmulatorStream.js into an existing host

Each host has a folder in [`integrations/`](../integrations) with a README (what works, what doesn't stream and why,
exact steps, how to undo) and, where the host allows it, an `install.sh` that runs on the host machine.

| Host | Guide | Tested | Streams | Saves kept by |
|---|---|---|---|---|
| RomM 5.x | [integrations/romm](../integrations/romm/README.md) | 5.5.2, 2026-12-29 | yes (RomM answers Range) | RomM |

Not listed yet, being worked on: Gaseous Server, Retrom, linuxserver/emulatorjs, OpenCloud, Moonfin (Jellyfin).
Source-read notes on Gaseous and Retrom: [frontends.md](frontends.md).

Any other site: [embedding.md](embedding.md) (your own page) or [upgrading.md](upgrading.md) (replacing EmulatorJS).
