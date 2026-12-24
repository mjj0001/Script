/**
 * 京东京豆凭证抓取（Surge 原生轻量版）
 * 仅从请求头读取 pt_key / pt_pin / User-Agent，存入 jd_bean_accounts 并同步到 CookiesJD。
 */

const STORE_KEY = 'jd_bean_accounts';
const LEGACY_KEY = 'CookiesJD';
const NOTIFY_TITLE = '京东京豆';

function safeDecode(v) {
  v = String(v || '').trim();
  try {
    return decodeURIComponent(v);
  } catch (_) {
    return v;
  }
}

function samePin(a, b) {
  if (!a || !b) return false;
  return a === b || safeDecode(a) === safeDecode(b);
}

function getHeader(headers, name) {
  if (!headers) return '';
  const target = String(name).toLowerCase();
  for (const k in headers) {
    if (String(k).toLowerCase() === target) return String(headers[k] == null ? '' : headers[k]);
  }
  return '';
}

function hostOf(url) {
  const m = String(url || '').match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase() : '';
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
  try {
    const raw = $persistentStore.read(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (_) {}
  return [];
}

function saveAccounts(list) {
  try {
    $persistentStore.write(JSON.stringify(list), STORE_KEY);
  } catch (_) {}
  try {
    const legacy = list.map((a) => ({
      cookie: 'pt_key=' + a.pt_key + ';pt_pin=' + a.pin + ';',
    }));
    $persistentStore.write(JSON.stringify(legacy), LEGACY_KEY);
  } catch (_) {}
}

(function main() {
  const req = typeof $request !== 'undefined' && $request ? $request : {};
  const cookie = getHeader(req.headers, 'Cookie');
  const ptPin = matchCookieField(cookie, 'pt_pin');
  const ptKey = matchCookieField(cookie, 'pt_key');
  if (!ptPin || !ptKey) {
    $done({});
    return;
  }

  const ua = getHeader(req.headers, 'User-Agent');
  const host = hostOf(req.url);
  const accounts = loadAccounts();
  let changed = false;
  let found = false;

  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    if (!acc || !samePin(acc.pin, ptPin)) continue;
    found = true;
    if (acc.pt_key !== ptKey || (ua && ua.indexOf('jdapp;') === 0 && acc.ua !== ua)) {
      if (acc.pt_key !== ptKey) changed = true;
      acc.pin = ptPin;
      acc.pt_key = ptKey;
      if (ua && ua.indexOf('jdapp;') === 0) acc.ua = ua;
      acc.source = host;
      acc.updatedAt = Date.now();
      accounts[i] = acc;
    }
    break;
  }

  if (!found) {
    accounts.push({
      pin: ptPin,
      pt_key: ptKey,
      ua: ua && ua.indexOf('jdapp;') === 0 ? ua : '',
      source: host,
      updatedAt: Date.now(),
    });
    changed = true;
  }

  if (changed) {
    saveAccounts(accounts);
    const notifyKey = 'jd_bean_noti_' + safeDecode(ptPin);
    const lastAt = parseInt($persistentStore.read(notifyKey) || '0', 10) || 0;
    const now = Date.now();
    if (now - lastAt > 60000) {
      $persistentStore.write(String(now), notifyKey);
      $notification.post(
        NOTIFY_TITLE,
        '凭证已保存',
        '账号: ' + safeDecode(ptPin) + '\n来源: ' + host + '\nKey: ' + maskToken(ptKey)
      );
    }
  }
  console.log('[JD_Bean_Capture] host=' + host + ' pin=' + safeDecode(ptPin) + ' key=' + maskToken(ptKey) + ' changed=' + changed);
  $done({});
})();
