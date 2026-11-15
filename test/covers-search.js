/**
 * 海报搜索的离线回归测试
 * 用一个本地 mock 服务模拟 Steam / Bangumi 的搜索响应，
 * 验证：中文名能匹配、明显不相干的结果会被拒绝（不串图）。
 * 运行：node test/covers-search.js
 */
const http = require('http');

const PORT = 8799;

const STEAM_HITS = {
  星露谷物语: [
    { type: 'app', id: 413150, name: '星露谷物语' },
    { type: 'app', id: 999, name: '星露谷物语 2（假条目）' },
    { type: 'app', id: 1000, name: 'Stardew Valley Soundtrack' }
  ],
  cyberpunk: [
    { type: 'app', id: 1091500, name: 'Cyberpunk 2077' },
    { type: 'app', id: 1091501, name: 'Cyberpunk 2077: Phantom Liberty' }
  ],
  aof3: [
    { type: 'app', id: 2222, name: 'Art of Fighting 3' },
    { type: 'app', id: 2223, name: 'Some Fighting Game' }
  ]
};

const BGM_HITS = {
  星露谷物语: {
    list: [
      { id: 12345, name: 'Stardew Valley', name_cn: '星露谷物语', images: { large: 'http://x/1.jpg' } }
    ]
  },
  魂斗罗: {
    list: [
      { id: 777, name: 'Contra', name_cn: '魂斗罗', images: { large: 'http://x/2.jpg' } }
    ]
  }
};

function start(done) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    let body = '{}';
    if (u.pathname === '/steam') {
      const term = u.searchParams.get('term') || '';
      body = JSON.stringify({ items: STEAM_HITS[term] || [] });
    } else if (u.pathname.startsWith('/bgm/')) {
      const term = decodeURIComponent(u.pathname.slice('/bgm/'.length));
      body = JSON.stringify(BGM_HITS[term] || { list: [] });
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(body);
  });
  server.listen(PORT, '127.0.0.1', () => done(server));
}

let fails = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) fails += 1;
}

start(async (server) => {
  // 走本地 mock，别让系统代理把 127.0.0.1 也代理走
  process.env.no_proxy = '127.0.0.1,localhost';
  process.env.NO_PROXY = '127.0.0.1,localhost';
  process.env.DIANYOU_STEAM_SEARCH = `http://127.0.0.1:${PORT}/steam`;
  process.env.DIANYOU_BGM_SEARCH = `http://127.0.0.1:${PORT}/bgm/`;

  const covers = require('../main/covers');

  const s1 = await covers.steamSearch('星露谷物语');
  check('Steam 中文名精确命中', !!s1 && s1.appid === 413150);
  check('假条目（名字更长的续作）不会抢走匹配', !!s1 && s1.name === '星露谷物语');

  const s2 = await covers.steamSearch('cyberpunk');
  check('英文名命中 Steam', !!s2 && s2.appid === 1091500);

  const s3 = await covers.steamSearch('aof3');
  check('ROM 缩写不该硬凑一个不相干的海报', s3 === null);

  const b1 = await covers.bangumiSearch('魂斗罗');
  check('Bangumi 中文条目命中', !!b1 && b1.id === 777);

  const b2 = await covers.bangumiSearch('不存在的游戏名xyz');
  check('查不到时返回 null', b2 === null);

  check('相似度：完全相同 = 1', covers.nameScore('黑神话：悟空', '黑神话：悟空') === 1);
  check('相似度：不相干 < 0.62', covers.nameScore('魂斗罗', 'Stardew Valley') < 0.62);

  // 端到端：mock 搜索给出 appid → 真实从 Steam CDN 下海报 → 落盘
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dycover-'));
  const coverDir = path.join(tmp, 'covers');
  const game = { id: 'testcover001', platform: 'windows', title: '星露谷物语', path: 'C:\\games\\stardew.exe' };
  let rel = null;
  // 关掉必应图片兜底，确保验的是「Steam 搜索 + 落盘」这条老路径（必应走真实网络，不适合放进单测）
  try { rel = await covers.fetchCover(game, coverDir, tmp, { allowBing: false }); } catch { rel = null; }
  const file = rel ? path.join(coverDir, rel) : null;
  check('PC 游戏：按名字搜到海报并落盘', !!file && fs.existsSync(file) && fs.statSync(file).size > 800);
  if (file) console.log(`      封面文件 ${fs.statSync(file).size} 字节 → ${rel}`);
  fs.rmSync(tmp, { recursive: true, force: true });

  server.close();
  console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
  process.exit(fails ? 1 : 0);
});
