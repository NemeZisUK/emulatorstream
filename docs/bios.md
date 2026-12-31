# BIOS files

EmulatorStream.js ships **no commercial BIOS files**. Some systems need one (PlayStation with Beetle, Mega CD, PC Engine
CD, PC-FX, 3DO, Neo Geo CD, CD-i, Amiga CD32/CDTV, X68000, Intellivision, ColecoVision); the player or the site supplies
it. Where a free, open-source replacement exists it is shipped and used when no real BIOS is given (see
[Free BIOS files](#free-bios-files)).

## Giving the BIOS

- `EJS_biosUrl = "https://…/scph5502.bin"`: one file, or a zip holding several (it is unpacked, apart from MAME-style
  BIOS sets such as `cdimono1.zip`, which stay zipped).
- `EJS_biosUrl = ["…/kick40060.CD32", "…/kick40060.CD32.ext"]`: a list of files and/or zips.
- In a manifest: files with `"role": "bios"` (see streaming-protocol.md).

BIOS files are fetched like game files: never stored in IndexedDB or the HTTP cache.

## What the player does with them

Before the game starts, every BIOS file is identified by its **md5** against the table below (from libretro's core
information files and libretro-database `System.dat`):

1. **Known dump**: it gets the file name the core reads, whatever it was called (`eu_mcd1_9210.bin` becomes
   `bios_CD_E.bin`, `Kickstart v3.1 r40.60 (1993)(Commodore)(CD32).rom` becomes `kick40060.CD32`). Dumps with a
   512-byte copier header (some PC Engine system cards) are recognised too.
2. **Recognised by its contents**: Atari TOS/EmuTOS images (any version or language) become `tos.img`.
3. **Stand-ins**: when a slot is still empty, a copy of another accepted dump fills it. Example: with only a European
   PS1 BIOS, Beetle also gets it as `scph5500.bin`/`scph5501.bin`, so Japanese and US discs still boot. With only
   System Card 1 or 2, PC Engine CD gets it as `syscard3.pce`.
4. **Unknown file**: on cores with one main BIOS (PS1, PC-FX, Saturn, 3DO, Neo Geo CD, CD-i, Atari ST,
   ColecoVision) it is tried under that name, with the notice *"BIOS not recognised, trying it anyway"*. Anywhere else
   it keeps its own name.
5. **Free BIOS**: if a needed BIOS is still missing and a free one is shipped for the core, it is fetched from
   `data/bios/`, checked against its pinned md5 and used, with the notice *"No BIOS given, using the free …"*.
6. **Missing**: if the game can't run without a BIOS that isn't there, it stops before starting with
   **"BIOS missing"** and the file names it needs, plus a **Which BIOS files?** button that opens the BIOS panel with
   each file's known md5s and a **Copy list** button (the console lists them too). Cores that can run without one
   (HLE/built-in) start with that instead.

The result is available as `EJS_emulator.biosInfo()` (status `real` / `unverified` / `free` / `builtin` / `none` / `missing`,
a one-line `summary`, the `region` check, plus each file, where it went and why) and as the `bios` event.
`EJS_biosCheck = false` turns all of this off (files are written exactly as named, like upstream EmulatorJS).

Region note: Mega CD BIOS files are region-locked, so no stand-ins there: a US disc needs `bios_CD_U.bin`.

## BIOS panel

Settings → **BIOS** gives the one-line summary, **BIOS details…** and, where the core has the option, **BIOS to use**.
The panel (also `EJS_emulator.biosPanel()`) lists:

| Row | Shows |
|---|---|
| System / Emulator | The system and core the BIOS rules come from |
| BIOS in use | The summary, green (real/free), amber (unrecognised), red (missing) |
| One row per file in use | Name the core reads, the dump (*PS1 BIOS v3.0 (USA)*), *verified* / *recognised dump, renamed* / *stand-in from another region* / *not in the BIOS list, trying it* / *free replacement*, the file it came from and its md5 |
| Region | When the game's region has no BIOS of its own (below) |
| Needed (missing only) | Each file the game needs with every known md5, and whether it needs all of them or one |
| Not used | Files given that no slot took |
| BIOS choice | *Real BIOS when given* / *Built-in (HLE)* for cores with that option |

**Region check.** The game's region comes from the tags in its file name (`(Europe)`, `(USA, Europe)`, `(Japan)`,
GoodTools `(E)` / `(JUE)`, `(World)` = all) or `EJS_gameRegion`. If the region slot for it is empty, or only filled by
another region's BIOS standing in, the player warns at start (*"This looks like a European game but no European BIOS
was given (scph5502.bin). Using PS1 BIOS v3.0 (USA) instead…"*). Checked for PlayStation, Mega CD discs and Master
System `.sms` files; nothing is checked when the core runs on its built-in BIOS.

**Built-in instead of real.** `pcsx_rearmed` (`pcsx_rearmed_bios` = `HLE`), `yabause` (`yabause_force_hle_bios` =
`enabled`) and `mgba` (`mgba_use_bios` = `OFF`) can ignore a real BIOS. The panel button / menu row sets that option
for the next start, and `biosInfo()` then reports `builtin` with `forced: true` and the given files as `ignored`.
`EJS_defaultOptions` can set the same option for a whole site.

## Free BIOS files

A real BIOS always wins; the free one is only the fallback. Files, licences and hashes: `data/bios/README.md`.

| System | Without a real BIOS |
|---|---|
| Atari ST/STE/TT/Falcon (`hatari`) | **EmuTOS 1.4** (GPL-2.0-or-later), shipped as `data/bios/emutos/etos1024k.img` |
| Amiga (`puae`) | AROS Kickstart replacement built into the core (not for CD32/CDTV) |
| MSX (`bluemsx`) | **C-BIOS 0.29a** (BSD-2-Clause) packed into the core: cartridges (`.rom/.mx1/.mx2`) and tapes (`.cas`). Disk games (`.dsk/.m3u`) need the real MSX2+ set (C-BIOS has no disk ROM). The real set is only used when all 8 files are there; otherwise cartridges run on C-BIOS. Some cartridges (e.g. disk-to-ROM conversions that call BASIC/BIOS internals) only run on the real BIOS |
| PlayStation (`pcsx_rearmed`) | HLE BIOS built into the core |
| Saturn (`yabause`) | HLE BIOS built into the core (`yabasanshiro` needs a real BIOS) |
| GBA (`mgba`), Nintendo DS (`melonds`, `desmume`) | free BIOS/HLE built into the core |

No free replacement exists for Mega CD, PC Engine CD, PC-FX, 3DO, Neo Geo CD, CD-i, X68000, Intellivision or
ColecoVision, or for PlayStation with Beetle (`mednafen_psx_hw`) or Saturn with YabaSanshiro yet.

- `EJS_freeBios = false`: never use the shipped free BIOS files ("BIOS missing" instead).
- `EJS_paths = { "etos1024k.img": "https://…" }`: serve a free BIOS file from somewhere else (still md5-checked).
- The free files are part of the player (like the cores), so normal HTTP caching applies to them.

## Per core

Generated by `node tools/emulatorstream/bios-doc.mjs`.

### PlayStation (`pcsx_rearmed`)

Needed: no. Without a BIOS: HLE BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `scph5500.bin` | PS1 BIOS v1.0 (Japan) `239665b1a3dade1b5a52c06338011044`<br>PS1 BIOS v1.1 (Japan) `849515939161e62f6b866f6853006780`<br>PS1 BIOS v2.1 (Japan) `cba733ceeff5aef5c32254f1d617fa62`<br>PS1 BIOS v2.2 (Japan) `eb201d2d98251a598af467d4347bb62f`<br>PS1 BIOS v3.0 (Japan) `8dd7d5296a650fac7319bce665a6a53c`<br>PS one BIOS v4.3 (Japan) `8abc1b549a4a80954addc48ef02c4521`<br>_if none of these: a copy of scph1001.bin, scph1002.bin, scph5501.bin, scph5502.bin, scph7001.bin, scph7502.bin, scph101.bin, scph102A.bin, scph102B.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `scph5501.bin` | PS1 BIOS v2.2 (USA) `924e392ed05558ffdb115408c263dccf`<br>PS1 BIOS v3.0 (USA) `490f666e1afb15b7362b406ed1cea246`<br>PS1 BIOS v4.1 (USA) `1e68c231d0896b7eadcad1d7d8e76129`<br>PS one BIOS v4.5 (USA) `6e3735ff4c7dc899ee98981385f6f3d0`<br>_if none of these: a copy of scph1000.bin, scph1002.bin, scph3000.bin, scph3500.bin, scph5000.bin, scph5500.bin, scph5502.bin, scph7502.bin, scph100.bin, scph102A.bin, scph102B.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `scph5502.bin` | PS1 BIOS v2.0 (Europe) `54847e693405ffeb0359c6287434cbef`<br>PS1 BIOS v3.0 (Europe) `32736f17079d0b2b7024407c39bd3050`<br>PS1 BIOS v4.1 (Europe) `b9d9a0286c33dc6b7237bb13cd46fdee`<br>PS one BIOS v4.4 (Europe) `b10f5e0e3d9eb60e5159690680b1e774`<br>PS one BIOS v4.5 (Europe) `de93caec13d1a141a40a79f5c86168d6`<br>_if none of these: a copy of scph1000.bin, scph1001.bin, scph3000.bin, scph3500.bin, scph5000.bin, scph5500.bin, scph5501.bin, scph7001.bin, scph100.bin, scph101.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `psxonpsp660.bin` | PS1 BIOS from PSP 6.60 `c53ca5908936d412331790f4426c6c33` |
| `ps1_rom.bin` | PS1 BIOS from PS3 `81bbe60ba7a3d1cea1d48c14cbcc647b` |

A file that matches nothing above is tried as `scph5501.bin`.

### PlayStation (`mednafen_psx_hw`)

Needed: one of scph5500.bin, scph5501.bin, scph5502.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `scph5500.bin` | PS1 BIOS v1.0 (Japan) `239665b1a3dade1b5a52c06338011044`<br>PS1 BIOS v1.1 (Japan) `849515939161e62f6b866f6853006780`<br>PS1 BIOS v2.1 (Japan) `cba733ceeff5aef5c32254f1d617fa62`<br>PS1 BIOS v2.2 (Japan) `eb201d2d98251a598af467d4347bb62f`<br>PS1 BIOS v3.0 (Japan) `8dd7d5296a650fac7319bce665a6a53c`<br>PS one BIOS v4.3 (Japan) `8abc1b549a4a80954addc48ef02c4521`<br>_if none of these: a copy of scph1001.bin, scph1002.bin, scph5501.bin, scph5502.bin, scph7001.bin, scph7502.bin, scph101.bin, scph102A.bin, scph102B.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `scph5501.bin` | PS1 BIOS v2.2 (USA) `924e392ed05558ffdb115408c263dccf`<br>PS1 BIOS v3.0 (USA) `490f666e1afb15b7362b406ed1cea246`<br>PS1 BIOS v4.1 (USA) `1e68c231d0896b7eadcad1d7d8e76129`<br>PS one BIOS v4.5 (USA) `6e3735ff4c7dc899ee98981385f6f3d0`<br>_if none of these: a copy of scph1000.bin, scph1002.bin, scph3000.bin, scph3500.bin, scph5000.bin, scph5500.bin, scph5502.bin, scph7502.bin, scph100.bin, scph102A.bin, scph102B.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `scph5502.bin` | PS1 BIOS v2.0 (Europe) `54847e693405ffeb0359c6287434cbef`<br>PS1 BIOS v3.0 (Europe) `32736f17079d0b2b7024407c39bd3050`<br>PS1 BIOS v4.1 (Europe) `b9d9a0286c33dc6b7237bb13cd46fdee`<br>PS one BIOS v4.4 (Europe) `b10f5e0e3d9eb60e5159690680b1e774`<br>PS one BIOS v4.5 (Europe) `de93caec13d1a141a40a79f5c86168d6`<br>_if none of these: a copy of scph1000.bin, scph1001.bin, scph3000.bin, scph3500.bin, scph5000.bin, scph5500.bin, scph5501.bin, scph7001.bin, scph100.bin, scph101.bin, psxonpsp660.bin, ps1_rom.bin_ |
| `psxonpsp660.bin` | PS1 BIOS from PSP 6.60 `c53ca5908936d412331790f4426c6c33` |
| `ps1_rom.bin` | PS1 BIOS from PS3 `81bbe60ba7a3d1cea1d48c14cbcc647b` |

A file that matches nothing above is tried as `scph5501.bin`.

### Sega Mega Drive / Mega CD / Master System / Game Gear (`genesis_plus_gx`, `genesis_plus_gx_wide`)

Needed: disc games: one of bios_CD_E.bin, bios_CD_U.bin, bios_CD_J.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `bios_CD_E.bin` | Mega CD BIOS (Europe) `e66fa1dc5820d254611fdcdba0662372` |
| `bios_CD_U.bin` | Sega CD BIOS (USA) `2efd74e3232ff260e371b99f84024f7f` |
| `bios_CD_J.bin` | Mega CD BIOS (Japan) `278a9397d192149e84e820ac621a8edd` |
| `bios_MD.bin` | Mega Drive TMSS startup ROM `d3293ebaaa7f4eb2a6766b68a0fb4609` |
| `bios_E.sms` | Master System BIOS (Europe/USA) `840481177270d5642a14ca71ee72844c` |
| `bios_U.sms` | Master System BIOS (Europe/USA) `840481177270d5642a14ca71ee72844c` |
| `bios_J.sms` | Master System BIOS (Japan) `24a519c53f67b00640d0048ef7089105` |
| `bios.gg` | Game Gear BIOS `672e104c3be3a238301aceffc3b23fd6` |

### Sega Mega CD / 32X (`picodrive`)

Needed: disc games: one of bios_CD_E.bin, bios_CD_U.bin, bios_CD_J.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `bios_CD_E.bin` | Mega CD BIOS (Europe) `e66fa1dc5820d254611fdcdba0662372` |
| `bios_CD_U.bin` | Sega CD BIOS (USA) `2efd74e3232ff260e371b99f84024f7f` |
| `bios_CD_J.bin` | Mega CD BIOS (Japan) `278a9397d192149e84e820ac621a8edd` |

### PC Engine CD (`mednafen_pce`)

Needed: disc games: syscard3.pce.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `syscard3.pce` | Super CD-ROM2 System Card v3.0 `38179df8f4ac870017db21ebcbf53114`<br>TurboGrafx CD Super System Card v3.0 `0754f903b52e3b3342202bdafb13efa5`<br>_if none of these: a copy of syscard2.pce, syscard2u.pce, syscard1.pce_ |
| `syscard2.pce` | CD-ROM2 System Card v2.x `3cdd6614a918616bfc41c862e889dd79`<br>TurboGrafx CD System Card v2.x `94279f315e8b52904f65ab3108542afe` |
| `syscard1.pce` | CD-ROM2 System Card v1.x `2b7ccb3d86baa18f6402c176f3065082` |
| `gexpress.pce` | Game Express CD Card `6d2cb14fc3e1f65ceb135633d1694122` |

### PC-FX (`mednafen_pcfx`)

Needed: pcfx.rom.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `pcfx.rom` | PC-FX BIOS v1.00 `08e36edbea28a017f79f8d4f7ff9b6d7`<br>PC-FX BIOS v1.01 `e2fb7c7220e3a7838c2dd7e401a7f3d8` |

A file that matches nothing above is tried as `pcfx.rom`.

### Sega Saturn (`yabause`)

Needed: no. Without a BIOS: HLE BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `saturn_bios.bin` | Saturn BIOS `af5828fdff51384f99b3c4926be27762`<br>Saturn BIOS v1.00 (USA/Europe) `3240872c70984b6cbfda1586cab68dbe`<br>Saturn BIOS (Japan) `cb2cebc1b6e573b7c44523d037edcd45`<br>Saturn BIOS v1.01 (Japan) `85ec9ca47d8f6807718151cbcca8b964` |

A file that matches nothing above is tried as `saturn_bios.bin`.

### Sega Saturn (`yabasanshiro`)

Needed: saturn_bios.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `saturn_bios.bin` | Saturn BIOS `af5828fdff51384f99b3c4926be27762`<br>Saturn BIOS v1.00 (USA/Europe) `3240872c70984b6cbfda1586cab68dbe`<br>Saturn BIOS (Japan) `cb2cebc1b6e573b7c44523d037edcd45`<br>Saturn BIOS v1.01 (Japan) `85ec9ca47d8f6807718151cbcca8b964` |

A file that matches nothing above is tried as `saturn_bios.bin`.

### 3DO (`opera`)

Needed: one of panafz1.bin, panafz10.bin, panafz10-norsa.bin, panafz10e-anvil.bin, panafz10e-anvil-norsa.bin, goldstar.bin, sanyotry.bin, 3do_arcade_saot.bin, panafz1j.bin, panafz1j-norsa.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `panafz1.bin` | Panasonic FZ-1 BIOS `f47264dd47fe30f73ab3c010015c155b` |
| `panafz10.bin` | Panasonic FZ-10 BIOS `51f2f43ae2f3508a14d9f56597e2d3ce` |
| `panafz10-norsa.bin` | Panasonic FZ-10 BIOS (no encryption check) `1477bda80dc33731a65468c1f5bcbee9` |
| `panafz10e-anvil.bin` | Panasonic FZ-10E ANVIL BIOS `a48e6746bd7edec0f40cff078f0bb19f` |
| `panafz10e-anvil-norsa.bin` | Panasonic FZ-10E ANVIL BIOS (no encryption check) `cf11bbb5a16d7af9875cca9de9a15e09` |
| `goldstar.bin` | Goldstar GDO-101M BIOS `8639fd5e549bd6238cfee79e3e749114` |
| `sanyotry.bin` | Sanyo Try IMP-21J BIOS `35fa1a1ebaaeea286dc5cd15487c13ea` |
| `3do_arcade_saot.bin` | Shootout At Old Tucson BIOS `8970fc987ab89a7f64da9f8a8c4333ff` |
| `panafz1j.bin` | Panasonic FZ-1J BIOS `a496cfdded3da562759be3561317b605` |
| `panafz1j-norsa.bin` | Panasonic FZ-1J BIOS (no encryption check) `f6c71de7470d16abe4f71b1444883dc8` |
| `panafz1-kanji.bin` | Panasonic FZ-1 Kanji font ROM `b8dc97f778a6245c58e064b0312e8281` |
| `panafz10ja-anvil-kanji.bin` | Panasonic FZ-10JA Kanji font ROM `428577250f43edc902ea239c50d2240d` |
| `panafz1j-kanji.bin` | Panasonic FZ-1J Kanji font ROM `c23fb5d5e6bb1c240d02cf968972be37` |

A file that matches nothing above is tried as `panafz10.bin`.

### Neo Geo CD (`neocd`)

Needed: one of neocd_f.rom, neocd_sf.rom, front-sp1.bin, neocd_t.rom, neocd_st.rom, top-sp1.bin, neocd_z.rom, neocd_sz.rom, neocd.bin, uni-bioscd.rom.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `neocd/neocd_f.rom` | Neo Geo CD front loader BIOS `8834880c33164ccbe6476b559f3e37de` |
| `neocd/neocd_sf.rom` | Neo Geo CD front loader BIOS (SMKDAN) `043d76d5f0ef836500700c34faef774d` |
| `neocd/front-sp1.bin` | Neo Geo CD front loader BIOS (MAME) `5c2366f25ff92d71788468ca492ebeca` |
| `neocd/neocd_t.rom` | Neo Geo CD top loader BIOS `de3cf45d227ad44645b22aa83b49f450` |
| `neocd/neocd_st.rom` | Neo Geo CD top loader BIOS (SMKDAN) `f6325a33c6d63ea4b9162a3fa8c32727` |
| `neocd/top-sp1.bin` | Neo Geo CD top loader BIOS (MAME) `122aee210324c72e8a11116e6ef9c0d0` |
| `neocd/neocd_z.rom` | Neo Geo CDZ BIOS `11526d58d4c524daef7d5d677dc6b004` |
| `neocd/neocd_sz.rom` | Neo Geo CDZ BIOS (SMKDAN) `971ee8a36fb72da57aed01758f0a37f5` |
| `neocd/neocd.bin` | Neo Geo CDZ BIOS (MAME) `f39572af7584cb5b3f70ae8cc848aba2` |
| `neocd/uni-bioscd.rom` | Universe BIOS CD 3.2 `08ca8b2dba6662e8024f9e789711c6fc` |
| `neocd/ng-lo.rom` | Neo Geo Y-zoom ROM `e255264d85d5765013b1b2fa8109dd53` |
| `neocd/000-lo.lo` | Neo Geo Y-zoom ROM (MAME) `fc7599f3f871578fe9a0453662d1c966` |

A file that matches nothing above is tried as `neocd/neocd_z.rom`.

### Philips CD-i (`same_cdi`)

Needed: one of cdimono1.zip, cdimono2.zip, cdibios.zip.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `cdimono1.zip` | CD-i Mono-I BIOS set `801c529739b83e1490b897f2d3ffbb3a`<br>CD-i Mono-I BIOS set `c59f92647701428bc453976740eb75cf` |
| `cdimono2.zip` | CD-i Mono-II BIOS set `97aa5f47030cd9fdb679d4fafbb0e332` |
| `cdibios.zip` | any (no hash listed) |

A file that matches nothing above is tried as `cdimono1.zip`.

### Amiga / CDTV / CD32 (`puae`)

Needed: CDTV discs: kick34005.A500 + kick34005.CDTV; disc games: kick40060.CD32 + kick40060.CD32.ext. Without a BIOS: AROS Kickstart.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `kick33180.A500` | Kickstart 1.2 (A500/A2000) `85ad74194e87c08904327de1a9443b7a` |
| `kick34005.A500` | Kickstart 1.3 (A500/A2000/CDTV) `82a21c1890cae844b3df741f2762d48d` |
| `kick37175.A500` | Kickstart 2.04 (A500+) `dc10d7bdd1b6f450773dfb558477c230` |
| `kick37350.A600` | Kickstart 2.05 (A600) `465646c9b6729f77eea5314d1f057951` |
| `kick40063.A600` | Kickstart 3.1 (A600/A2000) `e40a5dfb3d017ba8779faba30cbd1c8e` |
| `kick39106.A1200` | Kickstart 3.0 (A1200) `b7cc148386aa631136f510cd29e42fc3` |
| `kick40068.A1200` | Kickstart 3.1 (A1200) `646773759326fbac3b2311fd8c8793ee` |
| `kick39106.A4000` | Kickstart 3.0 (A4000) `9b8bdd5a3fd32c2a5a6f5b1aefc799a5` |
| `kick40068.A4000` | Kickstart 3.1 (A4000) `9bdedde6a4f33555b4a270c8ca53297d` |
| `kick34005.CDTV` | CDTV extended ROM v1.0 `89da1838a24460e4b93f4f0c5d92d48d` |
| `kick40060.CD32` | CD32 Kickstart 3.1 `5f8924d013dd57a89cf349f4cdedc6b1` |
| `kick40060.CD32.ext` | CD32 extended ROM `bb72565701b1b6faece07d68ea5da639` |

### Sharp X68000 (`px68k`)

Needed: iplrom.dat + cgrom.dat.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `keropi/iplrom.dat` | X68000 IPL ROM `7fd4caabac1d9169e289f0f7bbf71d8e`<br>_if none of these: a copy of iplrom30.dat, iplromxv.dat, iplromco.dat_ |
| `keropi/cgrom.dat` | X68000 character ROM `cb0a5cfcf7247a7eab74bb2716260269` |
| `keropi/iplrom30.dat` | X68030 IPL ROM `f373003710ab4322642f527f567e020a` |

### Atari ST (`hatari`)

Needed: tos.img. Without a BIOS: the free EmuTOS 1.4 shipped in `data/bios/emutos/etos1024k.img`.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `tos.img` | TOS 1.02 (USA) `c1c57ce48e8ee4135885cee9e63a68a2`<br>EmuTOS 1.4 (free, 1024 KiB) `f187a26efd62d040b93e468a21b67b61` |

A file that matches nothing above is tried as `tos.img`.

### MSX (`bluemsx`)

Needed: .dsk games: MSX2P.rom + MSX2PEXT.rom + MSX2PMUS.rom + KANJI.rom + MSXKANJI.rom + PANASONICDISK.rom + XBASIC2.rom + MOONSOUND.rom; .m3u games: MSX2P.rom + MSX2PEXT.rom + MSX2PMUS.rom + KANJI.rom + MSXKANJI.rom + PANASONICDISK.rom + XBASIC2.rom + MOONSOUND.rom. Without a BIOS: C-BIOS 0.29a (free, cartridges and tapes).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `Machines/Shared Roms/MSX2P.rom` | MSX2+ BIOS + BASIC `847cc025ffae665487940ff2639540e5` |
| `Machines/Shared Roms/MSX2PEXT.rom` | MSX2+ sub ROM `7c8243c71d8f143b2531f01afa6a05dc` |
| `Machines/Shared Roms/MSX2PMUS.rom` | MSX-MUSIC (FM-BASIC) ROM `f877f32e6d8687474ac5ee83e40de23b` |
| `Machines/Shared Roms/KANJI.rom` | MSX Kanji font ROM `acf53887c2d2783dc059a9b442c86b90` |
| `Machines/Shared Roms/MSXKANJI.rom` | MSX Kanji BASIC ROM `9dfdebfaa6b547222a40aab8bb2e29f8` |
| `Machines/Shared Roms/PANASONICDISK.rom` | MSX disk ROM (Panasonic) `00aa02b6077de40a0b51d71a3c3e1d5f` |
| `Machines/Shared Roms/XBASIC2.rom` | MSX-BASIC compiler (X-BASIC 2) `0b6120f289336538bc564548109f97c6` |
| `Machines/Shared Roms/MOONSOUND.rom` | Moonsound (YRW801) sample ROM `42af93619160ef2116416f74a6cb12f2` |
| `Machines/Shared Roms/MSX.rom` | MSX1 BIOS + BASIC `364a1a579fe5cb8dba54519bcfcdac0d` |
| `Machines/Shared Roms/MSX2.rom` | MSX2 BIOS + BASIC `ec3a01c91f24fbddcbcab0ad301bc9ef` |
| `Machines/Shared Roms/MSX2EXT.rom` | MSX2 sub ROM `2183c2aff17cf4297bdb496de78c2e8a` |
| `Machines/Shared Roms/PHILIPSDISK.rom` | MSX disk ROM (Philips) `01dd1d72ed9bb6afe8a9b441c198a1cd` |
| `Machines/Shared Roms/FMPAC.rom` | FM-PAC ROM `6f69cc8b5ed761b03afd78000dfb0e19` |
| `Machines/Shared Roms/MSXTR.ROM` | MSX turbo R BIOS + BASIC `fd9513736823e470965949f2a3ec6a43` |
| `Machines/Shared Roms/MSXTREXT.ROM` | MSX turbo R sub ROM `824b1c4475a3bd3b91c5ae81ea940aa2` |
| `Machines/Shared Roms/MSXTRMUS.ROM` | MSX turbo R MSX-MUSIC ROM `c688a229f834f95f8c64df7d33188cd8` |
| `Machines/Shared Roms/MSXTROPT.ROM` | MSX turbo R option ROM `2cba0d812ec445cfe63ffa2cac8d42c2` |
| `Machines/Shared Roms/MSXDOS23.ROM` | MSX-DOS 2.3 ROM `56bf5b02fed377b7bb9d91f914965431` |

### Intellivision (`freeintv`)

Needed: exec.bin + grom.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `exec.bin` | Intellivision Executive ROM `62e761035cb657903761800f4437b8af` |
| `grom.bin` | Intellivision Graphics ROM `0cd5946c6473e42e8e4c2137785e427f` |

### ColecoVision (`gearcoleco`)

Needed: colecovision.rom.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `colecovision.rom` | ColecoVision OS-7 BIOS `2c66f5911e5b42b8ebe113403548eee7` |
| `eos.rom` | Coleco ADAM EOS ROM `01df3140909f09aa9aac4f88890f676c` |
| `writer.rom` | Coleco ADAM SmartWriter ROM `4fe4f6800076ea3d897d4285653447bd` |

A file that matches nothing above is tried as `colecovision.rom`.

### Atari Lynx (`handy`)

Needed: no. Without a BIOS: built-in boot code.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `lynxboot.img` | Atari Lynx boot ROM `fcd403db69f54290b51035d82f835e7b` |

### Atari 5200 (`a5200`)

Needed: no. Without a BIOS: built-in BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `5200.rom` | Atari 5200 BIOS `281f20ea4320404ec820fb7ec0693b38` |

### Atari 800/XL/XE/5200 (`atari800`)

Needed: no. Without a BIOS: AltirraOS + Altirra BASIC (free).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `ATARIXL.ROM` | Atari XL/XE OS `06daac977823773a3eea3422fd26a703` |
| `ATARIOSB.ROM` | Atari 400/800 OS B `a3e8d617c95d08031fe1b20d541434b2` |
| `ATARIOSA.ROM` | Atari 400/800 OS A `eb1f32f5d9f382db1bbfb8d7f9cb343a` |
| `ATARIBAS.ROM` | Atari BASIC `0bac0c6a50104045d902df4503a4c30b` |
| `5200.rom` | Atari 5200 BIOS `281f20ea4320404ec820fb7ec0693b38` |

### Atari 7800 (`prosystem`)

Needed: no. Without a BIOS: no BIOS (skips the boot screen).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `7800 BIOS (U).rom` | Atari 7800 BIOS (USA) `0763f1ffb006ddbe32e52d497ee848ae` |

### Game Boy Advance (`mgba`)

Needed: no. Without a BIOS: HLE BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `gba_bios.bin` | Game Boy Advance BIOS `a860e8c0b6d573d191e4ec7db1b1e4f6` |
| `gb_bios.bin` | Game Boy boot ROM `32fbbd84168d3482956eb3c5051637f5` |
| `gbc_bios.bin` | Game Boy Color boot ROM `dbfce9db9deaa2567f6a84fde55f9680` |

### Game Boy / Color (`gambatte`)

Needed: no. Without a BIOS: no boot ROM.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `gb_bios.bin` | Game Boy boot ROM `32fbbd84168d3482956eb3c5051637f5` |
| `gbc_bios.bin` | Game Boy Color boot ROM `dbfce9db9deaa2567f6a84fde55f9680` |

### Nintendo DS (`melonds`, `desmume`, `desmume2015`)

Needed: no. Without a BIOS: built-in free BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `bios7.bin` | Nintendo DS ARM7 BIOS `df692a80a5b1bc90728bc3dfc76cd948` |
| `bios9.bin` | Nintendo DS ARM9 BIOS `a392174eb3e572fed6447e956bde4b25` |
| `firmware.bin` | any (no hash listed) |

### NES / Famicom Disk System (`fceumm`, `nestopia`, `mesen`)

Needed: .fds games: disksys.rom.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `disksys.rom` | Famicom Disk System BIOS `ca30b50f880eb660a320674ed365ef7a` |

### Nintendo 64 / 64DD (`mupen64plus_next`)

Needed: .ndd games: IPL.n64.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `Mupen64plus/IPL.n64` | 64DD IPL ROM `8d3d9f294b6e174bc7b1d2fd1c727530` |

### Nintendo 64 / 64DD (`parallel_n64`)

Needed: .ndd games: 64DD_IPL.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `64DD_IPL.bin` | 64DD IPL ROM `8d3d9f294b6e174bc7b1d2fd1c727530` |

### Super Nintendo (`snes9x`, `bsnes`)

Needed: no.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `BS-X.bin` | Satellaview BS-X BIOS `fed4d8242cfbed61343d53d48432aced` |
| `STBIOS.bin` | Sufami Turbo BIOS `d3a44ba7d42a74d3ac58cb9c14c6a5ca` |

### Master System (`smsplus`)

Needed: no.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `bios.sms` | Master System BIOS (Europe/USA) `840481177270d5642a14ca71ee72844c`<br>Master System BIOS (Japan) `24a519c53f67b00640d0048ef7089105` |

### Odyssey² / Videopac (`o2em`)

Needed: o2rom.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `o2rom.bin` | Odyssey² / Videopac BIOS `562d5ebf9e030a40d6fabfc2f33139fd` |
| `c52.bin` | Videopac+ C52 BIOS (France) `f1071cdb0b6b10dde94d3bc8a6146387` |
| `g7400.bin` | Videopac+ G7400 BIOS `c500ff71236068e0dc0d0603d265ae76` |
| `jopac.bin` | Jopac BIOS (France) `279008e4a0db2dc5f1c048853b033828` |

A file that matches nothing above is tried as `o2rom.bin`.

### Channel F (`freechaf`)

Needed: sl31253.bin + sl31254.bin.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `sl31253.bin` | Channel F BIOS (PSU 1) `ac9804d4c0e9d07e33472e3726ed15c3`<br>_if none of these: a copy of sl90025.bin_ |
| `sl31254.bin` | Channel F BIOS (PSU 2) `da98f4bb3242ab80d76629021bb27585` |
| `sl90025.bin` | Channel F II BIOS (PSU 1 update) `95d339631d867c8f1d15a5f2ec26069d` |

### Pokémon Mini (`pokemini`)

Needed: no. Without a BIOS: built-in free BIOS.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `bios.min` | Pokémon Mini BIOS `1e4fb124a3a886865acb574f388c803d` |

### Game Boy / Color (`sameboy`)

Needed: no. Without a BIOS: SameBoy's own free boot ROMs.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `dmg_boot.bin` | Game Boy boot ROM `32fbbd84168d3482956eb3c5051637f5` |
| `cgb_boot.bin` | Game Boy Color boot ROM `dbfce9db9deaa2567f6a84fde55f9680` |
| `sgb_boot.bin` | Super Game Boy boot ROM `d574d4f9c12f305074798f54c091a8b4` |
| `sgb2_boot.bin` | Super Game Boy 2 boot ROM `e0430bca9925fb9882148fd2dc2418c1` |

### Enterprise 64/128 (`ep128emu`)

Needed: no. Without a BIOS: built-in Enterprise ROMs.

| File name the core reads | Accepted dumps (md5) |
|---|---|

### Thomson MO/TO (`theodore`)

Needed: no. Without a BIOS: built-in Thomson ROMs.

| File name the core reads | Accepted dumps (md5) |
|---|---|

### SAM Coupé (`simcp`)

Needed: no. Without a BIOS: built-in SAM ROM.

| File name the core reads | Accepted dumps (md5) |
|---|---|

### NEC PC-98 (`np2kai`)

Needed: no. Without a BIOS: built-in compatible BIOS (real bios.rom + font.rom recommended).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `np2kai/bios.rom` | PC-98 BIOS `e246140dec5124c5e404869a84caefce` |
| `np2kai/font.rom` | PC-98 font ROM `2af6179d7de4893ea0b705c00e9a98d6` |
| `np2kai/font.bmp` | PC-98 font (bitmap) `7da1e5b7c482d4108d22a5b09631d967` |
| `np2kai/itf.rom` | PC-98 ITF ROM `e9fc3890963b12cf15d0a2eea5815b72` |
| `np2kai/sound.rom` | PC-98 sound board BIOS `caf90f22197aed6f14c471c21e64658d` |
| `np2kai/2608_bd.wav` | YM2608 rhythm: bass drum `d94546e70f17fd899be8df3544ab6cbb` |
| `np2kai/2608_sd.wav` | YM2608 rhythm: snare drum `d71004351c8bbfdad53b18222c061d49` |
| `np2kai/2608_top.wav` | YM2608 rhythm: top cymbal `593cff6597ab9380d822b8f824fd2c28` |
| `np2kai/2608_hh.wav` | YM2608 rhythm: hi-hat `08c54a0c1f774a5538a848a6665a34b4` |
| `np2kai/2608_tom.wav` | YM2608 rhythm: tom `96a4ead13f364734f79b0c58af2f0e1f` |
| `np2kai/2608_rim.wav` | YM2608 rhythm: rim shot `465ea0768b27da404aec45dfc501404b` |
| `np2kai/d8000.rom` | PC-98 IDE BIOS `dc8e3222c6cfe24950a162467ad1a608` |

### NEC PC-88 (`quasi88`)

Needed: n88.rom + n88n.rom + n88sub.rom.

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `quasi88/n88.rom` | PC-88 N88-BASIC ROM `4f984e04a99d56c4cfe36115415d6eb8` |
| `quasi88/n88ext0.rom` | PC-88 N88-BASIC extension ROM 0 `d675a2ca186c6efcd6277b835de4c7e5` |
| `quasi88/n88ext1.rom` | PC-88 N88-BASIC extension ROM 1 `e844534dfe5744b381444dbe61ef1b66` |
| `quasi88/n88ext2.rom` | PC-88 N88-BASIC extension ROM 2 `6548fa45061274dee1ea8ae1e9e93910` |
| `quasi88/n88ext3.rom` | PC-88 N88-BASIC extension ROM 3 `fc4b76a402ba501e6ba6de4b3e8b4273` |
| `quasi88/n88n.rom` | PC-88 N-BASIC ROM `2ff07b8769367321128e03924af668a0` |
| `quasi88/n88sub.rom` | PC-88 disk sub-system ROM `793f86784e5608352a5d7f03f03e0858` |
| `quasi88/n88knj1.rom` | PC-88 kanji ROM 1 `d81c6d5d7ad1a4bbbd6ae22a01257603` |
| `quasi88/n88knj2.rom` | PC-88 kanji ROM 2 `41d2e2c0c0edfccf76fa1c3e38bc1cf2` |
| `quasi88/n88jisho.rom` | PC-88 dictionary ROM `2e548679423370262f36cbde38a22789` |
| `quasi88/font.rom` | PC-88 font ROM `14bc9e267cf0cb56d22d5c470f582d53` |

### Sharp X1 (`xmil`)

Needed: no. Without a BIOS: built-in IPL (real IPLROM.X1 recommended).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `xmil/IPLROM.X1` | X1 IPL ROM `eeeea1cd29c6e0e8b094790ae969bfa7` |
| `xmil/IPLROM.X1T` | X1 turbo IPL ROM `851e4a5936f17d13f8c39a980cf00d77`<br>X1 turbo IPL ROM (alt dump) `56c28adcf1f3a2f87cf3d57c378013f5` |

### Doom engine (`prboom`)

Needed: no. Without a BIOS: none needed for full games (add-on WADs need their IWAD here).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `prboom/doom2.wad` | any (no hash listed) |
| `prboom/doom.wad` | any (no hash listed) |
| `prboom/heretic.wad` | any (no hash listed) |
| `prboom/plutonia.wad` | any (no hash listed) |
| `prboom/tnt.wad` | any (no hash listed) |
| `prboom/doom2f.wad` | any (no hash listed) |
| `prboom/doomu.wad` | any (no hash listed) |
| `prboom/doom1.wad` | any (no hash listed) |
| `prboom/heretic1.wad` | any (no hash listed) |
| `prboom/freedoom1.wad` | any (no hash listed) |
| `prboom/freedoom2.wad` | any (no hash listed) |

### Doom engine (`uzdoom`)

Needed: no. Without a BIOS: none needed for full games (add-ons need their IWAD here).

| File name the core reads | Accepted dumps (md5) |
|---|---|
| `prboom/doom2.wad` | any (no hash listed) |
| `prboom/doom.wad` | any (no hash listed) |
| `prboom/heretic.wad` | any (no hash listed) |
| `prboom/hexen.wad` | any (no hash listed) |
| `prboom/strife1.wad` | any (no hash listed) |
| `prboom/plutonia.wad` | any (no hash listed) |
| `prboom/tnt.wad` | any (no hash listed) |
| `prboom/doom2f.wad` | any (no hash listed) |
| `prboom/doomu.wad` | any (no hash listed) |
| `prboom/doom1.wad` | any (no hash listed) |
| `prboom/heretic1.wad` | any (no hash listed) |
| `prboom/hexdd.wad` | any (no hash listed) |
| `prboom/chex.wad` | any (no hash listed) |
| `prboom/chex3.wad` | any (no hash listed) |
| `prboom/freedoom1.wad` | any (no hash listed) |
| `prboom/freedoom2.wad` | any (no hash listed) |
