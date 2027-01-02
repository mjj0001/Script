/**
 * 淘宝闪购 / 饿了么（抽免单 + 幸运星）Surge 一体化版
 * ---------------------------------------------------------------------------
 * 由青龙版 shangou_daily.js（作者 Mist，仓库 yang7758258/ohhh_QL-Script，v1.7）
 * 移植为 Surge 单脚本双分支：
 *   - http-request 分支：匹配 waimai-guide.ele.me 时抓包，保存
 *     cookie / x-umt / x-utdid / x-ele-ua / UA 到 $persistentStore，
 *     抓到弹「CK已获取」通知（同一账号 6 小时内不重复弹，存储照常更新）。
 *   - cron 分支：免单签到领机会 + 抽免单卡、幸运星签到、两边任务打点领奖、
 *     可选夺宝抽奖，跑完 $notification.post 汇总。
 *
 * 两个活动：
 *   闪购抽免单（ETMD）        签到领机会 1-1-2-3-5（连签 5 天共 12 次）/ 抽免单卡 / 任务集合 2602
 *   幸运星（interact_center） 签到 signinandreceive / 任务集合 3112 / 可选夺宝（CONFIG.lottery）
 *
 * 通道与签名：
 *   H5 mtop 网关 https://waimai-guide.ele.me/h5/<api>/<ver>/5.0/
 *   sign = md5(token & t & appKey & data)，token = _m_h5_tk 下划线前半段
 *   任务类接口的 Aladdin 投放校验参数必须放 query string（platform / product / ttid / locationInfos），
 *   小程序伪装时还要同时并入 data。
 *
 * 为什么默认开微信小程序伪装（源脚本 v1.7 实测结论）：
 *   H5 网关对桌面 / App UA 直接判「405::行为受限」并弹 TMD 滑块（FAIL_SYS_USER_VALIDATE）；
 *   改成微信小程序 UA + Referer servicewechat + x-tap:wx + 小程序 x-ele-ua + aladdin 并入 data 才放行。
 *   Surge 在手机上跑，出口是手机自己的网络，不需要青龙版的住宅代理。
 *   仍撞 TMD 滑块时：在淘宝/饿了么里手动过一次滑块，再进闪购/幸运星页面触发抓包，
 *   新的 x5sec 会随 cookie 自动更新进来；也可以把 x5sec 填到下面 CONFIG.x5sec。
 *
 * 存储键（$persistentStore）：
 *   shangou_acc_list  账号列表 [{uid, alias, cookie, umt, utdid, eleUa, ua, updatedAt}]
 *   shangou_draws     抽免单记账（最近 200 条）
 *   shangou_state     日内状态（领奖风控标记）
 *   shangou_cache     跨天缓存（copyId 兜底 + 抓包通知去重时间）
 *
 * 未移植（青龙专属 / 按要求去掉）：环境变量、文件读写、住宅代理、frida 平板桥接、P2P 助力。
 * 声明：仅供个人学习与技术研究，仅用于自己有权操作的账号，风险自负。
 */
"use strict";

/* ---------------------------- 配置（改这里） ---------------------------- */

const CONFIG = {
  // 定位（默认北京；改成你常用城市的经纬度 + cityId，cityId 不确定就留默认）
  lat: 39.90923,
  lng: 116.397428,
  cityId: 126,

  // 模块开关
  tasks: true,        // 任务打点领奖（幸运星 3112 + 免单 2602）
  lottery: false,     // 幸运星夺宝抽奖：true 开 / false 关（默认关，夺宝会消耗幸运星）
  debug: false,       // 调试日志（Surge 脚本日志里看）

  // 数值
  drawMax: 6,         // 免单抽奖单轮最多抽几次
  delay: 8,           // 多账号之间间隔秒数

  // 节奏（毫秒）：浏览打点 / 三方触发 / 领奖，各自一对 min~max 随机
  pace: {
    view: [5000, 10000],
    trigger: [3000, 5000],
    claim: [2200, 3100],
  },

  /**
   * 人机验证通行证（可选，一般不用填）
   * 幸运星任务接口会要求 TMD 滑块。手动过一次滑块后重新进页面抓包，
   * x5sec 会自动随 cookie 更新；只有抓不到时才把 x5sec 值填这里
   * （整段 "x5sec=xxxx" 或只填值都行），脚本会自动并入 Cookie。
   */
  x5sec: "",

  /**
   * 微信小程序环境伪装（默认 开，不要关）
   * 关掉后改用抓包到的真机 UA / x-umt / x-utdid / x-ele-ua，
   * 但 H5 网关大概率直接判 405 行为受限。
   */
  mp: true,
  mpAppid: "wxece3a9a4c82f58c9",
  mpWxVer: "8.0.58",
  mpVersion: "12.8.8",
};

/**
 * cron 可用模块 argument 临时覆盖（不改脚本）：
 *   argument="lottery=1"            开夺宝
 *   argument="tasks=off"            关任务
 *   argument="dry=1"                只读巡检不发写请求
 *   argument="mode=draw"            只抽免单（不签到/不做任务）
 *   argument="mode=claim"           只领奖（不打点、不签到，手动做完任务后补领）
 *   argument="drawMax=3"            单轮最多抽 3 次
 * 多个用 & 连接，如 argument="lottery=1&drawMax=3"
 */
(function applyArgument() {
  let arg = "";
  try { arg = typeof $argument === "string" ? $argument : ""; } catch (e) { arg = ""; }
  if (!arg) return;
  const kv = {};
  arg.split("&").forEach((pair) => {
    const i = pair.indexOf("=");
    if (i > 0) kv[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  });
  if (kv.lottery !== undefined) CONFIG.lottery = kv.lottery === "1" || kv.lottery === "on";
  if (kv.tasks !== undefined) CONFIG.tasks = kv.tasks !== "off" && kv.tasks !== "0";
  if (kv.debug !== undefined) CONFIG.debug = kv.debug === "1";
  if (kv.drawMax !== undefined) CONFIG.drawMax = Math.max(1, Number(kv.drawMax) || CONFIG.drawMax);
  CONFIG._dry = kv.dry === "1";
  CONFIG._mode = kv.mode || "";
})();

const DRY = !!CONFIG._dry;
const DRAW_ONLY = CONFIG._mode === "draw";
const CLAIM_ONLY = CONFIG._mode === "claim";

/* ---------------------------- 常量 ---------------------------- */

const GATEWAY = "waimai-guide.ele.me";
/** 握手接口：必须是业务接口，才能拿到"用户级" _m_h5_tk（公共接口只给游客令牌） */
const PRIME_API = "mtop.alsc.user.session.ele.check";
const APP_KEY = "12574478";
const JSV = "2.7.5";
const SUB_VER = "5.0";

/** 免单活动（ETMD） */
const ETMD = {
  bizScene: "ETMD",
  version: "1.10.29",
  collectionId: "2602",
  signQuery: ["mtop.koubei.interactioncenter.sign.component.querysigninfo", "1.0", "alscTE55RJS59KBpKaL4kk"],
  signDo: ["mtop.koubei.interactioncenter.sign.component.recordsignin", "1.1", "alscTE55RJS59KBpKaL4kk"],
  home: ["mtop.alsc.interact.et.md.homepage", "1.0", "alsc6AD8Rni21gsqJ5rceg"],
  draw: ["mtop.ele.growth.fission.client.etmd.et.icondraw", "1.0", "alsc6AD8Rni21gsqJ5rceg"],
};

/** 幸运星活动（interact_center） */
const LUCKY = {
  bizScene: "interact_center",
  pageVersion: "1.4.34",
  fallbackCollectionId: "3112",
  home: "mtop.alsc.interact.et.interact.center.homepage",
  signInReceive: "mtop.alsc.interact.playapp.signin.component.signinandreceive",
  signInOnly: "mtop.alsc.interact.playapp.signin.component.recordsignin",
  // 专用签到查询：homepage 里的 signIn 组件会返回 SIGN_IN_QUERY_FAILED，此接口才是数据源
  signQuery: "mtop.alsc.interact.playapp.signin.component.querysignin",
  lotteryDraw: "mtop.alsc.interact.playapp.reward.lottery.draw",
};

/** 任务系统（两活动共用同一套接口） */
const TASK = {
  query: "mtop.ele.biz.growth.task.core.querytask",
  receive: "mtop.ele.biz.growth.task.core.receivetask",
  pageview: "mtop.ele.biz.growth.task.event.pageview",
  trigger: "mtop.ele.biz.growth.task.event.trigger",
  prize: "mtop.ele.biz.growth.task.core.receiveprize",
};

/** 风控票据（前端包硬编码常量） */
const ASAC = {
  SIGNIN: "alsc3Lhy681SA5TT4iLHgL3",
  PRIZE: "alscadOjfleDPawx9zVoT0",
  PAGEVIEW: "alscFS8BNTO6jivYS7XOAM",
  TRIGGER: "2A21607NIIT1ND5C4YXJ6C",
  LOTTERY: "alscdZLQXT9DEAlXvQQOLO",
  MD_DRAW: "alsc6AD8Rni21gsqJ5rceg",
};

const CPN_CODES = [
  "PLAY_NOTICE_CPN",
  "INTERACT_RESOURCE_CPN",
  "MORE_MENU_CPN",
  "STAR_MSG_CONTENT_CPN",
  "PLAY_RESOURCE_CPN",
  "INTERACT_CENTER_SKIN_COMPONENT",
  "INTERACT_CENTER_BUBBLE",
  "INTERACT_CENTER_LOTTERY",
];

/** 账号级风控特征：命中即本轮停写（分能力标记，见 Mtop.call） */
// 只认"账号级/奖励级"风控，避免把 HAS_SIGN_IN、参数错误等业务提示误判成风控
const RISK_RE = /FAIL_BIZ_USER_RISK|RISK_USER|USER_RISK|risk_check_error|用户存在风险/;
// 明确属于"已被处理过"的业务提示：不算风控
const ALREADY_RE = /HAS_SIGN_IN|ALREADY|REPEAT|已经签到|已签到|重复助力|SHARER_HAVE_VOTED/;
const isRisk = (s) => RISK_RE.test(String(s || ""));

const VERSION = "surge-v1.0 (源 v1.7-miniprogram)";

/* 存储键 */
const KEY_ACC = "shangou_acc_list";
const KEY_DRAWS = "shangou_draws";
const KEY_STATE = "shangou_state";
const KEY_CACHE = "shangou_cache";
const CK_NOTIFY_INTERVAL = 6 * 60 * 60 * 1000; // 抓包通知去重：6 小时

/* ---------------------------- 基础工具 ---------------------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(msg) { console.log(String(msg)); }

/** 按 [min,max] 随机等待 */
function pace(pair) {
  const [a, b] = pair || [2000, 3000];
  const lo = Math.max(200, Math.min(a, b));
  const hi = Math.max(lo, Math.max(a, b));
  return sleep(lo + Math.random() * (hi - lo));
}

function pad(text, width) {
  const used = [...String(text)].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
  return String(text) + " ".repeat(Math.max(1, width - used));
}

/** uid 脱敏：保留前 3 位 + **** + 后 2 位（任意长度都适用） */
const maskUid = (v) => {
  const s = String(v || "");
  if (!s) return "";
  if (s.length <= 5) return "***";
  return s.slice(0, 3) + "****" + s.slice(-2);
};

function pickNumber(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n) && n !== 0) return n;
  }
  return 0;
}

