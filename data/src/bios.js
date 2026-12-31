// BIOS table: known dumps (md5), the file names each core looks for, and which ones a game needs.
// Sources: libretro-core-info firmware lists + libretro-database System.dat. No BIOS data is shipped.
import { md5 } from "./md5.js";
export { md5 };

// [md5, canonical name, description, kind (default = name), region]
const DUMPS = [
    // PlayStation
    ["239665b1a3dade1b5a52c06338011044", "scph1000.bin", "PS1 BIOS v1.0 (Japan)", "psx", "J"],
    ["924e392ed05558ffdb115408c263dccf", "scph1001.bin", "PS1 BIOS v2.2 (USA)", "psx", "U"],
    ["54847e693405ffeb0359c6287434cbef", "scph1002.bin", "PS1 BIOS v2.0 (Europe)", "psx", "E"],
    ["849515939161e62f6b866f6853006780", "scph3000.bin", "PS1 BIOS v1.1 (Japan)", "psx", "J"],
    ["cba733ceeff5aef5c32254f1d617fa62", "scph3500.bin", "PS1 BIOS v2.1 (Japan)", "psx", "J"],
    ["eb201d2d98251a598af467d4347bb62f", "scph5000.bin", "PS1 BIOS v2.2 (Japan)", "psx", "J"],
    ["8dd7d5296a650fac7319bce665a6a53c", "scph5500.bin", "PS1 BIOS v3.0 (Japan)", "psx", "J"],
    ["490f666e1afb15b7362b406ed1cea246", "scph5501.bin", "PS1 BIOS v3.0 (USA)", "psx", "U"],
    ["32736f17079d0b2b7024407c39bd3050", "scph5502.bin", "PS1 BIOS v3.0 (Europe)", "psx", "E"],
    ["1e68c231d0896b7eadcad1d7d8e76129", "scph7001.bin", "PS1 BIOS v4.1 (USA)", "psx", "U"],
    ["b9d9a0286c33dc6b7237bb13cd46fdee", "scph7502.bin", "PS1 BIOS v4.1 (Europe)", "psx", "E"],
    ["8abc1b549a4a80954addc48ef02c4521", "scph100.bin", "PS one BIOS v4.3 (Japan)", "psx", "J"],
    ["6e3735ff4c7dc899ee98981385f6f3d0", "scph101.bin", "PS one BIOS v4.5 (USA)", "psx", "U"],
    ["b10f5e0e3d9eb60e5159690680b1e774", "scph102A.bin", "PS one BIOS v4.4 (Europe)", "psx", "E"],
    ["de93caec13d1a141a40a79f5c86168d6", "scph102B.bin", "PS one BIOS v4.5 (Europe)", "psx", "E"],
    ["c53ca5908936d412331790f4426c6c33", "psxonpsp660.bin", "PS1 BIOS from PSP 6.60"],
    ["81bbe60ba7a3d1cea1d48c14cbcc647b", "ps1_rom.bin", "PS1 BIOS from PS3"],
    // Mega Drive / Mega CD / Master System / Game Gear
    ["e66fa1dc5820d254611fdcdba0662372", "bios_CD_E.bin", "Mega CD BIOS (Europe)", "megacd", "E"],
    ["2efd74e3232ff260e371b99f84024f7f", "bios_CD_U.bin", "Sega CD BIOS (USA)", "megacd", "U"],
    ["278a9397d192149e84e820ac621a8edd", "bios_CD_J.bin", "Mega CD BIOS (Japan)", "megacd", "J"],
    ["d3293ebaaa7f4eb2a6766b68a0fb4609", "bios_MD.bin", "Mega Drive TMSS startup ROM"],
    ["840481177270d5642a14ca71ee72844c", "bios_E.sms", "Master System BIOS (Europe/USA)", "sms", "EU"],
    ["24a519c53f67b00640d0048ef7089105", "bios_J.sms", "Master System BIOS (Japan)", "sms", "J"],
    ["672e104c3be3a238301aceffc3b23fd6", "bios.gg", "Game Gear BIOS"],
    // PC Engine CD / PC-FX
    ["38179df8f4ac870017db21ebcbf53114", "syscard3.pce", "Super CD-ROM2 System Card v3.0", "pcecd3", "J"],
    ["0754f903b52e3b3342202bdafb13efa5", "syscard3u.pce", "TurboGrafx CD Super System Card v3.0", "pcecd3", "U"],
    ["3cdd6614a918616bfc41c862e889dd79", "syscard2.pce", "CD-ROM2 System Card v2.x", "pcecd2", "J"],
    ["94279f315e8b52904f65ab3108542afe", "syscard2u.pce", "TurboGrafx CD System Card v2.x", "pcecd2", "U"],
    ["2b7ccb3d86baa18f6402c176f3065082", "syscard1.pce", "CD-ROM2 System Card v1.x", "pcecd1", "J"],
    ["6d2cb14fc3e1f65ceb135633d1694122", "gexpress.pce", "Game Express CD Card"],
    ["08e36edbea28a017f79f8d4f7ff9b6d7", "pcfx.rom", "PC-FX BIOS v1.00", "pcfx"],
    ["e2fb7c7220e3a7838c2dd7e401a7f3d8", "pcfxv101.bin", "PC-FX BIOS v1.01", "pcfx"],
    // Saturn
    ["af5828fdff51384f99b3c4926be27762", "saturn_bios.bin", "Saturn BIOS", "saturn"],
    ["3240872c70984b6cbfda1586cab68dbe", "mpr-17933.bin", "Saturn BIOS v1.00 (USA/Europe)", "saturn"],
    ["cb2cebc1b6e573b7c44523d037edcd45", "mpr-18100.bin", "Saturn BIOS (Japan)", "saturn"],
    ["85ec9ca47d8f6807718151cbcca8b964", "sega_101.bin", "Saturn BIOS v1.01 (Japan)", "saturn"],
    // 3DO
    ["f47264dd47fe30f73ab3c010015c155b", "panafz1.bin", "Panasonic FZ-1 BIOS"],
    ["51f2f43ae2f3508a14d9f56597e2d3ce", "panafz10.bin", "Panasonic FZ-10 BIOS"],
    ["1477bda80dc33731a65468c1f5bcbee9", "panafz10-norsa.bin", "Panasonic FZ-10 BIOS (no encryption check)"],
    ["a48e6746bd7edec0f40cff078f0bb19f", "panafz10e-anvil.bin", "Panasonic FZ-10E ANVIL BIOS"],
    ["cf11bbb5a16d7af9875cca9de9a15e09", "panafz10e-anvil-norsa.bin", "Panasonic FZ-10E ANVIL BIOS (no encryption check)"],
    ["8639fd5e549bd6238cfee79e3e749114", "goldstar.bin", "Goldstar GDO-101M BIOS"],
    ["35fa1a1ebaaeea286dc5cd15487c13ea", "sanyotry.bin", "Sanyo Try IMP-21J BIOS"],
    ["8970fc987ab89a7f64da9f8a8c4333ff", "3do_arcade_saot.bin", "Shootout At Old Tucson BIOS"],
    ["a496cfdded3da562759be3561317b605", "panafz1j.bin", "Panasonic FZ-1J BIOS"],
    ["f6c71de7470d16abe4f71b1444883dc8", "panafz1j-norsa.bin", "Panasonic FZ-1J BIOS (no encryption check)"],
    ["b8dc97f778a6245c58e064b0312e8281", "panafz1-kanji.bin", "Panasonic FZ-1 Kanji font ROM"],
    ["428577250f43edc902ea239c50d2240d", "panafz10ja-anvil-kanji.bin", "Panasonic FZ-10JA Kanji font ROM"],
    ["c23fb5d5e6bb1c240d02cf968972be37", "panafz1j-kanji.bin", "Panasonic FZ-1J Kanji font ROM"],
    // Neo Geo CD
    ["8834880c33164ccbe6476b559f3e37de", "neocd_f.rom", "Neo Geo CD front loader BIOS"],
    ["043d76d5f0ef836500700c34faef774d", "neocd_sf.rom", "Neo Geo CD front loader BIOS (SMKDAN)"],
    ["5c2366f25ff92d71788468ca492ebeca", "front-sp1.bin", "Neo Geo CD front loader BIOS (MAME)"],
    ["de3cf45d227ad44645b22aa83b49f450", "neocd_t.rom", "Neo Geo CD top loader BIOS"],
    ["f6325a33c6d63ea4b9162a3fa8c32727", "neocd_st.rom", "Neo Geo CD top loader BIOS (SMKDAN)"],
    ["122aee210324c72e8a11116e6ef9c0d0", "top-sp1.bin", "Neo Geo CD top loader BIOS (MAME)"],
    ["11526d58d4c524daef7d5d677dc6b004", "neocd_z.rom", "Neo Geo CDZ BIOS"],
    ["971ee8a36fb72da57aed01758f0a37f5", "neocd_sz.rom", "Neo Geo CDZ BIOS (SMKDAN)"],
    ["f39572af7584cb5b3f70ae8cc848aba2", "neocd.bin", "Neo Geo CDZ BIOS (MAME)"],
    ["08ca8b2dba6662e8024f9e789711c6fc", "uni-bioscd.rom", "Universe BIOS CD 3.2"],
    ["e255264d85d5765013b1b2fa8109dd53", "ng-lo.rom", "Neo Geo Y-zoom ROM"],
    ["fc7599f3f871578fe9a0453662d1c966", "000-lo.lo", "Neo Geo Y-zoom ROM (MAME)"],
    // CD-i (MAME zips)
    ["801c529739b83e1490b897f2d3ffbb3a", "cdimono1.zip", "CD-i Mono-I BIOS set", "cdi1"],
    ["c59f92647701428bc453976740eb75cf", "cdimono1.zip", "CD-i Mono-I BIOS set", "cdi1"],
    ["97aa5f47030cd9fdb679d4fafbb0e332", "cdimono2.zip", "CD-i Mono-II BIOS set", "cdi2"],
    // Amiga
    ["85ad74194e87c08904327de1a9443b7a", "kick33180.A500", "Kickstart 1.2 (A500/A2000)"],
    ["82a21c1890cae844b3df741f2762d48d", "kick34005.A500", "Kickstart 1.3 (A500/A2000/CDTV)"],
    ["dc10d7bdd1b6f450773dfb558477c230", "kick37175.A500", "Kickstart 2.04 (A500+)"],
    ["465646c9b6729f77eea5314d1f057951", "kick37350.A600", "Kickstart 2.05 (A600)"],
    ["e40a5dfb3d017ba8779faba30cbd1c8e", "kick40063.A600", "Kickstart 3.1 (A600/A2000)"],
    ["b7cc148386aa631136f510cd29e42fc3", "kick39106.A1200", "Kickstart 3.0 (A1200)"],
    ["646773759326fbac3b2311fd8c8793ee", "kick40068.A1200", "Kickstart 3.1 (A1200)"],
    ["9b8bdd5a3fd32c2a5a6f5b1aefc799a5", "kick39106.A4000", "Kickstart 3.0 (A4000)"],
    ["9bdedde6a4f33555b4a270c8ca53297d", "kick40068.A4000", "Kickstart 3.1 (A4000)"],
    ["89da1838a24460e4b93f4f0c5d92d48d", "kick34005.CDTV", "CDTV extended ROM v1.0"],
    ["5f8924d013dd57a89cf349f4cdedc6b1", "kick40060.CD32", "CD32 Kickstart 3.1"],
    ["bb72565701b1b6faece07d68ea5da639", "kick40060.CD32.ext", "CD32 extended ROM"],
    // Sharp X68000
    ["7fd4caabac1d9169e289f0f7bbf71d8e", "iplrom.dat", "X68000 IPL ROM"],
    ["cb0a5cfcf7247a7eab74bb2716260269", "cgrom.dat", "X68000 character ROM"],
    ["f373003710ab4322642f527f567e020a", "iplrom30.dat", "X68030 IPL ROM"],
    ["0617321daa182c3f3d6f41fd02fb3275", "iplromxv.dat", "X68000 XVI IPL ROM", "x68k-ipl-alt"],
    ["cc78d4f4900f622bd6de1aed7f52592f", "iplromco.dat", "X68000 Compact IPL ROM", "x68k-ipl-alt"],
    // Sharp X1 (xmil)
    ["eeeea1cd29c6e0e8b094790ae969bfa7", "IPLROM.X1", "X1 IPL ROM"],
    ["851e4a5936f17d13f8c39a980cf00d77", "IPLROM.X1T", "X1 turbo IPL ROM"],
    ["56c28adcf1f3a2f87cf3d57c378013f5", "IPLROM.X1T", "X1 turbo IPL ROM (alt dump)"],
    // Atari
    ["c1c57ce48e8ee4135885cee9e63a68a2", "tos.img", "TOS 1.02 (USA)", "tos"],
    ["f187a26efd62d040b93e468a21b67b61", "etos1024k.img", "EmuTOS 1.4 (free, 1024 KiB)", "tos"],
    ["281f20ea4320404ec820fb7ec0693b38", "5200.rom", "Atari 5200 BIOS"],
    ["eb1f32f5d9f382db1bbfb8d7f9cb343a", "ATARIOSA.ROM", "Atari 400/800 OS A"],
    ["a3e8d617c95d08031fe1b20d541434b2", "ATARIOSB.ROM", "Atari 400/800 OS B"],
    ["06daac977823773a3eea3422fd26a703", "ATARIXL.ROM", "Atari XL/XE OS"],
    ["0bac0c6a50104045d902df4503a4c30b", "ATARIBAS.ROM", "Atari BASIC"],
    ["0763f1ffb006ddbe32e52d497ee848ae", "7800 BIOS (U).rom", "Atari 7800 BIOS (USA)"],
    ["fcd403db69f54290b51035d82f835e7b", "lynxboot.img", "Atari Lynx boot ROM"],
    // Others
    ["62e761035cb657903761800f4437b8af", "exec.bin", "Intellivision Executive ROM"],
    ["0cd5946c6473e42e8e4c2137785e427f", "grom.bin", "Intellivision Graphics ROM"],
    ["2c66f5911e5b42b8ebe113403548eee7", "colecovision.rom", "ColecoVision OS-7 BIOS"],
    ["01df3140909f09aa9aac4f88890f676c", "eos.rom", "Coleco ADAM EOS ROM"],
    ["4fe4f6800076ea3d897d4285653447bd", "writer.rom", "Coleco ADAM SmartWriter ROM"],
    ["a860e8c0b6d573d191e4ec7db1b1e4f6", "gba_bios.bin", "Game Boy Advance BIOS"],
    ["32fbbd84168d3482956eb3c5051637f5", "gb_bios.bin", "Game Boy boot ROM"],
    ["dbfce9db9deaa2567f6a84fde55f9680", "gbc_bios.bin", "Game Boy Color boot ROM"],
    ["d574d4f9c12f305074798f54c091a8b4", "sgb_boot.bin", "Super Game Boy boot ROM"],
    ["e0430bca9925fb9882148fd2dc2418c1", "sgb2_boot.bin", "Super Game Boy 2 boot ROM"],
    ["df692a80a5b1bc90728bc3dfc76cd948", "bios7.bin", "Nintendo DS ARM7 BIOS"],
    ["a392174eb3e572fed6447e956bde4b25", "bios9.bin", "Nintendo DS ARM9 BIOS"],
    ["ca30b50f880eb660a320674ed365ef7a", "disksys.rom", "Famicom Disk System BIOS"],
    ["8d3d9f294b6e174bc7b1d2fd1c727530", "IPL.n64", "64DD IPL ROM", "64dd"],
    ["fed4d8242cfbed61343d53d48432aced", "BS-X.bin", "Satellaview BS-X BIOS"],
    ["d3a44ba7d42a74d3ac58cb9c14c6a5ca", "STBIOS.bin", "Sufami Turbo BIOS"],
    ["562d5ebf9e030a40d6fabfc2f33139fd", "o2rom.bin", "Odyssey² / Videopac BIOS"],
    ["f1071cdb0b6b10dde94d3bc8a6146387", "c52.bin", "Videopac+ C52 BIOS (France)"],
    ["c500ff71236068e0dc0d0603d265ae76", "g7400.bin", "Videopac+ G7400 BIOS"],
    ["279008e4a0db2dc5f1c048853b033828", "jopac.bin", "Jopac BIOS (France)"],
    ["ac9804d4c0e9d07e33472e3726ed15c3", "sl31253.bin", "Channel F BIOS (PSU 1)"],
    ["da98f4bb3242ab80d76629021bb27585", "sl31254.bin", "Channel F BIOS (PSU 2)"],
    ["95d339631d867c8f1d15a5f2ec26069d", "sl90025.bin", "Channel F II BIOS (PSU 1 update)"],
    ["1e4fb124a3a886865acb574f388c803d", "bios.min", "Pokémon Mini BIOS"],
    // NEC PC-98 (np2kai)
    ["e246140dec5124c5e404869a84caefce", "bios.rom", "PC-98 BIOS"],
    ["2af6179d7de4893ea0b705c00e9a98d6", "font.rom", "PC-98 font ROM"],
    ["7da1e5b7c482d4108d22a5b09631d967", "font.bmp", "PC-98 font (bitmap)"],
    ["e9fc3890963b12cf15d0a2eea5815b72", "itf.rom", "PC-98 ITF ROM"],
    ["caf90f22197aed6f14c471c21e64658d", "sound.rom", "PC-98 sound board BIOS"],
    ["dc8e3222c6cfe24950a162467ad1a608", "d8000.rom", "PC-98 IDE BIOS"],
    ["d94546e70f17fd899be8df3544ab6cbb", "2608_bd.wav", "YM2608 rhythm: bass drum"],
    ["d71004351c8bbfdad53b18222c061d49", "2608_sd.wav", "YM2608 rhythm: snare drum"],
    ["593cff6597ab9380d822b8f824fd2c28", "2608_top.wav", "YM2608 rhythm: top cymbal"],
    ["08c54a0c1f774a5538a848a6665a34b4", "2608_hh.wav", "YM2608 rhythm: hi-hat"],
    ["96a4ead13f364734f79b0c58af2f0e1f", "2608_tom.wav", "YM2608 rhythm: tom"],
    ["465ea0768b27da404aec45dfc501404b", "2608_rim.wav", "YM2608 rhythm: rim shot"],
    // NEC PC-88 (quasi88)
    ["4f984e04a99d56c4cfe36115415d6eb8", "n88.rom", "PC-88 N88-BASIC ROM"],
    ["d675a2ca186c6efcd6277b835de4c7e5", "n88ext0.rom", "PC-88 N88-BASIC extension ROM 0"],
    ["e844534dfe5744b381444dbe61ef1b66", "n88ext1.rom", "PC-88 N88-BASIC extension ROM 1"],
    ["6548fa45061274dee1ea8ae1e9e93910", "n88ext2.rom", "PC-88 N88-BASIC extension ROM 2"],
    ["fc4b76a402ba501e6ba6de4b3e8b4273", "n88ext3.rom", "PC-88 N88-BASIC extension ROM 3"],
    ["2ff07b8769367321128e03924af668a0", "n88n.rom", "PC-88 N-BASIC ROM"],
    ["793f86784e5608352a5d7f03f03e0858", "n88sub.rom", "PC-88 disk sub-system ROM"],
    ["d81c6d5d7ad1a4bbbd6ae22a01257603", "n88knj1.rom", "PC-88 kanji ROM 1"],
    ["41d2e2c0c0edfccf76fa1c3e38bc1cf2", "n88knj2.rom", "PC-88 kanji ROM 2"],
    ["2e548679423370262f36cbde38a22789", "n88jisho.rom", "PC-88 dictionary ROM"],
    ["14bc9e267cf0cb56d22d5c470f582d53", "font.rom", "PC-88 font ROM", "pc88-font.rom"],
    // MSX (blueMSX "Machines/Shared Roms" set)
    ["364a1a579fe5cb8dba54519bcfcdac0d", "MSX.rom", "MSX1 BIOS + BASIC"],
    ["ec3a01c91f24fbddcbcab0ad301bc9ef", "MSX2.rom", "MSX2 BIOS + BASIC"],
    ["2183c2aff17cf4297bdb496de78c2e8a", "MSX2EXT.rom", "MSX2 sub ROM"],
    ["847cc025ffae665487940ff2639540e5", "MSX2P.rom", "MSX2+ BIOS + BASIC"],
    ["7c8243c71d8f143b2531f01afa6a05dc", "MSX2PEXT.rom", "MSX2+ sub ROM"],
    ["f877f32e6d8687474ac5ee83e40de23b", "MSX2PMUS.rom", "MSX-MUSIC (FM-BASIC) ROM"],
    ["acf53887c2d2783dc059a9b442c86b90", "KANJI.rom", "MSX Kanji font ROM"],
    ["9dfdebfaa6b547222a40aab8bb2e29f8", "MSXKANJI.rom", "MSX Kanji BASIC ROM"],
    ["00aa02b6077de40a0b51d71a3c3e1d5f", "PANASONICDISK.rom", "MSX disk ROM (Panasonic)"],
    ["01dd1d72ed9bb6afe8a9b441c198a1cd", "PHILIPSDISK.rom", "MSX disk ROM (Philips)"],
    ["0b6120f289336538bc564548109f97c6", "XBASIC2.rom", "MSX-BASIC compiler (X-BASIC 2)"],
    ["42af93619160ef2116416f74a6cb12f2", "MOONSOUND.rom", "Moonsound (YRW801) sample ROM"],
    ["6f69cc8b5ed761b03afd78000dfb0e19", "FMPAC.rom", "FM-PAC ROM"],
    ["fd9513736823e470965949f2a3ec6a43", "MSXTR.ROM", "MSX turbo R BIOS + BASIC"],
    ["824b1c4475a3bd3b91c5ae81ea940aa2", "MSXTREXT.ROM", "MSX turbo R sub ROM"],
    ["c688a229f834f95f8c64df7d33188cd8", "MSXTRMUS.ROM", "MSX turbo R MSX-MUSIC ROM"],
    ["2cba0d812ec445cfe63ffa2cac8d42c2", "MSXTROPT.ROM", "MSX turbo R option ROM"],
    ["56bf5b02fed377b7bb9d91f914965431", "MSXDOS23.ROM", "MSX-DOS 2.3 ROM"]
];

