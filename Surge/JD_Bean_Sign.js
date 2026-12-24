/**
 * 京东京豆签到 & 余额查询（Surge 原生轻量版）
 * 定时每天 08:15 自动执行，也可在 Surge「脚本」页长按手动运行。
 */

const STORE_KEY = 'jd_bean_accounts';
const LEGACY_KEY = 'CookiesJD';
const NOTIFY_TITLE = '京东京豆';
const DEFAULT_UA =
  'jdapp;iPhone;13.0.0;;;M/5.0;Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148;supportJDSHWK/1;';
const BEAN_JUMP_URL =
  'openapp.jdmobile://virtual?params=' +
  encodeURIComponent(JSON.stringify({ category: 'jump', des: 'm', url: 'https://bean.m.jd.com/bean/signIndex.action' }));

function safeDecode(v) {
  v = String(v || '').trim();
  try {
    return decodeURIComponent(v);
  } catch (_) {
    return v;
  }
}

function matchCookieField(cookieStr, key) {
  const re = new RegExp('(?:^|;\\s*)' + key + '=([^;]+)');
  const m = String(cookieStr || '').match(re);
  return m && m[1] ? m[1].trim() : '';
}

function maskToken(val) {
  val = String(val || '');
  if (!val) return '空';
  return val.slice(0, 6) + '...(len=' + val.length + ')';
}

function loadAccounts() {
  let list = [];
  try {
    const raw = $persistentStore.read(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    }
  } catch (_) {}
  if (list.length) return list;

  try {
    const legacy = JSON.parse($persistentStore.read(LEGACY_KEY) || '[]');
    if (Array.isArray(legacy)) {
      for (const item of legacy) {
        if (!item || !item.cookie) continue;
        const ptKey = matchCookieField(item.cookie, 'pt_key');
        const ptPin = matchCookieField(item.cookie, 'pt_pin');
        if (ptKey && ptPin) {
          list.push({
            pin: ptPin,
            pt_key: ptKey,
            ua: '',
            source: LEGACY_KEY,
            updatedAt: 0,
          });
        }
      }
    }
  } catch (_) {}
  return list;
}

function httpGet(url, headers, timeout) {
  return new Promise((resolve) => {
    $httpClient.get(
      { url, headers: headers || {}, timeout: timeout || 15 },
      (error, response, data) => {
        resolve({
          error: error ? String(error) : null,
          status: response && response.status ? response.status : 0,
          headers: (response && response.headers) || {},
          body: data == null ? '' : String(data),
        });
      }
    );
  });
}