function today() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
}

/** 随机十六进制串（替代 Node crypto.randomBytes） */
function randomHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes * 2; i += 1) s += "0123456789abcdef"[Math.floor(Math.random() * 16)];
  return s;
}

/* ---------------------------- 纯 JS MD5（RFC 1321） ---------------------------- */
/* Surge 无 Node crypto，这里是自包含实现；已与 Node crypto 对照测试一致（含中文/长串）。 */

function utf8Bytes(str) {
  const bytes = [];
  const s = String(str);
  for (let i = 0; i < s.length; i += 1) {
    let code = s.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      } else {
        bytes.push(0xef, 0xbf, 0xbd); // 孤立代理项按 U+FFFD 处理，与 Node utf8 一致
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      bytes.push(0xef, 0xbf, 0xbd);
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

const MD5_K = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

function md5(input) {
  const bytes = utf8Bytes(input);
  const origLen = bytes.length;
  // 填充：0x80 + 0x00* + 64 位小端 bit 长度
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const bitLenLo = (origLen << 3) >>> 0;
  const bitLenHi = Math.floor(origLen / 0x20000000) >>> 0;
  for (let i = 0; i < 4; i += 1) bytes.push((bitLenLo >>> (8 * i)) & 0xff);
  for (let i = 0; i < 4; i += 1) bytes.push((bitLenHi >>> (8 * i)) & 0xff);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Array(16);
  for (let chunk = 0; chunk < bytes.length; chunk += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = chunk + i * 4;
      M[i] = (bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24)) | 0;
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i += 1) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + MD5_K[i] + M[g]) | 0;
      A = D; D = C; C = B;
      const s = MD5_S[i];
      B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  const hex = (n) => {
    let out = "";
    for (let i = 0; i < 4; i += 1) {
      const b = (n >>> (8 * i)) & 0xff;
      out += (b < 16 ? "0" : "") + b.toString(16);
    }
    return out;
  };
  return hex(a0) + hex(b0) + hex(c0) + hex(d0);
}

/* ---------------------------- 存储（$persistentStore） ---------------------------- */

function storeReadJSON(key, fallback) {
  try {
    const raw = $persistentStore.read(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}
function storeWriteJSON(key, value) {
  try { $persistentStore.write(JSON.stringify(value), key); } catch (e) { /* 忽略 */ }
}

function loadAccounts() {
  const list = storeReadJSON(KEY_ACC, []);
  return Array.isArray(list) ? list.filter((a) => a && a.cookie) : [];
}
function saveAccounts(list) { storeWriteJSON(KEY_ACC, list); }

/** 抽奖记账：成功即落盘（persistentStore），便于事后核对"抽到了什么" */
function recordDraw(uid, prize) {
  let list = storeReadJSON(KEY_DRAWS, []);
  if (!Array.isArray(list)) list = [];
  list.push({
    at: new Date().toISOString(),
    uid: uid || "",
    name: prize.name,
    amount: prize.amount,
    type: prize.type,
  });
  storeWriteJSON(KEY_DRAWS, list.slice(-200));
}

/** 日内状态：领奖风控标记，跨天自动失效 */
function loadState() {
  const st = storeReadJSON(KEY_STATE, null);
  if (st && st.date === today()) return st;
  return { date: today(), prizeRisk: false };
}
function saveState(st) {
  storeWriteJSON(KEY_STATE, Object.assign({ date: today() }, st));
}

/** 跨天持久缓存：copyId 是活动期固定值，签到组件查询失败时用它兜底；ckNotify 存抓包通知去重 */
function loadCache() {
  const o = storeReadJSON(KEY_CACHE, {});
  return o && typeof o === "object" ? o : {};
}
function saveCache(o) { storeWriteJSON(KEY_CACHE, o); }

/* ---------------------------- cookie 工具 ---------------------------- */

function parseCookie(cookie) {
  const map = {};
  String(cookie || "").split(";").forEach((part) => {
    const s = part.trim();
    if (!s) return;
    const eq = s.indexOf("=");
    if (eq <= 0) return;
    map[s.slice(0, eq).trim()] = s.slice(eq + 1).trim();
  });
  return map;
}
/** 合并 cookie：新值覆盖同名，旧的独有项（如 x5sec）保留 */
function mergeCookie(oldCookie, newCookie) {
  const map = parseCookie(oldCookie);
  const add = parseCookie(newCookie);
  Object.keys(add).forEach((k) => { if (add[k] !== "") map[k] = add[k]; });
  return Object.keys(map).map((k) => k + "=" + map[k]).join("; ");
}
/** 从 cookie 提取账号 uid：unb 优先，其次 UTUSER */
function uidFromCookie(cookie) {
  const map = parseCookie(cookie);
  if (map.unb && /^\d+$/.test(map.unb)) return map.unb;
  if (map.UTUSER) return String(map.UTUSER);
  return "";
}

/** 把 CONFIG.x5sec 并入账号 Cookie（已存在则覆盖） */
function withX5sec(cookie) {
  const v = String(CONFIG.x5sec || "").trim();
  if (!v) return cookie;
  const val = /^x5sec=/.test(v) ? v.slice(6) : v;
  if (!val) return cookie;
  const rest = cookie
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("x5sec="));
  rest.push("x5sec=" + val);
  return rest.join("; ");
}

/* ---------------------------- 传输（$httpClient） ---------------------------- */

/**
 * Surge $httpClient 封装：返回 {json, headers(小写键), status}
 * 网络错误 / 响应非 JSON 时抛错（与源脚本一致：中止该账号，避免连环失败加重风控）。
 */
function httpRequest(url, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const req = {
      url: url,
      headers: opts.headers || {},
      timeout: 20,
    };
    if (opts.body !== undefined) req.body = opts.body;
    const method = (opts.method || "GET").toLowerCase();
    const fn = method === "post" ? $httpClient.post : $httpClient.get;
    fn(req, (error, response, data) => {
      if (error) {
        reject(new Error("请求失败 " + String(error).slice(0, 80)));
        return;
      }
      const status = (response && response.status) || 0;
      const headers = {};
      const rawHeaders = (response && response.headers) || {};
      Object.keys(rawHeaders).forEach((k) => { headers[k.toLowerCase()] = rawHeaders[k]; });
      try {
        resolve({ json: JSON.parse(data || ""), headers: headers, status: status });
      } catch (err) {
        reject(new Error("响应非 JSON(" + status + ") " + String(data || "").slice(0, 120)));
      }
    });
  });
}

let requestImpl = httpRequest;

