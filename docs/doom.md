# Doom engine games

The `doom` system runs Doom, Doom II, Final Doom (TNT, Plutonia), Heretic, Hexen, Strife, Chex Quest and their
add-ons. No game data is shipped: players bring their own IWADs (or use Freedoom).

## Cores

| Core | Default | Runs | Needs |
|---|---|---|---|
| `uzdoom` (UZDoom 5.0.5, GZDoom's successor, our own libretro layer) | yes | everything below plus Strife, full Hexen, `.pk3`/`.ipk3`, ZScript, DECORATE, ACS, UDMF and Hexen-format maps, MAPINFO/ZMAPINFO/GAMEINFO, DEHACKED | threads + WebGL 2 (cross-origin isolated page, see [cross-origin-isolation.md](cross-origin-isolation.md)) |
| `prboom` | no | Doom, Doom II, Final Doom, Heretic, Hexen (as far as PrBoom goes), Boom/MBF add-ons, `.deh` | nothing special, light |

A page picks the core with `EJS_core = "uzdoom"` or `"prboom"`; `EJS_core = "doom"` gives UZDoom. Players can switch
in Settings → Core.

## Files

- **Full games:** an IWAD (`DOOM2.WAD`, `HEXEN.WAD`, `STRIFE1.WAD`…), a zip holding one, or a disc image.
- **Add-ons (PWADs):** a `.wad`, `.pk3`, or a zip with the add-on and its `.txt`/`.deh`. The player works out which
  IWAD it needs (GAMEINFO, the idgames `.txt`, map names, monsters, textures) and loads only that IWAD. Hosts list
  their IWADs once with `EJS_doomIwads` ([embedding.md](embedding.md) §3.21) or give one through `EJS_biosUrl`.
  Under RomM nothing needs setting: the player uses the platform's firmware `.wad` files, then the full games on
  the same platform (a `.wad` IWAD or a zip holding one, such as Doom II next to No Rest for the Living). Sites made
  with `static-site.mjs` or the reference server do the same with the IWADs in the library's Doom folder
  ([static-site.md](static-site.md)), and so does linuxserver/emulatorjs with the full games in the add-on's game
  list. Gaseous and Retrom can't (no `Range`, see their READMEs): there, zip an add-on together with its IWAD.
  Without the right IWAD the player stops with "IWAD missing".
- **Load order:** files in a zip load in archive order; a `.m3u` (IWAD first, then PWADs and `.deh`) sets it by hand.

## Controls (UZDoom)

UZDoom's own default binds, all rebindable in its Options → Customize Controls menu:

| Pad | Action | Keyboard / mouse |
|---|---|---|
| Left stick | move / strafe | W A S D |
| Right stick | turn / look up and down | mouse |
| RT | fire | left mouse button |
| LT | alt fire | right mouse button |
| A (bottom) | use / OK | E |
| B (right) | crouch (toggle) / back | X (toggle), Ctrl (hold) |
| X (left) | reload | R |
| Y (top) | jump | Space |
| LB / RB | previous / next weapon | mouse wheel, 1-9 / 0 slots |
| R3 | zoom | middle mouse button |
| D-pad up / down | weapon slot 1 / use item | 1 / Enter |
| D-pad left / right | previous / next item | [ / ] |
| Start / Back | menu / map | Esc / Tab |
| | run (always run is on) / toggle always run | Shift / Caps Lock |
| | console, quick save, quick load | ` / F6 / F9 |

Free look is on, and always run is on (core option). The keyboard and mouse go straight to the core, so the
player's own keyboard-to-pad mapping is off for UZDoom. PrBoom's modern controls (no vertical look) are in
[controls.md](controls.md).

## Core options (UZDoom)

Resolution (640×360 to 1920×1200, default 1280×720), renderer (hardware or classic software), texture filtering,
music sound card (see below), always run. All apply while playing. UZDoom's own menu settings are kept in its
`uzdoom.ini`, saved when a menu closes.

## Music

The **Music sound card** option picks how MIDI/MUS music sounds:

| Option | What it is |
|---|---|
| **Sound Blaster 16** (default) | One OPL3 chip (Nuked OPL3) playing the game's own GENMIDI instruments with the DMX driver's volume curve and hard left/centre/right panning, like the DOS games on an SB16. Games without GENMIDI use the DMX (Bobby Prince v2) bank. |
| Sound Blaster 16 (richer 4-op FM bank) | Two OPL3 chips with the DMXOPL3 4-op bank (Sneakernets): Doom's tunes re-voiced for OPL3. |
| AdLib | One OPL2 chip (MAME OPL2), mono, game's own instruments. |
| **Sound Blaster AWE32** | FluidSynth with reverb + chorus on, every channel starting at the GS/AWE32 reverb send (40). Uses a Creative/AWE-named sound font first (names with `awe`, `emu8`, `creative`, `1mgm`, `synthgm`, `gmgsmt`, `mbgm`), else any of yours, else TimGM6mb. |
| Sound font (dry) | FluidSynth without effects. |
| libOPN | Yamaha OPN2 (Mega Drive style) FM. |

The built-in sound font is **TimGM6mb** (GPL-2, Tim Brechbill, about 6 MB, inside `uzdoom-assets.zip`). No Creative
sound font is shipped: for the real AWE32 sound, use the GM sound font from your own AWE32 / Sound Blaster driver
disks. Give a sound font (`.sf2`/`.sf3`) the same way as an IWAD (`EJS_biosUrl` or host firmware): the player copies
it to `uzdoom/soundfonts/`. A sound font option with no font at all plays the Sound Blaster 16 instead. UZDoom's own
`uzdoom.sf2` is not shipped (unclear licence). Recorded music and sounds in add-ons and music packs (OGG Vorbis,
Opus, FLAC, WAV, MP3) and tracker music (MOD, S3M, XM, IT) play as normal: the core has libsndfile and mpg123 built in.

## Music packs

Fan-made replacement soundtracks (recorded OGG/MP3 tracks in a `.pk3` or `.wad`) work with UZDoom, for example
from ModDB: *DOOM (2016) and DOOM Eternal OST for Classic DOOM*, *Ultimate Music Pack* (Doom Metal), *DOOM Ultimate
Music Pack* and *Doom Metal Soundtrack – Smoosh Edition* (its "Main" pk3). None are shipped: the music belongs to its
artists, so download the packs yourself for your own site.

If you own **Doom + Doom II** (the 2024 release), its `rerelease/extras.wad` holds Andrew Hulshult's **IDKFA**
soundtrack and **Roland SC-55** recordings of the original music. Turn them into two packs from your own copy:

```
node tools/emulatorstream/doom-extras-music.mjs "<game folder>/rerelease/extras.wad" data/local/doom-music/extras
```

It follows the file's `TRAKINFO` list, so every Doom and Doom II track gets its recording (tracks the game reuses
share one copy), writes `idkfa.wad` and `sc55.wad`, and prints their `packs.json` entries.

The site lists its packs once and the player offers them for every Doom game (**Settings → Music Pack**, applies at
the next start; the choice is kept for all games). The chosen pack's file for the game is streamed by Range, so only
the tracks that play are fetched, and loaded after the game's own files. TNT and Plutonia use the pack's Doom II
file when it has none of their own. Packs are skipped on PrBoom.

Put the packs and a `packs.json` in `data/local/doom-music/` (updates of the player never touch `data/local/`), or
give the list with `EJS_doomMusicPacks` (the same object, or its URL). File paths are relative to the list:

```json
{
  "default": "eternal",
  "packs": [
    { "id": "eternal", "name": "DOOM (2016) + Eternal OST",
      "files": { "doom": "eternal/TheUltimateDoom_DOOM(2016)_OST.pk3",
                 "doom2": "eternal/DOOMIIHellOnEarth_DOOMEternal_OST.pk3" } },
    { "id": "metal", "name": "Doom Metal (Ultimate Music Pack)",
      "files": { "doom": "metal/DOOMMETALMODIFIED.wad", "doom2": "metal/DOOMMETALMODIFIED.wad",
                 "tnt": "metal/TNTMETAL.pk3", "plutonia": "metal/PLUTONIAMETAL.pk3" } }
  ]
}
```

`default` is the pack used until the player picks another (leave it out for "off"). Game kinds: `doom`, `doom2`,
`tnt`, `plutonia`. The server must answer Range requests for the pack files (RomM, the reference server and any
static web server do); `EJS_doomMusicPacks = false` turns the list off.

## Saves

UZDoom saves in-game only (no save states): `UZDoom/uzdoom/savegames/*.zds` in the game's save folder, with its
config in `UZDoom/uzdoom/`. Hosts that sync one save file (RomM) get every `.zds` bundled into it, the same way as
PrBoom's `.dsg` slots ([saves.md](saves.md), [romm.md](romm.md)).

## Limits

- UZDoom needs WebGL 2 and threads; on a page without cross-origin isolation, use PrBoom.
- No save states, no rewind, no netplay.
- Vanilla demos don't play back in UZDoom (use PrBoom for those).
- The status bar is the game's own 4:3 one; on a wide screen its sides show the game's border flat (brown in Doom,
  green rock in Doom II). UZDoom's widescreen status bar graphics are made from the commercial games' art, so they
  aren't shipped.
- Speed depends on the GPU: the hardware renderer is the fast one; the software renderer at high resolutions is slow.
