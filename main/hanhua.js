'use strict';

/**
 * 游戏名汉化 + 拼音索引。
 *
 * 汉化只做「有把握」的替换：命中词典或内置目录才改，改完把原名存进 titleEn，
 * 搜索时中英文拼音都能命中。没命中的保持原名，绝不瞎猜。
 */

const fs = require('fs');
const path = require('path');
const { pinyin } = require('pinyin-pro');

// 常见复古游戏中英对照（按英文原名索引，全部小写、去标点后比对）
const DICT = {
  // FC / 小霸王
  'super mario bros': '超级马里奥兄弟',
  'super mario bros 2': '超级马里奥兄弟2',
  'super mario bros 3': '超级马里奥兄弟3',
  'dr mario': '马里奥医生',
  'contra': '魂斗罗',
  'super contra': '超级魂斗罗',
  'contra force': '魂斗罗力量',
  'battle city': '坦克大战',
  'tank 1990': '坦克大战',
  'ninja gaiden': '忍者龙剑传',
  'double dragon': '双截龙',
  'double dragon ii': '双截龙2',
  'double dragon iii': '双截龙3',
  'final fantasy': '最终幻想',
  'final fantasy ii': '最终幻想2',
  'final fantasy iii': '最终幻想3',
  'dragon quest': '勇者斗恶龙',
  'dragon warrior': '勇者斗恶龙',
  'the legend of zelda': '塞尔达传说',
  'zelda ii': '塞尔达传说2',
  'metroid': '银河战士',
  'kid icarus': '光神话',
  'kirby s adventure': '星之卡比 梦之泉',
  'mega man': '洛克人',
  'mega man 2': '洛克人2',
  'mega man 3': '洛克人3',
  'mega man x': '洛克人X',
  'rockman': '洛克人',
  'castlevania': '恶魔城',
  'castlevania ii': '恶魔城2',
  'castlevania iii': '恶魔城3',
  'bubble bobble': '泡泡龙',
  'bomberman': '炸弹人',
  'adventure island': '高桥名人的冒险岛',
  'hudson s adventure island': '高桥名人的冒险岛',
  'lode runner': '淘金者',
  'pac man': '吃豆人',
  'galaga': '小蜜蜂',
  'space invaders': '太空侵略者',
  'donkey kong': '大金刚',
  'excitebike': '越野摩托',
  'ice climber': '敲冰块',
  'duck hunt': '打鸭子',
  'punch out': '拳无虚发',
  'mike tyson s punch out': '拳无虚发',
  'river city ransom': '热血物语',
  'kunio kun': '热血系列',
  'tetris': '俄罗斯方块',
  'battletoads': '忍者蛙',
  'chip n dale': '松鼠大战',
  'duck tales': '唐老鸭俱乐部',
  'little nemo': '小尼莫',
  'gargoyle s quest': '魔界村',
  'ghosts n goblins': '魔界村',
  'metal gear': '合金装备',
  'snake s revenge': '合金装备2',
  'teenage mutant ninja turtles': '忍者神龟',
  'tmnt': '忍者神龟',

  // 街机
  // 街机 ROM 名（MAME / FBNeo 的 8 位缩写，图库和 ROM 都用它）
  'mslug': '合金弹头',
  'mslug2': '合金弹头2',
  'mslug3': '合金弹头3',
  'mslugx': '合金弹头X',
  'captcomm': '名将',
  'dino': '恐龙快打',
  'knights': '圆桌骑士',
  'punisher': '惩罚者',
  'captaven': '美国上尉',
  'aof3': '龙虎之拳3',
  'doubledr': '双截龙',
  'cninja': '原始人',
  'hook': '铁钩船长',
  'killbld': '傲剑狂刀',
  'kof2000': '拳皇2000',
  'kof2001': '拳皇2001',
  'kof2002': '拳皇2002',
  'kof2003': '拳皇2003',
  'kof97': '拳皇97',
  'kof98': '拳皇98',
  'ct2k3sp': '三国战纪2 2003',
  'cthd2003': '卧虎藏龙',
  'ganryu': '武藏严流记',
  'batsugun': '长空超少年',
  'grdians': '守护者',
  'breakrev': '破坏复仇',
  'btoads': '忍者蛙',
  'charlien': '成龙',
  'chukatai': '中华大仙',
  'cosmccop': '宇宙刑警',
  'asterix': '阿斯特里克斯',
  'aliens': '异形',
  'baddudes': '龙之忍者',
  'armedf': '武装部队',
  'bloodbro': '荒野双枪',
  'kabukikl': '歌舞伎',
  'tumblep': '滚滚棒',
  'ssf2': '超级街头霸王2',
  'sf2': '街头霸王2',
  'ddsom': '龙与地下城 毁灭之塔',
  'ddtod': '龙与地下城 暗黑之塔',
  'mvsc': '漫威对卡普空',
  'xmvsf': 'X战警对街霸',
  's1945': '打击者1945',
  '1944': '1944 征服者',
  'neogeo': 'NEOGEO',
  'pulstar': '脉冲星',
  'blazstar': '炽热之星',
  'lastbld2': '月华剑士2',
  'samsho2': '侍魂2',
  'samsho4': '侍魂4',
  'fatfursp': '饿狼传说 特别版',
  'rbff2': '饿狼传说2',
  'garou': '饿狼 狼之印记',
  'wof': '三国志2',
  'wofj': '三国志2',
  'kod': '快打旋风',
  'ffight': '快打旋风',
  'area88': '空牙',

  'metal slug': '合金弹头',
  'metal slug 2': '合金弹头2',
  'metal slug 3': '合金弹头3',
  'metal slug x': '合金弹头X',
  'the king of fighters': '拳皇',
  'the king of fighters 97': '拳皇97',
  'the king of fighters 98': '拳皇98',
  'street fighter ii': '街头霸王2',
  'street fighter': '街头霸王',
  'super street fighter ii': '超级街头霸王2',
  'marvel vs capcom': '漫威对卡普空',
  'dungeons dragons': '龙与地下城',
  'final fight': '快打旋风',
  'captain commando': '名将',
  'knights of the round': '圆桌骑士',
  'cadillacs and dinosaurs': '恐龙快打',
  'punisher': '惩罚者',
  'snow bros': '雪人兄弟',
  'raiden': '雷电',
  '1943': '1943',
  'dodonpachi': '怒首领蜂',
  'esprade': '长空超少年',
  'kof': '拳皇',

  // SFC / MD
  'super metroid': '超级银河战士',
  'chrono trigger': '时空之轮',
  'final fantasy vi': '最终幻想6',
  'final fantasy iv': '最终幻想4',
  'secret of mana': '圣剑传说2',
  'seiken densetsu': '圣剑传说',
  'super mario world': '超级马里奥世界',
  'super mario kart': '超级马里奥赛车',
  'f zero': 'F-Zero 极速赛车',
  'star fox': '星际火狐',
  'donkey kong country': '大金刚国度',
  'street fighter ii turbo': '街头霸王2 加速版',
  'sonic the hedgehog': '刺猬索尼克',
  'sonic the hedgehog 2': '刺猬索尼克2',
  'sonic 3': '刺猬索尼克3',
  'streets of rage': '怒之铁拳',
  'streets of rage 2': '怒之铁拳2',
  'golden axe': '战斧',
  'shining force': '光明力量',
  'phantasy star': '梦幻之星',
  'langrisser': '梦幻模拟战',
  'super robot wars': '超级机器人大战',
  'fire emblem': '火焰纹章',
  'tactics ogre': '皇家骑士团',
  'final fantasy tactics': '最终幻想战略版',
  'breath of fire': '龙战士',
  'earthbound': '地球冒险',
  'mother 2': '地球冒险2',
  'illusion of gaia': '盖亚幻想纪',

  // GBA / NDS
  'pokemon emerald': '宝可梦 绿宝石',
  'pokemon emerald version': '宝可梦 绿宝石',
  'pokemon ruby': '宝可梦 红宝石',
  'pokemon sapphire': '宝可梦 蓝宝石',
  'pokemon fire red': '宝可梦 火红',
  'pokemon leaf green': '宝可梦 叶绿',
  'pokemon firered': '宝可梦 火红',
  'pokemon leafgreen': '宝可梦 叶绿',
  'pokemon diamond': '宝可梦 钻石',
  'pokemon pearl': '宝可梦 珍珠',
  'pokemon platinum': '宝可梦 白金',
  'pokemon heartgold': '宝可梦 心金',
  'pokemon soulsilver': '宝可梦 魂银',
  'pokemon black': '宝可梦 黑',
  'pokemon white': '宝可梦 白',
  'golden sun': '黄金太阳',
  'advance wars': '高级战争',
  'fire emblem the blazing blade': '火焰纹章 烈火之剑',
  'fire emblem the sacred stones': '火焰纹章 圣魔之光石',
  'metroid fusion': '银河战士 融合',
  'metroid zero mission': '银河战士 零点任务',
  'castlevania aria of sorrow': '恶魔城 晓月圆舞曲',
  'castlevania harmony of dissonance': '恶魔城 白夜协奏曲',
  'mario kart super circuit': '马里奥赛车 超级赛道',
  'wario ware': '瓦力欧制造',
  'rhythm heaven': '节奏天国',
  'kirby nightmare in dream land': '星之卡比 梦之泉物语',
  'yoshi s island': '耀西岛',
  'the minish cap': '塞尔达传说 缩小帽',

  // PS1 / PS2 / DC / PSP
  'final fantasy vii': '最终幻想7',
  'final fantasy viii': '最终幻想8',
  'final fantasy ix': '最终幻想9',
  'final fantasy x': '最终幻想10',
  'metal gear solid': '合金装备 索利德',
  'resident evil': '生化危机',
  'resident evil 2': '生化危机2',
  'silent hill': '寂静岭',
  'tekken 3': '铁拳3',
  'crash bandicoot': '古惑狼',
  'gran turismo': 'GT赛车',
  'vagrant story': '放浪冒险谭',
  'xenogears': '异度装甲',
  'parasite eve': '寄生前夜',
  'grandia': '格兰蒂亚',
  'suikoden': '幻想水浒传',
  'wild arms': '荒野兵器',
  'persona 2': '女神异闻录2',
  'persona 3': '女神异闻录3',
  'persona 4': '女神异闻录4',
  'dragon quest viii': '勇者斗恶龙8',
  'shadow of the colossus': '旺达与巨像',
  'god of war': '战神',
  'sonic adventure': '索尼克大冒险',
  'shenmue': '莎木',
  'crazy taxi': '疯狂出租车',
  'skies of arcadia': '永恒的阿卡迪亚',
  'jet set radio': '涂鸦小子',
  'marvel vs capcom 2': '漫威对卡普空2',
  'power stone': '能量石',
  'monster hunter': '怪物猎人',
  'crisis core': '核心危机 最终幻想7',

  // 3DS / Switch
  'yo kai watch': '妖怪手表',
  'monster hunter 4': '怪物猎人4',
  'monster hunter generations': '怪物猎人X',
  'fire emblem awakening': '火焰纹章 觉醒',
  'fire emblem fates': '火焰纹章 if',
  'the legend of zelda ocarina of time': '塞尔达传说 时之笛',
  'the legend of zelda majora s mask': '塞尔达传说 姆吉拉的假面',
  'the legend of zelda breath of the wild': '塞尔达传说 旷野之息',
  'the legend of zelda tears of the kingdom': '塞尔达传说 王国之泪',
  'super mario odyssey': '超级马里奥 奥德赛',
  'mario kart 8': '马里奥赛车8',
  'splatoon': '斯普拉遁',
  'splatoon 2': '斯普拉遁2',
  'animal crossing': '动物森友会',
  'super smash bros': '任天堂明星大乱斗',
  'pokemon sword': '宝可梦 剑',
  'pokemon shield': '宝可梦 盾',
  'pokemon legends arceus': '宝可梦传说 阿尔宙斯',
  'metroid dread': '银河战士 生存恐惧',
  'xenoblade': '异度神剑',
  'xenoblade chronicles': '异度神剑',
  'fire emblem three houses': '火焰纹章 风花雪月',
  'octopath traveler': '歧路旅人',
  'monster hunter rise': '怪物猎人 崛起',
  'monster hunter generations ultimate': '怪物猎人XX',
  'kirby and the forgotten land': '星之卡比 探索发现',
  'mario party': '马里奥派对',
  'ring fit adventure': '健身环大冒险',
  'luigi s mansion': '路易吉洋馆',

  // PC
  'left 4 dead 2': '求生之路2',
  'left 4 dead': '求生之路',
  'human fall flat': '人类一败涂地',
  'company of heroes': '英雄连',
  'company of heroes 2': '英雄连2',
  'age of empires': '帝国时代',
  'age of empires ii': '帝国时代2',
  'stardew valley': '星露谷物语',
  'terraria': '泰拉瑞亚',
  'hollow knight': '空洞骑士',
  'the witcher 3': '巫师3',
  'skyrim': '上古卷轴5 天际',
  'the elder scrolls v skyrim': '上古卷轴5 天际',
  'gta v': '侠盗猎车手5',
  'grand theft auto v': '侠盗猎车手5',
  'red dead redemption 2': '荒野大镖客2',
  'cyberpunk 2077': '赛博朋克2077',
  'dark souls': '黑暗之魂',
  'dark souls iii': '黑暗之魂3',
  'sekiro': '只狼',
  'elden ring': '艾尔登法环',
  'it takes two': '双人成行',
  'among us': '我们之中',
  'minecraft': '我的世界',
  'don t starve': '饥荒',
  'slay the spire': '杀戮尖塔',
  'hades': '哈迪斯',
  'celeste': '蔚蓝',
  'cuphead': '茶杯头',
  'ori and the blind forest': '奥日与黑暗森林',
  'portal 2': '传送门2',
  'half life 2': '半条命2',
  'counter strike': '反恐精英',
  'cs go': '反恐精英 全球攻势',
  'dota 2': '刀塔2',
  'pubg': '绝地求生',
  'palworld': '幻兽帕鲁',
  'black myth wukong': '黑神话 悟空',

  // 街机厅常客（ROM 短名还原出来的正式名，靠这些翻成中文）
  'samurai shodown': '侍魂',
  'samurai spirits': '侍魂',
  'the last blade': '月华剑士',
  'fatal fury': '饿狼传说',
  'real bout fatal fury': '饿狼传说',
  'garou mark of the wolves': '饿狼传说 狼之印记',
  'art of fighting': '龙虎之拳',
  'knights of valour': '三国战纪',
  'knights of valour 2': '三国战纪2',
  'knights of valour 3': '三国战纪3',
  'knights of valour super heroes': '三国战纪 风云再起',
  'oriental legend': '西游释厄传',
  'oriental legend 2': '西游释厄传2',
  'the killing blade': '傲剑狂刀',
  'demon front': '魔域战线',
  'martial masters': '形意拳',
  'cadillacs and dinosaurs': '恐龙快打',
  'captain commando': '名将',
  'warriors of fate': '三国志 吞食天地2',
  'dungeons and dragons': '龙与地下城',
  'dungeons and dragons shadow over mystara': '龙与地下城 暗黑秘影',
  'aliens vs predator': '异形大战铁血战士',
  'bad dudes vs dragonninja': '龙行忍者',
  'caveman ninja': '原始人  Joe and Mac',
  'joe and mac caveman ninja': '原始人',
  'snow bros': '雪人兄弟',
  'snow bros nick and tom': '雪人兄弟',
  'shock troopers': '突击骑兵',
  'shock troopers 2nd squad': '突击骑兵2',
  'strikers 1945': '打击者1945',
  'strikers 1945 plus': '打击者1945 Plus',
  'sengoku': '战国传承',
  'sengoku 2': '战国传承2',
  'sengoku 3': '战国传承3',
  'waku waku 7': '神奇七侠',
  'yie ar kung fu': '功夫',
  'tekken': '铁拳',
  'neo geo': 'NeoGeo 主机',
  'metal slug 4': '合金弹头4',
  'metal slug 5': '合金弹头5'
};