/* ---------------------------- mtop 客户端 ---------------------------- */

class Mtop {
  constructor(cookie, opt) {
    this.cookie = withX5sec(String(cookie || "").trim());
    this.lat = Number((opt && opt.lat) || 0);
    this.lng = Number((opt && opt.lng) || 0);
    this.cityId = (opt && opt.cityId) || 0;
    // 真机身份令牌：领奖（receiveprize）必须带 x-umt，否则百川决策直接判 RISK_USER
    // （小程序伪装开启时不发 x-umt，与源脚本一致；抓包存下的值在关伪装时才用）
    const dev = opt || {};
    this.umt = dev.umt || "";
    this.utdid = dev.utdid || "";
    this.eleUa = dev.eleUa || "";
    this.ua = dev.ua || "";
    this.uid = "";
    const uHit = /(?:^|;\s*)UTUSER=([^;]+)/.exec(this.cookie);
    if (uHit) this.uid = uHit[1];
    if (!this.uid) this.uid = uidFromCookie(this.cookie);
    this.mp = CONFIG.mp;
    if (this.mp) {
      // 每个账号派生一份稳定的"安卓微信小程序设备"（与 App 指纹区分开）
      const h = md5(this.cookie + "|mp");
      const models = ["22081212C", "PHB110", "V2134A", "SM-S9080", "PJZ110", "LIO-AN00", "M2011K2C", "PGT-AN10"];
      const vers = ["13", "12", "14", "11"];
      const model = models[parseInt(h.slice(0, 2), 16) % models.length];
      const aver = vers[parseInt(h.slice(2, 4), 16) % vers.length];
      const appid = CONFIG.mpAppid;
      const wxv = CONFIG.mpWxVer;
      this.ua = "Mozilla/5.0 (Linux; Android " + aver + "; " + model + " Build/TKQ1.220829.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/107.0.0.0 Mobile Safari/537.36 XWEB/1160 MMWEBSDK/20230805 MicroMessenger/" + wxv + " WeChat/arm64 Weixin NetType/WIFI Language/zh_CN ABI/arm64 MiniProgramEnv/android";
      this.utdid = (h + h).slice(0, 24);
      this.eleUa = "RenderWay/miniProgram MiniAppId/" + appid + " MiniAppVersion/" + CONFIG.mpVersion + " DeviceId/" + (this.uid || "") + " AppName/Wechat Xiaomi/" + model + "/Android " + aver + " Wechat/" + wxv + " channel/wechat_app subChannel/wechat_app.default Longitude/" + this.lng.toFixed(4) + " Latitude/" + this.lat.toFixed(4);
    }
    this.risky = false;        // 兼容旧判断：任一风控
    this.riskSign = false;     // 仅签到被拦
    this.riskClaim = false;    // 仅领奖被拦
    this.riskDraw = false;     // 仅抽奖被拦
    this.limit405 = false;
    this.dead = false;          // 会话失效（SID 过期 / 未登录）
    this.requests = 0;
  }

  /* ---- cookie ---- */
  get(name) {
    const hit = this.cookie.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + "="));
    return hit ? hit.slice(name.length + 1) : "";
  }

  set(name, value) {
    const parts = this.cookie.split(";").map((s) => s.trim()).filter(Boolean);
    const idx = parts.findIndex((s) => s.split("=")[0] === name);
    if (idx >= 0) parts[idx] = name + "=" + value;
    else parts.push(name + "=" + value);
    this.cookie = parts.join("; ");
  }

  get token() {
    const tk = this.get("_m_h5_tk");
    return tk ? tk.split("_")[0] : "";
  }

  /**
   * 申领 _m_h5_tk。
   *
   * 【重要】必须用"业务接口"握手，不能用公共接口：
   *   - mtop.common.gettimestamp 是匿名接口，下发的是**游客级** _m_h5_tk；
   *   - 拿游客令牌去调签到/领奖等需要身份的业务接口，风控分会被叠加；
   *   - 干净出口 IP 下勉强能过，机房/云服务器 IP 会直接判 USER_RISK。
   * 因此优先用 alsc.user.session.ele.check（业务接口，下发用户级令牌），
   * 公共接口仅作最后兜底。
   */
  async prime() {
    if (this.token) return true;

    const bizPath =
      "/h5/" + PRIME_API + "/1.0/5.0/?jsv=" + JSV + "&appKey=" + APP_KEY +
      "&t=" + Date.now() + "&sign=0&api=" + PRIME_API + "&v=1.0" +
      "&type=originaljson&dataType=json&data=%7B%7D";
    const pubPath =
      "/h5/mtop.common.gettimestamp/1.0/5.0/?jsv=" + JSV + "&appKey=" + APP_KEY +
      "&t=" + Date.now() + "&sign=0&api=mtop.common.gettimestamp&v=1.0" +
      "&type=originaljson&dataType=json&data=%7B%7D";

    for (let i = 0; i < 3; i += 1) {
      // 第一优先：业务接口（用户级令牌）
      try {
        const res = await requestImpl("https://" + GATEWAY + bizPath, Object.assign({
          headers: this.headers({ "user-agent": this.ua }),
        }, this.mp ? { method: "POST", body: "" } : {}));
        this.absorb(res.headers);
      } catch (err) {
        /* 网络抖动忽略，下一轮再试 */
      }
      if (this.token) return true;

      // 兜底：公共接口（游客令牌，仅当业务接口完全拿不到令牌时用）
      if (i >= 1) {
        try {
          const res = await requestImpl("https://" + GATEWAY + pubPath, Object.assign({
            headers: this.headers({ "user-agent": this.ua }),
          }, this.mp ? { method: "POST", body: "" } : {}));
          this.absorb(res.headers);
        } catch (err) {
          /* 忽略 */
        }
        if (this.token) return true;
      }
      await sleep(500);
    }
    return false;
  }

  /** 统一构造请求头（带上真机令牌，缺一不可） */
  headers(extra) {
    const h = { "cookie": this.cookie, "accept": "application/json" };
    if (this.umt && !this.mp) h["x-umt"] = this.umt;
    if (this.utdid) h["x-utdid"] = this.utdid;
    if (this.eleUa) h["x-ele-ua"] = this.eleUa;
    if (this.mp) {
      h["accept"] = "application/json,text/plain,*/*";
      h["accept-language"] = "zh-CN,zh;q=0.9";
      h["content-type"] = "application/x-www-form-urlencoded";
      h["referer"] = "https://servicewechat.com/" + CONFIG.mpAppid + "/831/page-frame.html";
      h["origin"] = "https://servicewechat.com";
      h["x-tap"] = "wx";
      if (this.uid) h["x-uid"] = this.uid;
    }
    return Object.assign(h, extra || {});
  }

  /** 收 Set-Cookie 里的 _m_h5_tk / _m_h5_tk_enc（Surge 返回字符串或数组都兼容） */
  absorb(headers) {
    let lines = (headers && headers["set-cookie"]) || [];
    if (typeof lines === "string") {
      // 多个 Set-Cookie 被合并成一个字符串时，按 ", <name>=" 边界拆分
      lines = lines.split(/,\s*(?=[^;,=]+?=)/);
    }
    for (const line of lines) {
      const pair = String(line).split(";")[0];
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      if (name === "_m_h5_tk" || name === "_m_h5_tk_enc") this.set(name, pair.slice(eq + 1).trim());
    }
  }

  /* ---- 请求 ---- */
  async call(api, ver, data, opt) {
    const o = opt || {};
    let payload = typeof data === "string" ? data : JSON.stringify(data);
    if (this.mp && o.aladdin) {
      // 小程序环境：aladdin 投放参数必须同时进 data（biz），否则 CLIENT_PARAM_ALADDIN_DEVICEINFO_ERROR
      const base = typeof data === "string" ? JSON.parse(data) : data;
      payload = JSON.stringify(Object.assign({}, base, {
        platform: "android",
        product: "eleme",
        prodVersion: o.aladdin.prodVersion,
        ttid: o.aladdin.ttid,
        locationInfos: o.aladdin.locationInfos,
      }));
    }
    let last = null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const t = String(Date.now());
      const sign = md5(this.token + "&" + t + "&" + APP_KEY + "&" + payload);
      const qs = [
        "jsv=" + JSV,
        "appKey=" + APP_KEY,
        "t=" + t,
        "sign=" + sign,
        "api=" + api,
        "v=" + ver,
        "type=originaljson",
        "dataType=json",
        "data=" + encodeURIComponent(payload),
      ];
      if (o.aladdin) {
        // Aladdin 投放校验参数必须放 query string
        qs.push("platform=android");
        qs.push("product=eleme");
        qs.push("prodVersion=" + o.aladdin.prodVersion);
        qs.push("ttid=" + encodeURIComponent(o.aladdin.ttid));
        qs.push("locationInfos=" + encodeURIComponent(o.aladdin.locationInfos));
      }
      const url = "https://" + GATEWAY + "/h5/" + api + "/" + ver + "/" + SUB_VER + "/?" + qs.join("&");

      const headers = this.headers({ "user-agent": o.ua || this.ua });
      if (o.asac) headers.asac = o.asac;
      if (this.mp) headers["x-eleme-requestid"] = randomHex(16).toUpperCase() + "|" + t;

      this.requests += 1;
      const res = await requestImpl(url, this.mp ? { headers, method: "POST", body: "" } : { headers });
      this.absorb(res.headers);

      const body = res.json || {};
      const ret = Array.isArray(body.ret) ? body.ret[0] || "" : String(body.ret || "");
      last = { ok: ret.startsWith("SUCCESS"), ret, raw: body, data: (body.data && body.data.data) || body.data || {} };

      if (/SESSION_EXPIRED|NOT_LOGIN|USER_STATUS_ERROR/i.test(ret)) {
        this.dead = true;       // Cookie 已失效，继续请求只会加重风控，立即停
        return last;
      }
      if (/TOKEN_EMPTY|TOKEN_EXOIRED|TOKEN_EXPIRED/i.test(ret)) {
        // 首次请求必然拿不到 token：调业务接口握手拿用户级 _m_h5_tk 后重试
        await this.prime().catch(() => {});
        await sleep(400);
        continue;
      }
      // 风控分级：只标对应能力，不整轮中止
      //   signin.*  → riskSign（签到被拦，但任务/领奖可能还能做）
      //   receiveprize → riskClaim（领奖被拦，打点继续）
      const riskHit = isRisk(ret) ||
        (!ALREADY_RE.test(ret) && /RISK_USER|FAIL_BIZ_USER_RISK|USER_RISK/.test(JSON.stringify(last.data).slice(0, 400)));
      if (riskHit) {
        const isSignApi = /signin|sign\.component|signinfo/i.test(api);
        const isClaimApi = /receiveprize/i.test(api);
        if (isSignApi) this.riskSign = true;
        else if (isClaimApi) { this.riskClaim = true; this.risky = true; }
        else this.risky = true;
        if (CONFIG.debug) log("[risk] " + api + " sign=" + isSignApi + " claim=" + isClaimApi + " -> " + String(ret).slice(0, 70));
      }
      return last;
    }
    return last || { ok: false, ret: "无响应", data: {}, raw: {} };
  }

  /* ---- 公共参数 ---- */
  get aladdin() {
    const loc = JSON.stringify({ lng: this.lng, lat: this.lat });
    return {
      prodVersion: "12.8.8",
      ttid: "android@eleme_android_12.8.8",
      locationInfos: JSON.stringify([loc]),
    };
  }

  get locInfo() {
    return JSON.stringify([JSON.stringify({ lng: this.lng, lat: this.lat })]);
  }
}

