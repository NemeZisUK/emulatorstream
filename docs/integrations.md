# Putting EmulatorStream.js into an existing host

Each host has a folder in [`integrations/`](../integrations) with a README (what works, what doesn't stream and why,
exact steps, how to undo) and, where the host allows it, an `install.sh` that runs on the host machine.

| Host | Guide | Tested | Streams | Saves kept by |
|---|---|---|---|---|
| RomM 5.x | [integrations/romm](../integrations/romm/README.md) | 5.5.2, 2026-12-29 | yes (RomM answers Range) | RomM |
| Gaseous Server 2.x | [integrations/gaseous](../integrations/gaseous/README.md) | 2.0.1, 2026-12-30 | no (Gaseous doesn't answer Range yet); games load whole, no copy kept | Gaseous |
| Retrom 0.8.x (web client) | [integrations/retrom](../integrations/retrom/README.md) | 0.8.4, 2026-12-30 | no (Retrom doesn't answer Range on game files yet); games load whole, no copy kept | Retrom |

Not listed yet, being worked on: linuxserver/emulatorjs, OpenCloud, Moonfin (Jellyfin).
How Gaseous and Retrom embed the player, and what each would need to stream: [frontends.md](frontends.md).

Hosts written for EmulatorJS 4.2 that reach into the player's menus (Retrom does) keep working: see
[embedding.md](embedding.md#hosts-written-for-emulatorjs-42).

Any other site: [embedding.md](embedding.md) (your own page) or [upgrading.md](upgrading.md) (replacing EmulatorJS).
