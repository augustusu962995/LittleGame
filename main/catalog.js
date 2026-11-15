'use strict';

/**
 * 官方游戏目录（v1.10）
 * ------------------------------------------------------------------
 * 只做「目录条目」：从 Steam 官方公开商店接口取 PC 游戏名称 / AppID，
 * 从公开资料整理的主机作品目录取标题 / 年份 / 开发商，封面只从 Steam
 * 官方 CDN 下载。所有条目 installed:false，不含任何游戏文件、下载直链、
 * 密钥或第三方包内容。点 PC 条目打开 Steam 官方商店页；点主机条目提示
 * 需自行准备游戏文件。
 *
 * 目录数据落盘 data/catalog.json，封面落盘 data/covers/，离线可用。
 * 所有网络请求均为异步，不阻塞 Electron 主线程。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { curlJsonAsync, curlBufferAsync } = require('./sources/common');

const FILE_NAME = 'catalog.json';
const STEAM_LIMIT = 260;
const CDN = 'https://cdn.cloudflare.steamstatic.com/steam/apps/';
// 官方商店的免费/新品列表偶尔混入软件、试玩版、原声带，目录里只保留游戏
const NON_GAME = /\bdemo\b|\bplaytest\b|\bsoundtrack\b|\bsdk\b|\bbenchmark\b|obs studio|\bsoftware\b|原声带|试玩版|测试版|抢先体验测试/i;

function hashId(s) {
  return crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 14);
}

function gameId(kind, key) {
  return hashId('CATALOG|' + kind + '|' + key);
}

function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[®™©:：!！?？'’\-_.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 官方商店搜索 / 精选接口（无需登录、无需 API Key） */
const SEARCH_URLS = [
  ['热门', 'https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=topsellers&cc=cn&l=schinese'],
  ['新品', 'https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=popularnew&cc=cn&l=schinese'],
  ['特惠', 'https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=specials&cc=cn&l=schinese'],
  ['免费开玩', 'https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&maxprice=free&cc=cn&l=schinese'],
  ['即将推出', 'https://store.steampowered.com/search/results/?query&start=0&count=100&json=1&filter=popularcomingsoon&cc=cn&l=schinese'],
  ['新品推荐', 'https://store.steampowered.com/search/results/?query&start=100&count=100&json=1&filter=popularnew&cc=cn&l=schinese'],
  ['热门更多', 'https://store.steampowered.com/search/results/?query&start=100&count=100&json=1&filter=topsellers&cc=cn&l=schinese']
];
const FEATURED_URL = 'https://store.steampowered.com/api/featuredcategories?cc=cn&l=schinese';

/** 断网时的兜底：Steam 官方商店公开可见的代表作 */
const STEAM_FALLBACK = [
  ['730', 'Counter-Strike 2'], ['570', 'Dota 2'], ['578080', 'PUBG: BATTLEGROUNDS'],
  ['1172470', 'Apex Legends'], ['230410', 'Warframe 星际战甲'], ['1091500', 'Cyberpunk 2077'],
  ['1245620', 'ELDEN RING'], ['1086940', 'Baldur\'s Gate 3'], ['367520', 'Hollow Knight'],
  ['413150', 'Stardew Valley'], ['268910', 'Cuphead'], ['1145360', 'Hades'],
  ['504230', 'Celeste'], ['105600', 'Terraria'], ['391540', 'Undertale'],
  ['588650', 'Dead Cells'], ['620', 'Portal 2'], ['400', 'Portal'],
  ['220', 'Half-Life 2'], ['440', 'Team Fortress 2'], ['252950', 'Rocket League'],
  ['945360', 'Among Us'], ['292030', 'The Witcher 3: Wild Hunt'], ['271590', 'Grand Theft Auto V'],
  ['381210', 'Dead by Daylight'], ['322330', 'Don\'t Starve Together'], ['236390', 'War Thunder'],
  ['242760', 'The Forest'], ['275850', 'No Man\'s Sky'], ['239140', 'Dying Light'],
  ['892970', 'Valheim'], ['1203220', '永劫无间 NARAKA: BLADEPOINT'], ['1593500', 'God of War'],
  ['1145360', 'Hades'], ['990080', 'Horizon Zero Dawn'], ['381210', 'Dead by Daylight']
].map(([appid, title]) => ({ appid, title, group: '经典', cover: '' }))
  .filter((x, i, arr) => arr.findIndex((y) => y.appid === x.appid) === i);