/** 从 icondraw 回包里抽奖品信息（不同期结构不同，逐层兜底） */
function parseDrawPrize(data) {
  const d = data || {};
  const win = d.popupShareWinV2 || {};
  const cards = d.mainCard || d.cardList || [];
  const first = Array.isArray(cards) ? cards[0] || {} : {};
  const name = win.prizeName || first.couponName || first.cardName || d.prizeName || "";
  const amount = win.prizeValue || first.amount || first.number || "";
  const type = win.drawResult || first.showStatus || d.cardType || "";
  return {
    name: String(name || "").trim(),
    amount: String(amount || "").trim(),
    type: String(type || "").trim(),
    code: String(d.errorCode || "").trim(),
  };
}

/* ---------------------------- 任务引擎 ---------------------------- */

function stageState(task) {
  const stages = task.missionStageDTOS || [];
  for (let i = 0; i < stages.length; i += 1) {
    const st = stages[i] || {};
    const sa = st.sourceAction || {};
    // FAIL 是可重试的：服务端允许对已 FAIL 的阶段再次领奖（实测 9 个全部补领成功）
    const claimable =
      st.status === "FINISH" &&
      st.rewardStatus !== "SUCCESS" &&
      sa.actionSubtype !== "NO_REWARD" &&
      sa.actionSubSubType !== "REWARD_SEND_AUTO" &&
      sa.actionSubSubType !== "NOTIFY_REACH_STAGE";
    if (claimable) return { index: i, stage: st };
  }
  return null;
}

const actionType = (task) => ((task.actionConfig || {}).actionType || "").toUpperCase();