// Free BIOS replacements shipped in data/bios/ (see data/bios/README.md), used when no real BIOS is given
export const FREE = {
    hatari: { file: "bios/emutos/etos1024k.img", as: "tos.img", name: "EmuTOS 1.4", md5: "f187a26efd62d040b93e468a21b67b61", size: 1048576, licence: "GPL-2.0-or-later" }
};
const FREE_MD5 = new Set(Object.values(FREE).map((f) => f.md5));
export const isFreeBios = (hash) => FREE_MD5.has(hash);

export const KNOWN = new Map(DUMPS.map(([hash, name, desc, kind, region]) => [hash, { name, desc, kind: kind || name, region: region || "", free: FREE_MD5.has(hash) }]));

// Slot = a file name the core reads. kinds: dumps that belong there; region: needed region letter;
// fallback: kinds copied in when the slot is still empty (a stand-in, e.g. another region's PS1 BIOS)
// onlyExt: game extensions the slot is used for; for other games its file is removed (plan.drop)
const slot = (as, kinds, extra) => Object.assign({ as, kinds: kinds ? [].concat(kinds) : [as.split("/").pop()] }, extra);
const names = (list, dir) => list.map((n) => slot((dir || "") + n, [n]));

const PSX_ANY = ["psx", "psxonpsp660.bin", "ps1_rom.bin"];
const PSX_SLOTS = [
    slot("scph5500.bin", "psx", { region: "J", fallback: PSX_ANY }),
    slot("scph5501.bin", "psx", { region: "U", fallback: PSX_ANY }),
    slot("scph5502.bin", "psx", { region: "E", fallback: PSX_ANY }),
    slot("psxonpsp660.bin"),
    slot("ps1_rom.bin")
];
const MEGACD_SLOTS = [
    slot("bios_CD_E.bin", "megacd", { region: "E" }),
    slot("bios_CD_U.bin", "megacd", { region: "U" }),
    slot("bios_CD_J.bin", "megacd", { region: "J" })
];
const MEGACD_NEED = [{ when: "disc", one: ["bios_CD_E.bin", "bios_CD_U.bin", "bios_CD_J.bin"] }];
const GPGX = {
    system: "Sega Mega Drive / Mega CD / Master System / Game Gear",
    slots: MEGACD_SLOTS.concat([
        slot("bios_MD.bin"),
        slot("bios_E.sms", "sms", { region: "E" }),
        slot("bios_U.sms", "sms", { region: "U" }),
        slot("bios_J.sms", "sms", { region: "J" }),
        slot("bios.gg")
    ]),
    need: MEGACD_NEED
};
const OPERA_BIOS = ["panafz1.bin", "panafz10.bin", "panafz10-norsa.bin", "panafz10e-anvil.bin", "panafz10e-anvil-norsa.bin",
    "goldstar.bin", "sanyotry.bin", "3do_arcade_saot.bin", "panafz1j.bin", "panafz1j-norsa.bin"];
