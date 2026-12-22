/** 京东 Cookie 抓取 (Surge)：打开京东 App 时自动保存 pt_key/pt_pin 到本地 CookiesJD，仅本地存储不外推。 */
console.log('[jd_capture] hit');
try {
  const c = ($request.headers && ($request.headers.Cookie || $request.headers.cookie)) || '';
  const pinM = c.match(/pt_pin=([^;]+)/), keyM = c.match(/pt_key=([^;]+)/);
  if (pinM && keyM) {
    const pin = pinM[1], ck = 'pt_key=' + keyM[1] + ';pt_pin=' + pin + ';';
    let arr = [];
    try { arr = JSON.parse($persistentStore.read('CookiesJD') || '[]'); } catch (e) {}
    if (!Array.isArray(arr)) arr = [];
    let hit = false, changed = false;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].cookie && arr[i].cookie.indexOf('pt_pin=' + pin + ';') >= 0) {
        if (arr[i].cookie !== ck) { arr[i].cookie = ck; changed = true; }
        hit = true; break;
      }
    }
    if (!hit) { arr.push({ cookie: ck }); changed = true; }
    console.log('[jd_capture] changed=' + changed);
    if (changed) {
      $persistentStore.write(JSON.stringify(arr), 'CookiesJD');
      $notification.post('京东试用领京豆', 'Cookie 获取成功', '每天 09:17/16:17 自动领京豆');
    }
  }
} catch (e) { console.log('[jd_capture] ' + e); }
$done({});
