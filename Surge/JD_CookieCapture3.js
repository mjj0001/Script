/** 京东 Cookie 抓取 (Surge)：从请求头/请求体提取 pt_key/pt_pin 存本地 CookiesJD，不外推。 */
try {
  const headers = $request.headers || {};
  let src = headers.Cookie || headers.cookie || '';
  if (src.indexOf('pt_key=') < 0 && $request.body) src += '&' + $request.body;
  const pinM = src.match(/pt_pin=([^;&\s"]+)/), keyM = src.match(/pt_key=([^;&\s"]+)/);
  console.log('[jd_capture] hit pin=' + !!pinM + ' key=' + !!keyM);
  if (pinM && keyM) {
    const pin = decodeURIComponent(pinM[1]);
    const ck = 'pt_key=' + keyM[1] + ';pt_pin=' + pin + ';';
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
    if (changed) {
      $persistentStore.write(JSON.stringify(arr), 'CookiesJD');
      $notification.post('京东试用领京豆', 'Cookie 获取成功', '每天 09:17/16:17 自动领京豆');
    }
  }
} catch (e) { console.log('[jd_capture] ' + e); }
$done({});
