'use strict';

/**
 * 平台定义表
 * key      : 平台内部标识（同时也是 GAME 目录下的子目录名，不区分大小写）
 * label    : 展示名称
 * short    : 侧栏短名
 * system   : libretro 缩略图库对应的系统名（封面抓取用）
 * exts     : 可作为游戏入口的文件扩展名
 * folder   : 该平台以文件夹形式存放时，内部查找的入口文件扩展名
 * emulator : 首选模拟器 key（见 emulators.js）
 * core     : RetroArch 核心优先列表
 * color    : 主题强调色
 */

const PLATFORMS = [
  {
    key: 'FC', label: 'FC 红白机', short: 'FC', system: 'Nintendo - Nintendo Entertainment System',
    exts: ['.nes', '.unf', '.fds', '.nsf', '.zip', '.7z'], folder: [],
    emulator: 'retroarch', cores: ['mesen', 'fceumm', 'nestopia', 'quicknes'], color: '#e05a5a', glyph: 'FC'
  },
  {
    key: 'SFC', label: 'SFC 超任', short: 'SFC', system: 'Nintendo - Super Nintendo Entertainment System',
    exts: ['.smc', '.sfc', '.fig', '.swc', '.zip', '.7z'], folder: [],
    emulator: 'retroarch', cores: ['snes9x', 'bsnes', 'bsnes_mercury_balanced', 'mesen-s'], color: '#c77dff', glyph: 'SFC'
  },
  {
    key: 'GBA', label: 'GBA', short: 'GBA', system: 'Nintendo - Game Boy Advance',
    exts: ['.gba', '.zip', '.7z'], folder: [],
    emulator: 'retroarch', cores: ['mgba', 'vbam', 'vba_next'], color: '#7b6cff', glyph: 'GBA'
  },
  {
    key: 'MD', label: 'MD 世嘉五代', short: 'MD', system: 'Sega - Mega Drive - Genesis',
    exts: ['.bin', '.md', '.gen', '.smd', '.zip', '.7z'], folder: [],
    emulator: 'retroarch', cores: ['genesis_plus_gx', 'picodrive', 'blastem'], color: '#4aa3ff', glyph: 'MD'
  },
  {
    key: 'JIEJI', label: '街机', short: '街机', system: 'FBNeo - Arcade Games',
    exts: ['.zip', '.7z'], folder: [],
    emulator: 'retroarch', cores: ['fbneo', 'mame', 'mame2003_plus'], color: '#ff8a3d', glyph: 'ARC'
  },
  {
    key: 'PS1', label: 'PS1', short: 'PS1', system: 'Sony - PlayStation',
    exts: ['.cue', '.chd', '.pbp', '.m3u', '.iso', '.img'], folder: ['.cue', '.chd', '.m3u', '.pbp', '.iso'],
    // 默认走 RetroArch：DuckStation 在部分机器上连 .cue 都打不开（报“文件不存在”），
    // 表现为进游戏黑屏。RetroArch + swanstation 更稳，用户仍可在设置里改回 DuckStation。
    emulator: 'retroarch', cores: ['swanstation', 'pcsx_rearmed'], color: '#8fa3b8', glyph: 'PS1'
  },
  {
    key: 'PS2', label: 'PS2', short: 'PS2', system: 'Sony - PlayStation 2',
    exts: ['.iso', '.chd', '.mdf', '.bin'], folder: ['.iso', '.chd'],
    emulator: 'pcsx2', cores: ['pcsx2'], color: '#5a7fd6', glyph: 'PS2'
  },
  {
    key: 'PS3', label: 'PS3', short: 'PS3', system: 'Sony - PlayStation 3',
    exts: ['.iso', '.pkg'], folder: ['EBOOT.BIN', '.iso'],
    emulator: 'rpcs3', cores: [], color: '#3d6ea8', glyph: 'PS3'
  },
  {
    key: 'PSP', label: 'PSP', short: 'PSP', system: 'Sony - PlayStation Portable',
    exts: ['.iso', '.cso', '.pbp'], folder: ['.iso', '.cso'],
    emulator: 'ppsspp', cores: ['ppsspp'], color: '#6f8cff', glyph: 'PSP'
  },
  {
    key: 'DC', label: 'DC 梦工厂', short: 'DC', system: 'Sega - Dreamcast',
    exts: ['.gdi', '.cdi', '.chd', '.mds', '.cue'], folder: ['.gdi', '.chd', '.cdi', '.cue'],
    emulator: 'retroarch', cores: ['flycast'], color: '#ff6b9d', glyph: 'DC'
  },
  {
    key: 'Saturn', label: 'SS 土星', short: 'SS', system: 'Sega - Saturn',
    exts: ['.cue', '.chd', '.iso', '.bin'], folder: ['.cue', '.chd'],
    emulator: 'retroarch', cores: ['kronos', 'mednafen_saturn', 'yabause'], color: '#b0a08c', glyph: 'SS'
  },
  {
    key: 'Naomi', label: 'NAOMI', short: 'NAOMI', system: 'Sega - Naomi',
    exts: ['.zip', '.7z', '.bin', '.dat'], folder: ['.zip', '.bin'],
    emulator: 'retroarch', cores: ['flycast'], color: '#ffb03d', glyph: 'NAO'
  },
  {
    key: '3DS', label: '3DS', short: '3DS', system: 'Nintendo - Nintendo 3DS',
    exts: ['.3ds', '.cci', '.cxi', '.cia', '.3dsx'], folder: [],
    emulator: 'azahar', cores: ['citra'], color: '#ff5f57', glyph: '3DS'
  },
  {
    key: 'SWITCH', label: 'Nintendo Switch', short: 'Switch', system: 'Nintendo - Nintendo Switch',
    exts: ['.nsp', '.xci', '.nca'], folder: [],
    emulator: 'ryujinx', cores: [], color: '#e60012', glyph: 'NS'
  },
  {
    key: 'WIIU', label: 'WIIU', short: 'WIIU', system: 'Nintendo - Wii U',
    exts: ['.wud', '.wux', '.rpx'], folder: ['.rpx', '.wud', '.wux'],
    emulator: 'cemu', cores: [], color: '#00a0e9', glyph: 'WIIU'
  },
  {
    key: 'windows', label: 'Windows 本地', short: 'Windows', system: '',
    exts: ['.lnk', '.exe', '.url', '.bat'], folder: ['.exe'],
    emulator: 'direct', cores: [], color: '#5fd0a8', glyph: 'PC'
  },
  {
    key: 'STEAM', label: 'Steam', short: 'Steam', system: '',
    exts: [], folder: [],
    emulator: 'steam', cores: [], color: '#66c0f4', glyph: 'STM'
  },
  {
    key: 'EPIC', label: 'Epic Games', short: 'Epic', system: '',
    exts: [], folder: [], emulator: 'launcher', cores: [], color: '#3f7bf5', glyph: 'EPC'
  },
  {
    key: 'GOG', label: 'GOG', short: 'GOG', system: '',
    exts: [], folder: [], emulator: 'launcher', cores: [], color: '#a86bf0', glyph: 'GOG'
  },
  {
    key: 'EA', label: 'EA / Origin', short: 'EA', system: '',
    exts: [], folder: [], emulator: 'launcher', cores: [], color: '#f07a4a', glyph: 'EA'
  },
  {
    key: 'BATTLENET', label: 'Battle.net', short: 'BNet', system: '',
    exts: [], folder: [], emulator: 'launcher', cores: [], color: '#4ab8f0', glyph: 'BNet'
  },
  {
    key: 'UBISOFT', label: 'Ubisoft', short: 'UBI', system: '',
    exts: [], folder: [], emulator: 'launcher', cores: [], color: '#4f9de0', glyph: 'UBI'
  }
];