async function runTaskScene(client, scene, onProgress) {
  const progress = typeof onProgress === "function" ? onProgress : () => {};
  const lines = [];
  const aladdin = client.aladdin;
  const biz = scene.bizScene;

  const body = {
    bizScene: biz,
    accountPlan: "HAVANA_COMMON",
    longitude: client.lng,
    latitude: client.lat,
    locationInfos: client.locInfo,
    missionCollectionId: scene.collectionId,
    launchChannels: "[]",
  };

  if (DRY) return { tasks: 0, done: 0, claimed: 0, reward: 0, note: "dry" };
  // 签到被拦不影响任务；只有领奖被拦才跳过领奖，打点继续
  if (client.risky && client.riskClaim) {
    // 仍允许打点，领奖环节会自动跳过
  }

  const first = await client.call(TASK.query, "1.0", body, { aladdin });
  if (!first.ok) {
    const ret = String(first.ret || "");
    const punish = ((first.data && first.data.url) || "").toString();
    if (/USER_VALIDATE/.test(ret)) {
      // 打印一次性验证链接：在真机/浏览器打开并完成滑动，即可拿到 x5sec
      if (punish && !CONFIG.x5sec) {
        log("│ · 如需自动跑幸运星任务：把下面链接在手机/浏览器打开，完成滑动后");
        log("│   重新进闪购/幸运星页面抓包（x5sec 会自动更新），或把 x5sec 填进脚本 CONFIG.x5sec");
        log("│   " + punish);
      }
      return {
        tasks: 0, done: 0, claimed: 0, reward: 0,
        needCaptcha: true,
        captchaUrl: punish,
        note: "任务接口要求人机验证（TMD滑块）",
      };
    }
    if (/CLIENT_PARAM_ALADDIN/i.test(ret)) {
      return { tasks: 0, done: 0, claimed: 0, reward: 0, note: "缺少 aladdin 投放参数（platform/ttid/locationInfos）" };
    }
    return { tasks: 0, done: 0, claimed: 0, reward: 0, note: ret.slice(0, 60) };
  }

  const list = first.data.mlist || [];
  if (!list.length) {
    return { tasks: 0, done: 0, claimed: 0, reward: 0,
      note: "ret=" + String(first.ret).slice(0, 40) + " keys=" + Object.keys(first.data || {}).slice(0, 6).join(",") };
  }
  let acted = 0;
  let skipped405 = 0;
  const acts = [];          // 本轮实际打点/触发成功的任务（用于日志与推送）

  for (const task of list) {
    // 打点不因风控中断：只有 405 连续限流才停
    const type = actionType(task);
    const kv = (task.actionConfig || {}).actionValue || {};

    if (CLAIM_ONLY) continue;   // 只领奖模式：跳过所有打点/触发

    if (type === "PAGEVIEW") {
      // 前端真实构造：sync + viewTime=pageStageTime + asac 放 data，缺一个都只是 SUCCESS 不推进状态
      const stageTime = parseInt(kv.pageStageTime, 10);
      const payload = {
        sync: true,
        bizScene: biz,
        accountPlan: "HAVANA_COMMON",
        longitude: client.lng,
        latitude: client.lat,
        locationInfos: client.locInfo,
        collectionId: task.missionCollectionId,
        missionId: task.missionDefId,
        pageFrom: kv.pageSpm || "",
        actionCode: "PAGEVIEW",
        viewTime: String(Number.isFinite(stageTime) && stageTime > 0 ? stageTime : 15),
        asac: ASAC.PAGEVIEW,
      };
      if (task.instanceId) payload.instanceId = task.instanceId;
      const r = await client.call(TASK.pageview, "1.1", payload, { aladdin, asac: ASAC.PAGEVIEW });
      if (r.ok) {
        acted += 1;
        const nm = (task.name || task.showTitle || String(task.missionDefId)).slice(0, 16);
        acts.push({ name: nm, type: "浏览" });
        progress({ type: "act", name: nm });
      }
      else if (/405|行为受限/i.test(r.ret)) {
        // 405 多为单任务维度，跳过它继续跑其余任务（不再因连续 3 次整轮停）
        client.limit405 = true;
        skipped405 += 1;
        if (skipped405 >= 20) {
          lines.push("打点被限流 20 次，本轮停止打点");
          break;
        }
      } else if (isRisk(r.ret)) {
        // 打点被风控：记下继续下一个任务，不整轮中断
        client.risky = true;
        skipped405 += 1;
      }
      // 打点限速：默认 5–10 秒随机（可用 CONFIG.pace.view 调整）
      await pace(CONFIG.pace.view);
      continue;
    }

    if (type === "THIRD") {
      // 三方任务 trigger 的 bizScene 规则（实测验证）：
      //   1) 换量/浏览类（scenceCode inter_change / commercial_click）→ bizScene = missionDefId
      //   2) commercial_click 需按 finalStageCount 触发多次（如 3 次）
      //   3) 商业付费类（闲鱼小游戏/飞猪/滴滴）回 417 时改用 scenceCode 重试
      const av = (task.actionConfig || {}).actionValue || {};
      const scenceCode = av.scenceCode || "";
      const finalStage = Number(av.finalStageCount) || 1;
      let bizScene = String(task.missionDefId);
      let done = false;
      for (let k = 0; k < finalStage; k += 1) {
        const now = Date.now();
        const payload = {
          bizScene: bizScene,
          latitude: client.lat,
          longitude: client.lng,
          riskScene: "duobao_external",
          eventType: "THIRD",
          eventSubType: "EVENT_FINISH",
          eventId: now,
          eventIdemPotent: now,
          eventTime: now,
          triggerType: "SYNC",
          collectionId: String(task.missionCollectionId),
          missionId: String(task.missionDefId),
          missionXId: task.missionXId || "",
          accountPlan: "HAVANA_COMMON",
          locationInfos: client.locInfo,
        };
        const r = await client.call(TASK.trigger, "1.1", payload, { aladdin, asac: ASAC.TRIGGER });
        if (/417/.test(String(r.ret || "")) && scenceCode && bizScene !== scenceCode) {
          bizScene = scenceCode;      // 商业付费类改走 scenceCode
          k -= 1;
          await sleep(2000);
          continue;
        }
        if (r.ok) done = true;
        else if (/405|行为受限/.test(r.ret)) break;   // 仅跳出该任务的 bizScene 重试，不影响其他任务
        else if (isRisk(r.ret)) { client.risky = true; break; }
        // 触发类放慢：默认 3–5 秒
        await pace(CONFIG.pace.trigger);
      }
      if (done) {
        acted += 1;
        const nm2 = (task.name || task.showTitle || String(task.missionDefId)).slice(0, 16);
        acts.push({ name: nm2, type: "互动" });
        progress({ type: "act", name: nm2, sub: "互动" });
      }
    }
  }

  // 服务端状态是异步落库的，稍等再重查，否则会误判"打完还是 RUNNING"
  await sleep(2500);

  // 重新拉一次，拿最新完成状态
  let rewardTotal = 0;
  let claimed = 0;
  let claimBlocked = 0;     // 被风控挡下的领奖数（继续尝试其他任务）
  const details = [];
  // 有真机令牌时不再受"当日风控"标记限制（该标记只用于无令牌场景防刷）
  const state = client.umt ? { date: today(), prizeRisk: false } : loadState();
  if (state.prizeRisk && !client.umt) {
    return { tasks: list.length, done: acted, claimed: 0, reward: 0, note: "今日领奖已被风控，跳过" };
  }
  {
    const second = await client.call(TASK.query, "1.0", body, { aladdin });
    const fresh = (second.data && second.data.mlist) || [];
    if (CONFIG.debug) {
      const st2 = fresh.map((t) => {
        const s = (t.missionStageDTOS || [{}])[0] || {};
        return (t.name || "").slice(0, 8) + "=" + (s.status || "?") + "/" + (s.rewardStatus || "?");
      });
      log("[claim-q] ok=" + second.ok + " ret=" + String(second.ret).slice(0, 40) + " n=" + fresh.length + " | " + st2.join(", ").slice(0, 500));
    }
    for (const task of fresh) {
      const hit = stageState(task);
      if (!hit) continue;
      const st = hit.stage;
      const payload = {
        missionCollectionId: task.missionCollectionId,
        missionId: task.missionDefId,
        missionXId: task.missionXId,
        extInfo: JSON.stringify({ triggerScene: "MISSION_LIST" }),
        asac: ASAC.PRIZE,
        bizScene: biz,
        accountPlan: "HAVANA_COMMON",
        latitude: client.lat,
        longitude: client.lng,
        locationInfos: client.locInfo,
      };
      if (task.instanceId) payload.instanceId = task.instanceId;
      if (st.stageCount) payload.count = st.stageCount;
      if (st.stageSum) payload.sum = st.stageSum;

      const r = await client.call(TASK.prize, "1.0", payload, { aladdin, asac: ASAC.PRIZE });
      if (r.ok) {
        claimed += 1;
        const stars = (st.rewards || []).reduce((n, it) => n + pickNumber(it.value), 0);
        rewardTotal += stars;
        const nm3 = (task.name || task.showTitle || String(task.missionDefId)).slice(0, 18);
        details.push({ name: nm3, stars });
        progress({ type: "claim", name: nm3, stars });
      } else if (isRisk(JSON.stringify(r.data))) {
        // 领奖被风控：记录后**继续尝试下一个**（不再整轮中断）
        client.riskClaim = true;
        claimBlocked += 1;
        if (CONFIG.debug) log("[risk-claim] " + (task.name || task.missionDefId) + " -> " + JSON.stringify(r.data).slice(0, 160));
        if (!client.umt) saveState({ prizeRisk: true });
      } else if (CONFIG.debug) {
        log("[claim-fail] " + (task.name || task.missionDefId) + " -> " + String(r.ret).slice(0, 70) + " | " + JSON.stringify(r.data).slice(0, 140));
      }
      // 领奖间隔：默认 2.2–3.1 秒（短窗口连领会被判 RISK_USER）
      await pace(CONFIG.pace.claim);
    }
  }

  const noteClaim = claimBlocked ? "领奖被拦 " + claimBlocked + " 项（已尽力尝试）" : "";
  return { tasks: list.length, done: acted, claimed, reward: rewardTotal, details, acts,
    blocked: claimBlocked, note: noteClaim };
}

/* ---------------------------- 单账号流程 ---------------------------- */

const ICON = { ok: "✅", info: "ℹ️", warn: "⚠️" };

class Account {
  constructor(acc) {
    // acc 来自抓包存储：{uid, alias, cookie, umt, utdid, eleUa, ua}
    this.raw = acc || {};
    this.client = new Mtop(this.raw.cookie || "", {
      lat: CONFIG.lat,
      lng: CONFIG.lng,
      cityId: CONFIG.cityId,
      umt: this.raw.umt || "",
      utdid: this.raw.utdid || "",
      eleUa: this.raw.eleUa || "",
      ua: this.raw.ua || "",
    });
    this.uid = this.raw.uid || uidFromCookie(this.raw.cookie || "");
    this.alias = this.raw.alias || maskUid(this.uid) || "账号";
  }

