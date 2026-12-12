# 淼图 · Aqua Map

《逃离塔科夫》Windows x64 地图助手。用游戏日志识别地图和任务，用截图文件名定位，离线识别撤离列表、背包、仓库和商人信息。可以单独使用，也可以和小队共享本局计划。

[![Build & Release (Windows)](https://github.com/SunLRikka/Aquamap/actions/workflows/build.yml/badge.svg)](https://github.com/SunLRikka/Aquamap/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![爱发电](https://img.shields.io/badge/%E7%88%B1%E5%8F%91%E7%94%B5-Water_miao-ff69b4?logo=ifdian&logoColor=white)](https://ifdian.net/a/Water_miao)

[下载免安装版](https://github.com/SunLRikka/Aquamap/releases/latest) · [更新日志](CHANGELOG.md) · [房间部署](server/README.md) · [构建和验证](docs/稳定版维护.md) · [反馈问题](https://github.com/SunLRikka/Aquamap/issues)

## 第一次使用

1. 从 Release 下载 `AquaMap-2.8.0-win-x64.zip`，在 PowerShell 运行 `Get-FileHash .\AquaMap-2.8.0-win-x64.zip -Algorithm SHA256`，与同一发布页的校验值比对。
2. 完整解压到固定、可写的文件夹，再启动 `淼图-Aqua Map.exe`。请保留同目录的 `resources` 和 `locales`。备份时优先保存用户数据目录 `Aquamap_data`。
3. 游戏使用无边框或窗口化模式。在设置里核对游戏日志和截图目录。进局后用游戏截图键截一张图，查看底部状态和地图箭头。定位随新截图刷新。

<img width="767" height="47" alt="image" src="https://github.com/user-attachments/assets/c68acf1e-3597-4381-b60b-3231dfe4f68f" />

## 出发前，先看任务栏

搜索并勾选任务，展开详情查看目标、前置要求、攻略和物品。拖动任务栏右边缘调整宽度，长名称自动换行。支持按地图和商人筛选。PvE、PvP 和 PvPS 的进度分开保存。

| 操作 | 对本局的影响 | 何时恢复 |
| --- | --- | --- |
| 已完成 | 隐藏对应目标，更新剩余任务需求 | 保存到当前模式，可取消勾选 |
| 本次不去 | 从地图、雷达和本图要带中移除该子项 | 单项恢复、整栏恢复、切图或新局 |
| 我已带 | 在钥匙或物品旁显示携带人，保留其他人的需求数量 | 取消、重置自己的携带状态、切图或新局 |

**联机**需要一人运行[房间服务端](server/README.md)，其他人填相同的地址、端口、房间号和口令。使用客户端 2.8.0 和服务端 2.5.0 或以上，并启用任务共享。老服务端仍可共享整项任务，无法转发新增的子目标和携带状态。

「本图要带」合并可共用的钥匙，消耗品按成员分别列数量。一个人跳过某个地点，其他仍要前往的成员会保留该标记。位置、画笔和任务共享可以分别设置。离开房间后其他人的计划会从本机移除。

## 局内地图和识图

| 操作 | 用途 |
| --- | --- |
| 游戏截图键，常用 F2 | 按截图文件名中的位置与朝向更新地图。打开背包时可触发估值 |
| 连按两次 O | 游戏显示撤离列表时识别右上角区域，区分可用、有条件和不可用的撤离点 |
| F3 | 识别物品，查看价格、任务和藏身处需求 |
| F6 / F7 | 切换小地图 / 大地图 |

- **撤离列表**优先使用同一时间的游戏截图，也可在游戏位于前台时读取列表区域。转移点单独识别，悬停本局撤离重置按钮可查看目的地。列表没有完整显示时可重新连按 O。撤离条件以游戏提示为准。
- **背包估值**在设置中启用「局内背包截图估值」。支持 1080p、1440p、4K 和宽屏的比例换算。可拖动和缩放 HUD，调整每格低价阈值，排除投保物品或指定装备槽。价格来自本机最近一次可用的数据。
- **离线视觉消歧**结合图标、占格、数量与位置区分同简称物品。证据不足会留待确认。仓库导入时先核对结果，再同步库存。
- **一张图识别商人**在商人总览显示完整时截图，进入商人识图核对九位商人的信任度等级与声望。可全选或只确认部分结果。
- **资料库**可查物品、钥匙用途和刷新点、任务攻略、藏身处需求、Boss 与 BTR 路线。地图和资料库快照随包提供。

<img width="1126" height="722" alt="image" src="https://github.com/user-attachments/assets/cbc461af-a19b-4acf-ab20-87b603a13e3b" />

## 更新与网络

设置中点「检查更新」，下载完成后确认「重启并安装」。从 2.7.0 及更早版本升级时使用完整 ZIP。自 2.8.0 起，更新器会为后续匹配版本优先选用 `.delta`，在本机重建完整 ZIP 并复核校验值。运行时变化、文件缺失、摘要不符或没有匹配包时会改用完整 ZIP。无需手动解压 `.delta`。

更新网络可跟随系统代理、直连或手动指定 `http://127.0.0.1:7897`、`socks5://127.0.0.1:1080` 等地址。请勿填写账号和密码。只影响版本检查和更新下载。下载中可查看速度、取消或重试。请为完整 ZIP 和解压暂存留足磁盘空间。

地图、任务和 OCR 可以离线使用。检查更新、刷新资料或价格、连接房间等会访问相应服务。房间协议只发送参与共享所需的数据，截图原图和游戏日志留在本机。请只加入信任的房间。

## 排查问题

- **没有定位**时确认截图由游戏自带功能生成，文件名含坐标，截图目录与设置一致。日志目录应包含最近游戏会话。先确认目录权限和游戏窗口模式。
- **识图遗漏**时等列表动画结束再试，避免弹窗遮挡。反馈时请提供客户端版本、分辨率、地图和具体行号。分享图片前请遮盖个人信息。
- **队友状态没更新**时检查两端版本、服务器地址与房间号、共享开关和当前地图，必要时重新入房。自建服务可检查 `/healthz`。
- **更新失败**时检查代理、空间和目录写权限。仍无法完成可从发布页手动下载，退出程序后解压到新目录并迁移备份的用户数据。

## 来源与许可

基于 [Watermiao1/Aquamap](https://github.com/Watermiao1/Aquamap) 和 [NepPure/tarkov-offline-map](https://github.com/NepPure/tarkov-offline-map) 开发，遵循 [MIT 许可](LICENSE)。地图和资料快照来自 [tarkov.dev](https://tarkov.dev) 与[逃离塔科夫中文 Wiki](https://www.eftarkov.com)。游戏更新可能造成名称、点位和价格变化。

[上游视频教程](https://www.bilibili.com/video/BV1g7sA6REkU) · [通过爱发电支持上游作者](https://ifdian.net/a/Water_miao)
