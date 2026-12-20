# Person Workbench 文档导航

**看下一步读[项目发展计划](项目发展计划.md)，接手开发读[当前交接](开发交接-2026-12-07.md)。** 项目发展计划统一维护桌面、手机和服务端的实施顺序。设计文档描述预期行为，交接文档记录已完成和已验证的范围。

## 按任务找入口

| 我要做什么 | 从这里开始 |
| --- | --- |
| 跑起项目、构建或排错 | [桌面](../README.md) · [手机](https://github.com/yehuiwanggg/workbench-app/blob/master/README.md) · [服务端](https://github.com/yehuiwanggg/workbench-server/blob/master/README.md) |
| 确认这轮做了什么 | [桌面与三端联调](开发交接-2026-12-07.md) · [App 交接](https://github.com/yehuiwanggg/workbench-app/blob/master/docs/handoff-current.md) · [控制面交接](https://github.com/yehuiwanggg/workbench-server/blob/master/docs/控制面实现-2026-12-09.md) |
| 部署或排查手机远程 | [WebSocket 中继上线与验收](https://github.com/yehuiwanggg/workbench-server/blob/master/docs/websocket-relay.md) · [HTTP 接口契约](https://github.com/yehuiwanggg/workbench-server/blob/master/openapi/control-plane.json) |
| 验证版本能否交付 | [桌面回归用例](验收/全量测试用例-2026-12-07.md) · [双工作台公网验收表](验收/双工作台公网验收.md) |
| 评估新需求 | [项目发展计划](项目发展计划.md) · [产品需求](设计/产品需求-2026-12-07.md) · [手机体验清单](https://github.com/yehuiwanggg/workbench-app/blob/master/docs/pending-ux.md) |

跨仓链接按三个仓库在同一父目录下组织。独立检出时，按链接中的仓库名和路径查阅。

## 设计与开发

- 先读[项目约定](../AGENTS.md)、[架构约束](设计/架构约束-2026-12-07.md)和[功能设计](设计/功能设计-2026-12-07.md)，确认端侧职责、权限与版本范围。
- 桌面各工作台的项目归属、设计与开发联动、会话恢复及分批复审参照[独立工作台、项目归属与会话切换](设计/工作台独立工作区与会话治理.md)。
- 开发记录相关工作参照[开发记录设计](设计/开发记录设计-2026-12-07.md)和[接入规范](设计/开发记录接入规范-2026-12-07.md)。
- 原型与界面参照[AI 原型工作台设计](设计/AI原型工作台设计-2026-12-07.md)、[Java 项目卡片](assets/prototypes/java-project-card/01-project-cards.html)与[多服务展开稿](assets/prototypes/java-project-card/02-services-expanded.html)。

## 历史与维护

[历史目录](历史/README.md)保留旧排期、架构草案、实测记录和已修复问题。旧文档中的端口、连接方式和“已部署”只代表当时版本。

跨端优先级只改发展计划。实现变化写入归属仓库的交接，测试结果附版本和环境。长记录和被取代的设计归档后更新索引与引用。持续维护的入口使用稳定文件名，日期写在正文。