const NEOCD_BIOS = ["neocd_f.rom", "neocd_sf.rom", "front-sp1.bin", "neocd_t.rom", "neocd_st.rom", "top-sp1.bin", "neocd_z.rom",
    "neocd_sz.rom", "neocd.bin", "uni-bioscd.rom"];
const KICKSTARTS = ["kick33180.A500", "kick34005.A500", "kick37175.A500", "kick37350.A600", "kick40063.A600", "kick39106.A1200",
    "kick40068.A1200", "kick39106.A4000", "kick40068.A4000", "kick34005.CDTV", "kick40060.CD32", "kick40060.CD32.ext"];
const NDS = { system: "Nintendo DS", builtin: "built-in free BIOS", slots: names(["bios7.bin", "bios9.bin", "firmware.bin"]) };
const FDS = { system: "NES / Famicom Disk System", slots: names(["disksys.rom"]), need: [{ when: "ext:fds", all: ["disksys.rom"] }] };
const SNES = { system: "Super Nintendo", slots: names(["BS-X.bin", "STBIOS.bin"]) };
const SATURN = { system: "Sega Saturn", builtin: "HLE BIOS", slots: [slot("saturn_bios.bin", "saturn")], unknownAs: "saturn_bios.bin" };
// blueMSX picks its "MSX2+" machine for every MSX file and needs every ROM of it; cartridges and tapes
// fall back to the C-BIOS shipped in the core, disks (no C-BIOS disk ROM) need the real set
const MSX2P_SET = ["MSX2P.rom", "MSX2PEXT.rom", "MSX2PMUS.rom", "KANJI.rom", "MSXKANJI.rom", "PANASONICDISK.rom", "XBASIC2.rom", "MOONSOUND.rom"]
    .map((n) => "Machines/Shared Roms/" + n);