/**
 * 公开的 Nintendo Switch 作品目录（标题 / 年份 / 开发商 / 类型为公开资料整理）。
 * en 仅用于到 Steam 官方商店查找同名作品的竖版封面；任天堂第一方作品
 * 没有 Steam 版，留空，界面用「平台配色 + 标题」自动生成封面。
 */
const SWITCH_TITLES = [
  ['塞尔达传说 旷野之息', 2017, '任天堂', '动作冒险', 'The Legend of Zelda Breath of the Wild'],
  ['塞尔达传说 王国之泪', 2023, '任天堂', '动作冒险', 'The Legend of Zelda Tears of the Kingdom'],
  ['超级马力欧 奥德赛', 2017, '任天堂', '平台动作', 'Super Mario Odyssey'],
  ['马力欧卡丁车8 豪华版', 2017, '任天堂', '竞速', 'Mario Kart 8 Deluxe'],
  ['集合啦！动物森友会', 2020, '任天堂', '生活模拟', ''],
  ['任天堂明星大乱斗 特别版', 2018, '任天堂', '格斗', ''],
  ['斯普拉遁2', 2017, '任天堂', '射击', ''],
  ['斯普拉遁3', 2022, '任天堂', '射击', ''],
  ['超级马力欧派对', 2018, '任天堂', '派对', ''],
  ['马力欧派对 超级巨星', 2021, '任天堂', '派对', ''],
  ['健身环大冒险', 2019, '任天堂', '健身', ''],
  ['宝可梦 Let\'s Go! 皮卡丘', 2018, 'Game Freak', '角色扮演', ''],
  ['宝可梦 Let\'s Go! 伊布', 2018, 'Game Freak', '角色扮演', ''],
  ['宝可梦 剑', 2019, 'Game Freak', '角色扮演', ''],
  ['宝可梦 盾', 2019, 'Game Freak', '角色扮演', ''],
  ['宝可梦 朱', 2022, 'Game Freak', '角色扮演', ''],
  ['宝可梦 紫', 2022, 'Game Freak', '角色扮演', ''],
  ['宝可梦传说 阿尔宙斯', 2022, 'Game Freak', '角色扮演', ''],
  ['宝可梦 晶灿钻石', 2021, 'ILCA', '角色扮演', ''],
  ['宝可梦 明亮珍珠', 2021, 'ILCA', '角色扮演', ''],
  ['异度神剑2', 2017, 'Monolith Soft', '角色扮演', ''],
  ['异度神剑3', 2022, 'Monolith Soft', '角色扮演', ''],
  ['火焰纹章 风花雪月', 2019, 'Intelligent Systems', '策略', ''],
  ['火焰纹章 Engage', 2023, 'Intelligent Systems', '策略', ''],
  ['路易吉洋馆3', 2019, 'Next Level Games', '动作冒险', ''],
  ['纸片马力欧 折纸国王', 2020, 'Intelligent Systems', '角色扮演', ''],
  ['超级马力欧 3D世界 + 狂怒世界', 2021, '任天堂', '平台动作', ''],
  ['新超级马力欧兄弟U 豪华版', 2019, '任天堂', '平台动作', ''],
  ['超级马力欧创作家2', 2019, '任天堂', '平台动作', ''],
  ['耀西的手工世界', 2019, 'Good-Feel', '平台动作', ''],
  ['星之卡比 探索发现', 2022, 'HAL 研究所', '平台动作', ''],
  ['星之卡比 新星同盟', 2018, 'HAL 研究所', '平台动作', ''],
  ['大金刚 热带寒流', 2018, 'Retro Studios', '平台动作', ''],
  ['密特罗德 生存恐惧', 2021, 'MercurySteam', '动作冒险', ''],
  ['密特罗德 究极 复刻版', 2023, 'Retro Studios', '动作冒险', ''],
  ['皮克敏3 豪华版', 2020, '任天堂', '策略', ''],
  ['皮克敏4', 2023, '任天堂', '策略', ''],
  ['ARMS', 2017, '任天堂', '格斗', ''],
  ['Nintendo Switch Sports', 2022, '任天堂', '体育', ''],
  ['世界游戏大全51', 2020, '任天堂', '桌游', ''],
  ['1-2-Switch', 2017, '任天堂', '派对', ''],
  ['塞尔达无双 灾厄启示录', 2020, '光荣特库摩', '无双动作', 'Hyrule Warriors Age of Calamity'],
  ['猎天使魔女3', 2022, 'PlatinumGames', '动作', 'Bayonetta 3'],
  ['异界锁链', 2019, 'PlatinumGames', '动作', 'Astral Chain'],
  ['歧路旅人', 2018, 'Square Enix', '角色扮演', 'Octopath Traveler'],
  ['歧路旅人2', 2023, 'Square Enix', '角色扮演', 'Octopath Traveler II'],
  ['勇者斗恶龙XI S 寻觅逝去的时光', 2019, 'Square Enix', '角色扮演', 'Dragon Quest XI S'],
  ['勇者斗恶龙 建造者2', 2018, 'Square Enix', '建造', 'Dragon Quest Builders 2'],
  ['怪物猎人 崛起', 2021, 'CAPCOM', '动作', 'Monster Hunter Rise'],
  ['怪物猎人 崛起 曙光', 2022, 'CAPCOM', '动作', 'Monster Hunter Rise Sunbreak'],
  ['怪物猎人物语2 破灭之翼', 2021, 'CAPCOM', '角色扮演', 'Monster Hunter Stories 2'],
  ['龙珠 斗士Z', 2018, 'Arc System Works', '格斗', 'Dragon Ball FighterZ'],
  ['龙珠Z 卡卡罗特', 2020, 'CyberConnect2', '角色扮演', 'Dragon Ball Z Kakarot'],
  ['女神异闻录5 皇家版', 2022, 'Atlus', '角色扮演', 'Persona 5 Royal'],
  ['尼尔：机械纪元', 2022, 'PlatinumGames', '动作', 'NieR Automata'],
  ['巫师3 狂猎 完全版', 2019, 'CD Projekt RED', '角色扮演', 'The Witcher 3 Wild Hunt'],
  ['上古卷轴5 天际', 2017, 'Bethesda', '角色扮演', 'The Elder Scrolls V Skyrim'],
  ['毁灭战士 永恒', 2020, 'id Software', '射击', 'Doom Eternal'],
  ['毁灭战士', 2016, 'id Software', '射击', 'Doom'],
  ['胡闹厨房2', 2018, 'Ghost Town Games', '派对', 'Overcooked 2'],
  ['胡闹厨房 全都好吃', 2020, 'Ghost Town Games', '派对', 'Overcooked All You Can Eat'],
  ['胡闹搬家', 2020, 'SMG Studio', '派对', 'Moving Out'],
  ['双人成行', 2022, 'Hazelight', '动作冒险', 'It Takes Two'],
  ['文明6', 2018, '2K', '策略', 'Sid Meier Civilization VI'],
  ['火箭联盟', 2017, 'Psyonix', '竞速', 'Rocket League'],
  ['我的世界', 2017, 'Mojang', '沙盒', 'Minecraft'],
  ['泰拉瑞亚', 2019, 'Re-Logic', '沙盒', 'Terraria'],
  ['星露谷物语', 2017, 'ConcernedApe', '模拟经营', 'Stardew Valley'],
  ['空洞骑士', 2018, 'Team Cherry', '动作', 'Hollow Knight'],
  ['蔚蓝', 2018, 'Matt Makes Games', '平台动作', 'Celeste'],
  ['茶杯头', 2019, 'Studio MDHR', '动作', 'Cuphead'],
  ['哈迪斯', 2020, 'Supergiant Games', '动作', 'Hades'],
  ['死亡细胞', 2018, 'Motion Twin', '动作', 'Dead Cells'],
  ['挺进地牢', 2017, 'Dodge Roll', '射击', 'Enter the Gungeon'],
  ['传说之下', 2017, 'Toby Fox', '角色扮演', 'Undertale'],
  ['铲子骑士', 2014, 'Yacht Club Games', '平台动作', 'Shovel Knight'],
  ['以撒的结合 胎衣+', 2017, 'Edmund McMillen', '动作', 'The Binding of Isaac Afterbirth'],
  ['人类一败涂地', 2017, 'No Brakes Games', '解谜', 'Human Fall Flat'],
  ['索尼克 狂热', 2017, 'SEGA', '平台动作', 'Sonic Mania'],
  ['索尼克 未知边境', 2022, 'SEGA', '动作冒险', 'Sonic Frontiers'],
  ['索尼克 超级巨星', 2023, 'SEGA', '平台动作', 'Sonic Superstars'],
  ['洛克人11 命运的齿轮', 2018, 'CAPCOM', '平台动作', 'Mega Man 11'],
  ['逆转裁判123 成步堂精选集', 2019, 'CAPCOM', '冒险', 'Phoenix Wright Ace Attorney Trilogy'],
  ['符文工房4 豪华版', 2019, 'Marvelous', '角色扮演', 'Rune Factory 4 Special'],
  ['牧场物语 重聚矿石镇', 2019, 'Marvelous', '模拟经营', 'Story of Seasons Friends of Mineral Town'],
  ['太鼓达人 Nintendo Switch 版', 2018, '万代南梦宫', '音乐', ''],
  ['俄罗斯方块99', 2019, '任天堂', '益智', ''],
  ['噗哟噗哟俄罗斯方块2', 2020, 'SEGA', '益智', 'Puyo Puyo Tetris 2'],
  ['超级炸弹人R', 2017, 'KONAMI', '动作', 'Super Bomberman R'],
  ['哆啦A梦 牧场物语', 2019, '万代南梦宫', '模拟经营', 'Doraemon Story of Seasons'],
  ['进击的巨人2', 2018, '光荣特库摩', '动作', 'Attack on Titan 2'],
  ['无双大蛇3', 2018, '光荣特库摩', '无双动作', 'Warriors Orochi 4'],
  ['三国志14', 2020, '光荣特库摩', '策略', 'Romance of the Three Kingdoms XIV'],
  ['GRIS', 2019, 'Nomada Studio', '解谜', 'GRIS'],
  ['INSIDE', 2017, 'Playdead', '解谜', 'INSIDE'],
  ['LIMBO', 2017, 'Playdead', '解谜', 'LIMBO'],
  ['去月球', 2019, 'Freebird Games', '冒险', 'To the Moon']
].map(([title, year, developer, genre, en]) => ({
  title, year, developer, genre, en, cover: '', steamAppId: ''
}));