const REGION_RE = /\(([^)]*)\)|\[([^\]]*)\]/g;
const NOISE_RE = /[^0-9a-z\u4e00-\u9fa5]+/g;
// 必须带词边界：否则 de/es/en 会把 demon / escape 这种正常单词切碎
const REGION_WORDS = /\b(usa|europe|japan|world|asia|korea|china|en|ja|fr|de|es|it|rev|version|beta|proto|sample|demo|unl|hack)\b/gi;

function normalize(str) {
  let s = String(str || '').toLowerCase();
  s = s.replace(REGION_RE, ' ');
  s = s.replace(REGION_WORDS, ' ');
  s = s.replace(NOISE_RE, ' ');
  s = s.replace(/\bthe\b/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

// 归一化「标题主体」：去掉副标题，方便 "Contra (USA)" / "Contra - Hard Corps" 这类变体
function stripSubtitle(norm) {
  const cut = norm.split(' ').slice(0, 4).join(' ');
  return cut;
}

let reverseIndex = null;

function buildReverse() {
  if (reverseIndex) return reverseIndex;
  reverseIndex = new Map();
  for (const [en, zh] of Object.entries(DICT)) {
    reverseIndex.set(zh, en);
  }
  return reverseIndex;
}

/** 英文名 → 中文名，找不到返回 null */
/** 续作编号：Metal Slug V / Street Fighter IV 这类罗马数字要转成阿拉伯数字 */
const SEQ_NUM = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };

// 词典按「归一化后的英文」建索引：词条里带 the / 标点 / 版本的都能对上
let dictNorm = null;
function dictIndex() {
  if (dictNorm) return dictNorm;
  dictNorm = new Map();
  for (const [en, zh] of Object.entries(DICT)) {
    const k = normalize(en);
    if (k && !dictNorm.has(k)) dictNorm.set(k, zh);
  }
  return dictNorm;
}

function toChinese(title) {
  const raw = String(title || '').trim();
  if (!raw) return null;
  if (/[\u4e00-\u9fa5]/.test(raw)) return null;   // 已经是中文

  const n = normalize(raw);
  if (!n) return null;
  const idx = dictIndex();
  if (idx.has(n)) return idx.get(n);

  // 只接受「编号续作」这种安全的尾巴：Metal Slug 4 → 合金弹头4
  // 有实义词的一律不动（Final Fantasy Resonance 不能退化成「最终幻想」）
  for (const [en, zh] of idx) {
    if (!n.startsWith(en + ' ')) continue;
    const rest = n.slice(en.length + 1).trim().split(' ').filter(Boolean);
    if (rest.length !== 1) continue;
    const tail = rest[0];
    if (/^\d{1,2}$/.test(tail)) return zh + tail;
    if (SEQ_NUM[tail]) return zh + SEQ_NUM[tail];
  }
  return null;
}

/** 中文名 → 英文名（搜索用） */
function toEnglish(title) {
  const raw = String(title || '').trim();
  if (!raw) return null;
  const idx = buildReverse();
  if (idx.has(raw)) return idx.get(raw);
  for (const [zh, en] of idx) {
    if (raw.includes(zh) || zh.includes(raw)) return en;
  }
  return null;
}

/** 生成拼音：全拼 + 首字母（非中文返回空串） */
function pinyinOf(text) {
  const s = String(text || '');
  if (!/[\u4e00-\u9fa5]/.test(s)) return { py: '', pyShort: '' };
  try {
    const full = pinyin(s, { toneType: 'none', type: 'array' }).join('').replace(/[^a-z]/gi, '').toLowerCase();
    const short = pinyin(s, { pattern: 'first', toneType: 'none', type: 'array' }).join('').replace(/[^a-z]/gi, '').toLowerCase();
    return { py: full, pyShort: short };
  } catch {
    return { py: '', pyShort: '' };
  }
}

/** 把内置目录（catalog）里的中英对照也并进词典 */
function absorbCatalog(catalog) {
  if (!catalog) return 0;
  let added = 0;
  const list = Array.isArray(catalog.switch) ? catalog.switch : [];
  for (const item of list) {
    const en = normalize(item.en || '');
    const zh = String(item.title || '').trim();
    if (!en || !zh || DICT[en]) continue;
    DICT[en] = zh;
    added += 1;
  }
  reverseIndex = null;
  return added;
}

/**
 * 给一个游戏补中文名与拼音。
 * @returns {'zh'|'py'|'none'} 做了哪种处理，用于统计
 */
function localize(game) {
  if (!game) return 'none';
  const title = String(game.title || '').trim();
  if (!title) return 'none';

  if (/[\u4e00-\u9fa5]/.test(title)) {
    if (!game.py) {
      const p = pinyinOf(title);
      game.py = p.py;
      game.pyShort = p.pyShort;
    }
    // 中文名也留一个英文别名，搜 contra 也能找到「魂斗罗」
    if (!game.titleEn) {
      const en = toEnglish(title);
      if (en) game.titleEn = en;
    }
    return 'py';
  }

  const zh = toChinese(title);
  if (!zh) return 'none';
  game.titleEn = game.titleEn || title;
  game.title = zh;
  const p = pinyinOf(zh);
  game.py = p.py;
  game.pyShort = p.pyShort;
  return 'zh';
}

module.exports = { toChinese, toEnglish, pinyinOf, localize, absorbCatalog, normalize, DICT };
