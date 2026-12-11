# Phase 6 模块接口

- 自定义标记的数据延续 `maps[].lootLoose`，额外字段 `wikiDetails` 为 `{description?: string, imageUrl?: string, wikiZh?: string, wikiEn?: string}`。UI 对缺字段兼容，链接限制为 HTTPS，离线图片可以使用应用既有安全资源协议。标记颜色、分类沿用现有字段。
- 自定义楼层标注使用 `roomLabels`，每条 `{id:string,name:string,position:{x:number,y:number,z:number},wikiFloorLayer:string}`，只按现行地图及对应楼层显示。数据模块保留旧标记结构和去重校验。
- 统一截图识别弹窗以 `任务`、`藏身处等级`、`仓库物品` 为一级 tab；仓库部分提供独立 DOM 容器 `#stash-shot-panel`，保留已有 `#stash-shot-*` 操作节点（关闭由统一弹窗管理）。仓库 UI 模块由 `renderer/common/stash-shot-ui.js` 导出/挂载 `window.AquaStashShotUI.wire({api, getMode, panel, onStatus})`，返回 `{activate, deactivate}`。Agent 2 只负责装载脚本、调用生命周期、统一弹窗，其余仓库布局和卡片 Agent 3 负责，可另加 CSS。
- 仓库 preview IPC 保持 `questInventoryStashPreview`，扩展入参 `{mode, roiMode?: 'auto'|'container'|'stash', screenshotIds?: string[]}`。结果保留 `rows`、`unresolved`、`mode`，行字段保留 `itemId,name,count,expected,labels`，可扩展 `iconUrl,previousHeld`。主进程与 preload 由主代理负责，仓库 OCR 模块提供纯函数契约；子代理报告所需接入方式。
- 所有子模块测试独立；不触碰联机协议和藏身处 OCR 实现。
