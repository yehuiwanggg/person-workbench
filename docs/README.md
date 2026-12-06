# Person Workbench 文档导航

了解产品范围时从[产品需求](product-requirements.md)读起。开始开发一个模块时，先核对模块设计和交付计划，再查看交接记录中的实际进度。

## 产品和交付

| 文档 | 内容 |
| --- | --- |
| [产品需求](product-requirements.md) | 产品定位、V1 至 V3 功能范围和版本验收目标。 |
| [功能设计](workbench-feature-design.md) | 各模块使用流程、节点与状态、异常处理及分项验收。 |
| [开发记录专项设计](development-record-design.md) | 项目倒树、会话归属、主线与分支挂接、实时回放、长任务性能和多 Agent 协作。 |
| [开发记录接入规范](development-record-protocol.md) | Agent 声明、项目约定、项目记忆引用、挂接判定及验收样例。 |
| [AI 原型工作台功能设计](ai-prototype-workbench-requirements.md) | 独立原型空间、侧栏与画布、项目软关联及开发交接。 |
| [版本交付计划](delivery-plan.md) | V1 的实施顺序、分阶段验收、待确认取舍，以及 V2 与 V3 的版本验收场景。 |

## 技术设计和历史方案

- [架构约束与共用技术设计](architecture-notes.md)记录现有系统边界、开发记录的数据来源，以及任务、会话、权限和持久化等共用约束。
- [工作台插件化与热插拔设计](workbench-plugin-design.md)保存插件化专项提案。
- [开发工作台产品设计](product-design-dev-workbench.md)记录 2026-12-03 针对运行目标、日志和预览的专项改版设计。[现有功能基线](dev-workbench-feature-baseline.md)保留改版参考。
- [源码目录归类与迁移清单](source-layout-migration-plan.md)记录代码迁移方案及批次。

## 当前状态和质量记录

- [交接与验证记录](handoff-current.md)记录已实现、已验证和待处理事项。
- [待优化](optimization-backlog.md)记录功能审计发现及优化待办。
- [全量测试用例](full-test-cases.md)和[测试执行报告](test-report-20261129.md)记录回归用例与历史验证结果。