const PLATFORM_MAP = new Map(PLATFORMS.map((p) => [p.key.toLowerCase(), p]));

function getPlatform(key) {
  if (!key) return null;
  return PLATFORM_MAP.get(String(key).toLowerCase()) || null;
}

/** 目录名可能出现别名，做一些归一 */
const ALIASES = {
  nes: 'FC', famicom: 'FC', snes: 'SFC', superfamicom: 'SFC',
  megadrive: 'MD', genesis: 'MD', arcade: 'JIEJI', mame: 'JIEJI', fba: 'JIEJI',
  playstation: 'PS1', psx: 'PS1', psone: 'PS1',
  dreamcast: 'DC', saturn: 'Saturn', ss: 'Saturn',
  ns: 'SWITCH', switch: 'SWITCH', nsw: 'SWITCH',
  wiiu: 'WIIU', three_ds: '3DS', n3ds: '3DS', pc: 'windows', win: 'windows',
  epic: 'EPIC', epicgames: 'EPIC', gog: 'GOG', goggalaxy: 'GOG',
  origin: 'EA', ea: 'EA', eadesktop: 'EA',
  battlenet: 'BATTLENET', blizzard: 'BATTLENET',
  ubisoft: 'UBISOFT', ubisoftconnect: 'UBISOFT', uplay: 'UBISOFT'
};

function resolvePlatformKey(folderName) {
  const direct = getPlatform(folderName);
  if (direct) return direct.key;
  const alias = ALIASES[String(folderName || '').toLowerCase()];
  if (alias) return alias;
  for (const p of PLATFORMS) {
    if (p.key.toLowerCase() === String(folderName || '').toLowerCase()) return p.key;
  }
  return null;
}

module.exports = { PLATFORMS, getPlatform, resolvePlatformKey };