/* ------------------------------------------------------------ 通用工具 */
async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) {
      const idx = i++;
      try { out[idx] = await fn(list[idx], idx); } catch { out[idx] = null; }
    }
  }));
  return out;
}

function appIdOf(item) {
  if (!item) return '';
  const s = String(item.logo || item.header_image || item.large_capsule_image || '');
  const m = s.match(/\/steam\/apps\/(\d+)\//) || s.match(/\/apps\/(\d+)\//);
  if (m) return m[1];
  return item.id && item.type === 0 ? String(item.id) : (item.id ? String(item.id) : '');
}

function catalogPath(dataDir) { return path.join(dataDir, FILE_NAME); }

function load(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(catalogPath(dataDir), 'utf8'));
    if (raw && Array.isArray(raw.steam) && Array.isArray(raw.switch)) return raw;
  } catch { /* 首次运行 / 断网 */ }
  return {
    version: 1, fetchedAt: 0, offline: true,
    steam: STEAM_FALLBACK.slice(),
    switch: SWITCH_TITLES.map((x) => Object.assign({}, x))
  };
}

function save(dataDir, data) {
  const dest = catalogPath(dataDir);
  const tmp = dest + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, dest);
}

function status(dataDir) {
  const d = load(dataDir);
  return {
    offline: !!d.offline,
    fetchedAt: d.fetchedAt || 0,
    steamCount: d.steam.length,
    switchCount: d.switch.length,
    coverCount: [...d.steam, ...d.switch].filter((x) => x.cover).length,
    total: d.steam.length + d.switch.length
  };
}

