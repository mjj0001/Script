# 淘宝闪购免单 + 幸运星（Surge 一体化版）

单脚本双分支：进淘宝闪购/饿了么页面自动抓包存 CK，每天 9:30 自动跑
免单签到抽奖 + 幸运星签到 + 两边任务打点领奖（夺宝可选），跑完通知汇总。

由青龙版 `shangou_daily.js`（作者 Mist，仓库 yang7758258/ohhh_QL-Script，v1.7）移植。
文件：

| 文件 | 说明 |
| --- | --- |
| `tbsg.js` | 主脚本（抓包 + cron 双分支，纯 JS MD5，无依赖） |
| `tbsg.sgmodule` | Surge 模块（http-request 抓包 + cron 30 9 * * * + MITM） |
| `README.md` | 本说明 |

## 安装步骤

1. **放脚本**：把 `tbsg.js` 放到 Surge 脚本目录（iCloud Drive 的 `Surge/Scripts/`，
   或 Surge 里「文件」导入到本地）。模块里默认 `script-path=tbsg.js` 按文件名引用。
   想用远程脚本就把 `tbsg.js` 传到自己的 GitHub/Gist，再把模块里两处
   `script-path` 换成 raw 链接（模块注释里有示例占位，必须换成你自己的）。
2. **装模块**：Surge → 模块 → 安装新模块 → 选 `tbsg.sgmodule`（或粘贴其内容），确认启用。
3. **开 MITM**：Surge → MITM 开启，生成并信任 CA 证书（系统设置里也要打开完全信任）。
   模块已声明 `hostname = %APPEND% waimai-guide.ele.me`，不用手动加域名。
4. **触发抓包**：打开淘宝闪购（或饿了么）进抽免单/幸运星页面，停留几秒。
   看到通知 **「淘宝闪购 / CK已获取 ✅」** 就是抓到了（同一账号 6 小时内只弹一次，
   之后静默更新 cookie，不弹不代表没更新）。
5. **自动运行**：每天 **9:30** 自动跑，跑完弹汇总通知（签到/抽免单/任务/幸运星余额）。
   想立刻试：Surge → 脚本 → 找到「淘宝闪购每日任务」手动运行一次，看日志和通知。

多账号：切账号后同样进一次页面抓包，会按 uid 分开存，cron 时逐个跑、一条通知汇总。

## 配置（都在 tbsg.js 顶部 CONFIG）

| 项 | 默认 | 说明 |
| --- | --- | --- |
| `lat` / `lng` / `cityId` | 北京 / 126 | 改成你常用城市的经纬度；cityId 不确定留默认 |
| `tasks` | `true` | 任务打点领奖（幸运星 3112 + 免单 2602） |
| `lottery` | `false` | **夺宝开关**：`true` 开。夺宝会消耗幸运星，默认关 |
| `drawMax` | `6` | 免单单轮最多抽几次 |
| `pace` | 浏览 5–10s / 触发 3–5s / 领奖 2.2–3.1s | 打点节奏，太快易风控，别调太小 |
| `x5sec` | 空 | 滑块通行证，一般不用填，见下 |
| `mp` | `true` | 微信小程序伪装，**不要关**，关了大概率 405 |

不想改脚本也可以在模块 cron 行末尾加 argument 临时覆盖，例如：

```
淘宝闪购每日任务 = type=cron, cronexp="30 9 * * *", wake-system=1, script-path=tbsg.js, timeout=600, argument="lottery=1"
```

支持 `lottery=1`（开夺宝）、`tasks=off`、`dry=1`（只读巡检）、
`mode=draw`（只抽免单）、`mode=claim`（只领奖补领）、`drawMax=3`，多个用 `&` 连接。

## 注意事项

- **x5sec 滑块**：幸运星任务接口偶尔要求人机验证（TMD 滑块），通知/日志会提示。
  处理：在淘宝/饿了么里手动过一次滑块，然后重新进闪购/幸运星页面触发抓包，
  新的 `x5sec` 会随 cookie 自动更新进来，第二天就能恢复。抓不到时才把 x5sec 值
  填进脚本 `CONFIG.x5sec`（整段 `x5sec=xxxx` 或只填值都行）。x5sec 会过期，过期再过一次。
- **风控 405**：H5 网关对非小程序 UA 判「405::行为受限」，脚本已默认小程序伪装
  （微信 UA + servicewechat Referer + x-tap:wx + 小程序 x-ele-ua）。
  个别任务打点被 405 时脚本会跳过它继续跑其余任务，汇总里标「打点限流」，
  一般下轮自动恢复；不要为了快把 pace 调太小。