  async run() {
    const c = this.client;
    const out = [];
    // 实时输出：每产生一行立刻写日志（不再等整轮跑完）
    log("");
    log("┌─ 淘宝闪购 · " + this.alias + " " + "─".repeat(30));
    const push = (line) => {
      out.push(line);
      log("│ " + (ICON[line.kind] || "·") + " " + pad(line.name, 12) + line.text);
      return line;
    };
    await c.prime();

    /* ---------------- 免单 ---------------- */
    const mdSign = await c.call(ETMD.signQuery[0], ETMD.signQuery[1], {
      bizScene: ETMD.bizScene,
      latitude: c.lat,
      longitude: c.lng,
    }, { asac: ETMD.signQuery[2] });

    if (c.dead) {
      return {
        lines: [{ name: "会话", text: "Cookie 已失效（" + String(mdSign.ret).slice(0, 30) + "），请重新进淘宝闪购/饿了么抓包", kind: "warn" }],
        requests: c.requests,
        risky: false,
      };
    }

    const signData = (mdSign.data && mdSign.data.data) || mdSign.data || {};
    let signText = "";
    if (!mdSign.ok) {
      signText = "查询失败 " + mdSign.ret.slice(0, 40);
    } else if (signData.signIn) {
      const cycle = pickNumber((signData.extInfo || {}).signInCycleDays, 5);
      const dayIdx = pickNumber(signData.index, 1);
      const total = pickNumber((signData.extInfo || {}).signInTotalreward, 0);
      signText = "今日已签到（连签第 " + dayIdx + "/" + cycle + " 天" + (total ? "，本轮累计 " + total + " 次机会" : "") + "）";
    } else if (DRY) {
      signText = "待签到（dry 未提交）";
    } else {
      const rs = await c.call(ETMD.signDo[0], ETMD.signDo[1], {
        bizScene: ETMD.bizScene,
        latitude: c.lat,
        longitude: c.lng,
      }, { asac: ETMD.signDo[2] });
      const rsData = (rs.data && rs.data.data) || rs.data || {};
      if (rs.ok) {
        const cycle = pickNumber((signData.extInfo || {}).signInCycleDays, 5);
        const dayIdx = pickNumber(signData.index, (signData.signInPrizeList || []).filter((x) => x && x.today).length || 1, 1);
        const gain = pickNumber((signData.extInfo || {}).remainToBounty, 1);
        const total = pickNumber((signData.extInfo || {}).signInTotalreward, 0);
        signText = "签到成功：连签第 " + dayIdx + "/" + cycle + " 天，今日 +" + gain + " 次机会" + (total ? "（本轮累计 " + total + " 次）" : "");
      } else if (ALREADY_RE.test(JSON.stringify(rsData) + rs.ret)) {
        signText = "今日已签到";
      } else if (isRisk(JSON.stringify(rsData) + " " + rs.ret)) {
        signText = "签到被拦（" + String(rsData.errorMsg || rs.ret).slice(0, 24) + "），下轮重试";
      } else {
        signText = "签到失败 " + ((rsData.errorMsg || rs.ret) + "").slice(0, 30);
      }
    }
    push({ name: "免单签到", text: signText, kind: signText.includes("成功") || signText.includes("已签") ? "ok" : "warn" });

    const home = await c.call(ETMD.home[0], ETMD.home[1], {
      bizScene: ETMD.bizScene,
      version: ETMD.version,
      latitude: c.lat,
      longitude: c.lng,
    }, { asac: ETMD.home[2] });
    const homeData = (home.data && home.data.data) || home.data || {};
    const mainPage = (homeData.mainPage && homeData.mainPage.data) || {};
    const tips = mainPage.mainCardTips || "";
    const collectionId = mainPage.missionCollectionId || ETMD.collectionId;

    // 机会数：主页文案有 "可抽N次" / "当前还有N次" / "还有N次" 三种形态
    const homeText = JSON.stringify(mainPage || {});
    const chanceHit = /可抽(\d+)次/.exec(homeText)
      || /当前还有(\d+)次/.exec(homeText)
      || /还有(\d+)次/.exec(homeText)
      || /(\d+)次抽奖机会/.exec(homeText);
    const chances = chanceHit ? Number(chanceHit[1]) : 0;

    let draws = 0;
    let drawNote = tips || "无提示";
    const won = [];
    const drawLog = [];       // 逐次抽奖结果
    if (!DRY && chances > 0) {
      const maxDraw = CONFIG.drawMax;
      for (let i = 0; i < maxDraw; i += 1) {
        const r = await c.call(ETMD.draw[0], ETMD.draw[1], {
          bizScene: ETMD.bizScene,
          version: ETMD.version,
          latitude: c.lat,
          longitude: c.lng,
          cityId: c.cityId,
          districtId: 0,
          provinceId: 0,
          token: "",
        }, { asac: ETMD.draw[2] });
        const d = (r.data && r.data.data) || r.data || {};
        if (r.ok && !d.errorCode) {
          draws += 1;
          const prize = parseDrawPrize(d);
          const label = prize.name
            ? prize.name + (prize.amount ? " ×" + prize.amount : "")
            : "已抽（服务端未回奖品名）";
          won.push(label);
          recordDraw(this.uid, prize);
          drawLog.push("第 " + draws + " 次：" + label);
          await sleep(900 + Math.random() * 600);
          continue;
        }
        const code = String(d.errorCode || "");
        drawNote = code === "25" ? "抽奖机会已用尽"
          : code === "23" ? "今日免单券已抽完"
          : /抽完|NO_COUPON_LEFT/.test(JSON.stringify(d)) ? "今日免单券已抽完"
          : d.errorMsg || code || r.ret;
        if (isRisk(JSON.stringify(d))) c.riskDraw = true;
        break;
      }
    }
    // 机会为 0 时也探一次，拿到服务端真实原因（25 机会不足 / 23 券池抽完）
    if (!DRY && chances === 0) {
      const probe = await c.call(ETMD.draw[0], ETMD.draw[1], {
        bizScene: ETMD.bizScene,
        version: ETMD.version,
        latitude: c.lat,
        longitude: c.lng,
        cityId: c.cityId,
        districtId: 0,
        provinceId: 0,
        token: "",
      }, { asac: ETMD.draw[2] });
      const pd = (probe.data && probe.data.data) || probe.data || {};
      const code = String(pd.errorCode || "");
      drawNote = code === "25" ? "服务端：机会不足(25)"
        : code === "23" ? "服务端：今日券池已抽完(23)"
        : pd.errorMsg || code || drawNote;
    }

    push({
      name: "免单抽奖",
      text: draws > 0
        ? "共抽 " + draws + " 次｜" + String(drawNote).slice(0, 18)
        : (chances > 0 ? "机会 " + chances + " 次未成：" + String(drawNote).slice(0, 20)
                       : "今日 0 次机会（" + String(drawNote).slice(0, 18) + "）"),
      kind: draws > 0 ? "ok" : "info",
    });
    // 逐次列出：每一抽抽到了什么
    for (const line of drawLog) push({ name: "　└ 抽奖", text: line, kind: "ok" });

    /* ---------------- 幸运星 ---------------- */
    const luckyHome = await c.call(LUCKY.home, "1.0", {
      bizScene: LUCKY.bizScene,
      version: LUCKY.pageVersion,
      latitude: c.lat,
      longitude: c.lng,
      cpnCodes: JSON.stringify(CPN_CODES),
    });
    const lh = (luckyHome.data && luckyHome.data.data) || luckyHome.data || {};
    const star = Number((((lh.property || {}).data || {}).STAR || {}).amount || 0);

    // 签到：两种模式都要覆盖
    //   SIGNIN_AND_RECEIVE  → signinandreceive（签到并领奖）
    //   RECEIVE_AND_SIGNIN  → recordsignin（本身即发放奖励，再调 signinandreceive 会报"不支持独立领奖"）
    // 先用专用接口 querysignin 取签到数据；homepage 的 signIn 组件常返回 SIGN_IN_QUERY_FAILED
    const sq = await c.call(LUCKY.signQuery, "1.0", {
      bizScene: LUCKY.bizScene, latitude: c.lat, longitude: c.lng,
    }, { asac: ASAC.PAGEVIEW });
    const sqData = (sq.data && sq.data.data) || (sq.data || {}).data || {};
    const signModule = Object.keys(sqData).length
      ? { success: true, data: sqData }
      : (lh.signIn || {});
    const sd = signModule.data || {};
    const signPayload = (sd.signInQueryPrizeDTOS || []).find((x) => x && x.today) || {};
    const strategy = sd.signInRewardStrategy || "";
    const liveCopyId = (sd.extInfo || {}).copyId || ((signPayload.extInfo || {}).copyId) || "";
    const cache = loadCache();
    if (liveCopyId && cache.copyId !== liveCopyId) {
      cache.copyId = liveCopyId;      // 组件正常时刷新缓存，供下次查询失败兜底
      saveCache(cache);
    }
    const copyId = liveCopyId || cache.copyId || "";
    const award = ((signPayload.extInfo || {}).stageAward || [])[0] || {};
    let luckySign = "今日无签到模块";

    if (signModule.success === false) {
      // 查询组件偶发失败（服务端抖动/已签过），不能直接跳过：直连签到接口兜底
      const errCode = signModule.errorCode || "";
      if (!DRY && !c.riskSign && copyId && /SIGN_IN_QUERY_FAILED|SYSTEM|UNKNOWN/i.test(errCode)) {
        const fbPayload = { bizScene: LUCKY.bizScene, latitude: c.lat, longitude: c.lng };
        if (copyId) fbPayload.copyId = copyId;   // 用缓存 copyId 兜底
        const fb = await c.call(LUCKY.signInOnly, "1.0", fbPayload, { asac: ASAC.SIGNIN });
        const fd = (fb.data && fb.data.data) || fb.data || {};
        const msg = [fd.errorMsg, fd.errorCode, fb.ret].filter(Boolean).join(" | ");
        if (fb.ok) {
          const rewards = fd.rewards || [];
          const sum = rewards.reduce((n, it) => n + pickNumber(it.equityValue, it.prizeValue, it.value), 0);
          luckySign = "签到成功（兜底直连）：今日 +" + sum + " 星";
        } else if (/ALREADY|已签到|HAS_SIGN/i.test(msg)) {
          luckySign = "今日已签到";
        } else {
          luckySign = "签到未成 " + msg.slice(0, 26);
        }
      } else if (/SIGN_IN_QUERY_FAILED/.test(errCode)) {
        // 服务端该账号签到组件返回失败（多为今日已签或活动侧抖动），无 copyId 时无法强签
        luckySign = copyId ? "签到组件查询失败，跳过" : "签到组件查询失败（无 copyId，活动侧返回）";
      } else {
        luckySign = "签到模块异常 " + errCode.slice(0, 24);
      }
    } else if (signPayload.signIn) {
      const dayIdx = pickNumber(signPayload.dayNo, 1);
      const cycle = pickNumber((sd.extInfo || {}).signInCycleDays, 0);
      const gotValue = (((signPayload.extInfo || {}).stageAward || [])[0] || {}).value || "";
      luckySign = "今日已签到（连签第 " + dayIdx + " 天" + (cycle > 1 ? "，周期 " + cycle + " 天" : "") +
        (gotValue ? "，今日奖励 " + gotValue + " 星" : "") + "）";
    } else if (DRY) {
      luckySign = "待签到（dry 未提交）";
    } else if (!c.riskSign && copyId) {
      const payload = { bizScene: LUCKY.bizScene, latitude: c.lat, longitude: c.lng, copyId };
      for (const k of ["actCode", "sceneCode", "prizeMark", "signInDay"]) {
        if (award[k] !== undefined && award[k] !== "") payload[k] = award[k];
      }
      const order = strategy === "SIGNIN_AND_RECEIVE"
        ? [LUCKY.signInReceive, LUCKY.signInOnly]
        : [LUCKY.signInOnly, LUCKY.signInReceive];
      let lastMsg = "";
      for (const api of order) {
        const r = await c.call(api, "1.0", payload, { asac: ASAC.SIGNIN });
        const d = (r.data && r.data.data) || r.data || {};
        if (r.ok) {
          const rewards = d.rewards || [];
          const sum = rewards.reduce((n, it) => n + pickNumber(it.equityValue, it.prizeValue, it.value), 0);
          const dayIdx = pickNumber(signPayload.dayNo, d.signInIndex, 1);
          const cycle = pickNumber((sd.extInfo || {}).signInCycleDays, 0);
          luckySign = "签到成功：连签第 " + dayIdx + " 天" + (cycle > 1 ? "（周期 " + cycle + " 天）" : "") + "，今日 +" + sum + " 星";
          break;
        }
        // 服务端常把业务码放在 data.errorCode，ret 只有 UNKNOWN_FAIL_CODE，这里合并判断
        lastMsg = [d.errorMsg, d.errorCode, r.ret].filter(Boolean).join(" | ");
        if (/ALREADY|已签到|REPEAT|HAS_SIGN/i.test(lastMsg)) {
          luckySign = "今日已签到";
          break;
        }
        if (isRisk(lastMsg)) {
          luckySign = "签到被拦（" + lastMsg.slice(0, 20) + "），下轮重试";
          break;
        }
        if (/REWARD_MODE|不支持独立领奖|ILLEGAL_ARGUMENT/i.test(lastMsg)) continue; // 换下一个接口
        luckySign = "签到未成 " + lastMsg.slice(0, 26);
        break;
      }
      if (!luckySign || luckySign === "今日无签到模块") luckySign = "签到未成 " + lastMsg.slice(0, 26);
    }
    push({ name: "幸运星签到", text: luckySign, kind: luckySign.includes("成功") || luckySign.includes("已签") ? "ok" : "warn" });

    if (DRAW_ONLY) {
      return { lines: out, requests: c.requests, risky: c.risky };
    }

    /* 任务 */
    let taskText = "已关闭";
    if (CONFIG.tasks) {
      const cid = (((lh.resource || {}).data || {}).INTERACT_RESOURCE_CPN || [])[0];
      const collection = (cid && cid.missionCollectionId) || LUCKY.fallbackCollectionId;
      const onProg = (e) => {
        if (e.type === "act") log("│ · 打点 " + e.name + (e.sub ? "（" + e.sub + "）" : ""));
        else if (e.type === "claim") log("│ · 领奖 " + e.name + (e.stars ? " +" + e.stars + " 星" : ""));
      };
      log("│ · 开始幸运星任务…");
      const r1 = await runTaskScene(c, { bizScene: LUCKY.bizScene, collectionId: collection }, onProg);
      if (r1.needCaptcha && !DRY) {
        push({
          name: "幸运星任务",
          text: CONFIG.x5sec
            ? "滑块验证未通过（x5sec 已配置但可能过期，请重新获取）"
            : "接口要求滑块验证（x5sec）；在淘宝/饿了么手动过一次滑块后重新进页面抓包即可恢复",
          kind: "warn",
        });
      } else if (!r1.tasks && r1.note && !DRY) {
        push({ name: "任务诊断", text: String(r1.note).slice(0, 60), kind: "info" });
      }
      await sleep(900);
      log("│ · 开始免单任务…");
      const r2 = await runTaskScene(c, { bizScene: ETMD.bizScene, collectionId: collectionId }, onProg);
      taskText = "幸运星 " + r1.done + " 项/领 " + r1.claimed + "，免单 " + r2.done + " 项/领 " + r2.claimed +
        (r1.reward ? "，+" + r1.reward + " 星" : "");

      // 幸运星：完成清单 + 每个任务多少星
      const luckyGain = (r1.details || []).filter((x) => x && x.stars > 0).sort((a, b) => b.stars - a.stars);
      push({
        name: "幸运星任务",
        text: "完成 " + (r1.acts || []).length + " 项｜领奖 " + luckyGain.length + " 项" +
          (r1.reward ? "｜共 +" + r1.reward + " 星" : "") +
          (r1.blocked ? "｜领奖被拦 " + r1.blocked + " 项" : "") + (c.limit405 ? "｜打点限流" : ""),
        kind: "info",
      });
      for (const item of luckyGain.slice(0, 20)) {
        push({ name: "　└ " + item.name, text: "+" + item.stars + " 星", kind: "ok" });
      }
      const luckyActOnly = (r1.acts || []).filter((a) => !luckyGain.some((g) => g.name === a.name));
      if (luckyActOnly.length) {
        push({
          name: "　└ 已完成未计星",
          text: luckyActOnly.slice(0, 8).map((a) => a.name).join("、") +
            (luckyActOnly.length > 8 ? " 等 " + luckyActOnly.length + " 项" : ""),
          kind: "info",
        });
      }

      // 免单：完成清单 + 每项奖励（免单卡）
      const mdGain = (r2.details || []).filter((x) => x && x.stars > 0);
      push({
        name: "免单任务",
        text: "完成 " + (r2.acts || []).length + " 项｜领奖 " + mdGain.length + " 项" +
          (mdGain.length ? "｜获免单卡 " + mdGain.reduce((n, x) => n + x.stars, 0) + " 张" : ""),
        kind: "info",
      });
      for (const item of mdGain.slice(0, 20)) {
        push({ name: "　└ " + item.name, text: "免单卡 ×" + item.stars, kind: "ok" });
      }
      const mdActOnly = (r2.acts || []).filter((a) => !mdGain.some((g) => g.name === a.name));
      if (mdActOnly.length) {
        push({
          name: "　└ 已完成未发奖",
          text: mdActOnly.slice(0, 8).map((a) => a.name).join("、") +
            (mdActOnly.length > 8 ? " 等 " + mdActOnly.length + " 项" : ""),
          kind: "info",
        });
      }
      const blk = (r1.blocked || 0) + (r2.blocked || 0);
      if (blk) taskText += "（领奖被拦 " + blk + " 项，已全部尝试）";
      else if (c.limit405) taskText += "（打点限流，下轮继续）";
    }
    if (!CONFIG.tasks) push({ name: "任务领奖", text: taskText, kind: "info" });

    /* 夺宝（可选，CONFIG.lottery / argument lottery=1 开启，会消耗幸运星） */
    if (CONFIG.lottery && !DRY) {
      const lot = (((lh.resource || {}).data || {}).INTERACT_CENTER_LOTTERY || [])[0] || {};
      if (lot.actId) {
        const r = await c.call(LUCKY.lotteryDraw, "1.0", {
          bizScene: LUCKY.bizScene,
          actId: lot.actId,
          latitude: c.lat,
          longitude: c.lng,
        }, { asac: ASAC.LOTTERY });
        const d = (r.data && r.data.data) || r.data || {};
        push({ name: "夺宝抽奖", text: r.ok ? "已抽" : ((d.errorMsg || r.ret) + "").slice(0, 26), kind: r.ok ? "ok" : "info" });
      } else {
        push({ name: "夺宝抽奖", text: "已开启但未取到活动 actId，本轮跳过", kind: "info" });
      }
    }

    const starAfter = await c.call(LUCKY.home, "1.0", {
      bizScene: LUCKY.bizScene,
      version: LUCKY.pageVersion,
      latitude: c.lat,
      longitude: c.lng,
      cpnCodes: JSON.stringify(CPN_CODES),
    });
    const lh2 = (starAfter.data && starAfter.data.data) || starAfter.data || {};
    const starEnd = Number((((lh2.property || {}).data || {}).STAR || {}).amount || star) || star;
    push({ name: "幸运星", text: "余额 " + starEnd + (starEnd >= star ? "（+" + (starEnd - star) + "）" : ""), kind: "info" });

    return { lines: out, requests: c.requests, risky: c.risky, streamed: true };
  }
}