function httpPost(url, headers, body, timeout) {
  return new Promise((resolve) => {
    $httpClient.post(
      { url, headers: headers || {}, body: body || '', timeout: timeout || 15 },
      (error, response, data) => {
        resolve({
          error: error ? String(error) : null,
          status: response && response.status ? response.status : 0,
          headers: (response && response.headers) || {},
          body: data == null ? '' : String(data),
        });
      }
    );
  });
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

async function checkLogin(cookie, ua) {
  const r1 = await httpGet('https://plogin.m.jd.com/cgi-bin/ml/islogin', {
    Cookie: cookie,
    'User-Agent': ua,
    Accept: 'application/json',
  });
  const d1 = parseJson(r1.body);
  const isLoginApi = Boolean(d1 && String(d1.islogin) === '1');

  const r2 = await httpGet('https://me-api.jd.com/user_new/info/GetJDUserInfoUnion', {
    Cookie: cookie,
    'User-Agent': ua,
    Accept: 'application/json',
    Referer: 'https://home.m.jd.com/myJd/newhome.action',
  });
  const d2 = parseJson(r2.body);
  const unionOk = Boolean(d2 && String(d2.retcode) === '0' && d2.data);

  let nickname = '';
  let beanNum = null;
  if (unionOk) {
    try {
      nickname = d2.data.userInfo.baseInfo.nickname || '';
    } catch (_) {}
    try {
      beanNum = d2.data.assetInfo.beanNum;
    } catch (_) {}
  }

  return {
    ok: isLoginApi || unionOk,
    isLoginApi,
    unionOk,
    status1: r1.status,
    status2: r2.status,
    retcode2: d2 ? d2.retcode : '',
    nickname,
    beanNum,
  };
}

async function doSignBean(cookie, ua) {
  const url = 'https://api.m.jd.com/client.action';
  const reqBody =
    'functionId=signBeanIndex&appid=ld&client=apple&clientVersion=13.0.0&networkType=wifi&body=%7B%22rnVersion%22%3A%223.9%22%2C%22fp%22%3A%22-1%22%7D';
  const r = await httpPost(
    url,
    {
      Cookie: cookie,
      'User-Agent': ua,
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: 'https://bean.m.jd.com/bean/signIndex.action',
    },
    reqBody
  );
  const d = parseJson(r.body);
  if (!d) {
    return { ok: false, msg: 'HTTP ' + r.status + (r.error ? ' (' + r.error + ')' : ' 响应非 JSON'), raw: r.body.slice(0, 120) };
  }
  const code = String(d.code);
  if (code === '3') return { ok: false, msg: '未登录 (code=3)', raw: r.body.slice(0, 120) };
  if (code === '0' && d.data) {
    const status = String(d.data.status || '');
    const daily = d.data.dailyAward || {};
    const bean = daily.beanAward || {};
    const count = bean.beanCount ? String(bean.beanCount) : '';
    const total = d.data.totalUserBean != null ? String(d.data.totalUserBean) : '';
    if (status === '1') return { ok: true, msg: '签到成功' + (count ? ' +' + count + ' 京豆' : ''), total };
    if (status === '2') return { ok: true, msg: '今日已签到', total };
    return { ok: true, msg: d.data.title || '状态=' + status, total };
  }
  return { ok: false, msg: d.errorMessage || d.message || 'code=' + code, raw: r.body.slice(0, 160) };
}

async function main() {
  const accounts = loadAccounts();
  if (!accounts.length) {
    const msg = '未找到京东凭证，请先打开京东 App「我的」或 Safari 登录 home.m.jd.com';
    console.log('[JD_Bean_Sign] ' + msg);
    $notification.post(NOTIFY_TITLE, '需要登录凭证', msg);
    $done();
    return;
  }

  const lines = [];
  let needRelogin = false;

  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const displayPin = safeDecode(acc.pin);
    const cookie = 'pt_key=' + acc.pt_key + ';pt_pin=' + acc.pin + ';';
    const ua = acc.ua || DEFAULT_UA;

    console.log(
      '[JD_Bean_Sign] 账号' + (i + 1) + ' ' + displayPin + ' key=' + maskToken(acc.pt_key) + ' source=' + (acc.source || '?')
    );

    const login = await checkLogin(cookie, ua);
    console.log(
      '[JD_Bean_Sign] login check: islogin=' +
        login.isLoginApi +
        '(HTTP ' +
        login.status1 +
        ') union=' +
        login.unionOk +
        '(HTTP ' +
        login.status2 +
        ',ret=' +
        login.retcode2 +
        ')'
    );

    if (!login.ok) {
      needRelogin = true;
      lines.push('【' + displayPin + '】登录已失效（请点通知打开京东刷新凭证）');
      continue;
    }

    const name = login.nickname || displayPin;
    const sign = await doSignBean(cookie, ua);
    console.log('[JD_Bean_Sign] sign result: ' + sign.msg + (sign.raw ? ' raw=' + sign.raw : ''));

    let line = '【' + name + '】' + sign.msg;
    const totalBeans = login.beanNum !== null && login.beanNum !== undefined ? login.beanNum : sign.total;
    if (totalBeans !== null && totalBeans !== undefined && totalBeans !== '') {
      line += ' | 当前京豆: ' + totalBeans;
    }
    lines.push(line);
  }

  const subtitle = needRelogin ? '部分账号需重新登录' : '共处理 ' + accounts.length + ' 个账号';
  const body = lines.join('\n');
  const opts = needRelogin ? { url: BEAN_JUMP_URL } : undefined;
  $notification.post(NOTIFY_TITLE, subtitle, body, opts);
  $done();
}

main().catch((e) => {
  const msg = (e && e.message) || String(e);
  console.log('[JD_Bean_Sign] error: ' + msg);
  $notification.post(NOTIFY_TITLE, '运行异常', msg);
  $done();
});
