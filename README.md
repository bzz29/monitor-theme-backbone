# 光缆 · 全球骨干网 3D —— monitor 主题

把 [JennieCN/backbone-probe](https://github.com/JennieCN/backbone-probe) 里的 Backbone 主题（3D 昼夜地球、延迟雷达、长周期晚高峰分析、实时访客线路）移植成 [monitor](https://github.com/monitor-probe/monitor) 的公开状态页主题。

## 安装

在 monitor 面板「主题」页填入 `https://github.com/bzz29/monitor-theme-backbone`，点「从 GitHub 安装」，然后选中「光缆 · 全球骨干网 3D」即可，无需重启。之后有新版本时，面板里点一键更新。

也可以从 Releases 下载 `theme.tar.gz` 手动上传，或自己构建：`npm ci && npm run release`。

## 发布新版本

把 `theme.json` 里的 `version` 改大（`package.json` 同步改），推送到 `main`。GitHub Actions 会跑测试、构建，并自动发布 `v<version>` release，附带 `theme.tar.gz`。版本号没变的推送只测试和构建，不发布。

## 和原版的区别

原版跑在 Cloudflare Worker 后面，由 Worker 把各家探针后端转换成统一数据。monitor 主题只是静态文件，所以这部分改在浏览器里完成（`src/monitor/`）：

| 原版接口 | 现在的数据来源 |
|---|---|
| `/api/probe`、`/api/stream` | monitor 的 `/api/nodes`、`/api/ws`（每 2 秒推送） |
| 卡片和雷达上的实时延迟 | 每个在线节点每 60 秒（可调）拉一次 `/api/nodes/{id}/metrics?hours=1&series=ping`。hub 对所有访客合计只同时处理 4 个历史查询，所以每个页面同一时间只发一个、分散在间隔内发出，被拒（503）时稍后重试 |
| `/api/series`（历史延迟、系统负载） | `/api/nodes/{id}/metrics`，重新分桶成原版的时间格；保留期够长时额外提供 14 天 / 30 天 |
| `/api/visitor`（访客线路） | 同源的 `/cdn-cgi/trace`（只在 hub 套了 Cloudflare 代理时可用）给出访客 IP、国家和接入点；运营商由主题内置的全球 IP 表在浏览器里查出 |

按 monitor 的功能区调整过的地方：

- **只保留有数据的功能**：原版的「链路星图」视图、「转发链监控」标签页、详情页的「关联主控转发链路」和「AI / 流媒体解锁」都依赖妙妙屋的转发链和解锁检测，monitor 没有这些数据，没有数据时不显示。
- **流量按服务商进制显示**：单台节点的月用量、配额、今日流量按 monitor 的 `traffic_base`（1000 或 1024）显示，与官方主题和服务商后台一致；全集群合计按 1024。
- **分组**：站长在面板里设了分组时，节点列表多一个分组筛选。
- **每日流量**：monitor 只公开当天的计数，图表按历史网速（每小时平均速率 × 有数据的分钟数）推算最近 30 天，标注「按历史网速估算」，只在打开图表时查询。
- **详情页**：显示 agent 上报的虚拟化类型、Swap、进程数。
- **顶栏状态**：有节点离线时显示「N OFFLINE」，不再显示 ALL NOMINAL。
- **不按名称猜测**：去掉了原版按节点名推断的节点分类（优化中转 / 原生家宽 / 高速落地）和本地断缆「沙盘演练」；右侧节点栏改为按分组筛选，雷达轨道只按实测延迟划分。详情页的「三网回程路由」只在主题设置「节点线路」里填了这台时显示，并注明「站长标注」。
- **线条只画实测数据**：monitor 只测每台节点到站长配置的探测目标（如上海电信）的延迟，不测节点之间或回程的路线。所以地球、平面图上的每条光束都是「探测目标所在城市 → 节点」，颜色按这条探测的最新延迟分 6 档（<50 / 50–100 / 100–150 / 150–200 / 200–260 / 260+ ms），延迟越低流光越快，超时或离线为虚线。原版的海缆走向、起点 / 终点选路、Traceroute、光速比和按线路类型分色的图例都不显示。
- **点节点看卡片**：在地球、平面图、雷达上点节点，直接弹出这台的信息卡（用量、网速、三网延迟、价格），可进入详情页。
- **集群总览**：节点卡片显示 CPU / 内存 / 硬盘 / 流量用量条、实时网速和三网最近一小时的延迟条（每格 2 分钟，颜色为延迟档，深浅表示比平时慢多少）。

拿不到的数据：

- **节点精确位置**：monitor 只给国家代码，同一国家的节点默认落在同一城市。可以在主题设置「节点位置」里按节点填城市或经纬度。
- **线路分级**（CN2 GIA、9929 等）：monitor 没有这项信息，可以在「节点线路」里填写。
- **访客运营商**：`/cdn-cgi/trace` 不含 ASN，所以主题内置了 IP→ASN 表，在访客浏览器里对照，不向任何第三方发送访客 IP：
  - **全球表**（`public/asn/`，`npm run asn` 生成，不提交）：数据来自 [iptoasn.com](https://iptoasn.com/)（公共领域，PDDL v1.0），按 IPv4 首段 / IPv6 前 16 位分片、预先 gzip。浏览器只下载访客地址所在的一片和一片 AS 名称，通常几 KB 到几十 KB。整包约 2.8 MB、350 个文件。
  - **国内运营商表**（`src/monitor/carrier-table.json`，`npm run carriers` 生成并提交）：RIPEstat 公布的电信 163 / CN2 / CTG、联通 169 / 9929、移动 / CMI、教育网、科技网、广电的 BGP 宣告前缀。全球表缺失时用它兜底。
  - 国内运营商的 ASN 无论从哪张表查到都显示中文名（`src/monitor/cn-carriers.ts`），其余显示 AS 登记的机构名，如「Google LLC」。
  - 两张表在每次发布时由 GitHub Actions 重新拉取。
- 原版的转发链、服务商 logo、成员活动、解锁检测等妙妙屋专有数据没有对应来源，相关区块不显示。

金额按面板里每个节点填的币种显示。monitor 没有汇率数据，总览里的月均成本、剩余价值等合计按币种分别累计（如 `US$30 · HK$80 · ¥3`），不换算成一种货币。

monitor 的延迟监控只测 TCP 握手（不是 ICMP）。名称里带电信 / 联通 / 移动（或 189 / 10010 / 10086）的监控会自动归到对应运营商，其余可以在「监控对应运营商」里指定。

## 第三方请求

主题读取的所有数据都来自 hub 同源接口。唯一的外部请求和原版一样：3D 地球的卫星底图瓦片取自 `server.arcgisonline.com`。访客在访客线路面板里主动打开「双测」时，才会请求 `myip.ipip.net`。

## 开发

```powershell
node scripts/mock-hub.mjs
```

```powershell
npm run dev
```

本地构建前先运行一次 `npm run asn` 生成全球 IP 表（约下载 12 MB），否则海外访客不显示运营商。

第一条启动一个假的 monitor hub（127.0.0.1:9911，带假节点、晚高峰延迟、gzip 推送和假的 `/cdn-cgi/trace`；加 `--light` 时主题设置默认浅色；构建过的话也会像真 hub 一样直接提供 `dist/`）。也可以用 `$env:MONITOR_HUB="https://你的hub"; npm run dev` 直接连真实 hub（需开放公开状态页）。

`npm test` 跑数据转换层的单元测试，`npm run typecheck` 做类型检查。

## 许可证

上游代码以 **Miaomiaowu X Source Available License v1.0（MSAL-1.0）** 发布，本主题沿用，全文见 [LICENSE](LICENSE)。要点：仅限非商业使用；分发或通过网络提供修改版时须公开完整源码；修改版不得使用「妙妙屋」名称和标识。原作者及版权见 LICENSE。