/* ------------------------------------------------------------ 拉取官方目录 */
async function refresh(dataDir, onProgress = () => {}) {
  onProgress({ phase: 'fetch', done: 0, total: SEARCH_URLS.length + 1, message: '正在读取 Steam 官方商店目录…' });
  const jobs = SEARCH_URLS.map(([group, url]) => ({ group, url }))
    .concat([{ group: '精选', url: FEATURED_URL, featured: true }]);

  const results = await mapLimit(jobs, 4, async (job) => ({ job, data: await curlJsonAsync(job.url, 15000) }));
  const map = new Map();
  let done = 0;
  for (const r of results) {
    done++;
    onProgress({ phase: 'fetch', done, total: jobs.length, message: `官方目录 ${done}/${jobs.length}…` });
    if (!r || !r.data) continue;
    const lists = r.job.featured
      ? ['top_sellers', 'new_releases', 'specials', 'coming_soon'].map((k) => ({ group: r.job.group, items: (r.data[k] || {}).items || [] }))
      : [{ group: r.job.group, items: r.data.items || [] }];
    for (const list of lists) {
      for (const it of list.items) {
        const appid = appIdOf(it);
        const title = String(it.name || '').trim();
        if (!appid || !title || !/^\d+$/.test(appid)) continue;
        if (NON_GAME.test(title)) continue;
        if (!map.has(appid)) map.set(appid, { appid, title, group: list.group, cover: '' });
      }
    }
  }

  const previous = load(dataDir);
  const oldCovers = new Map([...previous.steam, ...previous.switch].filter((x) => x.cover).map((x) => [x.appid || x.title, x.cover]));
  const steam = [...map.values()].slice(0, STEAM_LIMIT).map((x) => Object.assign(x, { cover: oldCovers.get(x.appid) || '' }));
  if (!steam.length) {
    // 官方接口临时不可用：保留已有数据，不把库清空
    if (!previous.offline) return previous;
    steam.push(...STEAM_FALLBACK);
  }

  const oldSwitch = new Map(previous.switch.map((x) => [x.title, x]));
  const sw = SWITCH_TITLES.map((x) => {
    const old = oldSwitch.get(x.title) || {};
    return Object.assign({}, x, {
      cover: old.cover || '', steamAppId: old.steamAppId || ''
    });
  });

  const data = { version: 1, fetchedAt: Date.now(), offline: false, steam, switch: sw };
  save(dataDir, data);
  onProgress({ phase: 'done', done: jobs.length, total: jobs.length, message: `官方目录已更新：PC ${steam.length} / Switch ${sw.length}` });
  return data;
}