- **领奖被拦 / 签到被拦**：风控是分能力的，签到被拦不影响任务、领奖被拦打点照做，
  脚本会把能做的都做完并在汇总里标明，不用手动干预，下轮重试。
- **Cookie 失效**：汇总提示「Cookie 已失效」时，重新进淘宝闪购/饿了么页面抓包即可，
  不用删任何东西。脚本每轮还会把轮换后的 `_m_h5_tk` 回写存储。
- **没抓到包**：确认模块启用、MITM 开启且证书已信任、Surge 正在运行；
  进的是闪购抽免单/幸运星活动页（要触发 waimai-guide.ele.me 请求），多停留几秒、
  下拉刷新一次。游客态（未登录）请求不会保存，必须是登录状态。
- **夺宝**：默认关。开之前想清楚：夺宝抽奖消耗幸运星，`CONFIG.lottery=true`
  或模块 `argument="lottery=1"` 二选一。
- 存储键（Surge 持久化存储，可在脚本编辑器里查看/清空重抓）：
  `shangou_acc_list` 账号、`shangou_draws` 抽奖记账、`shangou_state` 日内状态、
  `shangou_cache` copyId 缓存+抓包通知去重。换账号/想重置时清掉 `shangou_acc_list` 重新抓包。

## 与青龙版功能对照

移植了：

- 免单（ETMD）：签到查询/签到领机会（连签天数、累计机会）、主页机会数解析、
  抽免单卡（上限可配、逐次奖品记录、机会不足 25/券池抽完 23 探测）、任务集合 2602。
- 幸运星（interact_center）：主页余额、专用签到查询 querysignin、两种签到模式
  （signinandreceive / recordsignin 按策略排序）、查询失败时用缓存 copyId 兜底直连、
  任务集合 3112（集合 ID 从主页动态取，兜底 3112）、可选夺宝抽奖。
- 任务引擎：PAGEVIEW 打点（sync+viewTime+asac）、THIRD 三方触发
  （bizScene=missionDefId、finalStageCount 多次、417 改 scenceCode 重试）、
  重查后领奖（FAIL 阶段可补领）、领奖风控当日标记、节奏随机等待。
- 通道：H5 mtop 网关、sign=md5(token&t&appKey&data)（token=_m_h5_tk 前半段）、
  业务接口握手拿用户级 token（公共接口兜底）、TOKEN_EXPIRED 自动重握手重试、
  小程序伪装（UA/Referer/x-tap/x-ele-ua/设备派生）、Aladdin 参数 query string + 并入 data、
  风控分级标记（签到/领奖/抽奖互不拖累）、会话失效立即停、汇总通知文案。
- 配置项：定位/cityId、任务开关、夺宝开关、抽奖上限、节奏、x5sec、小程序伪装参数
  （环境变量改成脚本顶部 CONFIG + 模块 argument 覆盖）；`--dry/--draw/--claim`
  改成 `argument="dry=1"` / `mode=draw` / `mode=claim`。

没移植（及原因）：

- **P2P 助力（含作者助力位）**：按要求不移植，脚本里没有任何助力代码和作者邀请位。
- **住宅代理（SHANGOU_PROXY）**：Surge 在手机上跑，出口是手机自身网络，不需要；
  Surge 自己的代理规则照常生效。
- **frida 平板桥接（SHANGOU_BRIDGE）**：依赖 iPad + frida 本地服务，Surge 环境用不了。
- **环境变量 / 文件读写**：青龙专属，改为抓包存 `$persistentStore`
  （`shangou_draws.json`→`shangou_draws`，state/cache 同理），账号不再手填 CK。
- **sendNotify 推送**：改为 Surge `$notification.post`。
- **`--print-config`**：无环境变量可打印，配置都在脚本顶部直接看。

新增（Surge 版特有）：

- http-request 抓包分支：自动保存 cookie/x-umt/x-utdid/x-ele-ua/UA，多账号按 uid 合并，
  「CK已获取」通知 6 小时去重，游客请求不保存。
- 每轮运行后把轮换的 cookie（含新 `_m_h5_tk`、x5sec）回写存储。
- 纯 JS MD5 实现（Surge 无 Node crypto），已与 Node crypto 对照验证。

声明：仅供个人学习与技术研究，仅用于自己有权操作的账号，风险自负。