/* ---------------------------- 输出汇总 ---------------------------- */

/** 把详细结果压缩成几行推送摘要（日志仍是全量明细） */
function compactSummary(alias, lines) {
  const pick = (name) => (lines.find((l) => l.name === name) || {}).text || "";
  const out = [];

  // 签到
  const md = pick("免单签到");
  const lk = pick("幸运星签到");
  const okMd = /成功|已签到/.test(md);
  const okLk = /成功|已签到/.test(lk);
  if (md || lk) {
    out.push("签到 " + (okMd ? "免单✅" : "免单✖") + " / " + (okLk ? "幸运星✅" : "幸运星✖"));
  }

  // 抽免单
  const draw = pick("免单抽奖");
  if (draw) {
    const n = /共抽 (\d+) 次/.exec(draw);
    if (n) {
      const prizes = lines.filter((l) => l.name === "　└ 抽奖").map((l) => (l.text.split("：")[1] || "").trim());
      const uniq = Array.from(new Set(prizes));
      out.push("抽免单 " + n[1] + " 次" + (uniq.length ? " → " + uniq.slice(0, 2).join("、") : ""));
    } else {
      const why = /机会不足|券池|机会已用尽/.test(draw) ? "无机会" : "未抽";
      out.push("抽免单 " + why);
    }
  }

  // 任务
  const lt = pick("幸运星任务");
  const mt = pick("免单任务");
  if (lt || mt) {
    const m1 = /领奖 (\d+) 项/.exec(lt || "");
    const m2 = /共 \+(\d+) 星/.exec(lt || "");
    const m3 = /获免单卡 (\d+) 张/.exec(mt || "");
    const seg = [];
    if (m1 && m1[1] !== "0") seg.push("领 " + m1[1] + " 项" + (m2 ? " +" + m2[1] + " 星" : ""));
    if (m3 && m3[1] !== "0") seg.push("免单卡 ×" + m3[1]);
    out.push("任务 " + (seg.length ? seg.join("，") : "无新增"));
  }

  // 夺宝 / 滑块
  const lot = pick("夺宝抽奖");
  if (lot) out.push("夺宝 " + lot.slice(0, 20));
  if (/滑块/.test(lt)) out.push("⚠ 幸运星任务被滑块拦（x5sec），手动过一次后重新抓包");

  // 余额
  const star = pick("幸运星");
  if (star) out.push(star);

  // 异常/会话
  const dead = lines.find((l) => l.name === "会话" || l.name === "异常");
  if (dead) out.push("⚠ " + dead.text.slice(0, 40));

  return "【" + alias + "】\n" + out.map((s) => "· " + s).join("\n");
}