const MSX_ROMS = ["MSX.rom", "MSX2.rom", "MSX2EXT.rom", "PHILIPSDISK.rom", "FMPAC.rom", "MSXTR.ROM", "MSXTREXT.ROM", "MSXTRMUS.ROM", "MSXTROPT.ROM", "MSXDOS23.ROM"];

// need: first rule whose `when` matches the game applies ("disc", "cdtv", "ext:<extension>", none = always);
// all = every file, one = at least one of them. builtin = what the core uses when no BIOS is given.
export const CORES = {
    pcsx_rearmed: { system: "PlayStation", builtin: "HLE BIOS", slots: PSX_SLOTS, unknownAs: "scph5501.bin" },
    mednafen_psx_hw: { system: "PlayStation", slots: PSX_SLOTS, need: [{ one: ["scph5500.bin", "scph5501.bin", "scph5502.bin"] }], unknownAs: "scph5501.bin" },
    genesis_plus_gx: GPGX,
    genesis_plus_gx_wide: GPGX,
    picodrive: { system: "Sega Mega CD / 32X", slots: MEGACD_SLOTS, need: MEGACD_NEED },
    mednafen_pce: {
        system: "PC Engine CD",
        slots: [
            slot("syscard3.pce", "pcecd3", { fallback: ["pcecd2", "pcecd1"] }),
            slot("syscard2.pce", "pcecd2"),
            slot("syscard1.pce", "pcecd1"),
            slot("gexpress.pce")
        ],
        need: [{ when: "disc", all: ["syscard3.pce"] }]
    },
    mednafen_pcfx: { system: "PC-FX", slots: [slot("pcfx.rom", "pcfx")], need: [{ all: ["pcfx.rom"] }], unknownAs: "pcfx.rom" },
    yabause: SATURN,
    // YabaSanshiro refuses to start without a real BIOS (its HLE BIOS is a debug-only core option)
    yabasanshiro: { system: SATURN.system, slots: SATURN.slots, need: [{ all: ["saturn_bios.bin"] }], unknownAs: "saturn_bios.bin" },
    opera: {
        system: "3DO",
        slots: names(OPERA_BIOS.concat(["panafz1-kanji.bin", "panafz10ja-anvil-kanji.bin", "panafz1j-kanji.bin"])),
        need: [{ one: OPERA_BIOS }],
        unknownAs: "panafz10.bin"
    },
    neocd: {
        system: "Neo Geo CD",
        slots: names(NEOCD_BIOS.concat(["ng-lo.rom", "000-lo.lo"]), "neocd/"),
        // prefer: which one of several to keep when a host offers them all (the CDZ BIOS boots the most games)
        need: [{ one: NEOCD_BIOS.map((n) => "neocd/" + n), prefer: ["neocd/neocd_z.rom", "neocd/neocd.bin"] }],
        unknownAs: "neocd/neocd_z.rom"
    },
    same_cdi: {
        system: "Philips CD-i",
        zip: true,
        slots: [slot("cdimono1.zip", "cdi1"), slot("cdimono2.zip", "cdi2"), slot("cdibios.zip")],
        need: [{ one: ["cdimono1.zip", "cdimono2.zip", "cdibios.zip"] }],
        unknownAs: "cdimono1.zip"
    },
    puae: {
        system: "Amiga / CDTV / CD32",
        builtin: "AROS Kickstart",
        slots: names(KICKSTARTS),
        need: [
            { when: "cdtv", all: ["kick34005.A500", "kick34005.CDTV"] },
            { when: "disc", all: ["kick40060.CD32", "kick40060.CD32.ext"] }
        ]
    },
    px68k: {
        system: "Sharp X68000",
        slots: [
            slot("keropi/iplrom.dat", "iplrom.dat", { fallback: ["iplrom30.dat", "x68k-ipl-alt"] }),
            slot("keropi/cgrom.dat"),
            slot("keropi/iplrom30.dat")
        ],
        need: [{ all: ["keropi/iplrom.dat", "keropi/cgrom.dat"] }]
    },
    hatari: { system: "Atari ST", slots: [slot("tos.img", "tos")], need: [{ all: ["tos.img"] }], unknownAs: "tos.img" },
    bluemsx: {
        system: "MSX",
        builtin: "C-BIOS 0.29a (free, cartridges and tapes)",
        slots: MSX2P_SET.map((p) => slot(p)).concat(names(MSX_ROMS, "Machines/Shared Roms/")),
        need: [{ when: "ext:dsk", all: MSX2P_SET }, { when: "ext:m3u", all: MSX2P_SET }]
    },
    freeintv: { system: "Intellivision", slots: names(["exec.bin", "grom.bin"]), need: [{ all: ["exec.bin", "grom.bin"] }] },
    gearcoleco: {
        system: "ColecoVision",
        slots: names(["colecovision.rom", "eos.rom", "writer.rom"]),
        need: [{ all: ["colecovision.rom"] }],
        unknownAs: "colecovision.rom"
    },
    handy: { system: "Atari Lynx", builtin: "built-in boot code", slots: names(["lynxboot.img"]) },
    a5200: { system: "Atari 5200", builtin: "built-in BIOS", slots: names(["5200.rom"]) },
    atari800: {
        system: "Atari 800/XL/XE/5200",
        builtin: "AltirraOS + Altirra BASIC (free)",
        slots: names(["ATARIXL.ROM", "ATARIOSB.ROM", "ATARIOSA.ROM", "ATARIBAS.ROM", "5200.rom"])
    },
    prosystem: { system: "Atari 7800", builtin: "no BIOS (skips the boot screen)", slots: names(["7800 BIOS (U).rom"]) },
    mgba: { system: "Game Boy Advance", builtin: "HLE BIOS", slots: names(["gba_bios.bin", "gb_bios.bin", "gbc_bios.bin"]) },
    gambatte: { system: "Game Boy / Color", builtin: "no boot ROM", slots: names(["gb_bios.bin", "gbc_bios.bin"]) },
    melonds: NDS,
    desmume: NDS,
    desmume2015: NDS,
    fceumm: FDS,
    nestopia: FDS,
    mupen64plus_next: { system: "Nintendo 64 / 64DD", slots: [slot("Mupen64plus/IPL.n64", "64dd")], need: [{ when: "ext:ndd", all: ["Mupen64plus/IPL.n64"] }] },
    parallel_n64: { system: "Nintendo 64 / 64DD", slots: [slot("64DD_IPL.bin", "64dd")], need: [{ when: "ext:ndd", all: ["64DD_IPL.bin"] }] },
    snes9x: SNES,
    bsnes: SNES,
    smsplus: { system: "Master System", slots: [slot("bios.sms", "sms")] },
    // o2em reads o2rom.bin unless its BIOS option picks c52/g7400/jopac
    o2em: { system: "Odyssey² / Videopac", slots: names(["o2rom.bin", "c52.bin", "g7400.bin", "jopac.bin"]), need: [{ all: ["o2rom.bin"] }], unknownAs: "o2rom.bin" },
    // FreeChaF uses sl90025.bin instead of sl31253.bin when it's there
    freechaf: {
        system: "Channel F",
        slots: [slot("sl31253.bin", "sl31253.bin", { fallback: ["sl90025.bin"] }), slot("sl31254.bin"), slot("sl90025.bin")],
        need: [{ all: ["sl31253.bin", "sl31254.bin"] }]
    },
    pokemini: { system: "Pokémon Mini", builtin: "built-in free BIOS", slots: names(["bios.min"]) },
    // SameBoy uses a real boot ROM from the system folder when there is one
    sameboy: {
        system: "Game Boy / Color",
        builtin: "SameBoy's own free boot ROMs",
        slots: [slot("dmg_boot.bin", "gb_bios.bin"), slot("cgb_boot.bin", "gbc_bios.bin"), slot("sgb_boot.bin"), slot("sgb2_boot.bin")]
    },
    mesen: FDS,
    ep128emu: { system: "Enterprise 64/128", builtin: "built-in Enterprise ROMs", slots: [] },
    theodore: { system: "Thomson MO/TO", builtin: "built-in Thomson ROMs", slots: [] },
    simcp: { system: "SAM Coupé", builtin: "built-in SAM ROM", slots: [] },
    // np2kai runs without bios.rom/font.rom (built-in compatible BIOS + basic font), but most games want the real ones.
    // The IDE BIOS stops floppies from booting (black screen after the memory check), so it's for hard disk games only.
    np2kai: {
        system: "NEC PC-98",
        builtin: "built-in compatible BIOS (real bios.rom + font.rom recommended)",
        slots: names(["bios.rom", "font.rom", "font.bmp", "itf.rom", "sound.rom",
            "2608_bd.wav", "2608_sd.wav", "2608_top.wav", "2608_hh.wav", "2608_tom.wav", "2608_rim.wav"], "np2kai/")
            .concat([slot("np2kai/d8000.rom", "d8000.rom", { onlyExt: ["hdi", "nhd", "thd", "hdd", "hdn", "vhd", "slh"] })])
    },
    quasi88: {
        system: "NEC PC-88",
        slots: [
            ...names(["n88.rom", "n88ext0.rom", "n88ext1.rom", "n88ext2.rom", "n88ext3.rom", "n88n.rom", "n88sub.rom",
                "n88knj1.rom", "n88knj2.rom", "n88jisho.rom"], "quasi88/"),
            slot("quasi88/font.rom", "pc88-font.rom")
        ],
        need: [{ all: ["quasi88/n88.rom", "quasi88/n88n.rom", "quasi88/n88sub.rom"] }]
    },
    // xmil boots disks with its built-in IPL; the "ROM type" option picks IPLROM.X1 (X1) or IPLROM.X1T (turbo)
    xmil: { system: "Sharp X1", builtin: "built-in IPL (real IPLROM.X1 recommended)", slots: names(["IPLROM.X1", "IPLROM.X1T"], "xmil/") },
    // Full games boot on their own; an add-on PWAD needs the IWAD it was made for (the core looks in prboom/)
    prboom: {
        system: "Doom engine",
        builtin: "none needed for full games (add-on WADs need their IWAD here)",
        slots: [
            slot("prboom/doom2.wad", "doom2-iwad"), slot("prboom/doom.wad", "doom-iwad"), slot("prboom/heretic.wad", "heretic-iwad"),
            ...names(["plutonia.wad", "tnt.wad", "doom2f.wad", "doomu.wad", "doom1.wad", "heretic1.wad", "freedoom1.wad", "freedoom2.wad"], "prboom/")
        ]
    },
    // Same IWAD folder as prboom, plus the games only UZDoom runs
    uzdoom: {
        system: "Doom engine",
        builtin: "none needed for full games (add-ons need their IWAD here)",
        slots: [
            slot("prboom/doom2.wad", "doom2-iwad"), slot("prboom/doom.wad", "doom-iwad"), slot("prboom/heretic.wad", "heretic-iwad"),
            slot("prboom/hexen.wad", "hexen-iwad"), slot("prboom/strife1.wad", "strife-iwad"),
            ...names(["plutonia.wad", "tnt.wad", "doom2f.wad", "doomu.wad", "doom1.wad", "heretic1.wad", "hexdd.wad", "chex.wad",
                "chex3.wad", "freedoom1.wad", "freedoom2.wad"], "prboom/")
        ]
    }
};

