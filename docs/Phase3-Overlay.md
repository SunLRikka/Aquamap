# Phase 3 地图与任务补录（2026-12-11）

## 数据更新

在项目根目录运行以下命令。地图同步默认预览中心区，`--all` 更新已经完成楼层映射和标定验证的六张地图，`--write` 才落盘。

```powershell
node tools/fetch-wiki-markers.js --all
node tools/fetch-wiki-markers.js --all --write
node tools/fetch-quests-overlay.js --dry-run
node tools/fetch-quests-overlay.js
```

地图同步亦可复用 `tools/fetch-key-locations.js` 生成的 map-config 缓存，传入 `--cache=build/upstream/keys` 即可。每张地图按钥匙 ID 匹配已有锁点，用原有坐标标定工具拟合，留一检验最大误差须不超过 3 米。未确认的楼层和异常坐标暂停导入。任务同步按 ID 增量追加，保留历史任务与 patches。新增任务坐标采用同样的标定门槛。

- 地图补丁 `data/custom_markers.json`，151 个稳定 ID（106 个玩偶点，45 个钥匙点），其中部分可能与无稳定 ID 的上游散落物资点空间重合。地图基础数据未写入。
- 任务补丁 `data/quests-overlay.json`，新增三条任务：清空外围、五转新起点、六转新起点。网站列表 498 条对账后未发现其他缺失 ID。已有的一至四转新起点仅增加阶段标记，主动搜索可穿过地图和地点筛选。
- 中心区三处锁点留一误差分别为 0.36、2.80、0.28 米。塔科夫街区 2.31 米，海关 2.88 米，立交桥 2.83 米，储备站 1.65 米，实验室 1.24 米（各图最大误差）。这些为数值校验，未进行启动客户端视觉验收。
- 码头、破冰船、工厂、灯塔、海岸线、森林、迷宫的坐标或楼层关系尚未完成标定验证，当前补丁保留这些地图的待补范围。

## 进度与联机

用户数据目录中的 `custom-quest-progress.json` 独立保存三种模式下的 checked、done、doneSkip、ignored。首次生成文件前复制原设置到 `custom-quest-progress-pre-migration.settings.json`。运行时将两类进度合并给本地界面与 OCR，设置落盘和房间广播前分别筛除本地任务；曾经属于自定义任务的 ID 会保留在独立文件中。损坏文件保留原件并在 app.log 报错。

地图补丁通过本地地图数据合并加载，房间使用原协议 checked 数组，只包含基础任务 ID。服务端协议和 anno 通道无修改。实际使用多人房间和客户端底图目视验收留待用户确认或 Phase 4 验证。

## 自动化回归

```powershell
node --test test/phase3-overlay.test.js
npm test
npm run test:server
```

回归覆盖六转同名搜索、稳定 ID 去重、中心区坐标误差拒绝、三模式迁移备份、重启恢复、损坏文件保护及房间发送过滤。