/* ------------------------------------------------------------ 官方封面 */
async function storesearchAppId(title) {
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(title)}&l=english&cc=us`;
  const j = await curlJsonAsync(url, 10000);
  const items = j && Array.isArray(j.items) ? j.items : [];
  const target = norm(title);
  if (!target || target.length < 4) return '';
  // 只接受官方名称与查询名一致、或官方名称仅多出少量副标题字符的结果，
  // 避免「Bayonetta 3」误配到「Bayonetta」这类错封面。
  for (const it of items) {
    const n = norm(it.name);
    if (n === target || (n.includes(target) && n.length - target.length <= 4)) return String(it.id);
  }
  return '';
}

async function fetchCoverBuffer(appid) {
  const buf = await curlBufferAsync(CDN + appid + '/library_600x900.jpg', 15000);
  if (!buf || buf.length < 3000 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  return buf;
}

function coverRel(kind, key) {
  return path.join(kind, String(key).replace(/[^a-zA-Z0-9_-]/g, '_') + '.jpg');
}

/**
 * 下载官方竖版封面。onCover(item, relPath) 用于实时把新封面推给界面。
 * Switch 条目先用官方商店按英文名找同名作品，找不到就保留程序化封面。
 */
async function downloadCovers(dataDir, coverDir, onProgress = () => {}, onCover = () => {}) {
  const data = load(dataDir);
  fs.mkdirSync(path.join(coverDir, 'STEAM'), { recursive: true });
  fs.mkdirSync(path.join(coverDir, 'SWITCH'), { recursive: true });
  const total = data.steam.length + data.switch.length;
  let done = 0;
  let added = 0;

  const work = async (item, kind) => {
    const rel = coverRel(kind, kind === 'STEAM' ? item.appid : hashId(item.title));
    if (item.cover && fs.existsSync(path.join(coverDir, item.cover))) return;
    let appid = kind === 'STEAM' ? item.appid : item.steamAppId;
    if (kind === 'SWITCH' && !appid && item.en) {
      appid = await storesearchAppId(item.en);
      item.steamAppId = appid || '';
    }
    if (!appid) return;
    const buf = await fetchCoverBuffer(appid);
    if (!buf) return;
    fs.writeFileSync(path.join(coverDir, rel), buf);
    item.cover = rel;
    added++;
    const key = kind === 'STEAM' ? item.appid : item.title;
    try { onCover({ id: gameId(kind, key), rel, platform: kind }); } catch { /* 界面可能已关闭 */ }
  };

  await mapLimit(data.steam, 8, async (item) => {
    done++;
    if (done % 20 === 0) onProgress({ phase: 'covers', done, total, message: `正在下载官方封面 ${done}/${total}…` });
    await work(item, 'STEAM');
  });
  await mapLimit(data.switch, 5, async (item) => {
    done++;
    if (done % 10 === 0) onProgress({ phase: 'covers', done, total, message: `正在匹配封面 ${done}/${total}…` });
    await work(item, 'SWITCH');
  });

  save(dataDir, data);
  onProgress({ phase: 'done', done: total, total, message: `封面完成，新增 ${added} 张官方竖版封面` });
  return { added, total, coverCount: status(dataDir).coverCount };
}

/* ------------------------------------------------------------ 转成统一库对象 */
function toGames(data) {
  const now = Date.now();
  const out = [];
  for (const it of data.steam || []) {
    const appid = String(it.appid || '');
    if (!appid) continue;
    out.push({
      id: gameId('STEAM', appid),
      title: it.title, sortTitle: it.title, platform: 'STEAM',
      path: '', entry: null, size: 0, added: now,
      playtime: 0, playCount: 0, lastPlayed: 0,
      favorite: false, hidden: false, cover: it.cover || null, localCover: null,
      source: 'Steam 官方目录', external: 'src:catalog', sourceKey: 'catalog',
      nativeId: 'catalog:steam:' + appid, appid,
      installed: false,
      launch: { kind: 'url', url: `https://store.steampowered.com/app/${appid}/` },
      note: `官方目录 · ${it.group || '商店'} · 未安装，点开前往 Steam 官方商店`,
      metadata: { description: '', year: '', developer: '', genre: it.group || '', origin: '官方目录' }
    });
  }
  for (const it of data.switch || []) {
    out.push({
      id: gameId('SWITCH', it.title),
      title: it.title, sortTitle: it.title, platform: 'SWITCH',
      path: '', entry: null, size: 0, added: now,
      playtime: 0, playCount: 0, lastPlayed: 0,
      favorite: false, hidden: false, cover: it.cover || null, localCover: null,
      source: 'Switch 游戏目录', external: 'src:catalog', sourceKey: 'catalog',
      nativeId: 'catalog:switch:' + it.title, appid: '',
      installed: false, launch: null,
      note: '游戏目录 · 未安装，请把游戏文件放进 SWITCH 目录后重新扫描',
      metadata: {
        description: `${it.title}（Switch）· 游戏目录条目，尚未安装，需自行准备游戏文件。`,
        year: String(it.year || ''), developer: it.developer || '', genre: it.genre || '', origin: '官方目录'
      }
    });
  }
  return out;
}

module.exports = {
  load, save, status, refresh, downloadCovers, toGames, gameId, storesearchAppId,
  SWITCH_TITLES, STEAM_FALLBACK
};