const DISC_EXT = /\.(cue|chd|iso|ccd|toc|m3u|pbp|cso|mds|nrg|gdi|cdi)$/i;
export const isDiscName = (name) => DISC_EXT.test(String(name || "").split(/[?#]/)[0]);

const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const lower = (s) => s.toLowerCase();

// Atari TOS / EmuTOS: starts with a BRA.S, version word at offset 2, about 192-512 KiB
export function sniff(bytes) {
    if (!bytes || bytes.length < 0x30) return null;
    if (bytes[0] === 0x60 && bytes.length >= 196600 && bytes.length <= 524300) {
        const v = (bytes[2] << 8) | bytes[3];
        if (v >= 0x0100 && v < 0x0500) return { name: "tos.img", kind: "tos", region: "", desc: "TOS " + (v >> 8) + "." + (v & 0xff).toString(16).padStart(2, "0") + " (not in the list)", sniffed: true };
    }
    return null;
}

// Doom engine IWAD: which game it is, from the lumps in its directory
export function sniffIwad(bytes) {
    if (!bytes || bytes.length < 12 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== "IWAD") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getInt32(4, true), dir = view.getInt32(8, true);
    if (count <= 0 || dir < 12 || dir + count * 16 > bytes.length) return null;
    const lumps = new Set();
    for (let i = 0; i < count; i++) {
        let name = "";
        for (let j = 0; j < 8; j++) {
            const c = bytes[dir + i * 16 + 8 + j];
            if (!c) break;
            name += String.fromCharCode(c);
        }
        lumps.add(name.toUpperCase());
    }
    if (lumps.has("MAP01") && lumps.has("D_RUNNIN")) return { name: "doom2.wad", kind: "doom2-iwad", region: "", desc: "Doom II IWAD (not in the list)", sniffed: true };
    if (lumps.has("E1M1") && lumps.has("MUS_E1M1")) return { name: "heretic.wad", kind: "heretic-iwad", region: "", desc: "Heretic IWAD (not in the list)", sniffed: true };
    if (lumps.has("E1M1") && lumps.has("D_E1M1")) return { name: "doom.wad", kind: "doom-iwad", region: "", desc: "Doom IWAD (not in the list)", sniffed: true };
    if (lumps.has("MAP01") && (lumps.has("ENDSTRF") || lumps.has("SCRIPT00"))) return { name: "strife1.wad", kind: "strife-iwad", region: "", desc: "Strife IWAD (not in the list)", sniffed: true };
    if (lumps.has("MAP01") && lumps.has("BEHAVIOR")) return { name: "hexen.wad", kind: "hexen-iwad", region: "", desc: "Hexen IWAD (not in the list)", sniffed: true };
    return null;
}

export function identify(bytes) {
    const hash = md5(bytes);
    const known = KNOWN.get(hash);
    if (known) return { md5: hash, ...known, known: true };
    // Copier header (512 bytes in front of a whole number of KiB), e.g. PC Engine system cards
    if (bytes.length % 1024 === 512 && bytes.length > 1024) {
        const bare = KNOWN.get(md5(bytes.subarray(512)));
        if (bare) return { md5: hash, ...bare, known: true, header: 512 };
    }
    const guess = sniff(bytes) || sniffIwad(bytes);
    return guess ? { md5: hash, ...guess, known: false } : { md5: hash, known: false };
}

function ruleFor(table, ctx) {
    for (const r of table.need || []) {
        if (!r.when) return r;
        if (r.when === "disc" && ctx.disc) return r;
        if (r.when === "cdtv" && ctx.disc && ctx.cdtv) return r;
        if (r.when.startsWith("ext:") && lower(ctx.ext || "") === r.when.slice(4)) return r;
    }
    return null;
}

/**
 * Of the files a host offers for a whole platform, the paths the game's BIOS rule doesn't take.
 * "all" rules keep every listed file, "one" rules keep the first present (rule.prefer first, then rule order).
 */
export function unneededBios(core, files, ctx) {
    const table = CORES[core];
    const rule = table ? ruleFor(table, ctx || {}) : null;
    if (!rule) return [];
    const plan = planBios(core, files, ctx);
    const bySlot = new Map(plan.used.map((u) => [u.slot, u.from]));
    const keep = new Set();
    if (rule.all) {
        for (const n of rule.all) if (bySlot.has(n)) keep.add(bySlot.get(n));
    } else if (rule.one) {
        const order = (rule.prefer || []).concat(rule.one);
        const pick = order.find((n) => bySlot.has(n));
        if (pick) keep.add(bySlot.get(pick));
    }
    if (!keep.size) return [];
    return files.map((f) => f.path).filter((p) => !keep.has(p));
}

/**
 * Work out where each supplied BIOS file goes for a core, and whether the game has what it needs.
 * files: [{ path, md5, kind?, name?, desc?, region?, known }] (path relative to "/", from identify())
 * ctx: { disc, cdtv, ext }
 * Returns { table, moves: [{from,to}], copies: [{from,to}], used: [...], missing: [names] | null, rule, status }
 */
export function planBios(core, files, ctx) {
    const table = CORES[core];
    if (!table) return null;
    ctx = ctx || {};
    const filled = new Map();
    const moves = [], copies = [];
    const taken = new Set();
    const pathOf = new Map(files.map((f) => [f, f.path]));
    const off = new Set(table.slots.filter((s) => s.onlyExt && !s.onlyExt.includes(lower(ctx.ext || ""))));
    const slots = table.slots.filter((s) => !off.has(s));
    const fits = (s, f) => f.kind && s.kinds.includes(f.kind) && (!s.region || (f.region || "").includes(s.region));
    const place = (s, f, how) => {
        const at = pathOf.get(f);
        if (!taken.has(f)) {
            if (lower(at) !== lower(s.as)) moves.push({ from: at, to: s.as });
            pathOf.set(f, s.as);
            taken.add(f);
        } else {
            copies.push({ from: at, to: s.as });
        }
        filled.set(s.as, { slot: s.as, from: f.path, md5: f.md5, desc: f.desc || "", how: f.free && how !== "stand-in" ? "free" : how, known: !!f.known, free: !!f.free });
    };
    // 1. File already has the slot's name (exact path, or same file name), and isn't known to be something else
    for (const s of slots) {
        const f = files.find((x) => !taken.has(x) && (lower(x.path) === lower(s.as) || lower(base(x.path)) === lower(base(s.as))) && (!x.kind || fits(s, x) || !x.known));
        if (f) place(s, f, f.known ? "verified" : "unverified");
    }
    // 2. Recognised dumps go to the slot for their kind + region
    for (const f of files) {
        if (taken.has(f) || !f.kind) continue;
        const s = slots.find((x) => !filled.has(x.as) && fits(x, f));
        if (s) place(s, f, f.known ? "verified" : "recognised");
    }
    // 3. One unrecognised file for a core with a single main slot
    const unknown = files.filter((f) => !taken.has(f) && !f.kind);
    if (table.unknownAs && !filled.has(table.unknownAs) && unknown.length && slots.some((x) => x.as === table.unknownAs)) {
        const s = slots.find((x) => x.as === table.unknownAs);
        place(s, unknown[0], "unverified");
    }
    // 4. Stand-ins for empty slots
    for (const s of slots) {
        if (filled.has(s.as) || !s.fallback) continue;
        const f = files.find((x) => x.kind && s.fallback.includes(x.kind));
        if (f) place(s, f, "stand-in");
    }
    // 5. Files for slots this game doesn't use
    const drop = files.filter((f) => !taken.has(f) && [...off].some((s) => lower(base(f.path)) === lower(base(s.as)) || (f.kind && s.kinds.includes(f.kind)))).map((f) => f.path);
    const rule = ruleFor(table, ctx);
    let missing = null;
    if (rule) {
        if (rule.all) missing = rule.all.filter((n) => !filled.has(n));
        else if (rule.one && !rule.one.some((n) => filled.has(n))) missing = rule.one.slice();
        if (missing && !missing.length) missing = null;
    }
    const used = [...filled.values()];
    let status;
    if (missing) status = "missing";
    else if (used.length === 0) status = table.builtin ? "builtin" : "none";
    else if (used.every((u) => u.free)) status = "free";
    else if (used.every((u) => u.how !== "unverified")) status = "real";
    else status = "unverified";
    const unused = files.filter((f) => !taken.has(f) && !drop.includes(f.path)).map((f) => f.path);
    return { system: table.system, builtin: table.builtin || null, freeBios: FREE[core] ? FREE[core].name : null, moves, copies, drop, used, unused, missing, rule, status };
}

// Known dumps that fit a slot, the one named like the slot first: [{ md5, name, desc, region }]
export function slotDumps(core, as) {
    const table = CORES[core];
    const s = table && table.slots.find((x) => x.as === as);
    if (!s) return [];
    const dumps = DUMPS.filter((d) => s.kinds.includes(d[3] || d[1]) && (!s.region || (d[4] || "").includes(s.region)))
        .map((d) => ({ md5: d[0], name: d[1], desc: d[2], region: d[4] || "" }));
    const i = dumps.findIndex((d) => d.name === base(as));
    if (i > 0) dumps.unshift(dumps.splice(i, 1)[0]);
    return dumps;
}

// What a missing slot needs, for messages: "scph5501.bin (md5 490f…)"
export function describeSlot(core, as) {
    const exact = slotDumps(core, as)[0];
    return exact ? base(as) + " (md5 " + exact.md5 + ")" : base(as);
}

export function missingText(core, plan) {
    const r = plan.rule;
    const list = plan.missing.map((n) => base(n));
    if (r && r.one) return plan.system + " needs one of: " + list.join(", ");
    return plan.system + " needs: " + list.join(", ");
}