function render(alias, lines, streamed) {
  if (!streamed) {
    log("");
    log("┌─ 淘宝闪购 · " + alias + " " + "─".repeat(30));
    for (const line of lines) {
      log("│ " + (ICON[line.kind] || "·") + " " + pad(line.name, 12) + line.text);
    }
  }
  log("└" + "─".repeat(42));
}

/* ---------------------------- 抓包分支（http-request） ---------------------------- */

/**
 * 匹配 waimai-guide.ele.me 的请求触发：
 * 保存 cookie / x-umt / x-utdid / x-ele-ua / UA 到 shangou_acc_list（按 uid 合并多账号），
 * 抓到弹「CK已获取」通知，同一账号 6 小时内不重复弹（存储照常静默更新）。
 * 只保存带登录态标记的 cookie（unb / UTUSER / SID / cookie2 任一），游客请求直接放行不存。
 */
function handleCapture() {
  const headers = {};
  const rawHeaders = ($request && $request.headers) || {};
  Object.keys(rawHeaders).forEach((k) => { headers[k.toLowerCase()] = rawHeaders[k]; });

  const cookie = String(headers["cookie"] || "").trim();
  const map = parseCookie(cookie);
  const hasLogin = !!(map.unb || map.UTUSER || map.SID || map.cookie2);
  if (!cookie || !hasLogin) {
    $done({});
    return;
  }

  const uid = uidFromCookie(cookie);
  const accounts = loadAccounts();
  // 按 uid 找已有账号；uid 识别不到时，若只有一个账号就并入它，否则单独存一条
  let idx = uid ? accounts.findIndex((a) => a.uid === uid) : -1;
  if (idx < 0 && !uid && accounts.length === 1) idx = 0;
  const isNew = idx < 0;
  const prev = isNew ? {} : accounts[idx];

  const acc = {
    uid: uid || prev.uid || "",
    alias: prev.alias || maskUid(uid) || "账号",
    cookie: mergeCookie(prev.cookie || "", cookie),
    umt: String(headers["x-umt"] || prev.umt || ""),
    utdid: String(headers["x-utdid"] || prev.utdid || ""),
    eleUa: String(headers["x-ele-ua"] || prev.eleUa || ""),
    ua: String(headers["user-agent"] || prev.ua || ""),
    updatedAt: new Date().toISOString(),
  };
  if (isNew) accounts.push(acc);
  else accounts[idx] = acc;
  saveAccounts(accounts);

  // 通知去重：新账号必弹；老账号 6 小时内只弹一次
  const cache = loadCache();
  const notifyMap = (cache.ckNotify && typeof cache.ckNotify === "object") ? cache.ckNotify : {};
  const notifyKey = acc.uid || "unknown";
  const lastNotify = Number(notifyMap[notifyKey] || 0);
  const now = Date.now();
  if (isNew || now - lastNotify >= CK_NOTIFY_INTERVAL) {
    notifyMap[notifyKey] = now;
    cache.ckNotify = notifyMap;
    saveCache(cache);
    $notification.post(
      "淘宝闪购",
      "CK已获取 ✅",
      "账号 " + acc.alias + " 已保存（共 " + accounts.length + " 个账号），每天 9:30 自动跑免单+幸运星"
    );
    log("[tbsg] CK已获取 uid=" + maskUid(acc.uid) + " 共 " + accounts.length + " 个账号，已通知");
  } else {
    log("[tbsg] CK已更新 uid=" + maskUid(acc.uid) + "（6 小时内已通知过，静默更新）");
  }
  $done({});
}

/* ---------------------------- cron 分支 ---------------------------- */

async function handleCron() {
  const stored = loadAccounts();
  if (!stored.length) {
    log("[tbsg] 未抓包：shangou_acc_list 为空");
    $notification.post(
      "淘宝闪购",
      "未抓包 ⚠️",
      "还没抓到账号：打开淘宝闪购或饿了么进免单/幸运星页面，看到「CK已获取」通知后再等自动运行"
    );
    $done();
    return;
  }

  const accounts = stored.map((a) => new Account(a));
  const hasUmt = accounts.filter((a) => a.client.umt).length;
  log("淘宝闪购每日任务 " + VERSION + " · " + accounts.length + " 个账号" + (DRY ? "（dry）" : "") +
    " · 设备令牌 " + (hasUmt ? hasUmt + "/" + accounts.length : "缺失（领奖可能被判风险）") +
    " · 节奏 " + (CONFIG.pace.view[0] / 1000) + "-" + (CONFIG.pace.view[1] / 1000) + "s" +
    " · 夺宝 " + (CONFIG.lottery ? "开" : "关"));
  const summary = [];

  for (let i = 0; i < accounts.length; i += 1) {
    const acc = accounts[i];
    let result;
    try {
      result = await acc.run();
    } catch (err) {
      result = { lines: [{ name: "异常", text: ((err && err.message) || String(err)).slice(0, 60), kind: "warn" }], requests: 0 };
    }
    render(acc.alias, result.lines, result.streamed);
    summary.push(compactSummary(acc.alias, result.lines));

    // 回写轮换后的 cookie（含新 _m_h5_tk / x5sec），下次运行直接用
    try {
      const list = loadAccounts();
      const idx = acc.uid
        ? list.findIndex((a) => a.uid === acc.uid)
        : (list.length === 1 ? 0 : -1);
      if (idx >= 0) {
        list[idx].cookie = mergeCookie(list[idx].cookie || "", acc.client.cookie);
        list[idx].updatedAt = new Date().toISOString();
        saveAccounts(list);
      }
    } catch (e) { /* 回写失败不影响本轮结果 */ }

    if (i < accounts.length - 1) await sleep(CONFIG.delay * 1000);
  }

  const title = "🛵 淘宝闪购 · " + accounts.length + " 个账号" + (DRY ? "（dry）" : "") + " · " + today();
  log("\n" + title + "\n" + summary.join("\n\n"));
  $notification.post(title, "", summary.join("\n\n"));
  $done();
}

/* ---------------------------- 入口 ---------------------------- */

(function main() {
  const isCapture = typeof $request !== "undefined" && $request && typeof $request.url === "string";
  if (isCapture) {
    try {
      handleCapture();
    } catch (err) {
      log("[tbsg] 抓包处理异常: " + String((err && err.message) || err).slice(0, 100));
      $done({});
    }
    return;
  }
  handleCron().catch((err) => {
    log("[tbsg][fatal] " + String((err && err.stack) || err).slice(0, 300));
    try {
      $notification.post("淘宝闪购", "运行异常 ⚠️", String((err && err.message) || err).slice(0, 80));
    } catch (e) { /* 忽略 */ }
    $done();
  });
})();

/* 本地模拟测试用导出（Surge 环境无 module，自动跳过） */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    md5,
    Mtop,
    Account,
    runTaskScene,
    loadAccounts,
    mergeCookie,
    uidFromCookie,
    parseDrawPrize,
    compactSummary,
    setTransport: (fn) => { requestImpl = fn; },
  };
}
