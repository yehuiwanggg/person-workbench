// dsh-dev-workbench — 浏览器半边。
//
// 这个文件是纯 JS 的懒加载模块，由 DSH 的模块加载器执行：不能用 JSX / import / TS，
// 只能 require('react')。它做三件事：
//   1. 在侧栏底部（Settings 旁边）注册一个模式开关：正常 / 开发；
//   2. 在侧栏注册「开发工作台」入口，并把工作台注册为 `main` 面板（key = dev-workbench）；
//   3. 提供工作台整页：项目栏 + 总览 / 预览 / AI 实时 / 发布 / 设置五个页签。
//
// 数据全部来自宿主路由 `/dsh-dev-workbench/*`（见 index.js）；实时推送走同源 SSE，
// 因此不需要任何 token，也不会在浏览器里留下凭据。
window.__ModuleLoader__.load({
	id: "dsh-dev-workbench",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const { useState, useEffect, useCallback, useRef, useMemo } = react;
		const h = react.createElement;

		const PREFIX = "/dsh-dev-workbench";
		const PANEL_ID = "dev-workbench";
		// 右侧栏的“标签页类型”id / kind：面板体按 id 派发，openTab 按 kind 打开。
		const TAB_ID = "dev-workbench";
		// 对话视图的 id：和主面板/停靠共用一个名字，用户看到的都是「开发工作台」。
		const VIEW_ID = "dev-workbench";
		const TAB_KIND = "dev-workbench";
		// 设置块里显示的版本号：改完客户端靠它确认浏览器拿到的是新 bundle 还是缓存。
		const VERSION = "0.35.2";
		const NS = "dsh-dev-workbench";
		const MODES = { NORMAL: "normal", DEV: "dev" };

		// ------------------------------------------------------------ 设计令牌
		// 只使用 DSH 主题变量，并带兜底值：插件在明暗主题下都必须自己站得住，
		// 不能假设某个具体色值存在。
		const C = {
			label1: "var(--dsw-alias-label-primary, #1f2321)",
			label2: "var(--dsw-alias-label-secondary, #5b625e)",
			label3: "var(--dsw-alias-label-tertiary, #8a918c)",
			border1: "var(--dsw-alias-border-l1, rgba(0,0,0,.06))",
			border2: "var(--dsw-alias-border-l2, rgba(0,0,0,.10))",
			border3: "var(--dsw-alias-border-l3, rgba(0,0,0,.16))",
			bgBase: "var(--dsw-alias-bg-base, #fbfaf7)",
			bg1: "var(--dsw-alias-bg-layer-1, #f5f3ef)",
			bg2: "var(--dsw-alias-bg-layer-2, #ffffff)",
			bg3: "var(--dsw-alias-bg-layer-3, #efede8)",
			brand: "var(--dsw-alias-brand-primary, #2f5d50)",
			hover: "var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05))",
			success: "var(--dsw-alias-state-success-primary, #2f7d5f)",
			error: "var(--dsw-alias-state-error-primary, #b4483f)",
			warn: "var(--dsw-alias-state-warn-primary, #c8763f)",
			mono: "var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
			rSm: "var(--dsw-radius-sm, 8px)",
			rMd: "var(--dsw-radius-md, 12px)",
			rLg: "var(--dsw-radius-lg, 16px)",
			shadow: "var(--dsw-shadow-lv2, 0 1px 2px rgba(0,0,0,.06))",
		};

		const S = {
			panel: {
				position: "relative",
				display: "flex",
				flexDirection: "column",
				height: "100%",
				minHeight: 0,
				background: C.bgBase,
				color: C.label1,
				fontSize: 13,
				lineHeight: 1.55,
			},
			header: {
				display: "flex",
				alignItems: "center",
				gap: 10,
				height: 50,
				padding: "0 16px",
				borderBottom: `1px solid ${C.border2}`,
				flex: "0 0 auto",
			},
			headerTitle: { fontSize: 14, fontWeight: 600, letterSpacing: 0.2 },
			body: { display: "flex", flex: "1 1 auto", minHeight: 0 },
			rail: {
				width: 248,
				flex: "0 0 248px",
				borderRight: `1px solid ${C.border2}`,
				background: C.bg1,
				display: "flex",
				flexDirection: "column",
				minHeight: 0,
			},
			railHead: {
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
				padding: "12px 12px 8px",
				fontSize: 11,
				letterSpacing: 0.6,
				textTransform: "uppercase",
				color: C.label3,
			},
			railList: { flex: "1 1 auto", overflowY: "auto", padding: "0 8px 8px", minHeight: 0 },
			railItem: (active) => ({
				display: "flex",
				alignItems: "flex-start",
				gap: 8,
				padding: "8px 10px",
				borderRadius: C.rSm,
				cursor: "pointer",
				background: active ? C.hover : "transparent",
				border: `1px solid ${active ? C.border2 : "transparent"}`,
				marginBottom: 2,
			}),
			railName: { fontSize: 13, fontWeight: 500, color: C.label1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			railPath: { fontSize: 11, color: C.label3, fontFamily: C.mono, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", direction: "rtl", textAlign: "left" },
			main: { flex: "1 1 auto", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 },
			mainHead: { padding: "14px 20px 0", flex: "0 0 auto" },
			mainTitleRow: { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
			mainTitle: { fontSize: 16, fontWeight: 600 },
			mainPath: { fontSize: 11, color: C.label3, fontFamily: C.mono, marginTop: 2 },
			tabs: { display: "flex", gap: 4, marginTop: 12, borderBottom: `1px solid ${C.border2}` },
			tab: (active) => ({
				appearance: "none",
				background: "transparent",
				border: "none",
				borderBottom: `2px solid ${active ? C.brand : "transparent"}`,
				color: active ? C.label1 : C.label2,
				font: "inherit",
				fontWeight: active ? 600 : 400,
				padding: "7px 10px 8px",
				cursor: "pointer",
			}),
			content: { flex: "1 1 auto", overflowY: "auto", padding: "16px 20px 28px", minHeight: 0 },
			// 开发可视化用「块」而不是页签：所有块同时在场，靠位置和大小表达主次，
			// 用户一眼能看到运行状态、AI 动态和改动文件，不用来回切。
			board: { flex: "1 1 auto", overflow: "auto", padding: "14px 20px 28px", minHeight: 0 },
			boardInner: { display: "flex", flexWrap: "wrap", gap: 14, alignItems: "flex-start" },
			block: {
				flex: "1 1 380px",
				minWidth: 0,
				background: C.bg1,
				border: `1px solid ${C.border2}`,
				borderRadius: C.rMd,
				display: "flex",
				flexDirection: "column",
				minHeight: 0,
				overflow: "hidden",
			},
			blockHead: {
				display: "flex",
				alignItems: "center",
				gap: 8,
				padding: "8px 12px",
				borderBottom: `1px solid ${C.border1}`,
				background: C.bg2,
				flex: "0 0 auto",
			},
			blockTitle: { fontSize: 11.5, fontWeight: 600, letterSpacing: 0.5, textTransform: "uppercase", color: C.label2 },
			blockBody: { padding: 12, minHeight: 0, display: "flex", flexDirection: "column", gap: 10 },
		};

		function btn(variant, size) {
			const base = {
				appearance: "none",
				font: "inherit",
				fontSize: size === "sm" ? 12 : 13,
				borderRadius: C.rSm,
				padding: size === "sm" ? "4px 10px" : "6px 13px",
				cursor: "pointer",
				transition: "background .12s ease, border-color .12s ease, opacity .12s ease",
				whiteSpace: "nowrap",
			};
			if (variant === "primary") {
				return { ...base, background: C.brand, color: "#fff", border: `1px solid ${C.brand}` };
			}
			if (variant === "ghost") {
				return { ...base, background: "transparent", color: C.label2, border: "1px solid transparent" };
			}
			if (variant === "danger") {
				return { ...base, background: "transparent", color: C.error, border: `1px solid ${C.border3}` };
			}
			return { ...base, background: C.bg2, color: C.label1, border: `1px solid ${C.border3}` };
		}

		function inputStyle(multiline) {
			return {
				width: "100%",
				boxSizing: "border-box",
				font: "inherit",
				fontSize: 13,
				color: C.label1,
				background: C.bg2,
				border: `1px solid ${C.border3}`,
				borderRadius: C.rSm,
				padding: "6px 9px",
				outline: "none",
				minHeight: multiline ? 64 : undefined,
				resize: multiline ? "vertical" : undefined,
			};
		}

		const card = {
			background: C.bg2,
			border: `1px solid ${C.border2}`,
			borderRadius: C.rMd,
			padding: "14px 16px",
			boxShadow: C.shadow,
		};

		const sectionTitle = { fontSize: 12, fontWeight: 600, color: C.label2, letterSpacing: 0.3, marginBottom: 8 };
		const muted = { fontSize: 12, color: C.label3 };

		// ------------------------------------------------------------ 文案
		const ZH = {
			"panel.title": "开发工作台",
			"panel.guide": "工作区、预览、AI 动态与发布都停靠在这里，中间仍然是对话。",
			"panel.eyebrow": "开发模式",
			"mode.normal": "正常模式",
			"mode.dev": "开发模式",
			"mode.toggle": "切换模式",
			"mode.toNormal": "回到正常模式",
			"mode.toDev": "进入开发模式",
			"action.new": "新建项目",
			"action.refresh": "刷新",
			"action.save": "保存",
			"action.cancel": "取消",
			"action.delete": "删除项目",
			"action.start": "启动",
			"action.stop": "停止",
			"action.restart": "重新启动",
			"action.backToChat": "回到对话",
			"action.openExternal": "新窗口打开",
			"action.sendTest": "发一条测试通知",
			"action.browse": "浏览",
			"action.useDir": "用这个目录",
			"action.up": "上一级",
			"action.run": "执行",
			"rail.title": "工作区",
			"rail.empty": "还没有工作区",
			"status.stopped": "未启动",
			"status.starting": "启动中",
			"status.running": "运行中",
			"status.exited": "已退出",
			"status.installing": "安装依赖",
			"tab.overview": "总览",
			"tab.preview": "预览",
			"tab.ship": "发布",
			"tab.settings": "设置",
			"block.run": "运行与预览",
			"block.files": "文件",
			"block.timeline": "过程",
			"block.changes": "改动文件",
			"timeline.all": "全部",
			"timeline.thinking": "思考",
			"timeline.tool": "工具",
			"timeline.files": "改动",
			"timeline.reply": "回复",
			"timeline.user": "你",
			"timeline.note": "记录",
			"timeline.error": "失败",
			"timeline.none": "没有匹配的记录",
			"timeline.expand": "展开连续思考",
			"timeline.collapse": "收起连续思考",
			"timeline.expandThinking": "展开思考",
			"timeline.collapseThinking": "收起思考",
			"timeline.subagent": "子 agent",
			"timeline.workflow": "编排",
			"timeline.session": "会话",
			"timeline.empty": "还没有过程记录，发一次业务就有了。",
			"changes.files": "个文件",
			"changes.cardTitle": "已编辑 {count} 个文件",
			"changes.cardAll": "全部 {count} 个文件",
			"changes.cardCollapse": "收起",
			"changes.empty": "这次会话还没改过文件。",
			"changes.loading": "正在拿差异…",
			"changes.error": "拿不到差异",
			"changes.noDiff": "宿主没有这个文件的快照",
			"changes.binary": "二进制文件，不显示差异",
			"changes.oversized": "文件太大，不显示差异",
			"changes.pending": "本轮",
			"block.workspace": "工作区",
			"block.ship": "发布",
			"block.settings": "设置",
			"settings.pickFolder": "选择文件夹",
						"view.workbench": "工作台",
"block.map": "项目地图",
			"dock.toggle": "工作台",
			"dock.open": "打开工作台",
			"dock.close": "收起工作台",
			"follow.none": "跟随当前会话的文件夹",
			"tile.reset": "重置布局",
			"tile.resize": "拖这里缩放",
			"tile.preview": "运行与预览",
			"tile.agents": "子 agent 编排",
			"preview.browser": "浏览器",
			"preview.terminal": "终端",
			"terminal.empty": "进程还没有输出。",
			"preview.log": "日志",
			"agents.empty": "还没有子 agent 或编排事件。",
			"agents.running": "运行中",
			"agents.finished": "已结束",
			"files.dirs": "个文件夹",
			"files.files": "个文件",
			"files.changed": "处改动",
			"kind.web": "网页",
			"kind.app": "App",
			"kind.python": "Python",
			"kind.java": "Java",
			"kind.go": "Go",
			"kind.node": "Node",
			"kind.other": "项目",
			"preview.none": "没有运行中的项目",
			"files.loading": "正在读取…",
			"files.empty": "这个文件夹里还没有文件",
			"files.error": "读不到这个文件夹",
			"files.noProject": "还没有工作区",
			"files.search": "搜索文件",
			"files.searching": "搜索中…",
			"files.noMatch": "没有匹配的文件",
			"files.searchError": "搜索失败",
			"files.clearSearch": "清空搜索",
			"map.dirs": "个文件夹",
			"map.files": "个文件",
			"map.changed": "处改动",
			"map.entryCount": "{n} 个部分",
			"map.empty": "这个文件夹里没有可展示的条目",
			"map.loading": "正在读取项目结构…",
			"map.error": "读不到这个文件夹",
			"map.noProject": "选一个工作区后看项目结构",
			"block.more": "展开",
			"block.less": "收起",
			"workspace.childEmpty": "这个文件夹下没有发现子项目",
			"overview.server": "本地服务",
			"overview.url": "预览地址",
			"overview.recent": "最近的 AI 活动",
			"overview.logs": "服务日志",
			"overview.noLogs": "还没有日志。启动服务后会实时刷新。",
			"overview.noActivity": "暂无活动。在这里发起一次对话，AI 的思考、工具调用和文件改动会出现在这里。",
			"overview.capabilities": "能力",
			"cap.subprocess": "子进程",
			"cap.changes": "文件改动",
			"cap.platform": "平台",
			"preview.title": "内置浏览器预览",
			"preview.empty": "先启动这个项目的服务，或直接填入一个本地地址。",
			"preview.address": "地址",
			"ship.title": "一键发布",
			"ship.gitee": "Gitee 推送",
			"ship.jenkins": "Jenkins 构建",
			"ship.ssh": "远程部署（SSH）",
			"target.title": "部署目标",
			"target.add": "加一个目标",
			"target.wsl-deploy": "本机发布（WSL）",
			"target.ssh-deploy": "远程部署（SSH）",
			"target.jenkins": "Jenkins 构建",
			"target.hbuilder": "HBuilderX 打包",
			"snap.title": "产物快照",
			"snap.count": "份",
			"snap.rollback": "回滚",
			"msg.rolledBack": "已回滚到上一份产物并重新部署",
			"action.build": "构建",
			"build.running": "构建中…",
			"build.done": "构建完成",
			"build.failed": "构建失败",
			"deploy.skipBuild": "跳过构建",
			"deploy.last": "上次部署",
			"msg.buildStarted": "已开始构建，进度看这块的状态。",
			"msg.deployStarted": "已开始部署（先构建再发布）。",
			"ship.wsl": "WSL 部署",
			"ship.hbuilder": "HBuilderX 打包",
			"ship.notConfigured": "未配置",
			"ship.noTargets": "还没有部署目标",
			"switch.root": "工作区根",
			"switch.title": "切换文件夹",
			"git.title": "Git",
			"git.commit": "提交",
			"git.push": "推送",
			"git.pull": "拉取更新",
			"git.commitRunning": "提交中…",
			"git.pushRunning": "推送中…",
			"git.pullRunning": "拉取中…",
			"git.waiting": "上一个 Git 操作还没结束，稍等",
			"git.config": "配置 Git 地址",
			"git.change": "改 Git 地址",
			"msg.sentToAi": "已把这条指令发给 AI",
			"msg.noSession": "没能把指令发给 AI（找不到当前会话）",
			"msg.noProject": "这个文件夹还没登记，发布前先保存一次",
			"settings.title": "项目设置",
			"settings.basic": "基本信息",
			"settings.dev": "启动与预览",
			"settings.git": "代码仓库",
			"settings.ci": "持续集成",
			"settings.notify": "微信通知",
			"field.name": "项目名称",
			"field.path": "项目目录",
			"field.kind": "项目类型",
			"field.devCommand": "启动命令",
			"field.buildCommand": "构建命令（留空用识别的结果）",
			"field.testCommand": "测试命令",
			"field.installCommand": "安装依赖命令（留空按包管理器默认）",
			"action.test": "测试",
			"action.openFile": "打开",
			"action.clear": "清空",
			"phase.install": "安装依赖",
			"phase.build": "构建",
			"phase.run": "启动",
			"msg.testing": "正在运行测试…",
			"msg.selected": "已切到",
			"msg.testPassed": "测试通过",
			"msg.testFailed": "测试失败",
			"field.envText": "环境变量（一行一个 KEY=VALUE）",
			"settings.autoInstall": "缺依赖先自动安装",
			"field.port": "端口",
			"field.shell": "Shell",
			"field.previewUrl": "预览地址（可留空）",
			"field.gitRemote": "远端",
			"field.gitBranch": "分支",
			"field.jenkinsUrl": "Jenkins 地址",
			"field.jenkinsJob": "任务路径",
			"field.jenkinsUser": "用户名（可选）",
			"field.jenkinsToken": "API Token（可选）",
			"field.jenkinsInsecure": "Jenkins 忽略证书校验（自签证书）",
			"field.sshHost": "服务器地址",
			"field.sshUser": "用户名",
			"field.sshPort": "端口",
			"field.sshKeyPath": "私钥文件（可选）",
			"field.sshCommand": "远端执行的命令",
			"build.queued": "排队中",
			"build.building": "构建中",
			"field.deployCommand": "WSL 部署命令",
			"field.hbuilderCommand": "HBuilderX 打包命令",
			"field.notes": "备注",
			"kind.web": "Web / 前端",
			"kind.app": "App",
			"kind.other": "其他",
			"shell.cmd": "cmd",
			"shell.powershell": "PowerShell",
			"shell.wsl": "WSL",
			"notify.webhook": "企业微信群机器人 Webhook",
			"notify.enabled": "发布结果自动推送到微信",
			"notify.placeholder": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
			"empty.title": "选一个文件夹就开始",
			"empty.action": "打开文件夹",
			"workspace.add": "打开文件夹",
			"workspace.info": "工作区",
			"workspace.children": "子项目",
			"workspace.childCount": "{n} 个子项目",
			"workspace.adopt": "加入",
			"workspace.missing": "这个文件夹现在读不到（可能被移走或改名了）",
			"detect.title": "自动识别",
			"detect.repo": "git 仓库",
			"detect.noRepo": "不是 git 仓库",
			"detect.branch": "分支",
			"detect.remote": "远端",
			"detect.framework": "框架",
			"detect.command": "启动命令",
			"detect.port": "端口",
			"detect.none": "没识别到",
			"detect.readonly": "以下内容从文件夹里自动读取，不需要填。",
			"field.nameOptional": "显示名（留空用文件夹名）",
			"field.commandOptional": "启动命令（留空自动识别）",
			"field.portOptional": "端口（留空自动识别）",
			"field.previewOptional": "预览地址（留空按端口推导）",
			"settings.override": "覆盖项（都可以留空）",
			"settings.advanced": "高级与发布（可选）",
					"settings.version": "版本",
					"msg.dockFallback": "右侧栏不可用，已用整页",
					"settings.docked": "已停靠右侧栏",
			"action.remove": "移出工作台",
			"msg.added": "已打开这个文件夹",
			"msg.removed": "已移出工作台",
			"msg.confirmRemove": "只是从工作台里移出，磁盘上的代码不会动。确认？",
			"msg.selectFirst": "先在左侧选择一个工作区。",
			"msg.saved": "已保存",
			"msg.deleted": "项目已删除",
			"msg.started": "服务已启动",
			"msg.stopped": "服务已停止",
			"msg.published": "发布流程已结束",
			"msg.notify": "通知已发送",
			"msg.confirmDelete": "删除后只移除工作台里的记录，磁盘上的代码不会动。确认删除？",
			"msg.noFileTab": "没能打开：宿主没有可用的「文件」页签，装一个文件预览插件就好。",
			"msg.fileOpened": "已交给宿主的「文件」页签：",
			"msg.pickProject": "从左侧选择一个项目，或新建一个。",
			"msg.loading": "读取中…",
			"error.prefix": "出错了",
			"editor.new": "新建项目",
			"editor.edit": "编辑项目",
			"dir.title": "选择文件夹",
			"dir.places": "位置",
			"dir.home": "主目录",
			"dir.filter": "筛选子文件夹",
			"dir.path": "路径",
			"dir.pathPlaceholder": "粘贴路径回车跳转，比如 D:\\project",
			"dir.loading": "读取中…",
			"dir.retry": "重试",
			"dir.emptyFilter": "没有匹配的文件夹",
			"dir.none": "这里没有子目录",
			"hdr.noWorkspace": "还没有工作区",
			"hdr.open": "打开工作台",
			"hdr.run": "启动",
			"hdr.stop": "停止",
			"hdr.preview": "预览",
			"hdr.exit": "退出开发",
			"bar.workspaces": "个工作区",
			"bar.servers": "个服务运行中",
			"bar.files": "个文件改动",
			"bar.agents": "个子 agent",
		};

		const EN = {
			"panel.title": "Dev Workbench",
			"panel.guide": "Workspaces, preview, AI activity and shipping dock here; the conversation stays in the middle.",
			"panel.eyebrow": "Developer mode",
			"mode.normal": "Normal",
			"mode.dev": "Developer",
			"mode.toggle": "Switch mode",
			"mode.toNormal": "Back to normal mode",
			"mode.toDev": "Enter developer mode",
			"action.new": "New project",
			"action.refresh": "Refresh",
			"action.save": "Save",
			"action.cancel": "Cancel",
			"action.delete": "Delete project",
			"action.start": "Start",
			"action.stop": "Stop",
			"action.restart": "Restart",
					"action.backToChat": "Back to chat",
			"action.openExternal": "Open in new window",
			"action.sendTest": "Send a test notification",
			"action.browse": "Browse",
			"action.useDir": "Use this folder",
			"action.up": "Up one level",
			"action.run": "Run",
			"rail.title": "Workspaces",
			"rail.empty": "No workspace yet",
			"status.stopped": "Stopped",
			"status.starting": "Starting",
			"status.running": "Running",
			"status.exited": "Exited",
			"status.installing": "Installing",
			"tab.overview": "Overview",
			"tab.preview": "Preview",
			"tab.ship": "Ship",
			"tab.settings": "Settings",
			"block.run": "Run & preview",
			"block.files": "Files",
			"block.timeline": "Timeline",
			"block.changes": "Changed files",
			"timeline.all": "All",
			"timeline.thinking": "thinking",
			"timeline.tool": "tool",
			"timeline.files": "changes",
			"timeline.reply": "reply",
			"timeline.user": "you",
			"timeline.note": "note",
			"timeline.error": "error",
			"timeline.none": "No matching events",
			"timeline.expand": "Expand consecutive thoughts",
			"timeline.collapse": "Collapse consecutive thoughts",
			"timeline.expandThinking": "Expand thinking",
			"timeline.collapseThinking": "Collapse thinking",
			"timeline.subagent": "subagent",
			"timeline.workflow": "orchestration",
			"timeline.session": "session",
			"timeline.empty": "No process events yet. They appear after the first turn.",
			"changes.files": "files",
			"changes.cardTitle": "Edited {count} file(s)",
			"changes.cardAll": "All {count} files",
			"changes.cardCollapse": "Collapse",
			"changes.empty": "No file changes in this session yet.",
			"changes.loading": "Loading the diff…",
			"changes.error": "Cannot load the diff",
			"changes.noDiff": "The host has no snapshot for this file",
			"changes.binary": "Binary file; no diff shown",
			"changes.oversized": "File too large; no diff shown",
			"changes.pending": "this turn",
			"block.workspace": "Workspace",
			"block.ship": "Ship",
			"block.settings": "Settings",
			"settings.pickFolder": "Choose a folder",
						"view.workbench": "Workbench",
"block.map": "Project map",
			"dock.toggle": "Workbench",
			"dock.open": "Open workbench",
			"dock.close": "Close workbench",
			"follow.none": "Following this session's folder",
			"tile.reset": "Reset layout",
			"tile.resize": "Drag to resize",
			"tile.preview": "Run & preview",
			"tile.agents": "Sub-agent orchestration",
			"preview.browser": "Browser",
			"preview.terminal": "Terminal",
			"terminal.empty": "Nothing on stdout yet.",
			"preview.log": "Log",
			"agents.empty": "No sub-agent or orchestration events yet.",
			"agents.running": "Running",
			"agents.finished": "Finished",
			"files.dirs": "folders",
			"files.files": "files",
			"files.changed": "changed",
			"kind.web": "web",
			"kind.app": "app",
			"kind.python": "python",
			"kind.java": "java",
			"kind.go": "go",
			"kind.node": "node",
			"kind.other": "project",
			"preview.none": "Nothing is running",
			"files.loading": "Loading…",
			"files.empty": "Nothing in this folder yet",
			"files.error": "Cannot read this folder",
			"files.noProject": "No workspace yet",
			"files.search": "Search files",
			"files.searching": "Searching…",
			"files.noMatch": "No matching files",
			"files.searchError": "Search failed",
			"files.clearSearch": "Clear search",
			"map.dirs": "folders",
			"map.files": "files",
			"map.changed": "changed",
			"map.entryCount": "{n} parts",
			"map.empty": "Nothing to show in this folder",
			"map.loading": "Reading project structure…",
			"map.error": "Cannot read this folder",
			"map.noProject": "Pick a workspace to see its structure",
			"block.more": "Expand",
			"block.less": "Collapse",
			"workspace.childEmpty": "No sub-projects found in this folder",
			"overview.server": "Local service",
			"overview.url": "Preview URL",
			"overview.recent": "Recent AI activity",
			"overview.logs": "Service log",
			"overview.noLogs": "No log yet. Start the service and it streams here.",
			"overview.noActivity": "Nothing yet. Start a conversation and its reasoning, tool calls and file edits show up here.",
			"overview.capabilities": "Capabilities",
			"cap.subprocess": "Subprocess",
			"cap.changes": "File changes",
			"cap.platform": "Platform",
			"preview.title": "Built-in browser preview",
			"preview.empty": "Start this project's service first, or type a local address.",
			"preview.address": "Address",
			"ship.title": "One-click ship",
			"ship.gitee": "Push to Gitee",
			"ship.jenkins": "Jenkins build",
			"ship.ssh": "Remote deploy (SSH)",
			"target.title": "Deploy targets",
			"target.add": "Add target",
			"target.wsl-deploy": "Local deploy (WSL)",
			"target.ssh-deploy": "Remote deploy (SSH)",
			"target.jenkins": "Jenkins build",
			"target.hbuilder": "HBuilderX pack",
			"snap.title": "Artifact snapshots",
			"snap.count": "saved",
			"snap.rollback": "Roll back",
			"msg.rolledBack": "Rolled back to the previous artifact and redeployed",
			"action.build": "Build",
			"build.running": "Building…",
			"build.done": "Build done",
			"build.failed": "Build failed",
			"deploy.skipBuild": "Skip build",
			"deploy.last": "Last deploy",
			"msg.buildStarted": "Build started — watch its status here.",
			"msg.deployStarted": "Deploy started (build, then publish).",
			"ship.wsl": "WSL deploy",
			"ship.hbuilder": "HBuilderX pack",
			"ship.notConfigured": "Not configured",
			"ship.noTargets": "No deploy targets yet",
			"switch.root": "Workspace root",
			"switch.title": "Switch folder",
			"git.title": "Git",
			"git.commit": "Commit",
			"git.push": "Push",
			"git.pull": "Pull",
			"git.commitRunning": "Committing…",
			"git.pushRunning": "Pushing…",
			"git.pullRunning": "Pulling…",
			"git.waiting": "Another Git action is still running",
			"git.config": "Set Git remote",
			"git.change": "Change Git remote",
			"msg.sentToAi": "Sent to the AI",
			"msg.noSession": "Could not reach the AI for this session",
			"msg.noProject": "This folder is not registered yet — save it once before publishing",
			"settings.title": "Project settings",
			"settings.basic": "Basics",
			"settings.dev": "Run and preview",
			"settings.git": "Repository",
			"settings.ci": "Continuous integration",
			"settings.notify": "WeCom notifications",
			"field.name": "Name",
			"field.path": "Directory",
			"field.kind": "Kind",
			"field.devCommand": "Start command",
			"field.buildCommand": "Build command (blank uses detection)",
			"field.testCommand": "Test command",
			"field.installCommand": "Install command (blank uses the package manager default)",
			"action.test": "Test",
			"action.openFile": "Open",
			"action.clear": "Clear",
			"phase.install": "install",
			"phase.build": "build",
			"phase.run": "run",
			"msg.testing": "Running tests…",
			"msg.selected": "Switched to",
			"msg.testPassed": "Tests passed",
			"msg.testFailed": "Tests failed",
			"field.envText": "Environment variables (one KEY=VALUE per line)",
			"settings.autoInstall": "Install dependencies first",
			"field.port": "Port",
			"field.shell": "Shell",
			"field.previewUrl": "Preview URL (optional)",
			"field.gitRemote": "Remote",
			"field.gitBranch": "Branch",
			"field.jenkinsUrl": "Jenkins URL",
			"field.jenkinsJob": "Job path",
			"field.jenkinsUser": "User (optional)",
			"field.jenkinsToken": "API token (optional)",
			"field.jenkinsInsecure": "Skip Jenkins TLS verification (self-signed)",
			"field.sshHost": "Server host",
			"field.sshUser": "User",
			"field.sshPort": "Port",
			"field.sshKeyPath": "Key file (optional)",
			"field.sshCommand": "Remote command",
			"build.queued": "Queued",
			"build.building": "Building",
			"field.deployCommand": "WSL deploy command",
			"field.hbuilderCommand": "HBuilderX pack command",
			"field.notes": "Notes",
			"kind.web": "Web / frontend",
			"kind.app": "App",
			"kind.other": "Other",
			"shell.cmd": "cmd",
			"shell.powershell": "PowerShell",
			"shell.wsl": "WSL",
			"notify.webhook": "WeCom group bot webhook",
			"notify.enabled": "Push release results to WeCom",
			"notify.placeholder": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
			"empty.title": "Start with a folder",
			"empty.action": "Open folder",
			"workspace.add": "Open folder",
			"workspace.info": "Workspace",
			"workspace.children": "Sub-projects",
			"workspace.childCount": "{n} sub-project(s)",
			"workspace.adopt": "Add",
			"workspace.missing": "This folder cannot be read now (moved or renamed?)",
			"detect.title": "Detected",
			"detect.repo": "git repo",
			"detect.noRepo": "Not a git repo",
			"detect.branch": "Branch",
			"detect.remote": "Remote",
			"detect.framework": "Framework",
			"detect.command": "Start command",
			"detect.port": "Port",
			"detect.none": "not detected",
			"detect.readonly": "Read from the folder itself; nothing to fill in.",
			"field.nameOptional": "Display name (defaults to folder name)",
			"field.commandOptional": "Start command (empty = detected)",
			"field.portOptional": "Port (empty = detected)",
			"field.previewOptional": "Preview URL (empty = derived from port)",
			"settings.override": "Overrides (all optional)",
			"settings.advanced": "Advanced and shipping (optional)",
					"settings.version": "Version",
					"msg.dockFallback": "Right sidebar unavailable — full page",
					"settings.docked": "docked in the right sidebar",
			"action.remove": "Remove from workbench",
			"msg.added": "Folder opened",
			"msg.removed": "Removed from workbench",
			"msg.confirmRemove": "This only removes it from the workbench; files on disk stay untouched. Continue?",
			"msg.selectFirst": "Pick a workspace on the left first.",
			"msg.saved": "Saved",
			"msg.deleted": "Project deleted",
			"msg.started": "Service started",
			"msg.stopped": "Service stopped",
			"msg.published": "Release finished",
			"msg.notify": "Notification sent",
			"msg.confirmDelete": "This only removes the record in the workbench; files on disk stay untouched. Delete?",
			"msg.pickProject": "Pick a project on the left, or create one.",
			"msg.noFileTab": "Could not open it: the host has no file tab available. Install a file preview plugin.",
			"msg.fileOpened": "Handed to the host file tab:",
			"msg.loading": "Loading…",
			"error.prefix": "Failed",
			"editor.new": "New project",
			"editor.edit": "Edit project",
			"dir.title": "Choose a folder",
			"dir.places": "Places",
			"dir.home": "Home",
			"dir.filter": "Filter sub-folders",
			"dir.path": "Path",
			"dir.pathPlaceholder": "Paste a path and press Enter, e.g. D:\\project",
			"dir.loading": "Loading…",
			"dir.retry": "Retry",
			"dir.emptyFilter": "No matching folder",
			"dir.none": "No sub-folders here",
			"hdr.noWorkspace": "No workspace yet",
			"hdr.open": "Open workbench",
			"hdr.run": "Start",
			"hdr.stop": "Stop",
			"hdr.preview": "Preview",
			"hdr.exit": "Exit dev",
			"bar.workspaces": "workspaces",
			"bar.servers": "running",
			"bar.files": "files changed",
			"bar.agents": "subagents",
		};

		// ------------------------------------------------------------ 宿主接口
		async function api(path, init) {
			const response = await fetch(PREFIX + path, {
				headers: { "content-type": "application/json", accept: "application/json" },
				...init,
			});
			let payload = null;
			try {
				payload = await response.json();
			} catch {
				payload = null;
			}
			if (!response.ok) {
				throw new Error((payload && payload.error) || `HTTP ${response.status}`);
			}
			if (payload && payload.ok === false) throw new Error(payload.error || "请求失败");
			return payload;
		}

		function post(path, body) {
			return api(path, { method: "POST", body: JSON.stringify(body || {}) });
		}

		// 模式是跨两个槽位（底部开关 / 工作台面板）共享的状态，用一个小总线同步，
		// 免得多开两条 SSE 连接。
		const modeBus = { value: MODES.NORMAL, subs: new Set() };
		function publishMode(next) {
			modeBus.value = next;
			for (const notify of modeBus.subs) notify(next);
		}
		function useModeValue() {
			const [value, setValue] = useState(modeBus.value);
			useEffect(() => {
				modeBus.subs.add(setValue);
				return () => {
					modeBus.subs.delete(setValue);
				};
			}, []);
			return value;
		}

		function layoutOf(ctx) {
			try {
				const layout = ctx && typeof ctx.get === "function" ? ctx.get("layout") : ctx && ctx.layout;
				return layout || null;
			} catch {
				return null;
			}
		}

		function openPanel(ctx) {
			const layout = layoutOf(ctx);
			if (layout && typeof layout.selectPanel === "function") layout.selectPanel(PANEL_ID);
		}

		function closePanel(ctx) {
			const layout = layoutOf(ctx);
			if (layout && typeof layout.selectPanel === "function") layout.selectPanel(null);
		}

		// ------------------------------------------------------------ 右侧栏停靠
		// 右侧栏控制器由 apply 里的 ctx.inject 注入后写进这两个变量。
		// 为什么不用 ctx.get 直接取：客户端插件是懒加载工厂，宿主里服务可能晚一步就位，
		// ctx.inject 会在依赖齐备时回调，正好覆盖这个时序；点击时再兜底查一次。
		let dockRight = null;
		let dockTabs = null;
		// dsh-better-sidebar 的「文件」页签服务。同样只能在 ctx.inject 回调里拿到：
		// 客户端插件没有显式声明某个服务时，ctx.get 多半取不到它。
		let dockSidebar = null;
		// 会话服务（ISessions）：用来把「让 AI 去做」的指令真的发进当前会话，
		// 而不是只把文字塞进输入框等用户自己按回车。客户端插件必须在 apply 里
		// 用 ctx.inject(['sessions']) 取，直接 ctx.sessions 在部分宿主上拿不到。
		let sessionService = null;
		// 停靠失败时留个标记，整页工作台的标题栏会显示原因——
		// 否则用户只会看到“点了开关、对话没了”，不知道是退回了整页。
		let dockFallback = "";

		// 右侧栏（宿主内置的 sidebarRight）存在时，开发模式就是把工作台停靠到对话右边，
		// 中间仍然是对话——用户的原话是「只有对话看不到工作台」和「对话框也要」，
		// 所以开发模式不该把对话整页顶掉。宿主没有这个服务时由调用方退回整页工作台。
		function sidebarRightOf(ctx) {
			if (dockRight) return dockRight;
			try {
				if (!ctx) return null;
				if (ctx.sidebarRight) return ctx.sidebarRight;
				return typeof ctx.get === "function" ? ctx.get("sidebarRight") || null : null;
			} catch {
				return null;
			}
		}

		function openDock(ctx) {
			const sidebar = sidebarRightOf(ctx);
			if (!sidebar || typeof sidebar.openTab !== "function") {
				dockFallback = "no-sidebar";
				console.warn("[dsh-dev-workbench] 右侧栏还没就位，开发模式先用整页工作台");
				return false;
			}
			try {
				sidebar.openTab(TAB_KIND);
				dockFallback = "";
				return true;
			} catch (failure) {
				dockFallback = "open-failed";
				console.warn("[dsh-dev-workbench] 打不开右侧栏", failure);
				return false;
			}
		}


		function closeDock(ctx) {
			const sidebar = sidebarRightOf(ctx);
			if (!sidebar) return;
			// 各版本对这个关闭入口的命名不完全一致，按可用性逐个试；都没有就保持原样，
			// 用户仍可以用标签页上的叉关掉——不能因为猜错 API 把界面弄坏。
			for (const name of ["closeTab", "close"]) {
				const fn = sidebar[name];
				if (typeof fn !== "function") continue;
				try {
					fn.call(sidebar, TAB_KIND);
					return;
				} catch {
					/* 换下一个 */
				}
			}
		}

		// ------------------------------------------------------------ 数据钩子
		function useWorkbench() {
			const [data, setData] = useState(null);
			const [error, setError] = useState("");
			const [tick, setTick] = useState(0);
			// 按会话 id 记录「这一轮是否还在跑」：turn/start 置 true、turn/end 清掉。
			// 发布块用它驱动 Git 按钮的进行中态，避免 AI 还在跑按钮就提前可点。
			const [sessionRunning, setSessionRunning] = useState({});

			const apply = useCallback((next) => {
				if (!next) return;
				setData(next);
				if (next.mode) publishMode(next.mode);
			}, []);

			const refresh = useCallback(async () => {
				try {
					const next = await api("/state");
					apply(next);
					setError("");
					return next;
				} catch (failure) {
					setError(failure && failure.message ? failure.message : String(failure));
					return null;
				}
			}, [apply]);

			useEffect(() => {
				void refresh();
			}, [refresh]);

			useEffect(() => {
				if (typeof window === "undefined" || typeof window.EventSource !== "function") return undefined;
				const source = new window.EventSource(PREFIX + "/events");
				source.onmessage = (event) => {
					let message = null;
					try {
						message = JSON.parse(event.data);
					} catch {
						return;
					}
					if (!message || !message.type) return;
					if (message.type === "hello") {
						apply(message.state);
						return;
					}
					if (message.type === "activity") {
						setData((prev) => {
							if (!prev) return prev;
							const activity = prev.activity ? prev.activity.slice(-199) : [];
							return { ...prev, activity: [...activity, message.item], activitySeq: message.item.seq };
						});
						return;
					}
					if (message.type === "mode") {
						publishMode(message.mode);
						setData((prev) => (prev ? { ...prev, mode: message.mode } : prev));
						return;
					}
					if (message.type === "logs") {
						setTick((value) => value + 1);
						return;
					}
					if (message.type === "builds") {
						// Jenkins 构建是后台跟出来的，直接替换这一小块，不用整份状态重拉。
						setData((prev) => (prev ? { ...prev, builds: message.builds || [] } : prev));
						return;
					}
					if (message.type === "jobs") {
						// 本机构建在后台跑，结果靠这条消息推回来：只换这一小块，不整份重拉。
						setData((prev) => (prev ? { ...prev, jobs: message.jobs || [] } : prev));
						return;
					}
					if (message.type === "deploys") {
						setData((prev) => (prev ? { ...prev, deploys: message.deploys || [] } : prev));
						return;
					}
					if (message.type === "session") {
						// 会话「正在跑一轮」的状态：turn/start 推 true、turn/end 推 false。
						// 发布块的 Git 按钮要靠它决定「进行中」何时结束——不能只看 sendToAgent 返回，
						// 那一步只是把指令交给 AI，AI 真正执行 git 要走完整轮（详见 M-009 反馈）。
						setSessionRunning((prev) => {
							const next = { ...prev };
							if (message.running) next[message.sessionId] = true;
							else delete next[message.sessionId];
							return next;
						});
						void refresh();
						return;
					}
					if (message.type === "state" || message.type === "server") {
						void refresh();
					}
				};
				return () => source.close();
			}, [apply, refresh]);

			return { data, error, tick, refresh, sessionRunning };
		}

// ------------------------------------------------------------ 工作区跟随
		// 「项目」这个概念去掉了：工作台看的就是当前会话所在的文件夹（DSH 自己的工作区）。
		// 路径比较必须归一化——Windows 上同一个目录可能有反斜杠、大小写、尾斜杠三种写法。
		function normFolder(value) {
			return String(value || "")
				.replace(/\\/g, "/")
				.replace(/\/+$/, "")
				.toLowerCase();
		}

		function sameFolder(left, right) {
			return normFolder(left) === normFolder(right);
		}

		// 判断 child 是否在 parent 这棵树里（含 parent 自己）。
		// 项目切换下拉只列当前工作区根下面的文件夹，不能把别的盘/别的工程混进来。
		function folderInside(parent, child) {
			const base = normFolder(parent);
			const target = normFolder(child);
			return Boolean(base) && Boolean(target) && (target === base || target.startsWith(base + "/"));
		}

		// 会话 id → 文件夹。宿主按「工作区注册表 → 会话目录 → 当前活动目录」三级回落，
		// 所以这里只负责问，不负责猜。
		// 「这个会话现在在哪个文件夹」。
		// directory 是会话当前的工作目录（选中哪个文件夹它就是哪个），
		// root 是这个会话最初的工作区根，文件树的根用它——否则选中子目录以后
		// 树跟着换成子目录，就再也回不到上一级了。
		/** 产物快照：能回到哪几份构建产物。回滚按钮要有它才有意义。 */
		function useSnapshots(dir) {
			const [list, setList] = useState([]);
			const [tick, setTick] = useState(0);
			useEffect(() => {
				if (!dir) {
					setList([]);
					return undefined;
				}
				let alive = true;
				api("/snapshots?path=" + encodeURIComponent(dir))
					.then((result) => {
						if (alive) setList(Array.isArray(result.snapshots) ? result.snapshots : []);
					})
					.catch(() => {
						if (alive) setList([]);
					});
				return () => {
					alive = false;
				};
			}, [dir, tick]);
			return [list, () => setTick((value) => value + 1)];
		}

		function useFollowWorkspace(sessionId) {
			const [follow, setFollow] = useState({ sessionId: "", directory: "", root: "", source: "", error: "" });
			const [revision, setRevision] = useState(0);
			useEffect(() => {
				let alive = true;
				api(`/context?sessionId=${encodeURIComponent(sessionId || "")}`)
					.then((result) => {
						if (!alive || !result) return;
						setFollow({
							// 宿主自己会兜底到最近活动的会话，所以它回的 sessionId 比 props 更可靠：
							// 主面板/停靠栏形态拿不到会话 id，靠这个才能把指令投给 AI、把文件丢给宿主页签。
							sessionId: result.sessionId || sessionId || "",
							directory: result.directory || "",
							root: result.root || result.directory || "",
							source: result.source || "",
							error: "",
						});
					})
					.catch((failure) => {
						if (!alive) return;
						setFollow({ sessionId: sessionId || "", directory: "", root: "", source: "", error: failure && failure.message ? failure.message : String(failure) });
					});
				return () => {
					alive = false;
				};
			}, [sessionId, revision]);
			const reload = useCallback(() => setRevision((value) => value + 1), []);
			return [follow, reload];
		}

		function useLogs(id, tick, enabled) {
			const [logs, setLogs] = useState([]);
			useEffect(() => {
				if (!enabled || !id) {
					setLogs([]);
					return undefined;
				}
				let alive = true;
				const load = async () => {
					try {
						const result = await api(`/logs?id=${encodeURIComponent(id)}&from=0`);
						if (alive && result && Array.isArray(result.lines)) setLogs(result.lines);
					} catch {
						/* 日志是旁路信息，读不到就不显示 */
					}
				};
				void load();
				const timer = setInterval(load, 1800);
				return () => {
					alive = false;
					clearInterval(timer);
				};
			}, [id, tick, enabled]);
			return logs;
		}

		// ------------------------------------------------------------ 小组件
		function Dot(props) {
			const status = props.status || "stopped";
			const color =
				status === "running" ? C.success : status === "starting" ? C.warn : status === "exited" ? C.error : C.label3;
			return h("span", {
				style: {
					width: 6,
					height: 6,
					borderRadius: "50%",
					background: color,
					flex: "0 0 auto",
					marginTop: 6,
					boxShadow: status === "running" ? `0 0 0 3px ${C.hover}` : "none",
				},
			});
		}

		// 启动/安装可能持续几秒到几分钟，静态圆点看不出「还在跑」。
		// 插件没有全局样式注入点，所以用 SVG 的 SMIL 旋转，不依赖 CSS keyframes。
		function Spinner(props) {
			const size = props.size || 12;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					"aria-hidden": "true",
					style: { flex: "0 0 auto", color: props.color || C.warn },
				},
				h("circle", { cx: 12, cy: 12, r: 9, stroke: "currentColor", strokeWidth: 2.4, opacity: 0.25 }),
				h(
					"circle",
					{
						cx: 12,
						cy: 12,
						r: 9,
						stroke: "currentColor",
						strokeWidth: 2.4,
						strokeLinecap: "round",
						strokeDasharray: "12 44",
					},
					h("animateTransform", {
						attributeName: "transform",
						type: "rotate",
						from: "0 12 12",
						to: "360 12 12",
						dur: "0.9s",
						repeatCount: "indefinite",
					}),
				),
			);
		}

		// 「已退出」要显眼：它通常意味着启动命令本身有问题，而不是用户主动停的。
		function statusTone(status) {
			return status === "running"
				? "success"
				: status === "installing"
					? "brand"
					: status === "exited"
						? "error"
						: "default";
		}

		function Chip(props) {
			const tone = props.tone || "default";
			const color = tone === "brand" ? C.brand : tone === "error" ? C.error : tone === "success" ? C.success : C.label2;
			return h(
				"span",
				{
					style: {
						display: "inline-flex",
						alignItems: "center",
						gap: 4,
						padding: "1px 7px",
						borderRadius: 999,
						fontSize: 11,
						lineHeight: 1.7,
						color,
						background: C.bg3,
						border: `1px solid ${C.border1}`,
						whiteSpace: "nowrap",
					},
				},
				props.children,
			);
		}

		// 项目切换下拉的一行：菜单项是按钮，键盘和鼠标都能用。
		// 悬停底色只能内联写，所以自己记一个 hover——省得为了一个菜单引入样式表。
		function SwitchRow(props) {
			const { active, label, title, onClick } = props;
			const [hover, setHover] = useState(false);
			return h(
				"button",
				{
					type: "button",
					role: "menuitem",
					title,
					onClick,
					onMouseEnter: () => setHover(true),
					onMouseLeave: () => setHover(false),
					style: {
						display: "flex",
						alignItems: "center",
						gap: 8,
						width: "100%",
						padding: "6px 8px",
						border: "none",
						borderRadius: C.rSm,
						background: hover ? C.hover : "transparent",
						color: active ? C.brand : C.label1,
						font: "inherit",
						fontSize: 12.5,
						fontWeight: active ? 600 : 400,
						textAlign: "left",
						cursor: "pointer",
						whiteSpace: "nowrap",
						overflow: "hidden",
						textOverflow: "ellipsis",
					},
				},
				h(
					"span",
					{ style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } },
					label,
				),
				active ? h("span", { style: { flex: "0 0 auto", fontSize: 12, color: C.brand } }, "✓") : null,
			);
		}

		function Field(props) {
			const { label, hint, children } = props;
			return h(
				"label",
				{ style: { display: "flex", flexDirection: "column", gap: 5, minWidth: 0 } },
				h("span", { style: { fontSize: 11, color: C.label3, letterSpacing: 0.3 } }, label),
				children,
				hint ? h("span", { style: { fontSize: 11, color: C.label3 } }, hint) : null,
			);
		}

		function TextInput(props) {
			return h("input", {
				...props,
				style: { ...inputStyle(false), ...(props.style || {}) },
			});
		}

		function Select(props) {
			return h(
				"select",
				{ ...props, style: { ...inputStyle(false), cursor: "pointer", ...(props.style || {}) } },
				props.children,
			);
		}

		// ------------------------------------------------------------ 模式开关（左下角）
// 右侧栏当前是不是开着工作台。
		// 宿主没给出可读的挂载快照时返回 null（“不知道”），界面按未打开处理，
		// 但绝不去猜一个会误判的状态——猜错的代价是用户点了开关什么都没发生。
		function dockIsOpen(ctx) {
			const right = sidebarRightOf(ctx);
			const mounted = right && right.mounted;
			if (!mounted || typeof mounted.getSnapshot !== "function") return null;
			let snapshot = null;
			try {
				snapshot = mounted.getSnapshot();
			} catch {
				return null;
			}
			if (snapshot === null || snapshot === undefined) return false;
			const hit = (item) => item === TAB_KIND || (item && (item.kind === TAB_KIND || item.id === TAB_KIND));
			if (Array.isArray(snapshot)) return snapshot.some(hit);
			const list = snapshot.tabs || snapshot.open || snapshot.entries || snapshot.items;
			if (Array.isArray(list)) return list.some(hit);
			return null;
		}

		// 左下角那格：打开 / 关闭工作台。
		// 不再有“模式”这层抽象——工作台是一个可以随时开合的面板，不是一个应用状态。
		function DockToggle(props) {
			const ctx = props.ctx;
			const t = props.t;
			const wide = Boolean(props.wide);
			const [busy, setBusy] = useState(false);
			const [open, setOpen] = useState(() => dockIsOpen(ctx) === true);

			useEffect(() => {
				const right = sidebarRightOf(ctx);
				const mounted = right && right.mounted;
				if (!mounted || typeof mounted.subscribe !== "function") return undefined;
				const sync = () => setOpen(dockIsOpen(ctx) === true);
				sync();
				return mounted.subscribe(sync);
			}, [ctx]);

			const toggle = useCallback(() => {
				if (busy) return;
				setBusy(true);
				if (open) {
					// 关闭时不动中间面板：用户可能正停在工作台视图上，戳一下开关不该把他踢走。
					closeDock(ctx);
					setOpen(false);
					setBusy(false);
					return;
				}
				// 打开时把中间面板让回对话：工作台在右边，中间还是聊天，这才是并排干活。
				if (openDock(ctx)) {
					closePanel(ctx);
					setOpen(true);
				} else {
					// 宿主没有右侧栏服务：退回整页工作台，按钮仍然有反应。
					openPanel(ctx);
				}
				setBusy(false);
			}, [busy, ctx, open]);

			return h(
				"button",
				{
					type: "button",
					onClick: toggle,
					title: open ? t("dock.close") : t("dock.open"),
					"aria-pressed": open,
					disabled: busy,
					style: {
						...btn(open ? "primary" : "ghost", "sm"),
						display: "inline-flex",
						alignItems: "center",
						justifyContent: "center",
						gap: 6,
						width: wide ? "100%" : 36,
						height: wide ? 30 : 36,
						padding: wide ? "0 10px" : 0,
						color: open ? "#fff" : C.label2,
						opacity: busy ? 0.6 : 1,
					},
				},
				h(WorkbenchGlyph, { size: 16 }),
				wide ? h("span", { style: { fontSize: 12 } }, open ? t("dock.close") : t("dock.open")) : null,
			);
		}

		function CodeGlyph(props) {
			const size = props.size || 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 20 20",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.6,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					focusable: "false",
				},
				h("path", { d: "M7.5 6.5 4.5 10l3 3.5" }),
				h("path", { d: "M12.5 6.5 15.5 10l-3 3.5" }),
			);
		}

		function WorkbenchGlyph(props) {
			const size = props.size || 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 20 20",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.5,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					focusable: "false",
				},
				h("rect", { x: 2.75, y: 4.25, width: 14.5, height: 11.5, rx: 2 }),
				h("path", { d: "M7.75 4.25v11.5" }),
				h("path", { d: "M10.5 8.5 12 10l-1.5 1.5" }),
			);
		}

		// ------------------------------------------------------------ 项目栏
		function ProjectRail(props) {
			const { t, projects, servers, selectedId, onSelect, onOpen, mode } = props;
			const serverOf = (id) => servers.find((item) => item.id === id);

			// 一行工作区的副标题：分支 / 框架 / 子项目数。
			// 这些全是探测出来的，用户不用填，但一眼能看出「这个文件夹到底是什么」。
			const tagsOf = (project) => {
				const detected = project.detected || {};
				const git = detected.git || {};
				const tags = [];
				if (detected.error) tags.push(t("workspace.missing"));
				else if (git.isRepo) tags.push(git.branch || t("detect.repo"));
				if (!detected.error && detected.framework) tags.push(detected.framework);
				const count = Array.isArray(detected.children) ? detected.children.length : 0;
				if (count > 0) tags.push(t("workspace.childCount").replace("{n}", String(count)));
				return tags;
			};

			return h(
				"aside",
				{ style: S.rail },
				h(
					"div",
					{ style: S.railHead },
					h("span", null, t("rail.title")),
					h("button", { type: "button", style: btn("ghost", "sm"), onClick: onOpen, title: t("workspace.add") }, "+"),
				),
				h(
					"div",
					{ style: S.railList },
					projects.length === 0
						? h("div", { style: { ...muted, padding: "8px 10px" } }, t("rail.empty"))
						: projects.map((project) => {
								const server = serverOf(project.id) || { status: "stopped" };
								const active = project.id === selectedId;
								const tags = tagsOf(project);
								return h(
									"div",
									{
										key: project.id,
										role: "button",
										tabIndex: 0,
										onClick: () => onSelect(project.id),
										onKeyDown: (event) => {
											if (event.key === "Enter" || event.key === " ") onSelect(project.id);
										},
										style: S.railItem(active),
									},
									h(Dot, { status: server.status }),
									h(
										"div",
										{ style: { minWidth: 0, flex: "1 1 auto" } },
										h("div", { style: S.railName }, project.name || project.path),
										h("div", { style: S.railPath, title: project.path }, project.path || "—"),
										tags.length
											? h(
													"div",
													{ style: { display: "flex", gap: 6, marginTop: 2, flexWrap: "wrap" } },
													tags.map((tag) => h("span", { key: tag, style: { fontSize: 10, color: C.label3 } }, tag)),
												)
											: null,
									),
								);
							}),
					h(
						"button",
						{
							type: "button",
							style: { ...btn("ghost", "sm"), width: "100%", marginTop: 4, justifyContent: "flex-start" },
							onClick: onOpen,
						},
						"+ " + t("workspace.add"),
					),
				),
				// 模式是“开关的状态”，不是工作台的信息。视图形态本来就不分模式，这里不显示。
				mode === undefined
					? null
					: h(
							"div",
							{ style: { padding: "10px 12px", borderTop: `1px solid ${C.border2}` } },
							h("div", { style: { ...muted, display: "flex", alignItems: "center", gap: 6 } },
								h(Dot, { status: mode === MODES.DEV ? "running" : "stopped" }),
								h("span", null, mode === MODES.DEV ? t("mode.dev") : t("mode.normal")),
							),
						),
			);
		}

		// ------------------------------------------------------------ 总览
// ------------------------------------------------------------ 工作区事实
		// 只读事实：路径、仓库、框架、命令、端口全部来自宿主探测，
		// 用户手填的覆盖值只在探测不到时补位，界面上不区分两者，避免双重真相。
		function Overview(props) {
			const { t, project, data } = props;
			const detected = project.detected || {};
			const git = detected.git || {};
			const command = project.devCommand || detected.devCommand || "";
			const port = detected.port || project.port || 0;
			const capabilities = (data && data.capabilities) || {};

			const fact = (label, value, mono) =>
				h(
					"div",
					{ style: { display: "flex", gap: 10, alignItems: "baseline", minWidth: 0 } },
					h("span", { style: { fontSize: 11, color: C.label3, flex: "0 0 58px" } }, label),
					h(
						"span",
						{
							title: value || "",
							style: {
								fontSize: 12,
								color: value ? C.label1 : C.label3,
								minWidth: 0,
								wordBreak: "break-all",
								...(mono ? { fontFamily: C.mono } : {}),
							},
						},
						value || t("detect.none"),
					),
				);

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 10, minWidth: 0 } },
				detected.error ? h("div", { style: { fontSize: 12, color: C.error } }, t("workspace.missing")) : null,
				h(
					"div",
					{ style: { display: "flex", flexDirection: "column", gap: 6 } },
					fact(t("field.path"), project.path, true),
					fact(t("detect.repo"), git.isRepo ? [git.branch, git.remote].filter(Boolean).join(" · ") : "", true),
					fact(t("detect.framework"), detected.framework),
					fact(t("detect.command"), command, true),
					fact(t("detect.port"), port ? String(port) : "", true),
				),
				h(
					"div",
					{ style: { display: "flex", flexWrap: "wrap", gap: 6, marginTop: 2 } },
					h(
						Chip,
						{ tone: capabilities.subprocess ? "success" : "error" },
						`${t("cap.subprocess")} ${capabilities.subprocess ? "✓" : "✕"}`,
					),
					h(
						Chip,
						{ tone: capabilities.workspaceChanges ? "success" : "default" },
						`${t("cap.changes")} ${capabilities.workspaceChanges ? "✓" : "—"}`,
					),
					h(Chip, null, `${t("cap.platform")} ${capabilities.platform || "-"}`),
				),
			);
		}

		// ------------------------------------------------------------ 块容器
		// 一个块就是一块可视化面板：标题栏常驻，内容自己决定高度。
		// 只有“设置”这类低频表单才允许折叠，其余块始终展开，保证一屏能看到运行态。
		function Block(props) {
			const { t, title, right, children, span, height, maxHeight, bodyStyle, collapsible, defaultOpen, stacked } = props;
			const [open, setOpen] = useState(defaultOpen === undefined ? true : Boolean(defaultOpen));
			const expanded = !collapsible || open;
			// 停靠形态下块是竖着排的：宽度必须由容器决定（flex-basis 在 column 方向上是高度，
			// 写 380px 会让每个块凭空占 380px 高）。
			const width = stacked
				? { flex: "0 0 auto", width: "100%" }
				: span === "full"
					? { flexBasis: "100%" }
					: span === "wide"
						? { flexBasis: "720px" }
						: {};
			return h(
				"section",
				{ style: { ...S.block, ...width, ...(maxHeight ? { maxHeight, alignSelf: "flex-start" } : {}) } },
				h(
					"div",
					{ style: S.blockHead },
					h("span", { style: S.blockTitle }, title),
					h("span", { style: { flex: "1 1 auto" } }),
					right || null,
					collapsible
						? h(
								"button",
								{
									type: "button",
									style: { ...btn("ghost", "sm"), padding: "1px 6px" },
									"aria-expanded": expanded ? "true" : "false",
									onClick: () => setOpen((value) => !value),
								},
								expanded ? t("block.less") : t("block.more"),
							)
						: null,
				),
				expanded ? h("div", { style: { ...S.blockBody, ...(height ? { height } : {}), ...(bodyStyle || {}) } }, children) : null,
			);
		}

		// ------------------------------------------------------------ 改动文件
		// 宿主没有独立“文件改动”事件时，files 活动项就是最接近事实的来源；
		// 同一条路径出现多次只保留聚合结果，比逐条刷屏更容易看出 AI 在动哪块代码。
		// ------------------------------------------------------------ 项目地图
		// 「项目可视化」的主视图：一张浅目录树 + 改动标记。
		// 为什么不给满屏文件树：用户要看的是「这个项目由哪些部分组成、现在哪里在动」，
		// 不是浏览文件。所以只读两层、跳过依赖目录、把改动直接标在行上。
// 懒加载的目录树：一个文件夹第一次展开时才去拉它自己那一层，
		// 所以几万文件的工程也不会一次性读进来；每层的条数上限由宿主决定。
		function useLazyTree(rootPath) {
			const [state, setState] = useState({ entries: [], cache: {}, loading: {}, error: "" });
			// 已读过的目录、正在读的目录放 ref：判断“要不要发请求”要看最新值，
			// 而 setState 的 updater 里发请求会被 React 严格模式重复调用。
			const cacheRef = useRef({});
			const loadingRef = useRef({});
			const rootRef = useRef("");

			const put = useCallback((dir, entries, message) => {
				cacheRef.current = { ...cacheRef.current, [dir]: entries };
				loadingRef.current = { ...loadingRef.current, [dir]: false };
				setState((prev) => ({
					entries: dir === rootRef.current ? entries : prev.entries,
					cache: { ...prev.cache, [dir]: entries },
					loading: { ...prev.loading, [dir]: false },
					error: message || prev.error,
				}));
			}, []);

			const load = useCallback(
				(dir) => {
					if (!dir || cacheRef.current[dir] || loadingRef.current[dir]) return;
					loadingRef.current = { ...loadingRef.current, [dir]: true };
					setState((prev) => ({ ...prev, loading: { ...prev.loading, [dir]: true } }));
					api(`/tree?path=${encodeURIComponent(dir)}&depth=1`)
						.then((result) => {
							const list = result && result.tree && Array.isArray(result.tree.entries) ? result.tree.entries : [];
							put(dir, list, "");
						})
						.catch((failure) => {
							const message = String(failure && failure.message ? failure.message : failure);
							put(dir, [], message);
						});
				},
				[put],
			);

			useEffect(() => {
				rootRef.current = rootPath;
				cacheRef.current = {};
				loadingRef.current = {};
				setState({ entries: [], cache: {}, loading: {}, error: "" });
				if (rootPath) load(rootPath);
			}, [rootPath, load]);

			return { entries: state.entries, cache: state.cache, loading: state.loading, error: state.error, load };
		}

		// 这棵树里哪几个文件夹能启动：宿主 /scan 只探不存，按归一化路径索引。
		// 换工作区才重查一次——同一棵树里点文件夹不需要再问宿主。
		function useRunnable(dir) {
			const [map, setMap] = useState({});
			useEffect(() => {
				let alive = true;
				if (!dir) {
					setMap({});
					return () => {
						alive = false;
					};
				}
				api(`/scan?path=${encodeURIComponent(dir)}`)
					.then((result) => {
						if (!alive) return;
						const list = result && Array.isArray(result.runnable) ? result.runnable : [];
						const next = {};
						for (const item of list) next[normalizePath(item.path)] = item;
						// 根目录自己也放一份：没有登记成项目时，运行配置靠它显示识别结果。
						const rootKey = normalizePath(dir);
						if (result && result.detected) next[rootKey] = { path: dir, ...result.detected };
						setMap(next);
					})
					.catch(() => {
						// 普查失败就当“没有可启动的”，不要因此挡住文件树。
						if (alive) setMap({});
					});
				return () => {
					alive = false;
				};
			}, [dir]);
			return map;
		}

		// 单个文件夹的探测结果：不写盘、不建记录。
		// 为什么需要它：会话进到子目录（比如 water_service/yshop-mall）时，那里可能还没有
		// 项目记录，但用户要看这个目录的仓库、分支和发布线索——现探一次就够了。
		function useInspect(dir) {
			const [detected, setDetected] = useState(null);
			useEffect(() => {
				let alive = true;
				if (!dir) {
					setDetected(null);
					return () => {
						alive = false;
					};
				}
				api(`/inspect?path=${encodeURIComponent(dir)}`)
					.then((result) => {
						if (alive) setDetected((result && result.detected) || null);
					})
					.catch(() => {
						if (alive) setDetected(null);
					});
				return () => {
					alive = false;
				};
			}, [dir]);
			return detected;
		}

		const FILE_RULES = [
			{ kind: "code", color: "var(--dsw-alias-brand-primary, #2f5d50)", match: /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rs|go|java|kt|kts|cs|cpp|cc|c|h|hpp|swift|php|rb|lua|dart|scala|clj|ex|exs)$/i },
			{ kind: "style", color: "var(--dsw-alias-state-warn-primary, #b4762c)", match: /\.(css|scss|sass|less|styl|stylus)$/i },
			{ kind: "config", color: "var(--dsw-alias-label-tertiary, #8a8f8c)", match: /\.(json|jsonc|json5|ya?ml|toml|ini|cfg|conf|env|lock|props|plist)$/i },
			{ kind: "doc", color: "var(--dsw-alias-label-tertiary, #8a8f8c)", match: /\.(md|mdx|txt|rst|adoc|org|pdf|docx?)$/i },
			{ kind: "image", color: "var(--dsw-alias-state-business-primary, #4a6fa5)", match: /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|tiff?)$/i },
			{ kind: "shell", color: "var(--dsw-alias-state-success-primary, #3f7a5a)", match: /\.(sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/i },
			{ kind: "data", color: "var(--dsw-alias-state-success-primary, #3f7a5a)", match: /\.(csv|tsv|xlsx?|db|sqlite3?|parquet|ndjson|jsonl)$/i },
		];

		function fileKindOf(name) {
			const value = String(name || "");
			for (const rule of FILE_RULES) {
				if (rule.match.test(value)) return rule;
			}
			// 没扩展名的常见特例：Dockerfile / Makefile / .gitignore 之类
			if (/^([Dd]ockerfile|[Mm]akefile|LICENSE|\.gitignore|\.gitattributes|\.npmrc|\.editorconfig)$/.test(value)) {
				return { kind: "config", color: "var(--dsw-alias-label-tertiary, #8a8f8c)" };
			}
			return { kind: "text", color: "var(--dsw-alias-border-l2, #c9cdc9)" };
		}

		// 图标是内联 SVG：14×14、stroke=currentColor，跟着主题走，不引第三方图标库。
		function FileIcon(props) {
			const { kind, color, size } = props;
			const side = size || 13;
			const paths = {
				code: ["M5.5 4 3 7l2.5 3", "M8.5 4 11 7l-2.5 3"],
				style: ["M5 3.5v7", "M9 3.5v7", "M3.5 5.5h7", "M3.5 8.5h7"],
				config: ["M2.5 4.5h9", "M2.5 7h9", "M2.5 9.5h6"],
				doc: ["M4 2.5h5l3 3v6H4z", "M7.5 5.5h3", "M5.5 8h5"],
				image: ["M2.5 11.5l3-3 2 2 2-2 4 4z", "M5.5 5.5a1 1 0 1 1 0 .01"],
				shell: ["M4 5l2.5 2L4 9", "M7.5 9.5h4"],
				data: ["M3 4.5c0-.9 1.8-1.5 4-1.5s4 .6 4 1.5-1.8 1.5-4 1.5-4-.6-4-1.5z", "M3 4.5v6c0 .9 1.8 1.5 4 1.5s4-.6 4-1.5v-6"],
				text: ["M3 4h8", "M3 7h6", "M3 10h7"],
			};
			const strokes = paths[kind] || paths.text;
			return h(
				"svg",
				{
					width: side,
					height: side,
					viewBox: "0 0 14 14",
					fill: "none",
					stroke: color || "currentColor",
					strokeWidth: 1.25,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					focusable: "false",
					style: { flex: "0 0 auto" },
				},
				strokes.map((d, index) => h("path", { key: index, d })),
			);
		}


// 文件区：一个文件夹就是一个项目。左边选项目，右边看它的文件，
		// 子文件夹点一次才去读一层，所以可以一直往下展开。
		function FileTreeBlock(props) {
			const { t, project, activity, compact, onPickFile, servers, runnable, pending, onStartPath, onStopPath, selectedPath, onSelectPath } = props;
			const projectPath = project ? project.path : "";
			const tree = useLazyTree(projectPath);
			// 「已展开」集合：默认全收起，新读出来的目录也自动是收起的。
			const [expanded, setExpanded] = useState({});
			useEffect(() => {
				setExpanded({});
			}, [projectPath]);

			const norm = (value) => String(value || "").replace(/\\/g, "/").toLowerCase();
			const root = norm(projectPath).replace(/\/+$/, "");
			const relOf = (target) => {
				const full = norm(target);
				return root && full.startsWith(root + "/") ? full.slice(root.length + 1) : full;
			};

			// 改动索引：把活动流里的路径归一成「相对项目根」，反斜杠/大小写差异不会漏标。
			const changed = useMemo(() => {
				const map = new Map();
				for (const item of activity) {
					if (!item || item.kind !== "files" || !Array.isArray(item.files)) continue;
					for (const file of item.files) {
						const rel = relOf(file && file.path);
						if (!rel) continue;
						const entry = map.get(rel) || { added: 0, deleted: 0 };
						entry.added += Number(file.added) || 0;
						entry.deleted += Number(file.deleted) || 0;
						map.set(rel, entry);
					}
				}
				return map;
			}, [activity, projectPath]);

			// 文件名搜索：始终覆盖整棵树（文件块标题就是项目根）。
			// 不跟选中目录走：会话可能停在某个子目录，用户看不到选中态，
			// 搜索被悄悄收窄后只会得到「没有匹配的文件」，看起来像坏了。
			const searchRoot = projectPath;
			const [query, setQuery] = useState("");
			const [found, setFound] = useState(null);
			const [searching, setSearching] = useState(false);
			const [searchError, setSearchError] = useState("");
			const [activeHit, setActiveHit] = useState(0);
			useEffect(() => {
				const text = query.trim();
				if (!text) {
					setFound(null);
					setSearching(false);
					setSearchError("");
					return undefined;
				}
				setSearching(true);
				// 上一轮的命中属于上一个查询词，先清掉；否则新词要等 200ms，
				// 这段时间会显示一批对不上的旧结果。
				setFound(null);
				let alive = true;
				// 200ms 防抖：逐字打字时别把每个前缀都打成一次目录遍历。
				const timer = setTimeout(() => {
					api(`/find?path=${encodeURIComponent(searchRoot)}&q=${encodeURIComponent(text)}&limit=40`)
						.then((data) => {
							if (!alive) return;
							setFound(Array.isArray(data && data.items) ? data.items : []);
							setActiveHit(0);
						})
						.catch((failure) => {
							if (!alive) return;
							setFound([]);
							setSearchError(String((failure && failure.message) || failure));
						})
						.finally(() => {
							if (alive) setSearching(false);
						});
				}, 200);
				return () => {
					alive = false;
					clearTimeout(timer);
				};
			}, [query, searchRoot]);

			if (!projectPath) return h("div", { style: muted }, t("files.noProject"));
			if (tree.error && tree.entries.length === 0) return h("div", { style: { ...muted, color: C.warn } }, `${t("files.error")}：${tree.error}`);
			if (tree.entries.length === 0) return h("div", { style: muted }, tree.loading[projectPath] ? t("files.loading") : t("files.empty"));

			const rows = [];
			const walk = (list, depth) => {
				for (const node of list) {
					const rel = relOf(node.path);
					rows.push({ node, depth, rel, hit: changed.get(rel) });
					if (node.dir && expanded[rel]) walk(tree.cache[node.path] || [], depth + 1);
				}
			};
			walk(tree.entries, 0);

			const toggle = (row) => {
				const { node, rel } = row;
				if (!node.dir) {
					// 点文件不在这里展开，直接交给宿主的「文件」页签（图片/PDF/Office 都由它渲染）。
					if (onPickFile) onPickFile(node.path);
					return;
				}
				const open = !expanded[rel];
				setExpanded((prev) => ({ ...prev, [rel]: open }));
				if (open) tree.load(node.path);
			};

			// 结果行只做一件事：把文件交给宿主打开。打开后清空查询，回到树。
			const pickHit = (hit) => {
				if (!hit) return;
				if (onPickFile) onPickFile(hit.path);
				setQuery("");
			};
			const searchKey = (event) => {
				if (!event) return;
				if (event.key === "Escape") {
					// 搜索框里的 Esc 只清搜索词；不拦下来会继续冒泡，把工作台/抽屉一起关掉。
					event.preventDefault();
					event.stopPropagation();
					setQuery("");
					return;
				}
				if (!found || found.length === 0) return;
				if (event.key === "ArrowDown") {
					event.preventDefault();
					setActiveHit((index) => Math.min(index + 1, found.length - 1));
					return;
				}
				if (event.key === "ArrowUp") {
					event.preventDefault();
					setActiveHit((index) => Math.max(index - 1, 0));
					return;
				}
				if (event.key === "Enter") {
					event.preventDefault();
					pickHit(found[Math.min(activeHit, found.length - 1)]);
				}
			};
			const searchBar = h(
				"div",
				{ style: { display: "flex", alignItems: "center", gap: 6, flex: "0 0 auto", minWidth: 0 } },
				h(
					"span",
					{ style: { display: "inline-flex", flex: "0 0 auto" } },
					h(
						"svg",
						{ width: 12, height: 12, viewBox: "0 0 16 16", fill: "none", stroke: C.label3, strokeWidth: 1.6, strokeLinecap: "round" },
						h("circle", { cx: 7, cy: 7, r: 4.5 }),
						h("path", { d: "M10.5 10.5 14 14" }),
					),
				),
				h(TextInput, {
					value: query,
					placeholder: t("files.search"),
					title: searchRoot,
					spellCheck: false,
					autoComplete: "off",
					"aria-label": t("files.search"),
					onChange: (event) => setQuery(event.target.value),
					onKeyDown: searchKey,
					style: { flex: "1 1 0%", width: "auto", minWidth: 0, minHeight: 24, height: 24, padding: "3px 7px", fontSize: 11.5 },
				}),
				query
					? h(
							"button",
							{
								type: "button",
								title: t("files.clearSearch"),
								"aria-label": t("files.clearSearch"),
								onClick: () => setQuery(""),
								style: { ...btn("ghost", "sm"), flex: "0 0 auto", width: 20, height: 20, padding: 0 },
							},
							"×",
						)
					: null,
			);

			const searchPane = h(
				"div",
				{ style: { flex: "1 1 auto", minWidth: 0, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: 1 } },
				searchError ? h("div", { style: { ...muted, color: C.warn } }, `${t("files.searchError")}：${searchError}`) : null,
				!searchError && (searching || !found) ? h("div", { style: muted }, t("files.searching")) : null,
				!searchError && !searching && found && found.length === 0 ? h("div", { style: muted }, t("files.noMatch")) : null,
				(found || []).map((hit, index) => {
					const rel = String(hit.rel || hit.path || "").replace(/\\/g, "/");
					const cut = rel.lastIndexOf("/");
					const parent = cut > 0 ? rel.slice(0, cut) : "";
					const name = hit.name || rel.slice(cut + 1);
					const kind = fileKindOf(name);
					return h(
						"div",
						{
							key: hit.path || rel,
							title: hit.path || rel,
							onClick: () => pickHit(hit),
							onMouseEnter: () => setActiveHit(index),
							style: {
								display: "flex",
								alignItems: "center",
								gap: 6,
								padding: "3px 5px",
								borderRadius: 5,
								cursor: "pointer",
								minWidth: 0,
								background: index === activeHit ? C.bg3 : "transparent",
							},
						},
						h(FileIcon, { kind: kind.kind, color: kind.color }),
						h(
							"span",
							{ style: { flex: "0 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: C.mono, fontSize: 11.5, color: C.label1 } },
							name,
						),
						parent
							? h(
									"span",
									{ style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "right", fontSize: 10.5, color: C.label3 } },
									parent,
								)
							: null,
					);
				}),
			);

			const treePane = h(
				"div",
				{
					style: {
						flex: "1 1 auto",
						minWidth: 0,
						minHeight: 0,
						// 停靠栏里父级已经定了高度，这里直接填满（再卡一次 maxHeight 会在块尾留白）。
						maxHeight: compact ? "none" : 300,
						overflowY: "auto",
						display: "flex",
						flexDirection: "column",
						gap: 1,
					},
				},
				rows.map((row, index) => {
					const { node, depth, rel, hit } = row;
					const isOpen = Boolean(expanded[rel]);
					const kind = node.dir ? null : fileKindOf(node.name);
					const pendingLoad = node.dir && isOpen && !tree.cache[node.path];
					// 这一行能不能启动：/scan 一次普查给出的结论；跑起来了就换成停止按钮。
					const canRun = Boolean(node.dir && runnable && runnable[normalizePath(node.path)]);
					const running = canRun ? (servers || []).find((entry) => entry.path && normalizePath(entry.path) === normalizePath(node.path)) : null;
					// 安装依赖也算“活着”：此时按钮应该是“停止”，否则用户会反复点启动。
					const live = Boolean(running && (running.status === "starting" || running.status === "running" || running.status === "installing"));
					const rowPending = Boolean(pending && pending[normalizePath(node.path)]);
					// 选中态：这个文件夹就是会话当前的工作目录。
					const isSelected = Boolean(selectedPath && normalizePath(selectedPath) === normalizePath(node.path));
					return h(
						"div",
						{
							key: `${rel}-${index}`,
							title: node.path,
							onClick: () => {
								// 点文件夹 = 选中它（把会话目录切过去）+ 展开；点文件交给宿主的文件页签。
								if (node.dir && onSelectPath) onSelectPath(node.path);
								toggle(row);
							},
							style: {
								display: "flex",
								alignItems: "center",
								gap: 6,
								paddingLeft: 4 + depth * 13,
								paddingTop: 2,
								paddingBottom: 2,
								borderRadius: 5,
								cursor: "pointer",
								background: isSelected
									? "color-mix(in srgb, var(--dsw-alias-brand-primary, #2f5d50) 16%, transparent)"
									: hit
										? "color-mix(in srgb, var(--dsw-alias-brand-primary, #2f5d50) 7%, transparent)"
										: "transparent",
								boxShadow: isSelected ? `inset 2px 0 0 ${C.brand}` : "none",
								minWidth: 0,
							},
						},
						h("span", { style: { flex: "0 0 auto", width: 8, color: C.label3, fontSize: 9 } }, node.dir ? (isOpen ? "▾" : "▸") : ""),
						node.dir ? h("span", { style: { flex: "0 0 auto", fontSize: 11.5, lineHeight: 1 } }, "📂") : h(FileIcon, { kind: kind.kind, color: kind.color }),
						h(
							"span",
							{
								style: {
									flex: "1 1 auto",
									minWidth: 0,
									overflow: "hidden",
									textOverflow: "ellipsis",
									whiteSpace: "nowrap",
									fontSize: 11.5,
									fontFamily: node.dir ? "inherit" : C.mono,
									color: hit || isSelected ? C.label1 : C.label2,
									fontWeight: node.dir ? 500 : 400,
								},
							},
							node.name,
						),
						pendingLoad ? h("span", { style: { flex: "0 0 auto", fontSize: 10, color: C.label3 } }, "…") : null,
						hit && (hit.added || hit.deleted)
							? h("span", { style: { flex: "0 0 auto", fontFamily: C.mono, fontSize: 10, color: C.label3 } }, `+${hit.added}/-${hit.deleted}`)
							: null,
						hit ? h("span", { style: { flex: "0 0 auto", width: 5, height: 5, borderRadius: 3, background: C.brand } }) : null,
						canRun
							? h(
									"button",
									{
										type: "button",
										disabled: rowPending,
										title: node.path,
										onClick: (event) => {
											// 行本身是「展开/收起」，按钮不能连带触发。
											event.stopPropagation();
											if (live) onStopPath && onStopPath(node.path);
											else onStartPath && onStartPath(node.path);
										},
										style: { ...btn(live ? "ghost" : "secondary", "sm"), flex: "0 0 auto", height: 19, padding: "0 5px", fontSize: 10.5 },
									},
									rowPending
										? h("span", { style: { display: "inline-flex", alignItems: "center", justifyContent: "center" } }, h(Spinner, { size: 10, color: C.label2 }))
										: live
											? t("action.stop")
											: running
												? t("action.restart")
												: t("action.start"),
								)
							: null,
					);
				}),
			);

			const touched = changed.size;
			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 6, minWidth: 0, minHeight: 0, flex: "1 1 auto" } },
				searchBar,
				touched && !query.trim() ? h("div", { style: { ...muted, flex: "0 0 auto" } }, `${touched} ${t("files.changed")}`) : null,
				query.trim() ? searchPane : treePane,
			);
		}

		const normalizePath = (value) => String(value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

		const projectName = (item) => {
			if (!item) return "";
			if (item.detected && item.detected.folderName) return item.detected.folderName;
			const parts = String(item.path || "").split(/[\\/]/).filter(Boolean);
			return parts.length ? parts[parts.length - 1] : item.name || item.path || "";
		};

		// 整个工作区就是一棵树：没有「项目列表」，也没有「新建」。
		// 树上认得出启动命令的文件夹，行尾直接给一个启动/停止按钮。
		function FilesBlock(props) {
			const { t, dir, selectedPath, onSelectPath, activity, servers, runnable, pending, onStartPath, onStopPath, onPickFile } = props;
			if (!dir) return h("div", { style: muted }, t("follow.none"));
			return h(FileTreeBlock, {
				t,
				project: { path: dir },
				selectedPath,
				onSelectPath,
				activity,
				compact: true,
				onPickFile,
				servers,
				runnable,
				pending,
				onStartPath,
				onStopPath,
			});
		}


		function LogPane(props) {
			const { logs, empty, t, fill } = props;
			const boxRef = useRef(null);
			useEffect(() => {
				const node = boxRef.current;
				if (node) node.scrollTop = node.scrollHeight;
			}, [logs.length]);
			if (!logs || logs.length === 0) return h("div", { style: fill ? { ...muted, flex: "1 1 auto" } : muted }, empty);
			return h(
				"div",
				{
					ref: boxRef,
					style: {
						...(fill ? { flex: "1 1 auto", minHeight: 0 } : { maxHeight: 220 }),
						overflowY: "auto",
						background: C.bg3,
						border: `1px solid ${C.border1}`,
						borderRadius: C.rSm,
						padding: "8px 10px",
						fontFamily: C.mono,
						fontSize: 11,
						lineHeight: 1.7,
						color: C.label2,
						whiteSpace: "pre-wrap",
						wordBreak: "break-all",
					},
				},
				logs.map((line, index) => h("div", { key: index }, line.text)),
			);
		}

		// ------------------------------------------------------------ 预览
// 运行与预览的「网页」半边。
		// 地址、加载中的地址、刷新计数都按服务分开存在 PreviewTile 里：
		// 之前把地址存在这个组件内部，切页签时它已经非空就不肯更新，
		// 结果页签换了、地址栏还是上一个项目的，iframe 也就不动。
		function defaultUrlOf(entry) {
			if (!entry) return "";
			if (entry.url) return entry.url;
			const port = entry.port || 0;
			return port ? `http://127.0.0.1:${port}/` : "";
		}

		function BrowserPane(props) {
			const { t, address, src, nonce, onAddress, onCommit } = props;
			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 8, height: "100%", minHeight: 0 } },
				h(
					"div",
					{ style: { display: "flex", gap: 8, alignItems: "center", flex: "0 0 auto" } },
					h(TextInput, {
						value: address,
						spellCheck: false,
						placeholder: "http://127.0.0.1:5173/",
						onChange: (event) => onAddress(event.target.value),
						// 回车才算「去这个地址」：边打字边跳转会让 iframe 反复加载空白页。
						onKeyDown: (event) => {
							if (event.key === "Enter") onCommit();
						},
						style: { fontFamily: C.mono, fontSize: 12 },
					}),
					h("button", { type: "button", style: btn("secondary", "sm"), onClick: onCommit }, t("action.refresh")),
					src
						? h(
								"a",
								{
									href: src,
									target: "_blank",
									rel: "noreferrer",
									style: { ...btn("ghost", "sm"), textDecoration: "none", display: "inline-flex", alignItems: "center" },
								},
								t("action.openExternal"),
							)
						: null,
				),
				src
					? h("iframe", {
							key: `${src}#${nonce}`,
							src,
							title: t("preview.title"),
							style: {
								flex: "1 1 auto",
								width: "100%",
								minHeight: 0,
								border: `1px solid ${C.border2}`,
								borderRadius: C.rMd,
								background: "#fff",
							},
						})
					: h(
							"div",
							{ style: { ...card, display: "flex", alignItems: "center", justifyContent: "center", minHeight: 200 } },
							h("div", { style: muted }, t("preview.empty")),
						),
			);
		}

		function formatTime(value) {
			const date = new Date(value || Date.now());
			const pad = (n) => String(n).padStart(2, "0");
			return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
		}

		// ------------------------------------------------------------ 发布
		const TARGET_TYPE_OPTIONS = ['wsl-deploy', 'ssh-deploy', 'jenkins', 'hbuilder'];

function Ship(props) {
			const { onOpenSettings, t, project, onPublish, onDeploy, onAskAi, onGitAction, gitRun, gitBusy, busy, results, builds, jobs, deploys, snapshots, onRollback, rollbackBusy, onRefresh } = props;
			// 会话目录可能还没登记成项目（用户的文件夹里没有可跑的东西时就这样），
			// 这时发布块一律按「没配置」显示，不能拿 null 去取字段。
			const host = project || {};
			const detected = host.detected || {};
			const git = detected.git || {};
			// 探测出来的发布线索：Jenkinsfile 能推出任务名，compose/Dockerfile 能推出部署命令，
			// uni-app 的 build:app 脚本能推出打包命令。用户自己填的值优先。
			const pub = detected.publish || {};
			// 最近的 Jenkins 构建：优先同路径的那条，否则取全局最新的一条（单项目时就是它）。
			const allBuilds = Array.isArray(builds) ? builds : [];
			const myBuild =
				allBuilds.find((item) => item && host.path && String(item.path || "").toLowerCase() === String(host.path).toLowerCase()) ||
				allBuilds[0] ||
				null;
			// 构建状态是后台跟出来的，比「上次点击的结果」更新，优先显示它。
			const buildMeta = myBuild
				? myBuild.status === "success"
					? `${myBuild.detail || "SUCCESS"}`
					: myBuild.status === "building"
						? `${t("build.building")}${myBuild.buildNumber ? " #" + myBuild.buildNumber : ""}`
						: myBuild.status === "queued"
							? t("build.queued")
							: `${myBuild.detail || myBuild.status}`
				: "";
			// 配了部署目标就按目标渲染（env · 名字），没配就是原来的四个通道。
			// 目标里留空的字段回落到项目级配置，所以一行只写差异也能跑。
			const pick = (target, key) => (target && target[key]) || host[key] || "";
			const targetReady = (tg) => {
				if (tg.type === "jenkins") return Boolean(pick(tg, "jenkinsUrl") || pub.jenkinsUrl) && Boolean(pick(tg, "jenkinsJob") || pub.jenkinsJob);
				if (tg.type === "ssh-deploy") return Boolean(pick(tg, "sshHost")) && Boolean(tg.command || host.sshCommand || pub.deployCommand);
				if (tg.type === "hbuilder") return Boolean(tg.command || host.hbuilderCommand || pub.hbuilderCommand);
				return Boolean(tg.command || host.deployCommand || pub.deployCommand);
			};
			// 一行只写「这是什么 + 上次结果」：部署脚本动辄几百上千字符，
			// 铺在这一行只会变成一条看不懂的截断文本，要改去设置抽屉。
			const targetMeta = (tg) => {
				const label = t("target." + tg.type) || tg.type;
				const last = (Array.isArray(deploys) ? deploys : []).find(
					(item) => item && item.targetId && item.targetId === tg.id,
				);
				const detail = last ? String(last.detail || last.status || "").split("\n")[0] : "";
				return detail ? `${label} · ${detail}` : label;
			};
			// 悬停仍能看到完整命令（title）：确认这条目标到底跑什么用。
			const targetCommand = (tg) => {
				if (tg.type === "jenkins") return pick(tg, "jenkinsJob") || pub.jenkinsJob || "";
				if (tg.type === "ssh-deploy") {
					const sshHost = pick(tg, "sshHost");
					const where = sshHost ? (pick(tg, "sshUser") ? pick(tg, "sshUser") + "@" : "") + sshHost : "";
					return tg.command ? where + "\n" + tg.command : where;
				}
				return tg.command || host.deployCommand || pub.deployCommand || "";
			};
			const targetItems = (Array.isArray(host.targets) ? host.targets : []).map((tg) => ({
				key: tg.id,
				title: (tg.env || "dev") + " · " + (tg.name || t("target." + tg.type)),
				ready: targetReady(tg),
				meta: targetMeta(tg),
				command: targetCommand(tg),
			}));

			const items = [
				{
					key: "jenkins",
					title: t("ship.jenkins"),
					ready: Boolean(host.jenkinsUrl || pub.jenkinsUrl) && Boolean(host.jenkinsJob || pub.jenkinsJob),
					meta: buildMeta || host.jenkinsJob || pub.jenkinsJob || "",
					tone: myBuild && myBuild.status === "failure" ? "error" : myBuild && myBuild.status === "success" ? "ok" : "",
				},
				{
					// 远程部署走 ssh：内网/云主机都是这条路，WSL 那条只对本机有效。
					key: "ssh-deploy",
					title: t("ship.ssh"),
					ready: Boolean(host.sshHost) && Boolean(host.sshCommand || pub.deployCommand),
					meta: host.sshHost ? `${host.sshUser ? host.sshUser + "@" : ""}${host.sshHost}` : "",
					command: host.sshCommand || "",
				},
				{
					key: "wsl-deploy",
					title: t("ship.wsl"),
					ready: Boolean(host.deployCommand || pub.deployCommand),
					meta: t("ship.wsl"),
					command: host.deployCommand || pub.deployCommand || "",
				},
				{
					key: "hbuilder",
					title: t("ship.hbuilder"),
					ready: Boolean(host.hbuilderCommand || pub.hbuilderCommand),
					meta: t("ship.hbuilder"),
					command: host.hbuilderCommand || pub.hbuilderCommand || "",
				},
			];

			// 只列能跑的目标：四个都没配时不再是四行「未配置」，收成一条去设置。
			// 配好一个就显示一个，避免死通道占发布块的高度。
			const targetRows = (targetItems.length ? targetItems : items).filter((item) => item.ready);

			// 默认「构建再部署」：部署的输入就是构建产物，先构建是更安全的默认。
			// 需要跳过（比如只触发远端 Jenkins 构建、或产物已经好了）就在这里关掉。
			const [skipBuild, setSkipBuild] = useState(false);
			const localBuild =
				(Array.isArray(jobs) ? jobs : []).find(
					(item) => item && host.path && normalizePath(item.path || "") === normalizePath(host.path),
				) || null;
			const lastDeploy =
				(Array.isArray(deploys) ? deploys : []).find(
					(item) => item && host.path && normalizePath(item.path || "") === normalizePath(host.path),
				) || null;
			const runTarget = (key) => {
				if (onDeploy) onDeploy(key, { skipBuild });
				else onPublish(key);
			};

// Git 行：提交交给 AI（读 diff 写信息），推送/拉取走后端 Windows git。
			// 只把意图说清楚，具体命令由 AI 自己决定；没有仓库时不摆按钮，只留手动配置入口。
			const [gitFormOpen, setGitFormOpen] = useState(false);
			const [gitRemoteValue, setGitRemoteValue] = useState("");
			const [gitSaving, setGitSaving] = useState(false);
			const [gitError, setGitError] = useState("");
			const openGitRemote = () => {
				setGitRemoteValue(git.remote || "");
				setGitError("");
				setGitFormOpen(true);
			};
			const saveGitRemote = async () => {
				const value = gitRemoteValue.trim();
				if (!value || gitSaving) return;
				setGitSaving(true);
				setGitError("");
				try {
					await post("/git", { path: host.path, remote: value });
					setGitFormOpen(false);
					if (onRefresh) await onRefresh();
				} catch (error) {
					setGitError(String((error && error.message) || error));
				} finally {
					setGitSaving(false);
				}
			};
			const gitActions = [];
			// 没有仓库时提交/推送/拉取都没有意义，按钮整个不画；有仓库没远端时只留提交。
			if (git.isRepo) gitActions.push("commit");
			if (git.isRepo && git.remote) gitActions.push("push", "pull");
			// 一次只允许一个 Git 操作：动作进行中（gitBusy）或正在保存远端（gitSaving）时，
			// 提交/推送/拉取/改地址全部锁住；只靠 disabled 不够，askGit 里还有同步 ref 兜底。
			const gitLocked = Boolean(gitBusy) || gitSaving;
			const gitRow = h(
				"div",
				{ key: "git", style: { display: "flex", alignItems: "center", gap: 6, padding: "4px 2px 7px", flexWrap: "wrap" } },
				h("span", { style: { flex: "0 0 auto", fontSize: 12.5, fontWeight: 500, color: C.label1 } }, t("git.title")),
				h(
					"span",
					{
						style: {
							flex: "1 1 auto",
							minWidth: 0,
							fontFamily: C.mono,
							fontSize: 11,
							color: C.label3,
							whiteSpace: "nowrap",
							overflow: "hidden",
							textOverflow: "ellipsis",
						},
						title: git.remote || "",
					},
					git.isRepo ? `${git.branch || "main"}${git.remote ? " · " + git.remote : ""}` : t("detect.noRepo"),
				),
				gitActions.map((kind) => {
					// 每个按钮自己有进行中态：点下去后显示「提交中/推送中/拉取中」+ 转圈，
					// 其余动作在被这一个占住期间全部禁用，直到会话这一轮结束。
					// disabled 之外还要显式压暗并换 not-allowed：自定义按钮颜色会盖掉浏览器
					// 原生的禁用样式，不压暗的话用户会以为还能点（实际点击已拦住）。
					const running = gitRun === kind;
					const blocked = Boolean(gitRun) && !running;
					const disabled = gitLocked;
					const baseStyle = running
						? { ...btn("primary", "sm"), display: "inline-flex", alignItems: "center", gap: 4 }
						: btn("secondary", "sm");
					return h(
						"button",
						{
							key: kind,
							type: "button",
							style: {
								...baseStyle,
								opacity: disabled && !running ? 0.5 : 1,
								cursor: disabled ? "not-allowed" : "pointer",
							},
							disabled,
							title: blocked ? t("git.waiting") : "",
							onClick: () => (kind === "commit" || !onGitAction ? onAskAi(kind) : onGitAction(kind)),
						},
						running ? h(Spinner, { size: 11 }) : null,
						running ? t("git." + kind + "Running") : t("git." + kind),
					);
				}),
				h(
					"button",
					{
						key: "config",
						type: "button",
						style: {
							...btn("ghost", "sm"),
							opacity: gitLocked ? 0.5 : 1,
							cursor: gitLocked ? "not-allowed" : "pointer",
						},
						disabled: gitLocked,
						title: gitLocked ? t("git.waiting") : "",
						onClick: openGitRemote,
					},
					git.remote ? t("git.change") : t("git.config"),
				),
			);

			const gitForm = gitFormOpen
				? h(
						"div",
						{
							key: "git-form",
							style: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: "0 2px 7px" },
						},
						h(TextInput, {
							value: gitRemoteValue,
							placeholder: "https://… 或 git@…",
							autoFocus: true,
							onChange: (event) => {
								setGitRemoteValue(event.target.value);
								setGitError("");
							},
							onKeyDown: (event) => {
								if (event.key === "Enter") saveGitRemote();
								else if (event.key === "Escape") setGitFormOpen(false);
							},
							style: { flex: "1 1 180px", minWidth: 120, height: 24, fontSize: 11 },
						}),
						h(
							"button",
							{
								type: "button",
								style: {
									...btn("primary", "sm"),
									opacity: gitLocked || !gitRemoteValue.trim() ? 0.5 : 1,
									cursor: gitLocked || !gitRemoteValue.trim() ? "not-allowed" : "pointer",
								},
								disabled: gitLocked || !gitRemoteValue.trim(),
								onClick: saveGitRemote,
							},
							t("action.save"),
						),
						h(
							"button",
							{
								type: "button",
								style: btn("ghost", "sm"),
								disabled: gitSaving,
								onClick: () => setGitFormOpen(false),
							},
							t("action.cancel"),
						),
						gitError ? h("span", { style: { flex: "1 1 100%", fontSize: 10.5, color: C.error } }, gitError) : null,
					)
				: null;

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column" } },
				gitRow,
				gitForm,
				h(
					"div",
					{
						key: "deploybar",
						style: {
							display: "flex",
							alignItems: "center",
							gap: 8,
							padding: "6px 2px",
							borderTop: `1px solid ${C.border1}`,
							flexWrap: "wrap",
						},
					},
					h(
						"label",
						{ style: { display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: C.label2, cursor: "pointer" } },
						h("input", {
							type: "checkbox",
							checked: skipBuild,
							onChange: (event) => setSkipBuild(Boolean(event.currentTarget.checked)),
						}),
						t("deploy.skipBuild"),
					),
					h("div", { style: { flex: "1 1 auto" } }),
					localBuild
						? h(
								"span",
								{
									style: {
										fontFamily: C.mono,
										fontSize: 11,
										color: localBuild.status === "failure" ? C.error : C.label3,
									},
									title: localBuild.output ? String(localBuild.output).split("\n").slice(-4).join("\n") : "",
								},
								localBuild.status === "running"
									? t("build.running")
									: localBuild.status === "success"
										? `${t("build.done")} ${Math.max(1, Math.round((localBuild.duration || 0) / 1000))}s`
										: `${t("build.failed")}${localBuild.exitCode === null || localBuild.exitCode === undefined ? "" : " (" + localBuild.exitCode + ")"}`,
							)
						: null,
					lastDeploy
						? h(
								"span",
								{
									style: {
										fontFamily: C.mono,
										fontSize: 11,
										color: lastDeploy.status === "failure" ? C.error : C.label3,
										maxWidth: 220,
										whiteSpace: "nowrap",
										overflow: "hidden",
										textOverflow: "ellipsis",
									},
									title: lastDeploy.output || lastDeploy.detail || "",
								},
								`${t("deploy.last")} ${lastDeploy.detail || lastDeploy.status}`,
							)
						: null,
						onOpenSettings
							? h(
									"button",
									{ type: "button", onClick: onOpenSettings, style: btn("ghost", "sm") },
									t("block.settings"),
								)
							: null,
				),
				snapshots && snapshots.length
					? h(
							"div",
							{
								key: "snapshots",
								style: {
									display: "flex",
									alignItems: "center",
									gap: 8,
									padding: "7px 2px",
									borderTop: `1px solid ${C.border1}`,
								},
							},
							h("span", { style: { flex: "0 0 auto", fontSize: 12.5, fontWeight: 500, color: C.label1 } }, t("snap.title")),
							h(
								"span",
								{
									style: { flex: "1 1 auto", minWidth: 0, fontFamily: C.mono, fontSize: 11, color: C.label3 },
									title: snapshots.map((item) => item.id).join("\n"),
								},
								`${snapshots.length} ${t("snap.count")} · ${formatTime(snapshots[0].at)}`,
							),
							h(
								"button",
								{ type: "button", style: btn("secondary", "sm"), disabled: Boolean(rollbackBusy), onClick: () => onRollback && onRollback() },
								rollbackBusy ? "…" : t("snap.rollback"),
							),
						)
					: null,
				targetRows.length
					? targetRows.map((item, index) => {
					const result = results[item.key];
					const running = busy === item.key;
					const detail = result ? String(result.detail || (result.ok ? "ok" : "failed")).split("\n")[0] : "";
					// 一行一个动作：左边名称、中间是远端/任务名或上一次结果、右边执行键。
					// 之前一个动作一张卡片，块里被放大成四张大卡，既占地方又看不出整体状态。
					return h(
						"div",
						{
							key: item.key,
							style: {
								display: "flex",
								alignItems: "center",
								gap: 8,
								padding: "7px 2px",
								borderTop: index ? `1px solid ${C.border1}` : "none",
								opacity: item.ready ? 1 : 0.62,
							},
						},
						h("span", { style: { flex: "0 0 auto", fontSize: 12.5, fontWeight: 500, color: C.label1 } }, item.title),
						h(
							"span",
							{
								style: {
									flex: "1 1 auto",
									minWidth: 0,
									fontFamily: C.mono,
									fontSize: 11,
									color:
										result && !result.ok
											? C.error
											: item.tone === "error"
												? C.error
												: item.tone === "ok"
													? C.success
													: C.label3,
									whiteSpace: "nowrap",
									overflow: "hidden",
									textOverflow: "ellipsis",
								},
								title: item.command || detail || item.meta || "",
							},
							detail || (item.ready ? item.meta : t("ship.notConfigured")),
						),
						h(
							"button",
							{
								type: "button",
								style: btn(item.ready ? "secondary" : "ghost", "sm"),
								disabled: !item.ready || running,
								onClick: () => runTarget(item.key),
							},
							running ? "…" : t("action.run"),
						),
					);
						})
					: h(
							"div",
							{ style: { borderTop: `1px solid ${C.border1}`, padding: "9px 2px" } },
							h(
								"button",
								{
									type: "button",
									onClick: onOpenSettings || undefined,
									disabled: !onOpenSettings,
									style: {
										display: "flex",
										alignItems: "center",
										gap: 6,
										width: "100%",
										padding: 0,
										border: "none",
										background: "transparent",
										color: C.label2,
										font: "inherit",
										fontSize: 12.5,
										textAlign: "left",
										cursor: onOpenSettings ? "pointer" : "default",
									},
								},
								t("ship.noTargets"),
								onOpenSettings ? h("span", { style: { color: C.label3 } }, `· ${t("block.settings")}`) : null,
							),
						),
			);
		}

		// ------------------------------------------------------------ 设置
		function Settings(props) {
			const { t, project, data, onUpdate, onRemove, onNotify, busy } = props;
			const detected = project.detected || {};
			const git = detected.git || {};

			const [draft, setDraft] = useState(snapshotOf(project));
			const [webhook, setWebhook] = useState((data && data.notify && data.notify.webhook) || "");
			const [enabled, setEnabled] = useState(!(data && data.notify && data.notify.enabled === false));

			// 仅在切换工作区或保存完成（updatedAt 变）时重置草稿：
			// 依赖 [project] 会在每次刷新状态后被新对象触发，把用户正在打的字清掉。
			useEffect(() => setDraft(snapshotOf(project)), [project.id, project.updatedAt]);
			useEffect(() => {
				if (data && data.notify) {
					setWebhook(data.notify.webhook || "");
					setEnabled(data.notify.enabled !== false);
				}
			}, [data]);

			const set = (key) => (event) => setDraft({ ...draft, [key]: event.target.value });

			// 部署目标：同一项目可以有多套（dev/staging/prod），各自一套参数。
			const draftTargets = Array.isArray(draft.targets) ? draft.targets : [];
			const editTarget = (index, patch) =>
				setDraft({
					...draft,
					targets: draftTargets.map((item, at) => (at === index ? { ...item, ...patch } : item)),
				});
			const dropTarget = (index) =>
				setDraft({ ...draft, targets: draftTargets.filter((item, at) => at !== index) });
			const addTarget = () =>
				setDraft({
					...draft,
					targets: [
						...draftTargets,
						{
							id: "tg-" + Date.now().toString(36),
							name: "",
							env: "dev",
							type: "wsl-deploy",
							command: "",
							sshHost: "",
							sshUser: "",
							sshPort: 0,
							sshKeyPath: "",
							jenkinsUrl: "",
							jenkinsJob: "",
							insecure: false,
						},
					],
				});

			const row = (labelKey, key, extra) =>
				h(Field, { label: t(labelKey) }, h(TextInput, { value: draft[key] || "", onChange: set(key), ...(extra || {}) }));

			// 只读事实：给用户看「我现在按什么在跑」，避免他以为自己没填就等于没配置。
			const fact = (label, value, mono) =>
				h(
					"div",
					{ style: { display: "flex", gap: 10, alignItems: "baseline", minWidth: 0 } },
					h("span", { style: { fontSize: 11, color: C.label3, flex: "0 0 64px" } }, label),
					h("span", {
						style: { fontSize: 12, color: value ? C.label1 : C.label3, minWidth: 0, wordBreak: "break-all", ...(mono ? { fontFamily: C.mono } : {}) },
					}, value || t("detect.none")),
				);

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 14, maxWidth: 880 } },
				h(
					"div",
					{ style: card },
					h("div", { style: sectionTitle }, t("detect.title")),
					h("div", { style: { ...muted, marginBottom: 8 } }, t("detect.readonly")),
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 6 } },
						fact(t("field.path"), project.path, true),
						fact(t("detect.repo"), git.isRepo ? [git.branch, git.remote].filter(Boolean).join(" · ") : "", true),
						fact(t("detect.framework"), detected.framework),
						fact(t("detect.command"), detected.devCommand, true),
						fact(t("detect.port"), detected.port ? String(detected.port) : "", true),
						fact(t("settings.version"), VERSION + (dockRight ? " · " + t("settings.docked") : ""), true),
					),
				),
				h(
					"div",
					{ style: card },
					h("div", { style: sectionTitle }, t("settings.override")),
					h(
						"div",
						{ style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 } },
						h(Field, { label: t("field.nameOptional") }, h(TextInput, { value: draft.name || "", placeholder: project.path, onChange: set("name") })),
						h(Field, { label: t("field.commandOptional") }, h(TextInput, {
							value: draft.devCommand || "",
							placeholder: detected.devCommand || "",
							spellCheck: false,
							style: { fontFamily: C.mono },
							onChange: set("devCommand"),
						})),
						h(Field, { label: t("field.buildCommand") }, h(TextInput, {
							value: draft.buildCommand || "",
							placeholder: detected.buildCommand || "",
							spellCheck: false,
							style: { fontFamily: C.mono },
							onChange: set("buildCommand"),
						})),
						h(Field, { label: t("field.testCommand") }, h(TextInput, {
							value: draft.testCommand || "",
							placeholder: detected.testCommand || "",
							spellCheck: false,
							style: { fontFamily: C.mono },
							onChange: set("testCommand"),
						})),
						h(Field, { label: t("field.installCommand") }, h(TextInput, {
							value: draft.installCommand || "",
							placeholder: detected.installCommand || "",
							spellCheck: false,
							style: { fontFamily: C.mono },
							onChange: set("installCommand"),
						})),
						h(Field, { label: t("field.portOptional") }, h(TextInput, {
							value: draft.port || "",
							placeholder: detected.port ? String(detected.port) : "",
							inputMode: "numeric",
							style: { fontFamily: C.mono },
							onChange: set("port"),
						})),
						h(Field, { label: t("field.previewOptional") }, h(TextInput, {
							value: draft.previewUrl || "",
							placeholder: detected.port ? `http://127.0.0.1:${detected.port}/` : "",
							spellCheck: false,
							style: { fontFamily: C.mono },
							onChange: set("previewUrl"),
						})),
					),
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 10, marginTop: 12 } },
						// 缺依赖时先装：不勾就按原样直接启动，错误留给用户自己看。
						h(
							"button",
							{
								type: "button",
								onClick: () => setDraft({ ...draft, autoInstall: !draft.autoInstall }),
								style: {
									...btn(draft.autoInstall ? "primary" : "secondary", "sm"),
									alignSelf: "flex-start",
									display: "inline-flex",
									alignItems: "center",
									gap: 6,
								},
							},
							(draft.autoInstall ? "✓ " : "") + t("settings.autoInstall"),
						),
						h(Field, { label: t("field.envText") }, h("textarea", {
							value: draft.envText || "",
							placeholder: "PORT=3000\nAPI_BASE=http://127.0.0.1:8000",
							spellCheck: false,
							rows: 3,
							onChange: set("envText"),
							style: {
								...inputStyle,
								fontFamily: C.mono,
								minHeight: 62,
								resize: "vertical",
								lineHeight: 1.6,
							},
						})),
					),
				),
				h(
					"details",
					{ style: card },
					h("summary", { style: { ...sectionTitle, cursor: "pointer", marginBottom: 0 } }, t("settings.advanced")),
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 12, marginTop: 12 } },
						h(
							"div",
							{ style: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 } },
							h(
								"label",
								{ style: { display: "flex", flexDirection: "column", gap: 5 } },
								h("span", { style: { fontSize: 11, color: C.label3 } }, t("field.shell")),
								h(
									Select,
									{ value: draft.shell || "cmd", onChange: set("shell") },
									h("option", { value: "cmd" }, t("shell.cmd")),
									h("option", { value: "powershell" }, t("shell.powershell")),
									h("option", { value: "wsl" }, t("shell.wsl")),
								),
							),
							row("field.jenkinsUrl", "jenkinsUrl", { style: { fontFamily: C.mono } }),
							row("field.jenkinsJob", "jenkinsJob", { style: { fontFamily: C.mono } }),
							row("field.jenkinsUser", "jenkinsUser"),
							h(Field, { label: t("field.jenkinsToken") },
								h(TextInput, { type: "password", value: draft.jenkinsToken || "", onChange: set("jenkinsToken") })),
							h(
								"label",
								{ style: { display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.label2 } },
								h("input", {
									type: "checkbox",
									checked: draft.jenkinsInsecure === true,
									onChange: (event) => setDraft({ ...draft, jenkinsInsecure: event.target.checked }),
								}),
								t("field.jenkinsInsecure"),
							),
							row("field.sshHost", "sshHost", { style: { fontFamily: C.mono } }),
							row("field.sshUser", "sshUser"),
							row("field.sshPort", "sshPort", { inputMode: "numeric", style: { fontFamily: C.mono } }),
							row("field.sshKeyPath", "sshKeyPath", { style: { fontFamily: C.mono } }),
							row("field.sshCommand", "sshCommand", { style: { fontFamily: C.mono } }),
							row("field.deployCommand", "deployCommand", { style: { fontFamily: C.mono } }),
							row("field.hbuilderCommand", "hbuilderCommand", { style: { fontFamily: C.mono } }),
							h("div", { style: { ...sectionTitle, marginTop: 6 } }, t("target.title")),
							draftTargets.map((tg, index) =>
								h(
									"div",
									{
										key: tg.id || String(index),
										style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
									},
									h(TextInput, {
										value: tg.env || "",
										placeholder: "dev",
										onChange: (event) => editTarget(index, { env: event.target.value }),
										style: { flex: "0 0 64px", fontFamily: C.mono },
									}),
									h(
										"select",
										{
											value: tg.type || "wsl-deploy",
											onChange: (event) => editTarget(index, { type: event.target.value }),
											style: { ...inputStyle(), width: 132 },
										},
										TARGET_TYPE_OPTIONS.map((item) => h("option", { key: item, value: item }, t("target." + item))),
									),
									h(TextInput, {
										value: tg.command || "",
										placeholder: t("field.commandOptional"),
										onChange: (event) => editTarget(index, { command: event.target.value }),
										style: { flex: "1 1 180px", fontFamily: C.mono },
									}),
									h(
										"button",
										{ type: "button", style: btn("ghost", "sm"), onClick: () => dropTarget(index) },
										"\u00d7",
									),
								),
							),
							h(
								"button",
								{ type: "button", style: { ...btn("secondary", "sm"), alignSelf: "flex-start" }, onClick: addTarget },
								t("target.add"),
							),
						),
					),
				),
				h(
					"div",
					{ style: card },
					h("div", { style: sectionTitle }, t("settings.notify")),
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 10 } },
						h(Field, { label: t("notify.webhook") },
							h(TextInput, {
								value: webhook,
								placeholder: t("notify.placeholder"),
								spellCheck: false,
								onChange: (event) => setWebhook(event.target.value),
								style: { fontFamily: C.mono, fontSize: 12 },
							})),
						h(
							"label",
							{ style: { display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: C.label2 } },
							h("input", {
								type: "checkbox",
								checked: enabled,
								onChange: (event) => setEnabled(event.target.checked),
							}),
							t("notify.enabled"),
						),
						h(
							"div",
							{ style: { display: "flex", gap: 8 } },
							h(
								"button",
								{
									type: "button",
									style: btn("secondary", "sm"),
									disabled: busy === "notify",
									onClick: () => onNotify({ webhook, enabled, text: "开发工作台 · 测试通知" }),
								},
								t("action.sendTest"),
							),
						),
					),
				),
				h(
					"div",
					{ style: { display: "flex", gap: 8, alignItems: "center" } },
					h(
						"button",
						{ type: "button", style: btn("primary"), disabled: busy === "save", onClick: () => onUpdate({ ...draft, autoInstall: draft.autoInstall !== false, port: Number(draft.port) || 0 }) },
						t("action.save"),
					),
					h("button", { type: "button", style: btn("danger"), disabled: busy === "remove", onClick: onRemove }, t("action.remove")),
				),
			);
		}

		/** 设置页草稿：只含可覆盖字段；路径由文件夹决定，不允许在这里改。 */
		function snapshotOf(project) {
			const source = project || {};
			return {
				name: source.name || "",
				shell: source.shell || "cmd",
				devCommand: source.devCommand || "",
				buildCommand: source.buildCommand || "",
				targets: Array.isArray(source.targets) ? source.targets : [],
				testCommand: source.testCommand || "",
				installCommand: source.installCommand || "",
				// 默认开：app/web 缺 node_modules 时先装依赖再启动。
				autoInstall: source.autoInstall !== false,
				envText: source.envText || "",
				port: source.port ? String(source.port) : "",
				previewUrl: source.previewUrl || "",
				jenkinsUrl: source.jenkinsUrl || "",
				jenkinsJob: source.jenkinsJob || "",
				jenkinsUser: source.jenkinsUser || "",
				jenkinsToken: source.jenkinsToken || "",
				// 内网 Jenkins 常是自签证书；勾上就只对这一类请求跳过校验。
				jenkinsInsecure: source.jenkinsInsecure === true,
				sshHost: source.sshHost || "",
				sshUser: source.sshUser || "",
				sshPort: source.sshPort ? String(source.sshPort) : "",
				sshKeyPath: source.sshKeyPath || "",
				sshCommand: source.sshCommand || "",
				deployCommand: source.deployCommand || "",
				hbuilderCommand: source.hbuilderCommand || "",
			};
		}

		// 目录选择器：直接读宿主 /fs，避免让用户手打 Windows 路径。
// ------------------------------------------------------------ 目录选择
		// 图标一律内联 SVG：不引外部资源，颜色跟着 currentColor 走主题。
		function dirGlyph(kind) {
			const base = {
				width: 15,
				height: 15,
				viewBox: "0 0 20 20",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.5,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				focusable: "false",
				style: { flex: "0 0 auto" },
			};
			if (kind === "up") return h("svg", base, h("path", { d: "M10 15.5V5M5.8 9.2 10 5l4.2 4.2" }));
			if (kind === "drive") return h("svg", base, h("rect", { x: 2.5, y: 6.2, width: 15, height: 7.6, rx: 1.8 }), h("path", { d: "M5.6 10h1.6" }));
			if (kind === "home") return h("svg", base, h("path", { d: "M3.4 9.6 10 4.2l6.6 5.4v6.2H3.4z" }));
			return h("svg", base, h("path", { d: "M2.6 5.6h4.6l1.5 2h8.7v6.8H2.6z" }));
		}

		function DirPicker(props) {
			const { t, value, onPick, label, variant, initialOpen, onClose } = props;
			const [open, setOpen] = useState(Boolean(initialOpen));
			const [listing, setListing] = useState(null);
			const [error, setError] = useState("");
			const [loading, setLoading] = useState(false);
			const [filter, setFilter] = useState("");
			// 路径栏可以直接粘贴 D:\xxx 回车跳转：盘符之外，用户手里常常已经有现成路径。
			const [pathDraft, setPathDraft] = useState(value || "");

			// 关闭统一走这里：调用方（工作台）用它同步清掉“正在挑选目录”的状态。
			const close = useCallback(() => {
				setOpen(false);
				if (onClose) onClose();
			}, [onClose]);

			// Esc 关闭：弹窗浮在最上层，键盘用户不该只剩“✕”一条路。
			// useEffect 必须无条件调用（hooks 规则），环境判断放在里面。
			useEffect(() => {
				if (!open) return undefined;
				if (typeof window === "undefined" || !window.addEventListener) return undefined;
				const onKeyDown = (event) => {
					if (event.key === "Escape") close();
				};
				window.addEventListener("keydown", onKeyDown);
				return () => window.removeEventListener("keydown", onKeyDown);
			}, [open, close]);

			const load = useCallback(async (target) => {
				setLoading(true);
				try {
					const result = await api(`/fs?path=${encodeURIComponent(target || "")}`);
					setListing(result);
					setError("");
					setFilter("");
					setPathDraft(result.path || "");
				} catch (failure) {
					setError(failure && failure.message ? failure.message : String(failure));
				} finally {
					setLoading(false);
				}
			}, []);

			useEffect(() => {
				if (open) void load(value || "");
			}, [open, value, load]);

			if (!open) {
				return h(
					"button",
					{
						type: "button",
						style: { ...btn(variant || "secondary", variant === "primary" ? "md" : "sm"), ...(variant === "primary" ? {} : { height: 33 }) },
						onClick: () => setOpen(true),
					},
					label || t("action.browse"),
				);
			}

			const current = (listing && listing.path) || value || "";
			const home = (listing && listing.home) || "";
			const roots = (listing && listing.roots) || [];
			const crumbs = (listing && listing.crumbs) || [];
			const canUp = Boolean(listing && listing.parent);
			const keyword = filter.trim().toLowerCase();
			const entries = ((listing && listing.entries) || []).filter((entry) => !keyword || String(entry.name).toLowerCase().includes(keyword));

			const placeRow = (active) => ({
				display: "flex",
				alignItems: "center",
				gap: 8,
				width: "100%",
				boxSizing: "border-box",
				padding: "6px 8px",
				borderRadius: C.rSm,
				border: `1px solid ${active ? C.border2 : "transparent"}`,
				background: active ? C.hover : "transparent",
				color: active ? C.label1 : C.label2,
				font: "inherit",
				fontSize: 12,
				textAlign: "left",
				cursor: "pointer",
			});

			const pick = (target) => {
				if (target) onPick(target);
				close();
			};

			const body = error
				? h(
					"div",
					{ style: { padding: "26px 18px", display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" } },
					h("div", { style: { color: C.error, fontSize: 12 } }, error),
					h("button", { type: "button", style: btn("secondary", "sm"), onClick: () => void load(current) }, t("dir.retry")),
				)
				: h(
					"div",
					{ style: { display: "flex", flex: "1 1 auto", minHeight: 0 } },
					// 左栏：主目录 + 盘符。只靠 parent 一路往上，用户在 C:\ 就换不到 D:\。
					h(
						"div",
						{
							style: {
								width: 168,
								flex: "0 0 168px",
								borderRight: `1px solid ${C.border2}`,
								background: C.bgBase,
								padding: "10px 8px",
								overflowY: "auto",
								display: "flex",
								flexDirection: "column",
								gap: 2,
							},
						},
						h(
							"div",
							{ style: { fontSize: 10, letterSpacing: 0.6, textTransform: "uppercase", color: C.label3, padding: "2px 8px 6px" } },
							t("dir.places"),
						),
						home
							? h(
								"button",
								{ key: "home", type: "button", style: placeRow(current === home), onClick: () => void load(home) },
								dirGlyph("home"),
								h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, t("dir.home")),
							)
							: null,
						roots.map((root) =>
							h(
								"button",
								{ key: root.path, type: "button", style: placeRow(current === root.path), onClick: () => void load(root.path) },
								dirGlyph("drive"),
								h("span", null, root.name),
							),
						),
					),
					// 右侧：面包屑 + 筛选 + 子目录列表
					h(
						"div",
						{ style: { flex: "1 1 auto", display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 } },
						h(
							"div",
							{ style: { display: "flex", alignItems: "center", gap: 6, padding: "10px 12px 8px", borderBottom: `1px solid ${C.border2}` } },
							h(
								"button",
								{
									type: "button",
									title: t("action.up"),
									disabled: !canUp,
									style: {
										...btn("secondary", "sm"),
										width: 28,
										height: 28,
										padding: 0,
										display: "inline-flex",
										alignItems: "center",
										justifyContent: "center",
										opacity: canUp ? 1 : 0.4,
										cursor: canUp ? "pointer" : "default",
									},
									onClick: () => {
										if (canUp) void load(listing.parent);
									},
								},
								dirGlyph("up"),
							),
							h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: 2, overflowX: "auto", flex: "1 1 auto", minWidth: 0 } },
								crumbs.map((crumb, index) =>
									h(
										"span",
										{ key: crumb.path, style: { display: "inline-flex", alignItems: "center", gap: 2, flex: "0 0 auto" } },
										index > 0 ? h("span", { style: { color: C.label3, fontSize: 11 } }, "/") : null,
										h(
											"button",
											{
												type: "button",
												style: {
													appearance: "none",
													border: "none",
													background: "transparent",
													font: "inherit",
													fontSize: 12,
													padding: "2px 5px",
													borderRadius: 6,
													cursor: "pointer",
													whiteSpace: "nowrap",
													color: index === crumbs.length - 1 ? C.label1 : C.label2,
													fontWeight: index === crumbs.length - 1 ? 600 : 400,
												},
												onClick: () => void load(crumb.path),
											},
											crumb.name,
										),
									),
								),
							),
						),
						h(
							"div",
							{ style: { padding: "8px 12px 0" } },
							h("input", {
								value: filter,
								placeholder: t("dir.filter"),
								style: { ...inputStyle(), height: 30, background: C.bgBase },
								onChange: (event) => setFilter(event.target.value),
							}),
						),
						h(
							"div",
							{ style: { flex: "1 1 auto", overflowY: "auto", padding: "8px 8px 10px", minHeight: 0 } },
							loading && !listing
								? h("div", { style: { ...muted, padding: "18px 10px" } }, t("dir.loading"))
								: entries.length === 0
									? h("div", { style: { ...muted, padding: "18px 10px" } }, keyword ? t("dir.emptyFilter") : t("dir.none"))
									: entries.map((entry) =>
										h(
											"button",
											{
												key: entry.path,
												type: "button",
												style: {
													display: "flex",
													alignItems: "center",
													gap: 8,
													width: "100%",
													boxSizing: "border-box",
													padding: "6px 9px",
													borderRadius: C.rSm,
													border: "1px solid transparent",
													background: "transparent",
													color: C.label1,
													font: "inherit",
													fontSize: 12.5,
													textAlign: "left",
													cursor: "pointer",
												},
												onClick: () => void load(entry.path),
												onDoubleClick: () => pick(entry.path),
												onMouseEnter: (event) => {
													if (event && event.currentTarget) event.currentTarget.style.background = C.hover;
												},
												onMouseLeave: (event) => {
													if (event && event.currentTarget) event.currentTarget.style.background = "transparent";
												},
											},
											dirGlyph("folder"),
											h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, entry.name),
										),
									),
						),
					),
				);

			return h(
				"div",
				{
					style: {
						position: "fixed",
						inset: 0,
						zIndex: 60,
						display: "flex",
						alignItems: "center",
						justifyContent: "center",
						background: "rgba(15,20,18,.38)",
						backdropFilter: "blur(2px)",
					},
					onClick: close,
				},
				h(
					"div",
					{
						style: {
							width: "min(760px, calc(100vw - 40px))",
							height: "min(560px, calc(100vh - 56px))",
							display: "flex",
							flexDirection: "column",
							background: C.bg1,
							border: `1px solid ${C.border2}`,
							borderRadius: C.rLg,
							boxShadow: "0 24px 60px rgba(0,0,0,.24)",
							overflow: "hidden",
						},
						onClick: (event) => event.stopPropagation(),
					},
					h(
						"div",
						{ style: { display: "flex", alignItems: "flex-start", gap: 12, padding: "16px 18px 14px", borderBottom: `1px solid ${C.border2}` } },
						h(
							"div",
							{ style: { flex: "1 1 auto", minWidth: 0 } },
							h("div", { style: { fontSize: 15, fontWeight: 600 } }, t("dir.title")),
						),
						h(
							"button",
							{ type: "button", title: t("action.cancel"), style: { ...btn("ghost", "sm"), width: 28, height: 28, padding: 0, fontSize: 14 }, onClick: close },
							"✕",
						),
					),
					body,
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderTop: `1px solid ${C.border2}`, background: C.bgBase } },
						h(
							"div",
							{ style: { flex: "1 1 auto", minWidth: 0 } },
							h("div", { style: { fontSize: 10, letterSpacing: 0.6, textTransform: "uppercase", color: C.label3, marginBottom: 2 } }, t("dir.path")),
							h("input", {
								value: pathDraft,
								spellCheck: false,
								placeholder: t("dir.pathPlaceholder"),
								style: { ...inputStyle(), height: 28, fontFamily: C.mono, fontSize: 11 },
								onChange: (event) => setPathDraft(event.target.value),
								onKeyDown: (event) => {
									if (event.key === "Enter") void load(pathDraft);
								},
							}),
						),
						h("button", { type: "button", style: btn("ghost", "sm"), onClick: close }, t("action.cancel")),
						h(
							"button",
							{ type: "button", style: { ...btn("primary", "sm"), opacity: current ? 1 : 0.5 }, disabled: !current, onClick: () => pick(current) },
							t("action.useDir"),
						),
					),
				),
			);
		}

		// ------------------------------------------------------------ 空状态
		function EmptyState(props) {
			const { t, onPick } = props;
			return h(
				"div",
				{ style: { display: "flex", flex: "1 1 auto", alignItems: "center", justifyContent: "center", padding: 32 } },
				h(
					"div",
					{ style: { ...card, maxWidth: 520, display: "flex", flexDirection: "column", gap: 12, alignItems: "flex-start" } },
					h("div", { style: { fontSize: 15, fontWeight: 600 } }, t("empty.title")),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 12 } },
						h(DirPicker, { t, value: "", onPick, label: t("empty.action"), variant: "primary" }),
					),
				),
			);
		}

		// ------------------------------------------------------------ 工作台整页
// 预览交给宿主：DSH 自带的「文件」页签能看图片、PDF、视频、音频，Word/PPT 也有专门的渲染器，
// 我们没有理由再养一套。只有宿主没装这些插件时，才退回本插件内置的只读文本预览。
// 两条路子：betterSidebar.openTab（直接开 editor 页签，最稳）→ sidebarRight.openResource（通用资源打开）。
function resourceAddressOf(sessionId, target) {
	const normalized = String(target || "").replace(/\\/g, "/");
	// 地址文法：每一段单独编码，冒号保持字面量（盘符 `D:` 这样读起来才是原样）。
	const encode = (segment) => encodeURIComponent(segment).replace(/%3A/gi, ":");
	const encodePath = (value) => value.split("/").map(encode).join("/");
	if (sessionId) return "dsh-resource://file/session/" + encode(sessionId) + "/" + encodePath(normalized);
	return "dsh-resource://file/absolute/" + encodePath(normalized.replace(/^\/+/, ""));
}

// 打开一个文件：交给宿主的「文件」页签（图片/PDF/视频/Office 都由它渲染）。
// 顺序有意为之：先走 sidebarRight.openResource——DSH 侧栏里点文件链接走的就是这条，
// 它自己会按注册表挑渲染器并把侧栏切过去；再退到 dsh-better-sidebar 的 openTab。
function openNativeFile(ctx, sessionId, target) {
	const normalized = String(target || "").replace(/\\/g, "/");
	if (!normalized) return false;
	const get = ctx && typeof ctx.get === "function" ? (name) => ctx.get(name) : () => undefined;
	const api = dockSidebar || (ctx && ctx.betterSidebar) || get("betterSidebar");
	const right = dockRight || (ctx && ctx.sidebarRight) || get("sidebarRight");
	const at = normalized.lastIndexOf("/");
	const title = at === -1 ? normalized : normalized.slice(at + 1);
	if (right && typeof right.openResource === "function") {
		try {
			right.openResource(resourceAddressOf(sessionId, normalized), { revealIfOpened: true });
			return true;
		} catch (error) {
			console.warn("[dsh-dev-workbench] 资源地址没能打开：" + String(error && error.message ? error.message : error));
		}
	}
	if (api && typeof api.openTab === "function") {
		try {
			api.openTab({ type: "editor", title, path: normalized, id: "editor:" + normalized });
			return true;
		} catch (error) {
			console.warn("[dsh-dev-workbench] 宿主的文件页没能打开：" + String(error && error.message ? error.message : error));
		}
	}
	return false;
}

		// 把一段指令作为「用户消息」发进当前会话（queue 模式：跑完当前回应再处理）。
		// 这是「按钮让 AI 干活」的唯一可靠通道：宿主没有暴露「点一下直接触发 agent」的接口，
		// 但客户端 ISessions 能拿到会话并把 prompt 投进去。
		async function sendToAgent(ctx, sessionId, text) {
			const body = String(text || "").trim();
			if (!body) return false;
			const get = ctx && typeof ctx.get === "function" ? (name) => ctx.get(name) : () => undefined;
			const sessions = sessionService || (ctx && ctx.sessions) || get("sessions");
			if (!sessions || typeof sessions.using !== "function") {
				console.warn("[dsh-dev-workbench] 宿主没有可用的 sessions 服务，没法把指令发给 AI");
				return false;
			}
			if (!sessionId) {
				console.warn("[dsh-dev-workbench] 不知道当前会话 id，没法投递指令");
				return false;
			}
			try {
				await sessions.using(sessionId, { source: "controllerOperation" }, async (reference) => {
					const binding = reference && reference.binding ? reference.binding : await reference.ready;
					const session = binding && binding.session;
					if (!session || typeof session.prompt !== "function") throw new Error("会话没有 prompt 方法");
					const outcome = await session.prompt([{ type: "text", text: body }], "queue");
					if (outcome && outcome.ok === false) throw new Error((outcome.error && outcome.error.message) || "投递被拒绝");
				});
				return true;
			} catch (error) {
				console.warn("[dsh-dev-workbench] 指令没能发进会话：" + String(error && error.message ? error.message : error));
				return false;
			}
		}

		// 目录名：块标题栏显示「这个文件夹叫什么」，不依赖有没有登记成项目。
		function folderNameOf(target) {
			const parts = String(target || "").replace(/\\/g, "/").split("/").filter(Boolean);
			return parts.length ? parts[parts.length - 1] : "";
		}

		// 切换下拉里写「相对工作区根」的路径：dy/ai-company 比单写 ai-company 更容易分辨。
		function relativeFolder(base, target) {
			const root = String(base || "").replace(/\\/g, "/").replace(/\/+$/, "");
			const full = String(target || "").replace(/\\/g, "/").replace(/\/+$/, "");
			if (!root) return folderNameOf(full);
			if (full.toLowerCase() === root.toLowerCase()) return folderNameOf(full);
			if (full.toLowerCase().startsWith(root.toLowerCase() + "/")) return full.slice(root.length + 1);
			return folderNameOf(full);
		}

		// 面板兜底：渲染期抛异常时画一行错误，而不是把整块留白。
		// 用一个普通函数包一层（不引入 class），两种环境都能跑。
		function SafePanel(props) {
			try {
				return WorkbenchPanel(props);
			} catch (failure) {
				return h(
					"pre",
					{ style: { padding: 16, margin: 0, fontSize: 12, lineHeight: 1.6, color: C.error, whiteSpace: "pre-wrap" } },
					String((failure && (failure.stack || failure.message)) || failure),
				);
			}
		}

		function WorkbenchPanel(props) {
			const ctx = props.ctx;
			const t = props.t;
			// dock：停靠在右侧栏里的紧凑版（没有左侧工作区栏，块排成一列）。
			const dock = props.variant === "dock";
			// view：挂在对话视图里的形态。它不属于「开发模式」，所以不显示模式徽标，
			// 也不需要「回到对话」（视图栏点 Chat 就回去了）。
			const view = props.variant === "view";
			const { data, error, tick, refresh, sessionRunning } = useWorkbench();
			// 运行与预览当前看的是哪个服务（同时跑多个服务时用页签切）。
			const [previewId, setPreviewId] = useState("");
			const [notice, setNotice] = useState(null);
			const [busy, setBusy] = useState("");
			// 发布块正在进行的 Git 动作（"commit" | "push" | "pull" | ""）。
			// 用一个 ref 做点击防抖，state 驱动按钮的「进行中」显示与互斥禁用。
			const [gitRun, setGitRun] = useState("");
			const gitRunRef = useRef("");
			// 这一轮 Git 动作是否已被观察到「确实跑起来了」（sessionRunning 置过 true）。
			// 只有武装过，turn/end 回到 false 时才收尾，避免刚点下去就被误判为已结束。
			const [gitArmed, setGitArmed] = useState(false);
			// 让 ref 始终跟 state 同步：askGit 里用 ref 做同步防抖，避免同一帧连点两次都通过。
			useEffect(() => {
				gitRunRef.current = gitRun;
			}, [gitRun]);
			// 设置是低频表单：常驻会一直占一列宽度，改成从右边滑出的抽屉。
			const [settingsOpen, setSettingsOpen] = useState(false);
			// 项目切换下拉：只在视图头部那一个标题上开，点外面就收。
			const [switcherOpen, setSwitcherOpen] = useState(false);
			// 正在启停的路径集合：并行操作时每个项目各管各的按钮。
			const [pending, setPending] = useState({});
			const [results, setResults] = useState({});

			const projects = useMemo(() => (data && Array.isArray(data.projects) ? data.projects : []), [data]);
			const servers = useMemo(() => (data && Array.isArray(data.servers) ? data.servers : []), [data]);
			const activity = useMemo(() => (data && Array.isArray(data.activity) ? data.activity : []), [data]);

			// 工作区不再由用户“挑”，而是跟着当前会话所在的文件夹走。
			// 会话 id 在视图/停靠两种形态下的字段名不同（sessionId / sid），两个都试。
			const propsSessionId = props.sessionId || props.sid || "";
			const [follow, reloadFollow] = useFollowWorkspace(propsSessionId);
			// 主面板/停靠栏形态没有 sessionId 时，用宿主 /context 回的会话 id（它会兜底到最近活动会话）。
			const sessionId = propsSessionId || follow.sessionId || "";
			// 文件点开后的去向：宿主的「文件」页签（图片/PDF/视频/Office 都能看能改）。
			// 本插件不自己渲染预览，宿主没装那套插件时给一条明确提示，而不是假装打开了。
			const pickFile = useCallback(
				(target) => {
					if (openNativeFile(ctx, sessionId, target)) {
						const at = String(target || "").replace(/\\/g, "/").lastIndexOf("/");
						const name = at === -1 ? String(target || "") : String(target || "").slice(at + 1);
						setNotice({ tone: "ok", text: `${t("msg.fileOpened")} ${name}` });
						return;
					}
					setNotice({ tone: "error", text: t("msg.noFileTab") });
				},
				[ctx, sessionId, t],
			);
			// 全屏画布把中列整块让给预览，聊天交给「底部原生输入框 + 右侧原生会话面板」：
			// 视图一挂载就把宿主的会话面板开到右栏，那是同一份聊天 UI，不重画。
			// 同一个文件夹只静默接入一次，避免 /state 刷新时反复 POST。


			// 工作区就是当前会话所在的文件夹：没有「选中哪个项目」这一步，
			// 记录（覆盖值/发布参数）只是这个文件夹的附注，需要时才存在。
			const active = projects.find((item) => data && item.id === data.activeProjectId) || projects[0] || null;
			// 树的根 = 工作区根；选中态 = 会话当前目录。两者分开，选子目录才不会把树顶掉。
			const dir = follow.root || follow.directory || (active ? active.path : "");
			const selectedDir = follow.directory || dir;
			const project = useMemo(() => {
				if (!dir) return null;
				return projects.find((item) => sameFolder(item.path, dir)) || null;
			}, [projects, dir]);
			// 这棵树上哪几个文件夹能启动：宿主 /scan 一次普查的结果（按归一化路径索引）。
			const runnable = useRunnable(dir);
			const [snapshots, reloadSnapshots] = useSnapshots(selectedDir || dir);

			// 选中的那个文件夹（可能已经是子目录）自己的探测结果。
			// 没有项目记录时也靠它显示仓库、分支、命令——用户点进子目录就该看到子目录的仓库。
			const inspected = useInspect(selectedDir);
			const folderProject = useMemo(() => {
				if (!selectedDir) return null;
				return projects.find((item) => sameFolder(item.path, selectedDir)) || null;
			}, [projects, selectedDir]);
			// 发布/设置一律看「选中的文件夹」：工作区根那条记录可能根本没有仓库，
			// 拿它顶替就会出现「明明 .git 在，发布块却是未配置」。
			const shipProject =
				folderProject ||
				(inspected && selectedDir ? { id: "", path: selectedDir, name: "", updatedAt: 0, detected: inspected } : null);

			// 视图头部显示「当前选中的文件夹」，不是死死钉在工作区根上：
			// 切换下拉改的是会话目录，标题必须跟着变，否则下拉看起来没生效。
			const headProject = folderProject;
			const headServer = headProject ? servers.find((item) => item.id === headProject.id) || null : null;
			const headStatus = headServer ? headServer.status : "stopped";
			const headDetected = (headProject && headProject.detected) || {};
			const headPort =
				(headServer && headServer.port) || headDetected.port || (headProject && headProject.port) || (inspected && inspected.port) || 0;
			const headTitle = headProject
				? headProject.name || folderNameOf(selectedDir)
				: selectedDir
					? folderNameOf(selectedDir)
					: project
						? project.name || project.path
						: t("empty.title");

			// 下拉候选：工作区根、根下最近打开过的文件夹（按更新时间取前 10 个）、当前目录兜底。
			// 已登记的文件夹可能很多，全列出来反而难选；「最近」比字母序更接近用户想找的那个。
			const switchRoot = follow.root || dir;
			const switchItems = (() => {
				if (!switchRoot) return [];
				const seen = new Set();
				const rows = [];
				const push = (target, label) => {
					const key = normFolder(target);
					if (!key || seen.has(key)) return;
					seen.add(key);
					rows.push({ path: target, label });
				};
				push(switchRoot, t("switch.root"));
				projects
					.filter((item) => item && item.path && folderInside(switchRoot, item.path) && !sameFolder(item.path, switchRoot))
					.sort((left, right) => (Number(right.updatedAt) || 0) - (Number(left.updatedAt) || 0))
					.slice(0, 10)
					.forEach((item) => push(item.path, relativeFolder(switchRoot, item.path)));
				if (selectedDir) push(selectedDir, folderNameOf(selectedDir));
				return rows;
			})();

			const flash = useCallback((tone, text) => {
				setNotice({ tone, text });
				setTimeout(() => setNotice((current) => (current && current.text === text ? null : current)), 4200);
			}, []);

			// 打开一个文件夹就是“接入工作台”：路径是唯一必填项，其余现探测。
			// quiet = 由「跟随会话」自动触发，不弹提示（用户并没有点任何按钮）。
			const addWorkspace = useCallback(
				async (folderPath, options) => {
					const quiet = Boolean(options && options.quiet);
					const target = String(folderPath || "").trim();
					if (!target) return;
					setBusy("add");
					try {
						const response = await post("/workspace", { action: "add", path: target });
						if (!quiet) flash("ok", t("msg.added"));
						await refresh();
					} catch (failure) {
						// 自动接入失败不能打断工作台：会话目录不在允许范围内时保持现状即可。
						if (quiet) console.warn("[dsh-dev-workbench] 跟随会话目录失败", failure);
						else flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				// eslint-disable-next-line react-hooks/exhaustive-deps
				[flash, refresh, t],
			);

			// 设置永远针对「选中的那个文件夹」：没登记过就现拼一份，保存时会补一条记录。
			// 不能回落到工作区根的那条记录——那是另一个文件夹的配置，改了会串。
			const settingsDir = selectedDir || dir;
			const settingsProject =
				folderProject ||
				(settingsDir
					? {
							id: "",
							path: settingsDir,
							name: "",
							updatedAt: 0,
							detected: inspected || runnable[normalizePath(settingsDir)] || {},
						}
					: null);

			const updateWorkspace = useCallback(
				async (patch) => {
					const target = selectedDir || dir;
					if (!target) return;
					setBusy("save");
					try {
						if (folderProject) {
							await post("/workspace", { action: "update", id: folderProject.id, patch });
						} else {
							// 第一次保存就顺手给这个文件夹补一条记录，之后启停/发布都按它走。
							await post("/workspace", { action: "add", path: target, patch });
						}
						flash("ok", t("msg.saved"));
						await refresh();
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				[dir, flash, folderProject, refresh, selectedDir, t],
			);

			const removeWorkspace = useCallback(async () => {
				if (!folderProject) return;
				if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(t("msg.confirmRemove"))) return;
				setBusy("remove");
				try {
					// 只移除记录，不动磁盘上的文件夹。
					await post("/workspace", { action: "delete", id: folderProject.id });
					flash("ok", t("msg.removed"));
					setSelectedId("");
					await refresh();
				} catch (failure) {
					flash("error", `${t("error.prefix")}: ${failure.message}`);
				} finally {
					setBusy("");
				}
			}, [flash, folderProject, refresh, t]);

			// 树里点的是文件夹，所以启停都按路径走（宿主会按路径找到或补建记录）。
			// 启停按路径单独记账：之前用一个全局 busy，点第二个项目时按钮全被禁用，
			// 用户看到的是“点了没反应”。现在每个路径各自 pending，互不影响。
			const startService = useCallback(async (targetPath) => {
				const path = targetPath || dir;
				if (!path) return;
				const key = normalizePath(path);
				setPending((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
				try {
					await post("/server", { action: "start", path });
					// 这里只代表启动命令已发出，端口可能还没就绪；绿字「服务已启动」会和
					// 页签上的「启动中」打架，所以交给运行与预览里的进度状态来说明。
					await refresh();
				} catch (failure) {
					flash("error", `${t("error.prefix")}: ${failure.message}`);
				} finally {
					setPending((prev) => {
						const next = { ...prev };
						delete next[key];
						return next;
					});
				}
			}, [dir, flash, refresh, t]);

			const stopService = useCallback(async (targetPath) => {
				const path = targetPath || dir;
				if (!path) return;
				const key = normalizePath(path);
				setPending((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
				try {
					await post("/server", { action: "stop", path });
					flash("ok", t("msg.stopped"));
					await refresh();
				} catch (failure) {
					flash("error", `${t("error.prefix")}: ${failure.message}`);
				} finally {
					setPending((prev) => {
						const next = { ...prev };
						delete next[key];
						return next;
					});
				}
			}, [dir, flash, refresh, t]);

			// 测试跑完就退出，所以不进 servers 表（那会让运行与预览多一个跑完就死的页签）。
			const testService = useCallback(async (targetPath) => {
				const path = targetPath || dir;
				if (!path) return;
				const key = normalizePath(path);
				setPending((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
				flash("ok", t("msg.testing"));
				try {
					const response = await post("/server", { action: "test", path });
					const result = (response && response.result) || {};
					flash(result.ok ? "ok" : "error", result.ok ? t("msg.testPassed") : `${t("msg.testFailed")} (${result.code === null || result.code === undefined ? "?" : result.code})`);
					await refresh();
				} catch (failure) {
					flash("error", `${t("error.prefix")}: ${failure.message}`);
				} finally {
					setPending((prev) => {
						const next = { ...prev };
						delete next[key];
						return next;
					});
				}
			}, [dir, flash, refresh, t]);

			// 构建是后台任务：POST 立刻返回一条记录，结果由 SSE 的 jobs 推回来。
			// 所以这里只负责“点下去”和“说一句已开始”，不等它跑完。
			const buildService = useCallback(
				async (targetPath) => {
					const path = targetPath || dir;
					if (!path) return;
					try {
						await post("/build", { path });
						flash("ok", t("msg.buildStarted"));
						await refresh();
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					}
				},
				[dir, flash, refresh, t],
			);

			// 一键部署 = 先构建再执行发布目标（宿主串行做，构建失败就不部署）。
			// 界面这边同样立刻返回，进度看部署记录。
			const deployService = useCallback(
				async (target, options) => {
					const path = selectedDir || dir;
					if (!path) return;
					setBusy(target);
					try {
						const response = await post("/deploy", {
							path,
							target,
							skipBuild: Boolean(options && options.skipBuild),
						});
						const record = (response && response.deploy) || null;
						setResults((prev) => ({
							...prev,
							[target]: { ok: true, detail: record && record.detail ? record.detail : t("msg.deployStarted") },
						}));
						flash("ok", t("msg.deployStarted"));
						await refresh();
					} catch (failure) {
						setResults((prev) => ({ ...prev, [target]: { ok: false, detail: failure.message } }));
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				[dir, flash, refresh, selectedDir, t],
			);

			// 回滚 = 把上一份产物快照盖回项目，再跳过构建部署一次。
			const rollbackService = useCallback(
				async () => {
					const path = selectedDir || dir;
					if (!path) return;
					setBusy("rollback");
					try {
						await post("/rollback", { path });
						flash("ok", t("msg.rolledBack"));
						await refresh();
						reloadSnapshots();
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				[dir, flash, refresh, reloadSnapshots, selectedDir, t],
			);

			// 选中一个文件夹 = 把这个会话的工作目录切过去。
			// 之后在对话里说「把这个项目的某个功能改一下」，文件工具与 @ 引用都落在它上面。
			const selectFolder = useCallback(
				async (targetPath) => {
					const path = targetPath || dir;
					if (!path || !sessionId) return;
					try {
						const result = await post("/select", { sessionId, path });
						if (result && result.directory) {
							flash("ok", `${t("msg.selected")} ${result.directory}`);
						}
						reloadFollow();
						await refresh();
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					}
				},
				[dir, flash, refresh, reloadFollow, sessionId, t],
			);

			// 控制台日志太多时清空：进程不动，只丢历史输出。
			const clearServiceLogs = useCallback(
				async (targetPath) => {
					const path = targetPath || dir;
					if (!path) return;
					try {
						await post("/server", { action: "clear", path });
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
						return;
					}
					await refresh();
				},
				[dir, flash, refresh, t],
			);

			const publish = useCallback(
				async (target) => {
					const path = selectedDir || dir;
					if (!path) return;
					setBusy(target);
					try {
						let id = folderProject ? folderProject.id : "";
						if (!id) {
							// 没登记过的文件夹也能发布：先补一条记录，发布参数就存在这条记录上。
							const added = await post("/workspace", { action: "add", path });
							id = added && added.project ? added.project.id : "";
							await refresh();
						}
						if (!id) throw new Error(t("msg.noProject"));
						const response = await post("/publish", { id, target });
						const result = (response && response.result) || { ok: true };
						setResults((prev) => ({ ...prev, [target]: result }));
						flash(result.ok ? "ok" : "error", `${t("msg.published")}: ${String(result.detail || "").split("\n")[0]}`);
						await refresh();
					} catch (failure) {
						setResults((prev) => ({ ...prev, [target]: { ok: false, detail: failure.message } }));
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				[dir, flash, folderProject, refresh, selectedDir, t],
			);

			// 提交交给 AI：提交信息要读 diff 才写得准。push/pull 走后面的 runGitAction，
// 由后端直接执行，避免 AI 选到 WSL 后拿不到 Windows 凭据、卡在鉴权。
			const askGit = useCallback(
				async (kind) => {
					const path = selectedDir || dir;
					if (!path) return;
					// 只允许同一时间跑一个 Git 动作：别的动作没结束（gitRun 非空）就忽略点击。
					if (gitRunRef.current) return;
					// 先同步占锁再 setState：setGitRun 要等下一次渲染，光靠 useEffect 同步 ref
					// 的话，同一帧内双击/同时点两个按钮仍会各发一次指令。ref 是防连点的第一道闸。
					gitRunRef.current = kind;
					// 这是 Windows 仓库时，必须点名用 Windows 的 git。AI 很容易顺手选 WSL，
					// 而 WSL 里的 git 读不到 Windows 凭据管理器里的 Gitee 登录信息，
					// 又没有 TTY 可以弹窗，最后只会卡在鉴权、既不报错也不成功。
					const winNote =
						/^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\")
							? "这是 Windows 路径：必须用 Windows 的 git（PowerShell 里的 git.exe），不要用 WSL 里的 git；WSL 读不到 Windows 凭据管理器里的登录信息，会卡在鉴权且不会弹窗。"
							: "";
					const texts = {
						commit: `在工作区 ${path} 里做一次 git 提交：先看 git status 与 git diff 搞清楚改了什么，再写一条能说明意图的提交信息提交；只提交这个仓库里的改动，不要动其它目录，也不要把临时文件带进去。${winNote}`,
						push: `${path} 是 git 仓库：请把当前分支推送到远端。先 git fetch 看远端有没有新提交，需要的话先拉取合并；合并或变基出现冲突时你自己解决并检查代码仍然完整，然后推送，最后告诉我推送到了哪个远端和分支。${winNote} 如果鉴权失败，不要反复重试，把错误原文告诉我。`,
						pull: `${path} 是 git 仓库：请把它更新到远端最新（git pull）。出现冲突你自己解决，更新完检查依赖或配置有没有变化需要我注意，最后说明这次更新带来了哪些改动。${winNote} 如果鉴权失败，不要反复重试，把错误原文告诉我。`,
					};
					const text = texts[kind];
					if (!text) return;
					// 先记下「哪个动作在跑」，按钮据此显示进行中、并互相禁用。
					// 这个状态要一直挂到会话这一轮真正结束（turn/end），而不是 sendToAgent 一返回就清：
					// 后面那段是 AI 自己跑 git，占时更长，提前清会让用户以为没点到、重复触发。
					setGitRun(kind);
					setGitArmed(false);
					try {
						const ok = await sendToAgent(ctx, sessionId, text);
						if (ok) flash("ok", t("msg.sentToAi"));
						else {
							flash("error", t("msg.noSession"));
							gitRunRef.current = "";
							setGitRun(""); // 指令根本没发出去，立刻释放，不然按钮会永远卡在进行中
							setGitArmed(false);
						}
					} catch {
						gitRunRef.current = "";
						setGitRun("");
						setGitArmed(false);
					}
				},
				[ctx, dir, flash, selectedDir, sessionId, t, gitRunRef, setGitRun, setGitArmed],
			);

			// push/pull 由后端直接执行：后端跑的是 Windows git，能读 GCM 凭据，
			// 不会像 AI 那样可能拐去 WSL、卡在无法弹窗的鉴权上。
			const runGitAction = useCallback(
				async (kind) => {
					const path = selectedDir || dir;
					if (!path || gitRunRef.current) return;
					gitRunRef.current = kind;
					setGitRun(kind);
					try {
						const result = await post("/git/action", { path, action: kind });
						flash("ok", (result && result.detail) || t("git." + kind));
						await refresh();
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						gitRunRef.current = "";
						setGitRun("");
					}
				},
				[dir, flash, refresh, selectedDir, t],
			);

			// 会话这一轮结束时（turn/end），把进行中的 Git 动作收尾。
			// 但「结束」不能只看 sessionRunning 当前为空——动作刚发起、turn/start 还没到之前它也是空，
			// 那样一设上就被这条 effect 立刻清掉，按钮等于没卡住。所以要先用 gitArmed 确认这一轮
			// 确实跑起来过（sessionRunning 置过 true），等它回到 false 才收尾。
			useEffect(() => {
				if (!gitRun || !sessionId) return;
				// 只有提交挂在 AI 的一轮上；push/pull 是后端请求，自己 await 完就清，
				// 不能再跟着无关会话的 turn/end 提前解锁。
				if (gitRun !== "commit") return;
				if (sessionRunning[sessionId]) {
					if (!gitArmed) setGitArmed(true);
				} else if (gitArmed) {
					setGitArmed(false);
					gitRunRef.current = "";
					setGitRun("");
				}
			}, [gitRun, sessionId, sessionRunning, gitArmed, setGitArmed, setGitRun]);

			const notify = useCallback(
				async (body) => {
					setBusy("notify");
					try {
						await post("/notify", body);
						flash("ok", t("msg.notify"));
					} catch (failure) {
						flash("error", `${t("error.prefix")}: ${failure.message}`);
					} finally {
						setBusy("");
					}
				},
				[flash, t],
			);

			// 运行与预览的页签：跑起来的项目各一个，日志只拉当前页签那一个。
			// 页签分两类：跑起来的排前面，已经退出的排后面。
			// 之前把「已退出」也算活着的并且排在最前，点开工作台看到的往往是一个
			// 早就跑完的 CLI（比如 futures-lab 打印完 JSON 就退出），像是「启动不对」。
			const liveServers = useMemo(() => {
				const alive = (item) =>
					item && (item.status === "running" || item.status === "starting" || item.status === "installing");
				const dead = (item) => item && item.status === "exited";
				const byTime = (left, right) => (right.startedAt || 0) - (left.startedAt || 0);
				return servers.filter(alive).sort(byTime).concat(servers.filter(dead).sort(byTime));
			}, [servers]);
			const previewServer =
				liveServers.find((item) => item.id === previewId) ||
				liveServers.find((item) => item.status === "running" || item.status === "starting") ||
				liveServers[0] ||
				null;
			const logs = useLogs(previewServer ? previewServer.id : "", tick, Boolean(previewServer));

			// 端口与启动命令都从探测结果回落到项目记录；头部状态改由 headServer 提供。
			const detected = (project && project.detected) || {};
			const command = project ? project.devCommand || detected.devCommand || "" : "";

			// 全屏形态（对话视图 / 整页）用可拖拽布局；停靠栏太窄，保留单列流式块。
			// 布局用百分比，所以这里不需要测量容器，避免「量早了就永远错位」。

			// 七个框：文件、发布、预览/日志、AI 动态、思考、子 agent 编排 + 任务、设置。
			const tiles = dir
				? [
						{
							key: "files",
							title: t("block.files"),
							right: h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: 6 } },
								h(Chip, null, dir.split(/[\\/]/).filter(Boolean).pop() || ""),
								h(
									"button",
									{
										type: "button",
										onClick: () => setSettingsOpen(true),
										style: { ...btn("ghost", "sm"), height: 22 },
									},
									t("block.settings"),
								),
							),
							// 整个工作区一棵树：能跑的文件夹在行尾直接给启动按钮。
							body: h(FilesBlock, { t, dir, selectedPath: selectedDir, onSelectPath: selectFolder, activity, servers, runnable, pending, onStartPath: startService, onStopPath: stopService, onPickFile: pickFile }),
						},
						{ key: "ship", title: t("block.ship"), body: h(Ship, { t, project: shipProject, onOpenSettings: () => setSettingsOpen(true), onPublish: publish, onDeploy: deployService, onAskAi: askGit, onGitAction: runGitAction, gitRun, gitBusy: Boolean(gitRun), busy, results, builds: (data && data.builds) || [], jobs: (data && data.jobs) || [], deploys: (data && data.deploys) || [], snapshots, onRollback: rollbackService, rollbackBusy: busy === "rollback", onRefresh: refresh }) },
						{
							key: "preview",
							title: t("tile.preview"),
							right: h(
								"div",
								{ style: { display: "flex", alignItems: "center", gap: 6 } },
								previewServer && previewServer.url
									? h(
											"a",
											{ href: previewServer.url, target: "_blank", rel: "noreferrer", style: { ...btn("ghost", "sm"), textDecoration: "none" } },
											t("action.openExternal"),
										)
									: null,
								h(
									"Chip",
									{ tone: previewServer && previewServer.status === "running" ? "success" : "default" },
									previewServer ? `:${previewServer.port || "?"}` : t("preview.none"),
								),
							),
							body: h(
								"div",
								{ style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 } },
								h(PreviewTile, { t, servers: liveServers, activeId: previewId, onPick: setPreviewId, logs, pending, onStart: startService, onStop: stopService, onTest: testService, onClear: clearServiceLogs, onBuild: buildService, jobs: (data && data.jobs) || [], dir }),
							),
						},
						// 右列：过程时间线（每轮改动以卡片并入）+ 子 agent 编排。
						{ key: "timeline", title: t("block.timeline"), right: h(Chip, null, `${activity.length}`), body: h(TimelineBlock, { t, activity, sessionId }) },
						{ key: "agents", title: t("tile.agents"), body: h(AgentsBlock, { t, activity }) },
					]
				: [];

			// 块式布局：所有块同时在场，用位置和大小表达主次。
			// v0.6 的顺序是「文件 → 发布 → 运行 → AI 动态 → 子项目 → 设置」：
			// 先看这个文件夹里有什么、在怎么变，再看能拿去发布什么、跑起来什么样，
			// 最后才是 AI 在干什么与低频表单——人打开工作台首先想知道的是“这个目录现在什么状态”。
			const blocks = dir
				? [
						h(
							Block,
							{
								key: "files",
								stacked: dock,
								t,
								title: t("block.files"),
								span: "wide",
								// 停靠栏是竖排长条，块高不能由外层 flex 决定（拉长后底下就是一片白）：
								// 给一个固定高度的内容区，树在里面自己滚动，块到此为止。
								height: dock ? 300 : undefined,
								maxHeight: dock ? 344 : undefined,
								right: h(
									"div",
									{ style: { display: "flex", alignItems: "center", gap: 6 } },
									h(Chip, null, folderNameOf(dir)),
									h(
										"button",
										{
											type: "button",
											onClick: () => setSettingsOpen(true),
											style: { ...btn("ghost", "sm"), height: 22 },
										},
										t("block.settings"),
									),
								),
							},
							h(FilesBlock, {
								t,
								dir,
								selectedPath: selectedDir,
								onSelectPath: selectFolder,
								activity,
								servers,
								runnable,
								pending,
								onStartPath: startService,
								onStopPath: stopService,
								onPickFile: pickFile,
							}),
						),
						h(Block, { stacked: dock, key: "ship", t, title: t("block.ship") }, h(Ship, { t, project: shipProject, onOpenSettings: () => setSettingsOpen(true), onPublish: publish, onDeploy: deployService, onAskAi: askGit, onGitAction: runGitAction, gitRun, gitBusy: Boolean(gitRun), busy, results, builds: (data && data.builds) || [], jobs: (data && data.jobs) || [], deploys: (data && data.deploys) || [], snapshots, onRollback: rollbackService, rollbackBusy: busy === "rollback", onRefresh: refresh })),
						// 停靠栏也放过程：改动卡片并进时间线，不再单开一块。
						h(
							Block,
							{ stacked: dock, key: "timeline", t, title: t("block.timeline"), right: h(Chip, null, `${activity.length}`) },
							h(TimelineBlock, { t, activity, sessionId }),
						),
						h(
							Block,
							{
								key: "run", stacked: dock,
								t,
								title: t("block.run"),
								span: "wide",
								maxHeight: dock ? 360 : undefined,
								right: h(
									"Chip",
									{ tone: previewServer && previewServer.status === "running" ? "success" : "default" },
									previewServer ? `:${previewServer.port || "?"}` : t("preview.none"),
								),
							},
							// 运行与预览：多个项目同时跑时用页签切，页签名是文件夹名。
							h(
								"div",
								{ style: { height: dock ? 260 : 340, minWidth: 0, display: "flex", flexDirection: "column" } },
								h(PreviewTile, { t, servers: liveServers, activeId: previewId, onPick: setPreviewId, logs, pending, onStart: startService, onStop: stopService, onTest: testService, onClear: clearServiceLogs, onBuild: buildService, jobs: (data && data.jobs) || [], dir }),
							),
							h("div", { style: { ...muted, fontFamily: C.mono, wordBreak: "break-all" } }, command || "—"),
						),
					]
				: [];

			return h(
				"div",
				{ style: S.panel },
				error ? h("div", { style: { padding: "6px 16px", fontSize: 12, color: C.error, borderBottom: `1px solid ${C.border2}` } }, `${t("error.prefix")}: ${error}`) : null,
				notice
					? h(
							"div",
							{
								style: {
									// 提示浮在内容上方，不参与布局：切换项目/打开文件时它出现又消失，
									// 如果占一行会把下面的标题和画布顶上顶下，看着像整页在抖。
									// 居中且按内容收窄，避免盖住左上角的项目名。
									position: "absolute",
									top: 8,
									left: "50%",
									transform: "translateX(-50%)",
									maxWidth: "min(560px, 80%)",
									zIndex: 20,
									padding: "7px 12px",
									fontSize: 12,
									textAlign: "center",
									whiteSpace: "nowrap",
									overflow: "hidden",
									textOverflow: "ellipsis",
									color: notice.tone === "error" ? C.error : C.success,
									background: C.bg1,
									border: `1px solid ${C.border2}`,
									borderRadius: C.rMd,
									boxShadow: C.shadow,
									// 只读提示，不挡住下面的按钮；4.2 秒后自己消失。
									pointerEvents: "none",
								},
							},
							notice.text,
						)
					: null,
				h(
					"div",
					{ style: dock ? { ...S.body, padding: 0 } : S.body },
					dir
						? h(
								"div",
								{ style: S.main },
								// 停靠版标题栏已经用下拉显示了工作区，内容区不再重复一遍大标题。
								dock
									? null
									: h(
											"div",
											{ style: S.mainHead },
											h(
												"div",
												{ style: S.mainTitleRow },
												h(
													"span",
													{ style: { position: "relative", display: "inline-flex", minWidth: 0 } },
													h(
														"button",
														{
															type: "button",
															title: t("switch.title"),
															"aria-haspopup": "menu",
															"aria-expanded": switcherOpen,
															onClick: () => setSwitcherOpen((value) => !value),
															onKeyDown: (event) => {
																if (event.key === "Escape") setSwitcherOpen(false);
															},
															style: {
																...S.mainTitle,
																display: "inline-flex",
																alignItems: "center",
																gap: 6,
																maxWidth: 520,
																minWidth: 0,
																appearance: "none",
																border: "none",
																background: "transparent",
																padding: 0,
																color: C.label1,
																font: "inherit",
																fontSize: 16,
																fontWeight: 600,
																cursor: "pointer",
															},
														},
														h(
															"span",
															{ style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
															headTitle || t("empty.title"),
														),
														h("span", { style: { flex: "0 0 auto", fontSize: 10, color: C.label3, lineHeight: 1 } }, "▾"),
													),
													// 遮罩负责「点外面收起」，菜单自己要落在标题下面，所以两者是兄弟节点：
													// 把菜单放进 fixed 遮罩里会被遮罩的定位带着跑到左上角。
													switcherOpen
														? h("div", {
																key: "switch-shade",
																onClick: () => setSwitcherOpen(false),
																style: { position: "fixed", top: 0, right: 0, bottom: 0, left: 0, zIndex: 29 },
															})
														: null,
													switcherOpen
														? h(
																"div",
																{
																	key: "switch-menu",
																	role: "menu",
																	style: {
																		position: "absolute",
																		top: "calc(100% + 6px)",
																		left: 0,
																		zIndex: 30,
																		minWidth: 260,
																		maxWidth: 440,
																		maxHeight: 360,
																		overflowY: "auto",
																		padding: 6,
																		display: "flex",
																		flexDirection: "column",
																		gap: 2,
																		background: C.bg1,
																		border: `1px solid ${C.border2}`,
																		borderRadius: C.rMd,
																		boxShadow: C.shadow,
																	},
																},
																switchItems.map((item) =>
																	h(SwitchRow, {
																		key: item.path,
																		active: sameFolder(item.path, selectedDir),
																		label: item.label,
																		title: item.path,
																		onClick: () => {
																			setSwitcherOpen(false);
																			void selectFolder(item.path);
																		},
																	}),
																),
															)
														: null,
												),
												headProject ? h(Dot, { status: headStatus }) : null,
												headProject ? h(Chip, { tone: statusTone(headStatus) }, t("status." + headStatus)) : null,
												headPort ? h(Chip, null, `:${headPort}`) : null,
											),
											h("div", { style: S.mainPath }, selectedDir || (project ? project.path : "") || "—"),
										),
								// 这一块的主体永远是「当前会话那个文件夹」，所以不需要“先选一个项目”。
								h(
									"div",
									{ style: dock ? { ...S.board, padding: "10px 12px 20px" } : { ...S.board, padding: "8px 12px 12px", display: "flex" } },
									dock
										? h("div", { style: { ...S.boardInner, flexDirection: "column", gap: 10 } }, blocks)
										: h(TilesBoard, { t, storeKey: dir || "default", tiles }),
								),
							)
						: h(
								"div",
								{ style: { ...muted, padding: "24px 16px", display: "flex", alignItems: "center", gap: 10 } },
								h("span", null, t("follow.none")),
								h(
									"button",
									{ type: "button", onClick: () => setSettingsOpen(true), style: btn("ghost", "sm") },
									t("block.settings"),
								),
							),
				),
				settingsOpen
					? h(
						"div",
						{
							style: {
								position: "absolute",
								inset: 0,
								zIndex: 40,
								display: "flex",
								justifyContent: "flex-end",
								background: "rgba(15,20,18,.28)",
							},
							onClick: (event) => {
								if (event.target === event.currentTarget) setSettingsOpen(false);
							},
						},
						h(
							"div",
							{
								style: {
									width: "min(430px, 94%)",
									height: "100%",
									background: C.bg1,
									borderLeft: `1px solid ${C.border2}`,
									boxShadow: "-12px 0 32px rgba(0,0,0,.16)",
									display: "flex",
									flexDirection: "column",
									minHeight: 0,
								},
							},
							h(
								"div",
								{
									style: {
										display: "flex",
										alignItems: "center",
										gap: 8,
										padding: "10px 12px",
										borderBottom: `1px solid ${C.border2}`,
										flex: "0 0 auto",
									},
								},
								h("span", { style: { flex: "1 1 auto", fontSize: 12.5, fontWeight: 600, color: C.label1 } }, t("block.settings")),
								settingsDir
									? h("span", { style: { fontFamily: C.mono, fontSize: 11, color: C.label3, maxWidth: 190, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, settingsDir)
									: null,
								h(
									"button",
									{
										type: "button",
										title: t("action.cancel"),
										"aria-label": t("action.cancel"),
										onClick: () => setSettingsOpen(false),
										style: { ...btn("ghost", "sm"), height: 22, padding: "0 8px" },
									},
									"\u2715",
								),
							),
							h(
								"div",
								{ style: { flex: "1 1 auto", overflow: "auto", padding: "10px 12px 24px", minHeight: 0 } },
								dir
									? h(Settings, { t, project: settingsProject, data, onUpdate: updateWorkspace, onRemove: removeWorkspace, onNotify: notify, busy })
									: h(
											"div",
											{ style: { display: "flex", flexDirection: "column", gap: 10, maxWidth: 260 } },
											h(DirPicker, { t, onPick: (folder) => void addWorkspace(folder), label: t("settings.pickFolder"), variant: "primary" }),
										),
							),
						),
					)
					: null,
			);
		}

// ------------------------------------------------------------ 可拖拽布局
		// 用户要的是「框能拖、能缩放、位置记得住」。没有引入第三方布局库：
		// 每个块只存 {x, y, w, h}，绝对定位 + pointer 事件就能覆盖需求。
		// 关键约束：
		//   · 8px 吸附，拖起来不会像素级抖动；
		//   · 最小 260×160，避免缩成一个点再也点不中；
		//   · 布局按工作区路径存 localStorage，换项目各用各的，另有「重置布局」；
		//   · 拖动时盖一层透明遮罩——否则指针滑到 iframe 预览上会被它吃掉，
		//     表现为「拖到中间就卡住」。
		const TILE_SNAP = 8;
		const TILE_MIN_W = 260;
		const TILE_MIN_H = 160;
		// 百分比下界：以像素做下限时，右列 19% 宽（约 246px）本身就过不了 260px，
		// 所以联动缩放统一用画布百分比，和原来的自由缩放下限保持一致。
		const TILE_MIN_PCT_W = 12;
		const TILE_MIN_PCT_H = 8;
		// 相邻判定：默认布局列间留 0.9%，拖动过的人也可能留一点缝；缝在 3% 内仍算贴着。
		const TILE_LINK_GAP = 3;
		const TILE_EDGE_EPS = 0.55;

		// 找压在指定边上的邻居：共享边（允许一点缝）且另一轴有重叠，才算相邻。
		// 多个邻居（如预览左边界同时贴文件、发布两块）会一起让位，按同一个位移处理。
		function linkedNeighbors(layout, key, side) {
			const base = layout[key];
			const found = [];
			if (!base) return found;
			for (const otherKey of Object.keys(layout)) {
				const box = layout[otherKey];
				if (otherKey === key || !box) continue;
				const overlapX = Math.max(0, Math.min(base.x + base.w, box.x + box.w) - Math.max(base.x, box.x));
				const overlapY = Math.max(0, Math.min(base.y + base.h, box.y + box.h) - Math.max(base.y, box.y));
				if (side === "e" && overlapY > 0.01) {
					const gap = box.x - (base.x + base.w);
					if (gap >= -TILE_EDGE_EPS && gap <= TILE_LINK_GAP) found.push({ key: otherKey, box });
				} else if (side === "w" && overlapY > 0.01) {
					const gap = base.x - (box.x + box.w);
					if (gap >= -TILE_EDGE_EPS && gap <= TILE_LINK_GAP) found.push({ key: otherKey, box });
				} else if (side === "s" && overlapX > 0.01) {
					const gap = box.y - (base.y + base.h);
					if (gap >= -TILE_EDGE_EPS && gap <= TILE_LINK_GAP) found.push({ key: otherKey, box });
				} else if (side === "n" && overlapX > 0.01) {
					const gap = base.y - (box.y + box.h);
					if (gap >= -TILE_EDGE_EPS && gap <= TILE_LINK_GAP) found.push({ key: otherKey, box });
				}
			}
			return found;
		}

		// 单轴联动：算出允许的位移，所有邻居的近边跟着动、外侧边不动。
		// 边界包括画布、自己最小尺寸、每个邻居最小尺寸；到任何一条就停，不继续推下一张。
		function linkedAxis(layout, key, side, delta) {
			const base = layout[key];
			let lower = -Infinity;
			let upper = Infinity;
			if (side === "e") {
				lower = TILE_MIN_PCT_W - base.w;
				upper = 100 - base.x - base.w;
			} else if (side === "w") {
				lower = Math.max(-base.x, TILE_MIN_PCT_W - base.w);
				upper = base.w - TILE_MIN_PCT_W;
			} else if (side === "s") {
				lower = TILE_MIN_PCT_H - base.h;
				upper = 100 - base.y - base.h;
			} else if (side === "n") {
				lower = Math.max(-base.y, TILE_MIN_PCT_H - base.h);
				upper = base.h - TILE_MIN_PCT_H;
			}
			const neighbors = linkedNeighbors(layout, key, side);
			for (const neighbor of neighbors) {
				if (side === "e") upper = Math.min(upper, neighbor.box.w - TILE_MIN_PCT_W);
				else if (side === "w") lower = Math.max(lower, TILE_MIN_PCT_W - neighbor.box.w);
				else if (side === "s") upper = Math.min(upper, neighbor.box.h - TILE_MIN_PCT_H);
				else if (side === "n") lower = Math.max(lower, TILE_MIN_PCT_H - neighbor.box.h);
			}
			const clamped = lower <= upper ? Math.min(upper, Math.max(lower, delta)) : 0;
			return { delta: clamped, neighbors };
		}

		// 拖边/角改尺寸：被拖的边跟着指针，邻边同步移动，另一条外侧边保持不动。
		// 这样拖大中间的框时，左右/上下的框会自己缩小；拖小时再长回来。
		function resizeLayout(layout, key, edge, dxPct, dyPct) {
			const base = layout[key];
			if (!base) return layout;
			const next = { ...layout };
			let box = { ...base };
			const hasE = edge.includes("e");
			const hasW = edge.includes("w");
			const hasS = edge.includes("s");
			const hasN = edge.includes("n");

			if (hasE) {
				const raw = snapPct(base.w + dxPct);
				const axis = linkedAxis(layout, key, "e", raw - base.w);
				box = { ...box, w: base.w + axis.delta };
				for (const neighbor of axis.neighbors) {
					const current = next[neighbor.key] || neighbor.box;
					next[neighbor.key] = { ...current, x: current.x + axis.delta, w: current.w - axis.delta };
				}
			} else if (hasW) {
				const rawX = snapPct(base.x + dxPct);
				const axis = linkedAxis(layout, key, "w", rawX - base.x);
				box = { ...box, x: base.x + axis.delta, w: base.w - axis.delta };
				for (const neighbor of axis.neighbors) {
					const current = next[neighbor.key] || neighbor.box;
					next[neighbor.key] = { ...current, w: current.w + axis.delta };
				}
			}

			if (hasS) {
				const raw = snapPct(base.h + dyPct);
				const axis = linkedAxis(layout, key, "s", raw - base.h);
				box = { ...box, h: base.h + axis.delta };
				for (const neighbor of axis.neighbors) {
					const current = next[neighbor.key] || neighbor.box;
					next[neighbor.key] = { ...current, y: current.y + axis.delta, h: current.h - axis.delta };
				}
			} else if (hasN) {
				const rawY = snapPct(base.y + dyPct);
				const axis = linkedAxis(layout, key, "n", rawY - base.y);
				box = { ...box, y: base.y + axis.delta, h: base.h - axis.delta };
				for (const neighbor of axis.neighbors) {
					const current = next[neighbor.key] || neighbor.box;
					next[neighbor.key] = { ...current, h: current.h + axis.delta };
				}
			}

			next[key] = box;
			return next;
		}
		// v2：默认布局换了两列/三列自适应，旧布局里的高度不再合适，换 key 让旧值自然失效。
		// v5：设置不再占一个框，旧布局里的 settings 位置会变成空洞，换 key 让它失效。
		// v6：改动文件并进过程时间线的每轮卡片，旧布局里的 changes 位置会空出来，换 key 重排右列。
		const TILE_STORE = "dsh-dev-workbench:tiles:v6:";

// 默认布局用百分比，不用像素。
		// 这一条是被现实逼出来的：像素布局必须先量到容器尺寸，而容器在视图切进来 / 侧栏开合时会变，
		// 量早一次就永久错位（框只占左边一截、底下留白）。百分比交给 CSS 参与计算，
		// 任何时候渲染都能铺满，不需要测量。
		function defaultTileLayout() {
			const gap = 0.9;
			const left = 19.6;
			const midW = 59.4;
			const right = 100 - left - midW - gap * 2;
			const midX = left + gap;
			const rightX = midX + midW + gap;
			return {
				// 左列：文件 / 发布配置 / 设置
				files: { x: 0, y: 0, w: left, h: 58 },
				ship: { x: 0, y: 58.9, w: left, h: 41.1 },
				// 中列：只放运行与预览，占满整列
				preview: { x: midX, y: 0, w: midW, h: 100 },
				// 右列：过程时间线（含每轮改动卡片）→ 子 agent 编排
				timeline: { x: rightX, y: 0, w: right, h: 75.9 },
				agents: { x: rightX, y: 76.8, w: right, h: 23.2 },
			};
		}

		const snapPct = (value) => Math.round(Number(value || 0) * 2) / 2;

		// 活动流里的正文可能很长（整段思考），块里只留开头，完整内容去 AI 动态里看。
		function clipText(value, limit) {
			const text = String(value === undefined || value === null ? "" : value);
			const max = Number(limit) || 200;
			return text.length > max ? text.slice(0, max) + "…" : text;
		}

		// 只接受形状正确的百分比项：老版本存的是像素（数值几百上千），会被这里丢掉并回落到默认。
		function readTileLayout(key) {
			const fallback = defaultTileLayout();
			try {
				if (typeof localStorage === "undefined") return fallback;
				const raw = localStorage.getItem(TILE_STORE + key);
				if (!raw) return fallback;
				const saved = JSON.parse(raw);
				const merged = { ...fallback };
				for (const name of Object.keys(merged)) {
					const box = saved && saved[name];
					if (!box) continue;
					const ok =
						["x", "y", "w", "h"].every((field) => typeof box[field] === "number" && Number.isFinite(box[field])) &&
						box.w > 0 &&
						box.h > 0 &&
						box.x >= 0 &&
						box.y >= 0 &&
						box.x + box.w <= 101 &&
						box.y + box.h <= 101;
					if (ok) merged[name] = { x: box.x, y: box.y, w: box.w, h: box.h };
				}
				return merged;
			} catch {
				return fallback;
			}
		}

		function saveTileLayout(key, layout) {
			try {
				if (typeof localStorage === "undefined") return;
				localStorage.setItem(TILE_STORE + key, JSON.stringify(layout));
			} catch {
				/* 存不下也不影响当前这一屏 */
			}
		}

		function TilesBoard(props) {
			const { t, storeKey, tiles } = props;
			const [layout, setLayout] = useState(() => readTileLayout(storeKey));
			const [drag, setDrag] = useState(null);
			const layoutRef = useRef(layout);
			const canvasRef = useRef(null);
			const dragInfo = useRef(null);

			useEffect(() => {
				layoutRef.current = layout;
			}, [layout]);

			// 换工作区就换布局：每个文件夹的排布互不影响。
			useEffect(() => {
				setLayout(readTileLayout(storeKey));
			}, [storeKey]);

			const begin = useCallback((event, key, mode, edge) => {
				if (event && event.button !== undefined && event.button !== 0) return;
				const origin = layoutRef.current[key];
				if (!origin) return;
				const canvas = canvasRef.current;
				const rect = canvas && typeof canvas.getBoundingClientRect === "function" ? canvas.getBoundingClientRect() : null;
				dragInfo.current = { width: rect && rect.width ? rect.width : 1000, height: rect && rect.height ? rect.height : 700 };
				try {
					if (event.currentTarget && typeof event.currentTarget.setPointerCapture === "function") {
						event.currentTarget.setPointerCapture(event.pointerId);
					}
				} catch {
					/* 某些环境不支持，但靠 move/up 仍然能拖 */
				}
				setDrag({ key, mode, edge, sx: event.clientX, sy: event.clientY, base: origin, snapshot: { ...layoutRef.current } });
			}, []);

			const move = useCallback(
				(event) => {
					if (!drag) return;
					const info = dragInfo.current || { width: 1000, height: 700 };
					const dxPct = ((Number(event.clientX) - drag.sx) / info.width) * 100;
					const dyPct = ((Number(event.clientY) - drag.sy) / info.height) * 100;
					setLayout((prev) => {
						const base = drag.base;
						if (drag.mode === "resize") {
							// 必须从按下时的布局快照重算，不能基于上一帧的 prev：
							// 上一帧邻居已经让过位，再按总位移缩一次会把邻居挤双份，
							// 邻居碰到下限后当前框又会突然回弹，表现就是「随便一拖大小乱变」。
							const next = resizeLayout(drag.snapshot, drag.key, drag.edge || "se", dxPct, dyPct);
							// 手指刚抬起来时 React 可能还没跑完这一帧的 effect；
							// 这里同步写 ref，松手保存的才是最后一次拖到的布局。
							layoutRef.current = next;
							return next;
						}
						const next = {
							...prev,
							[drag.key]: {
								x: Math.min(100 - base.w, Math.max(0, snapPct(base.x + dxPct))),
								y: Math.min(100 - base.h, Math.max(0, snapPct(base.y + dyPct))),
								w: base.w,
								h: base.h,
							},
						};
						layoutRef.current = next;
						return next;
					});
				},
				[drag],
			);

			const end = useCallback(() => {
				if (!drag) return;
				setDrag(null);
				saveTileLayout(storeKey, layoutRef.current);
			}, [drag, storeKey]);

			const reset = useCallback(() => {
				try {
					if (typeof localStorage !== "undefined") localStorage.removeItem(TILE_STORE + storeKey);
				} catch {
					/* ignore */
				}
				setLayout(defaultTileLayout());
			}, [storeKey]);

			return h(
				"div",
				{ style: { position: "relative", flex: "1 1 auto", width: "100%", minHeight: 0, paddingTop: 24 } },
				h(
					"div",
					{ style: { position: "absolute", top: 0, right: 0, zIndex: 5 } },
					h("button", { type: "button", style: { ...btn("ghost", "sm"), height: 22 }, onClick: reset }, t("tile.reset")),
				),
				// 框的坐标以这块内层画布为准：它的上沿留了 24px 给「重置布局」，所以百分比高度不会被按钮压掉。
				h(
					"div",
					{ ref: canvasRef, style: { position: "absolute", top: 24, left: 0, right: 0, bottom: 0 } },
					// tiles 里可能有 null（某个块没数据时直接给 null），先滤掉再摆位。
					tiles.filter(Boolean).map((tile) => {
					const box = layout[tile.key] || { x: 0, y: 0, w: 20, h: 20 };
					const active = drag && drag.key === tile.key;
					return h(
						"section",
						{
							key: tile.key,
							style: {
								position: "absolute",
								left: box.x + "%",
								top: box.y + "%",
								width: box.w + "%",
								height: box.h + "%",
								display: "flex",
								flexDirection: "column",
								// 不设最小像素：右列两块只分到 9% 宽（约 120px），
								// 一设 170px 就会撑出列外压住中列。缩放的下限交给拖动时的 12%×8% 管。
								minWidth: 0,
								minHeight: 0,
								background: C.bg1,
								border: `1px solid ${active ? C.brand : C.border2}`,
								borderRadius: C.rMd,
								overflow: "hidden",
								boxShadow: active ? "0 10px 28px rgba(0,0,0,.16)" : "none",
							},
						},
						h(
							"div",
							{
								onPointerDown: (event) => begin(event, tile.key, "move"),
								onPointerMove: move,
								onPointerUp: end,
								onPointerCancel: end,
								style: {
									display: "flex",
									alignItems: "center",
									gap: 8,
									padding: "0 8px",
									height: 30,
									flex: "0 0 auto",
									background: C.bg2,
									borderBottom: `1px solid ${C.border2}`,
									cursor: "grab",
									userSelect: "none",
								},
							},
							h("span", { style: { fontSize: 11.5, fontWeight: 600, letterSpacing: 0.4, textTransform: "uppercase", color: C.label2 } }, tile.title),
							h("div", { style: { flex: "1 1 auto" } }),
							tile.right || null,
						),
						h(
						"div",
						{ style: { flex: "1 1 auto", minHeight: 0, overflow: "hidden", padding: "10px 12px", display: "flex", flexDirection: "column" } },
						tile.body,
					),
						// 四边 + 四角都能拖：边条只占 4px，角块 12px；只有右下角画一道斜纹当前提示。
						[
							["w", { left: 0, top: 12, bottom: 12, width: 4, cursor: "ew-resize" }],
							["e", { right: 0, top: 12, bottom: 12, width: 4, cursor: "ew-resize" }],
							["n", { top: 0, left: 12, right: 12, height: 4, cursor: "ns-resize" }],
							["s", { bottom: 0, left: 12, right: 12, height: 4, cursor: "ns-resize" }],
							["nw", { left: 0, top: 0, width: 12, height: 12, cursor: "nwse-resize" }],
							["ne", { right: 0, top: 0, width: 12, height: 12, cursor: "nesw-resize" }],
							["sw", { left: 0, bottom: 0, width: 12, height: 12, cursor: "nesw-resize" }],
							["se", { right: 0, bottom: 0, width: 14, height: 14, cursor: "nwse-resize" }],
						].map(([edge, style]) =>
							h("div", {
								key: edge,
								"data-edge": edge,
								onPointerDown: (event) => begin(event, tile.key, "resize", edge),
								onPointerMove: move,
								onPointerUp: end,
								onPointerCancel: end,
								title: t("tile.resize"),
								style: {
									position: "absolute",
									zIndex: edge.length === 2 ? 4 : 3,
									...style,
									...(edge === "se"
										? {
												background: `linear-gradient(135deg, transparent 50%, ${C.border2} 50%)`,
												borderBottomRightRadius: C.rMd,
											}
										: { background: "transparent" }),
								},
							}),
						),
					);
				}),
				// 拖动期间盖住整块画布：指针一进 iframe 预览，pointermove 就没了，框会卡住。
				drag
					? h("div", {
							style: {
								position: "absolute",
								inset: 0,
								zIndex: 3,
								cursor:
								drag.mode !== "resize"
									? "grabbing"
									: drag.edge === "e" || drag.edge === "w"
										? "ew-resize"
										: drag.edge === "n" || drag.edge === "s"
											? "ns-resize"
											: drag.edge === "ne" || drag.edge === "sw"
												? "nesw-resize"
												: "nwse-resize",
							},
						})
					: null,
				),
			);
		}

// 子 agent 编排：活动流里只有零散的「启动/结束」条目，这里按标题还原成
		// 「运行中 / 已结束」两组，至少能看出现在有几个在跑、跑的是什么。
		function AgentsBlock(props) {
			const { t, activity } = props;
			const running = [];
			const finished = [];
			for (const item of activity) {
				if (!item || (item.kind !== "subagent" && item.kind !== "workflow")) continue;
				const title = String(item.title || "");
				const row = { label: clipText(title, 64), at: item.at };
				// 标题里带「结束」的算已结束；其余（启动、阶段、通用事件）先按运行中展示。
				if (title.includes("结束") || title.includes("完成")) finished.push(row);
				else running.push(row);
			}
			if (!running.length && !finished.length) return h("div", { style: muted }, t("agents.empty"));
			const group = (label, rows, tone) =>
				rows.length
					? h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: 6 } },
							h("div", { style: sectionTitle }, `${label} · ${rows.length}`),
							rows.slice(-20).map((row, index) =>
								h(
									"div",
									{ key: `${label}-${index}`, style: { display: "flex", alignItems: "center", gap: 6, fontSize: 12 } },
									h("span", { style: { width: 6, height: 6, borderRadius: 3, background: tone, flex: "0 0 auto" } }),
									h("span", { style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, row.label),
									h("span", { style: { ...muted, fontFamily: C.mono, fontSize: 10.5 } }, formatTime(row.at)),
								),
							),
						)
					: null;
			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 10, height: "100%", overflow: "auto" } },
				group(t("agents.running"), running, C.success),
				group(t("agents.finished"), finished, C.label3),
			);
		}

		// 过程时间线：思考 / 工具 / 改动按时间并成一条流，再按「用户这一轮说了什么」分组。
		// 回复不在这里：对话视图负责正文，塞进过程流只会把工具和改动挤出视口。
		// 历史来自 /timeline（宿主从会话日志回放），实时来自 /activity + SSE；两边都带 srcSeq，
		// 按它去重后合并，所以重开旧会话也能看到当时的过程。
		const TIMELINE_LIMIT = 80;
		function TimelineBlock(props) {
			const { t, activity, sessionId } = props;
			const [filter, setFilter] = useState("all");
			const [expanded, setExpanded] = useState({});
			// 思考默认收起：整段推演展开后很长，不点开就不占视口。
			// 单独一行和连续思考里的每一条各记一个开关键，互不影响。
			const [openThink, setOpenThink] = useState({});
			// 重开旧会话时 activity 是空的，过程全靠宿主从会话日志回放（/timeline）。
			// 实时流到达后再按 srcSeq 去重合并，避免同一条工具调用出现两次。
			const [history, setHistory] = useState([]);
			useEffect(() => {
				let alive = true;
				setHistory([]);
				if (!sessionId) {
					return () => {
						alive = false;
					};
				}
				api(`/timeline?sessionId=${encodeURIComponent(sessionId)}&limit=200`)
					.then((res) => {
						if (!alive) return;
						const list = res && Array.isArray(res.items) ? res.items : [];
						setHistory(list.filter((item) => item && item.kind));
					})
					.catch(() => {
						if (alive) setHistory([]);
					});
				return () => {
					alive = false;
				};
			}, [sessionId]);
			const kinds = {
				thinking: t("timeline.thinking"),
				tool: t("timeline.tool"),
				files: t("timeline.files"),
				subagent: t("timeline.subagent"),
				workflow: t("timeline.workflow"),
				session: t("timeline.session"),
				user: t("timeline.user"),
				note: t("timeline.note"),
				error: t("timeline.error"),
			};
			// 会话 id 在宿主里可能带 `session-` 前缀，比较前先抹平。
			const sameSession = (a, b) => {
				const norm = (value) => String(value || "").replace(/^session-/, "");
				if (!a || !b) return true;
				return norm(a) === norm(b);
			};
			// activity 是全进程混合的：别的会话、后台子 agent 都会往里推，这里只留当前会话的。
			// reply 也不进过程流——回复正文归对话视图，几千字的回答会把工具挤出去。
			const live = (Array.isArray(activity) ? activity : []).filter(
				(item) =>
					item &&
					item.kind &&
					item.kind !== "reply" &&
					(!sessionId || !item.sessionId || sameSession(item.sessionId, sessionId)),
			);
			const liveSeqs = new Set(live.map((item) => Number(item.srcSeq) || 0).filter(Boolean));
			const liveUserTexts = new Set(live.filter((item) => item.kind === "user").map((item) => String(item.detail || "").trim()));
			const historyRows = (Array.isArray(history) ? history : [])
				.filter((item) => item && item.kind)
				.filter((item) => {
					const seq = Number(item.srcSeq) || 0;
					if (seq && liveSeqs.has(seq)) return false;
					// 老事件可能没有 seq；同一条用户消息再从文本兜一层，避免重开后第一条出现两次。
					return !(item.kind === "user" && liveUserTexts.has(String(item.detail || "").trim()));
				})
				.map((item) => ({ ...item, history: true }));
			// 历史与实时混排后再按时间归位：不能简单拼在最前面，否则上一轮的工具会跑到这一轮的思考前面。
			// 缺时间戳的条目排到最后，至少不打断已有顺序。
			const all = [...historyRows, ...live].sort(
				(a, b) => (Number(a.at) || Number.MAX_SAFE_INTEGER) - (Number(b.at) || Number.MAX_SAFE_INTEGER) || (Number(a.srcSeq) || 0) - (Number(b.srcSeq) || 0),
			);
			const counts = { all: all.length, thinking: 0, tool: 0, files: 0 };
			for (const item of all) if (counts[item.kind] !== undefined) counts[item.kind] += 1;
			const filtered = filter === "all" ? all : all.filter((item) => item.kind === filter);
			const rows = [];
			if (filter === "all") {
				// 连续思考折成一行：一轮里模型常常连发好几条「思考」，
				// 每条都占一行会把真正的工具调用和改动挤出视口。
				for (const item of filtered) {
					if (item.kind === "thinking") {
						const last = rows[rows.length - 1];
						if (last && last.kind === "thinking" && last.group) {
							last.items.push(item);
							last.at = item.at;
							last.seq = item.seq || last.seq;
							last.detail = item.detail;
							continue;
						}
						rows.push({ kind: "thinking", group: true, items: [item], at: item.at, seq: item.seq, detail: item.detail });
					} else {
						rows.push({ kind: item.kind, item });
					}
				}
			} else {
				// 筛到「思考」时按条看：再折起来就只剩一行了。
				for (const item of filtered) rows.push({ kind: item.kind, item });
			}
			// 只有一条思考时不套「×1」：按普通行显示，别让每个思考都多一个箭头。
			for (const row of rows) {
				if (row.group && row.items.length === 1) {
					row.group = false;
					row.item = row.items[0];
				}
			}
			// 过程流按条数封顶，历史与实时一视同仁：旧会话回放 200 条也只看最近 80 条。
			// 但这一轮的用户消息可能被上限截掉，只剩一屏工具就看不出「在做什么」——
			// 把它补回轮首当标题；这样即使一轮跑了几百个工具，轮次上下文仍留得住。
			let visible = rows;
			if (rows.length > TIMELINE_LIMIT) {
				const start = rows.length - TIMELINE_LIMIT;
				visible = rows.slice(start);
				for (let index = start - 1; index >= 0; index -= 1) {
					const item = rows[index] && rows[index].item;
					if (item && item.kind === "user") {
						visible = [rows[index], ...visible];
						break;
					}
				}
			}
			// filter=all 时按「用户这一轮说了什么」分组：一条用户消息开启一轮，
			// 后面的思考/工具/改动都缩进挂在它下面。筛到单一类型时保持平铺，方便连着扫。
			const groups = [];
			for (let index = 0; index < visible.length; index += 1) {
				const row = visible[index];
				const item = row.item;
				if (filter === "all" && item && item.kind === "user") {
					groups.push({ key: `turn-${item.seq || index}`, user: row, rows: [] });
				} else if (filter === "all" && groups.length) {
					groups[groups.length - 1].rows.push(row);
				} else {
					groups.push({ key: `loose-${index}`, user: null, rows: [row] });
				}
			}
			const boxRef = useRef(null);
			useEffect(() => {
				const node = boxRef.current;
				if (!node || typeof node.scrollHeight !== "number") return;
				node.scrollTop = node.scrollHeight;
			}, [activity, filter, history]);
			// 没有任何过程时不摆一排 0：空面板只留一句空态。
			if (!all.length) return h("div", { style: muted }, t("timeline.empty"));
			const chipRow = h(
				"div",
				{ style: { display: "flex", flexWrap: "wrap", gap: 4, flex: "0 0 auto" } },
				[
					["all", t("timeline.all")],
					["thinking", t("timeline.thinking")],
					["tool", t("timeline.tool")],
					["files", t("timeline.files")],
				].map(([key, label]) =>
					h(
						"button",
						{
							key,
							type: "button",
							onClick: () => setFilter(key),
							style: { ...btn(filter === key ? "secondary" : "ghost", "sm"), height: 20, padding: "0 6px", fontSize: 10.5 },
						},
						`${label} ${counts[key]}`,
					),
				),
			);
			const rowStyle = { display: "flex", gap: 6, alignItems: "baseline", fontSize: 11.5, lineHeight: 1.6 };
			const timeStyle = { ...muted, fontFamily: C.mono, fontSize: 10.5, flex: "0 0 auto" };
			const textStyle = { flex: "1 1 auto", minWidth: 0, color: C.label1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
			const labelStyle = (tone) => ({ color: tone, flex: "0 0 auto", fontWeight: 600 });
			const firstLine = (value) => String(value || "").split("\n").filter(Boolean)[0] || "";
			// 单条思考与连续思考里的每一条共用一套折叠行：默认只露第一行预览，
			// 点开才整段换行。连续思考外层已经写明「思考 ×N」，内层不再重复标签。
			const renderThinking = (item, key, gutter) => {
				const open = Boolean(openThink[key]);
				const detail = String(item.detail || "");
				const toggle = () => setOpenThink((prev) => ({ ...prev, [key]: !prev[key] }));
				return h(
					"div",
					{ key, style: { display: "flex", flexDirection: "column", gap: 2, paddingTop: 1, paddingBottom: 1, paddingLeft: gutter || 0 } },
					h(
						"div",
						{
							role: "button",
							tabIndex: 0,
							title: t(open ? "timeline.collapseThinking" : "timeline.expandThinking"),
							onClick: toggle,
							onKeyDown: (event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									toggle();
								}
							},
							style: { ...rowStyle, cursor: "pointer" },
						},
						h("span", { style: timeStyle }, formatTime(item.at)),
						gutter ? null : h("span", { style: labelStyle(C.label3) }, kinds.thinking),
						open ? null : h("span", { style: textStyle }, firstLine(detail)),
						h("span", { style: { flex: "0 0 auto", color: C.label3, fontSize: 9 } }, open ? "▾" : "▸"),
					),
					open
						? h(
								"div",
								{ style: { paddingLeft: 12, fontSize: 11.5, lineHeight: 1.6, color: C.label2, whiteSpace: "pre-wrap", wordBreak: "break-word" } },
								detail,
							)
						: null,
				);
			};
			const renderRow = (row, index) => {
				// 改动汇总整轮一条，直接画成卡片；它不再占用单独的文件块。
				if (row.kind === "files" && row.item) {
					return h(ChangedFilesCard, { key: `card-${row.item.seq || index}`, t, item: { ...row.item, sessionId: row.item.sessionId || sessionId } });
				}
				if (row.group) {
					const groupKey = row.seq || index;
					const open = Boolean(expanded[groupKey]);
					return h(
						"div",
						{ key: `group-${groupKey}`, style: { display: "flex", flexDirection: "column", gap: 1 } },
						h(
							"div",
							{
								role: "button",
								tabIndex: 0,
								title: t(open ? "timeline.collapse" : "timeline.expand"),
								onClick: () => setExpanded((prev) => ({ ...prev, [groupKey]: !prev[groupKey] })),
								onKeyDown: (event) => {
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										setExpanded((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
									}
								},
								style: { ...rowStyle, cursor: "pointer" },
							},
							h("span", { style: timeStyle }, formatTime(row.at)),
							h("span", { style: labelStyle(C.label3) }, `${t("timeline.thinking")} ×${row.items.length}`),
							h("span", { style: textStyle }, firstLine(row.detail)),
							h("span", { style: { flex: "0 0 auto", color: C.label3, fontSize: 9 } }, open ? "▾" : "▸"),
						),
						open
							? row.items.map((item, itemIndex) => renderThinking(item, `group-${groupKey}-${itemIndex}`, 12))
							: null,
					);
				}
				const item = row.item;
				if (item.kind === "user") {
					// 用户消息是这一轮任务的「题目」：给它一层浅底，滚动时能和思考/工具区分开。
					// 历史补录没有事件时间，不显示假的时间戳。
					return h(
						"div",
						{ key: `user-${item.seq || index}`, style: { display: "flex", flexDirection: "column", gap: 3, padding: "2px 0" } },
						h(
							"div",
							{ style: rowStyle },
							item.history && !item.at ? null : h("span", { style: timeStyle }, formatTime(item.at)),
							h("span", { style: labelStyle(C.brand) }, kinds.user),
						),
						h(
							"div",
							{
								style: {
									fontSize: 11.5,
									lineHeight: 1.65,
									color: C.label1,
									background: C.bg1,
									border: `1px solid ${C.border1}`,
									borderRadius: C.rSm,
									padding: "4px 6px",
									whiteSpace: "pre-wrap",
									wordBreak: "break-word",
								},
							},
							String(item.detail || ""),
						),
					);
				}
				if (item.kind === "thinking") {
					return renderThinking(item, `think-${item.seq || index}`, 0);
				}
				const detail = firstLine(item.detail);
				const tone = item.kind === "tool" ? C.brand : item.kind === "files" ? C.success : item.kind === "thinking" ? C.label3 : item.kind === "error" ? C.error : C.label2;
				// 工具行只剩一个「编辑」「pwsh」看不出在改哪个文件、跑什么命令；
				// 参数预览里已经有 file_path / command，拼在工具名后面，窄栏里由省略号截断。
				const title = String(item.title || "");
				const preview = item.kind === "tool" && detail && detail !== title ? `${title} · ${detail}` : title || detail;
				return h(
					"div",
					{ key: `${item.seq || index}`, style: rowStyle },
					h("span", { style: timeStyle }, formatTime(item.at)),
					h("span", { style: labelStyle(tone) }, kinds[item.kind] || item.kind),
					h("span", { style: textStyle }, String(item.kind === "thinking" ? detail : preview || "")),
				);
			};
			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 5, height: "100%", minHeight: 0 } },
				chipRow,
				h(
					"div",
					{ ref: boxRef, style: { display: "flex", flexDirection: "column", gap: 5, flex: "1 1 auto", minHeight: 0, overflow: "auto" } },
					visible.length
						? groups.map((group, groupIndex) =>
								h(
									"div",
									{
										key: group.key,
										style: {
											display: "flex",
											flexDirection: "column",
											gap: 5,
											...(group.user ? { paddingTop: 6, borderTop: `1px solid ${C.border1}` } : null),
										},
									},
									group.user ? renderRow(group.user, groupIndex * 1000) : null,
									group.rows.length
										? h(
												"div",
												{
													style: {
														display: "flex",
														flexDirection: "column",
														gap: 5,
														...(group.user ? { paddingLeft: 8, marginLeft: 2, borderLeft: `1px solid ${C.border1}` } : null),
													},
												},
												group.rows.map((row, rowIndex) => renderRow(row, groupIndex * 1000 + rowIndex + 1)),
											)
										: null,
								),
							)
						: h("div", { style: muted }, t("timeline.none")),
				),
			);
		}

// 每轮结束的改动卡片：原来单独的「改动文件」块并进过程流，
// 一轮一张卡，默认只列 4 个文件，展开看完整列表；点文件行取逐行差异。
// 只认宿主的 workspace/changes 汇总，不再从工具调用猜「正在改什么」——
// 只读工具也带 path，猜出来的「本轮改动」有一半是假的。
function ChangedFilesCard(props) {
			const { t, item } = props;
			const files = Array.isArray(item && item.files) ? item.files : [];
			const [all, setAll] = useState(false);
			const [preview, setPreview] = useState({ key: "", loading: false, diff: null, error: "" });
			if (!files.length) return null;
			const total = Number(item.total) || files.length;
			const shown = all ? files.slice(0, 200) : files.slice(0, 4);
			const openDiff = async (file, rowIndex) => {
				const key = file.display || file.path || `file-${rowIndex}`;
				// 再点同一行就收起，避免卡片里同时堆好几份差异。
				if (preview.key === key) {
					setPreview({ key: "", loading: false, diff: null, error: "" });
					return;
				}
				const seq = Number(file.seq === undefined ? item.seq : file.seq) || 0;
				// summary.files 的位置就是 /diff 的 index；用原数组下标，不能换成折叠后的行号。
				const fileIndex = Number(file.index === undefined ? rowIndex : file.index) || 0;
				setPreview({ key, loading: true, diff: null, error: "" });
				try {
					const result = await api(
						`/diff?sessionId=${encodeURIComponent(file.sessionId || item.sessionId || "")}&seq=${seq}&index=${fileIndex}`,
					);
					setPreview({ key, loading: false, diff: result && result.diff ? result.diff : null, error: "" });
				} catch (failure) {
					setPreview({ key, loading: false, diff: null, error: failure && failure.message ? failure.message : String(failure) });
				}
			};
			const diffRows = (diff) => {
				if (!diff) return [];
				if (diff.kind !== "text") return [h("div", { key: "x", style: { ...muted, fontSize: 11 } }, diff.kind === "binary" ? t("changes.binary") : t("changes.oversized"))];
				const rows = [];
				for (const hunk of diff.hunks || []) {
					rows.push(h("div", { key: `h${rows.length}`, style: { ...muted, fontFamily: C.mono, fontSize: 10.5 } }, `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`));
					for (const line of hunk.lines || []) {
						const add = line.startsWith("+");
						const del = line.startsWith("-");
						rows.push(
							h(
								"div",
								{
									key: `l${rows.length}`,
									style: {
										fontFamily: C.mono,
										fontSize: 11,
										whiteSpace: "pre-wrap",
										wordBreak: "break-all",
										color: add ? C.success : del ? C.error : C.label2,
									},
								},
								line || " ",
							),
						);
					}
				}
				return rows.slice(0, 400);
			};
			const first = files[0];
			const firstName = first.display || first.path || "";
			const info = fileKindOf(firstName.split(/[\\/]/).pop() || firstName);
			return h(
				"div",
				{ style: { border: `1px solid ${C.border2}`, borderRadius: C.rSm, overflow: "hidden", margin: "2px 0", background: C.bg1 } },
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 5, padding: "5px 7px", minWidth: 0 } },
					h(FileIcon, { kind: info.kind, color: C.label3, size: 12 }),
					h("span", { style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11, fontWeight: 600, color: C.label1 } }, t("changes.cardTitle").replace("{count}", String(total))),
					h("span", { style: { color: C.success, fontFamily: C.mono, fontSize: 10.5, flex: "0 0 auto" } }, `+${Number(item.added) || 0}`),
					h("span", { style: { color: C.error, fontFamily: C.mono, fontSize: 10.5, flex: "0 0 auto" } }, `-${Number(item.deleted) || 0}`),
				),
				shown.map((file, rowIndex) => {
					const key = file.display || file.path || `file-${rowIndex}`;
					const name = String(key).split(/[\\/]/).filter(Boolean).pop() || key;
					const fileInfo = fileKindOf(name);
					return h(
						"div",
						{ key: `${key}-${rowIndex}`, style: { borderTop: `1px solid ${C.border1}` } },
						h(
							"div",
							{
								role: "button",
								tabIndex: 0,
								title: file.path || key,
								onClick: () => void openDiff(file, rowIndex),
								onKeyDown: (event) => {
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										void openDiff(file, rowIndex);
									}
								},
								style: { display: "flex", alignItems: "center", gap: 5, padding: "3px 7px", cursor: "pointer", minWidth: 0 },
							},
							h(FileIcon, { kind: fileInfo.kind, color: fileInfo.color, size: 11 }),
							h("span", { style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11, color: C.label1 } }, key),
							h("span", { style: { color: C.success, fontFamily: C.mono, fontSize: 10, flex: "0 0 auto" } }, `+${Number(file.added) || 0}`),
							h("span", { style: { color: C.error, fontFamily: C.mono, fontSize: 10, flex: "0 0 auto" } }, `-${Number(file.deleted) || 0}`),
						),
						preview.key === key
							? h(
									"div",
									{ style: { background: C.bg2, borderTop: `1px solid ${C.border2}`, padding: "5px 7px", maxHeight: 200, overflow: "auto" } },
									preview.loading
										? h("div", { style: { ...muted, fontSize: 11 } }, t("changes.loading"))
										: preview.error
											? h("div", { style: { ...muted, fontSize: 11 } }, `${t("changes.error")}: ${preview.error}`)
											: preview.diff
												? diffRows(preview.diff)
												: h("div", { style: { ...muted, fontSize: 11 } }, t("changes.noDiff")),
								)
							: null,
					);
				}),
				files.length > 4
					? h(
							"button",
							{
								type: "button",
								onClick: () => setAll((value) => !value),
								style: { ...btn("ghost", "sm"), width: "100%", height: 22, borderTop: `1px solid ${C.border1}`, borderRadius: 0, fontSize: 10.5 },
							},
							all ? t("changes.cardCollapse") : t("changes.cardAll").replace("{count}", String(files.length)),
						)
					: null,
			);
		}

// 用户原话是「web 项目显示页面，app 显示 H5，java 等项目显示终端日志」——
		// 是不是网页只有跑起来才知道，所以这里给两个页签，默认按有没有 url 决定。
// 运行与预览：跑起来的项目各占一个页签，页签名就是项目文件夹名。
		// 之所以按项目分页签：同时起多个服务时，看日志/看页面必须先知道“这是哪个项目的”。
		function PreviewTile(props) {
			const { t, servers, activeId, onPick, logs, pending, onStart, onStop, onTest, onClear, onBuild, jobs, dir } = props;
			const live = servers.filter(
				(item) =>
					item &&
					(item.status === "starting" ||
						item.status === "running" ||
						item.status === "installing" ||
						item.status === "exited"),
			);
			const active = live.find((item) => item.id === activeId) || live[0] || null;
			// 页签名带上一层目录：water_service/frontend、ai-company/web。
			// 只取最后一段时，几个不同项目下的 web/frontend 长得一模一样，切日志容易切错。
			const nameOf = (entry) => {
				// 先相对工作区根算：根目录本身叫 shop，根下的 web 叫 packages/web。
				// 不在根下的服务退回文件夹名，至少不会把盘符带上。
				const parts = relativeFolder(dir, (entry && entry.path) || "")
					.split("/")
					.filter(Boolean);
				if (!parts.length) return (entry && entry.id) || "";
				return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : parts[0];
			};
			// 只提供接口的框架，端口上是 JSON 不是页面，给终端更有用；
			// 「是不是前端」不能只看 kind，Django/FastAPI/express 也都被识别成 web。
			const backendFramework = ["django", "flask", "fastapi", "express", "koa", "fastify", "spring", "maven", "gradle", "uvicorn"];
			const isFrontend = (entry) => {
				if (!entry) return false;
				const kind = entry.kind || "";
				const backend = backendFramework.indexOf(String(entry.framework || "").toLowerCase()) >= 0;
				return (kind === "web" || kind === "app") && !backend;
			};
			// 启动中/装依赖都还没有可用端口，界面必须明确告诉用户「在跑，不是失败了」。
			const isStarting = (entry) => Boolean(entry && (entry.status === "starting" || entry.status === "installing"));
			const activeStarting = isStarting(active);

			// 每个服务各自记住三件事：地址框里的文字、iframe 正在加载的地址、刷新计数。
			// 分开存才能做到「切到 A 看 A、切回 B 还是 B 原来的地址」。
			const [addresses, setAddresses] = useState({});
			const [sources, setSources] = useState({});
			const [views, setViews] = useState({});
			const [nonces, setNonces] = useState({});

			const frontend = isFrontend(active);
			const view = active ? views[active.id] || (frontend && defaultUrlOf(active) ? "browser" : "log") : "log";

			// 地址默认值不落进 state：服务换端口、或者从 127.0.0.1 变成 localhost 时，
			// 只有「用户自己确定过的地址」才该保留，其余每帧按当前服务重算。
			// 之前把第一次看到的地址写进 state，就会一直加载一个已经失效的地址，界面全白。

			// 这个项目自己的启停还在路上：只禁用它自己的按钮，别的项目照常点。
			const activeBusy = Boolean(pending && active && pending[normalizePath(active.path || "")]);

			// 这个文件夹最近一次构建（宿主按 path 记，界面按 path 取）。
			const buildTarget = (active && active.path) || dir || "";
			const build =
				(Array.isArray(jobs) ? jobs : []).find(
					(item) => item && normalizePath(item.path || "") === normalizePath(buildTarget),
				) || null;
			const buildRunning = Boolean(build && build.status === "running");
			// 构建按钮在两种情况下都要有：正在跑（页签）和不跑（空态）——
			// 「先构建，稍后再起服务」是常见顺序，不能只在有服务时给入口。
			// 工具条收成图标组：一行里塞「构建/测试/停止/清空」四个文字按钮，
			// 页签会被挤到换行，反而看不出谁在跑。图标 + title 更省地方。
			const toolIcon = (path) =>
				h(
					"svg",
					{
						width: 13,
						height: 13,
						viewBox: "0 0 24 24",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: 2,
						strokeLinecap: "round",
						strokeLinejoin: "round",
						"aria-hidden": "true",
					},
					h("path", { d: path }),
				);
			const iconButton = (key, path, label, onClick, disabled) =>
				h(
					"button",
					{
						key,
						type: "button",
						title: label,
						"aria-label": label,
						disabled: Boolean(disabled),
						onClick,
						style: {
							...btn("ghost", "sm"),
							height: 22,
							width: 24,
							padding: 0,
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							opacity: disabled ? 0.5 : 1,
						},
					},
					toolIcon(path),
				);
			const buildButton = () =>
				onBuild
					? iconButton(
						"build",
						"M14 4l6 6M4 20l4-4 9-9 3 3-9 9-4 4H4z",
						buildRunning ? t("build.running") : t("action.build"),
						() => onBuild(buildTarget),
						buildRunning,
					)
					: null;
			const buildChip = () => {
				if (!build) return null;
				if (build.status === "success") {
					const seconds = Math.max(1, Math.round((build.duration || 0) / 1000));
					const size = (build.artifacts || []).length ? ` · ${build.artifacts[0].name}` : "";
					return h(Chip, null, `\u2714 ${seconds}s${size}`);
				}
				if (build.status === "failure") return h(Chip, null, t("build.failed"));
				return h(Chip, null, t("build.running"));
			};

			if (!active) {
				// 启动请求已经发出、但服务记录还没回来时，页面会短暂停在「没有运行中的项目」。
				// 这段空白正是用户以为「点了没反应/是不是报错了」的地方，先给一个转圈。
				const pendingStart = Object.keys(pending || {})[0] || "";
				return h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 2px" } },
					pendingStart
						? h(
								"span",
								{ style: { display: "inline-flex", alignItems: "center", gap: 6, color: C.warn, fontSize: 12 } },
								h(Spinner, { size: 12 }),
								`${folderNameOf(pendingStart)} · ${t("status.starting")}`,
							)
						: h("span", { style: { ...muted } }, t("preview.none")),
					h("div", { style: { flex: "1 1 auto" } }),
					buildChip(),
					buildButton(),
				);
			}

			const tabButton = (key, label, selected, title) =>
				h(
					"button",
					{
						key,
						type: "button",
						title: title || undefined,
						onClick: () => onPick(key),
						style: { ...btn(selected ? "secondary" : "ghost", "sm"), height: 22, padding: "0 8px", fontSize: 11, maxWidth: 180 },
					},
					label,
				);
			const viewButton = (key, label) =>
				h(
					"button",
					{
						key,
						type: "button",
						onClick: () => setViews((prev) => ({ ...prev, [active.id]: key })),
						style: { ...btn(view === key ? "secondary" : "ghost", "sm"), height: 22, padding: "0 8px", fontSize: 11 },
					},
					label,
				);

			// 保留最近两个前端的 iframe（当前这个 + 上一个）：
			// 切回去是热的，不用重新加载；再多就吃内存了。
			const hot = [];
			if (frontend) hot.push(active);
			for (const entry of live) {
				if (hot.length >= 2) break;
				if (entry.id === active.id) continue;
				if (!isFrontend(entry) || !defaultUrlOf(entry)) continue;
				hot.push(entry);
			}

			const paneOf = (entry) => {
				const fallback = defaultUrlOf(entry);
				const src = sources[entry.id] || fallback;
				const address = addresses[entry.id] === undefined ? src : addresses[entry.id];
				const visible = view === "browser" && entry.id === active.id;
				return h(
					"div",
					{
						key: entry.id,
						style: {
							position: "absolute",
							inset: 0,
							display: visible ? "flex" : "none",
							flexDirection: "column",
							minHeight: 0,
						},
					},
					h(BrowserPane, {
						t,
						address,
						src,
						nonce: nonces[entry.id] || 0,
						onAddress: (value) => setAddresses((prev) => ({ ...prev, [entry.id]: value })),
						// 回车 / 刷新都是「把这个地址重新加载一次」：换 src 会重挂 iframe，
						// 同一个 src 只靠 nonce 也能逼它刷新。
						onCommit: () => {
							const next = addresses[entry.id] === undefined ? src : addresses[entry.id];
							setSources((prev) => ({ ...prev, [entry.id]: next }));
							setNonces((prev) => ({ ...prev, [entry.id]: (prev[entry.id] || 0) + 1 }));
						},
					}),
				);
			};

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: 8, flex: "1 1 auto", height: "100%", minHeight: 0 } },
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 6, flex: "0 0 auto", flexWrap: "wrap" } },
					live.map((item) =>
						tabButton(
							item.id,
							// 页签自带状态点：不点开也知道哪个在跑、哪个已经退出。
							h(
								"span",
								{ style: { display: "inline-flex", alignItems: "center", gap: 5, minWidth: 0 } },
								isStarting(item) ? h(Spinner, { size: 11 }) : h(Dot, { status: item.status }),
								h(
									"span",
									{ style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
									item.status === "exited"
										? `${nameOf(item)} · ${t("status.exited")}`
										: item.status === "installing"
											? `${nameOf(item)} · ${t("status.installing")}`
											: item.status === "starting"
												? `${nameOf(item)} · ${t("status.starting")}`
												: nameOf(item),
								),
							),
							item.id === active.id,
							item.path,
						),
					),
					activeStarting
						? h(
								"span",
								{ style: { display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, color: C.warn, flex: "0 0 auto" } },
								h(Spinner, { size: 11 }),
								t(active.status === "installing" ? "status.installing" : "status.starting"),
							)
						: null,
					h("div", { style: { flex: "1 1 auto" } }),
					buildButton(),
					buildChip(),
					onTest && active
						? iconButton(
							"test",
							"M4 12l5 5L20 6",
							t("action.test"),
							() => onTest(active.path),
							activeBusy,
						)
						: null,
					active
						? iconButton(
							"run",
							active.status === "running" || active.status === "starting" || active.status === "installing" ? "M7 7h10v10H7z" : "M8 5l11 7-11 7z",
							active.status === "running" || active.status === "starting" || active.status === "installing" ? t("action.stop") : t("action.restart"),
							() => {
								if (active.status === "running" || active.status === "starting" || active.status === "installing") onStop && onStop(active.path);
								else onStart && onStart(active.path);
							},
							activeBusy,
						)
						: null,
					onClear && view === "log" && active
						? iconButton(
							"clear",
							"M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13",
							t("action.clear"),
							() => onClear(active.path),
							false,
						)
						: null,
					frontend ? viewButton("browser", t("preview.browser")) : null,
					viewButton("log", frontend ? t("preview.log") : t("preview.terminal")),
					active.port ? h(Chip, null, `:${active.port}`) : null,
				),
				h(
					"div",
					{ style: { position: "relative", flex: "1 1 auto", minHeight: 0 } },
					hot.map(paneOf),
					// 浏览器页在启动阶段是空的，给一个不挡操作的浮层状态。
					activeStarting && view === "browser"
						? h(
								"div",
								{
									style: {
										position: "absolute",
										top: 8,
										left: 8,
										zIndex: 3,
										display: "inline-flex",
										alignItems: "center",
										gap: 6,
										padding: "5px 9px",
										border: `1px solid ${C.border2}`,
										borderRadius: 999,
										background: C.bg1,
										boxShadow: C.shadow,
										fontSize: 11,
										color: C.warn,
										pointerEvents: "none",
									},
								},
								h(Spinner, { size: 11 }),
								t(active.status === "installing" ? "status.installing" : "status.starting"),
							)
						: null,
					view === "log"
						? h(
								"div",
								{
									style: {
										position: "absolute",
										inset: 0,
										display: "flex",
										flexDirection: "column",
										gap: 6,
										background: C.bg1,
									},
								},
								h("div", { style: { ...muted, fontFamily: C.mono, fontSize: 11, flex: "0 0 auto" } }, active.command || "—"),
								activeStarting
									? h(
											"div",
											{ style: { display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: C.warn, flex: "0 0 auto" } },
											h(Spinner, { size: 12 }),
											`${t(active.status === "installing" ? "status.installing" : "status.starting")}…`,
										)
									: null,
								active.phases && active.phases.length > 1
									? h(
											"div",
											{ style: { display: "flex", gap: 6, flexWrap: "wrap", flex: "0 0 auto" } },
											active.phases.map((phase) => h(Chip, { key: phase }, t(`phase.${phase}`) || phase)),
										)
									: null,
								h(LogPane, { t, logs, fill: true, empty: t("terminal.empty") }),
							)
						: null,
				),
			);
		}

		// ------------------------------------------------------------ 开发态外壳
		// 用户要的是「切到开发模式后整个界面都变」，但对话本身是宿主的单实例组件
		// （sidebar.chat.conversation 已被内置聊天占用），搬不进自绘页面。
		// 宿主留出的位置里，能横跨窗口又不打断布局的只有两处：会话标题栏右端
		// （conversation.session.header.utilities）和输入框下方（conversation.composer.dock）。
		// 所以开发模式 = 顶栏一条开发态工具条 + 输入框下方一条状态条 + 右侧停靠工作台，
		// 上、下、右三边同时进入开发态，中间对话原样保留。
		const SHELL = {
			bar: { display: "flex", alignItems: "center", gap: 6 },
			pill: {
				display: "flex",
				alignItems: "center",
				gap: 6,
				height: 24,
				padding: "0 8px",
				border: `1px solid ${C.border2}`,
				borderRadius: 999,
				background: C.bg2,
				color: C.label1,
				font: "inherit",
				fontSize: "var(--dsw-font-xxs-12, 12px)",
				cursor: "pointer",
				maxWidth: 240,
			},
			name: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 501 },
			port: { color: C.label3, fontFamily: C.mono, fontSize: "var(--dsw-font-xxxs-11, 11px)" },
			iconBtn: {
				display: "inline-flex",
				alignItems: "center",
				gap: 4,
				height: 24,
				padding: "0 8px",
				border: `1px solid ${C.border2}`,
				borderRadius: 999,
				background: "transparent",
				color: C.label2,
				font: "inherit",
				fontSize: "var(--dsw-font-xxxs-11, 11px)",
				cursor: "pointer",
			},
			foot: {
				display: "flex",
				alignItems: "center",
				gap: 10,
				padding: "0 12px 4px",
				color: C.label3,
				fontSize: "var(--dsw-font-xxxs-11, 11px)",
				lineHeight: "18px",
			},
			footItem: {
				display: "inline-flex",
				alignItems: "center",
				gap: 4,
				background: "transparent",
				border: "none",
				padding: 0,
				color: "inherit",
				font: "inherit",
				cursor: "pointer",
			},
			footSep: { width: 1, height: 10, background: C.border2 },
		};

		// 开发态的外壳组件只关心“哪个工作区、服务在不在跑、有多少动静”，
		// 不需要整条事件流：3 秒轮询一次 /state 足够，也不会像 SSE 那样占住浏览器
		// 对同一主机的并发连接名额（宿主和其它插件已经在用长连接）。
		function useDevState(enabled) {
			const [state, setState] = useState(null);
			const load = useCallback(() => {
				api("/state")
					.then((next) => setState(next))
					.catch(() => {});
			}, []);
			useEffect(() => {
				if (!enabled) return undefined;
				load();
				// 测试环境没有 window.setInterval，跳过轮询，避免测试进程挂着不退出。
				const timer =
					typeof window !== "undefined" && typeof window.setInterval === "function"
						? window.setInterval(load, 3000)
						: null;
				return () => {
					if (timer) window.clearInterval(timer);
				};
			}, [enabled, load]);
			return [state, load];
		}

		// 一个工作区的实时状态：优先用后端回报的端口，其次探测值，最后才是手填值。
		function devFocus(state) {
			const projects = state && Array.isArray(state.projects) ? state.projects : [];
			const activeId = state && state.activeProjectId;
			const project = projects.find((item) => item.id === activeId) || projects[0] || null;
			if (!project) return { project: null, server: null, status: "stopped", port: 0, url: "" };
			const servers = state && Array.isArray(state.servers) ? state.servers : [];
			const server = servers.find((item) => item.id === project.id) || null;
			const detected = project.detected || {};
			const port = (server && server.port) || detected.port || project.port || 0;
			const url = (server && server.url) || project.previewUrl || (port ? `http://127.0.0.1:${port}/` : "");
			return { project, server, status: server ? server.status : "stopped", port, url };
		}

		// 工作台是否打开：用它决定开发态外壳（顶栏、底部状态条）要不要出现。
		// 没有模式开关以后，外壳跟着「工作台开合」走——纯聊天时不出现任何多余控件。
		function useDockOpen(ctx) {
			const [open, setOpen] = useState(false);
			useEffect(() => {
				let alive = true;
				const read = () => {
					if (!alive) return;
					const next = Boolean(dockIsOpen(ctx));
					setOpen((current) => (current === next ? current : next));
				};
				read();
				if (typeof window === "undefined" || typeof window.setInterval !== "function") {
					return () => {
						alive = false;
					};
				}
				const timer = window.setInterval(read, 1200);
				return () => {
					alive = false;
					if (typeof window.clearInterval === "function") window.clearInterval(timer);
				};
			}, [ctx]);
			return open;
		}

		function DevHeaderBar(props) {
			const { ctx, t } = props;
			const open = useDockOpen(ctx);
			const [state, reload] = useDevState(open);
			if (!open) return null;
			const { project, status, port, url } = devFocus(state);
			const running = status === "running" || status === "starting";
			const title = project ? project.name || project.path : t("hdr.noWorkspace");

			const toggle = () => {
				if (!project) {
					// 还没接入文件夹时，按钮的含义是“去工作台挑一个”。
					if (!openDock(ctx)) openPanel(ctx);
					return;
				}
				void post("/server", { action: running ? "stop" : "start", id: project.id })
					.then(() => reload())
					.catch(() => reload());
			};

			// 收出口：顶栏、底部状态条、左下角开关三条独立路径都能把工作台收起来。
			const closeWorkbench = () => {
				closeDock(ctx);
				reload();
			};

			return h(
				"div",
				{ style: SHELL.bar },
				h(
					"button",
					{ style: SHELL.pill, title: t("hdr.open"), onClick: () => (openDock(ctx) ? undefined : openPanel(ctx)) },
					h(Dot, { status }),
					h("span", { style: SHELL.name }, title),
					port ? h("span", { style: SHELL.port }, `:${port}`) : null,
				),
				h("button", { style: SHELL.iconBtn, onClick: toggle, title: running ? t("hdr.stop") : t("hdr.run") }, running ? "■" : "▶", running ? t("hdr.stop") : t("hdr.run")),
				url
					? h(
							"button",
							{
								style: SHELL.iconBtn,
								onClick: () => {
									if (typeof window !== "undefined" && typeof window.open === "function") window.open(url, "_blank");
								},
							},
							t("hdr.preview"),
						)
					: null,
				h("button", { style: SHELL.iconBtn, onClick: closeWorkbench, title: t("dock.close") }, t("dock.close")),
			);
		}

		function DevFooterBar(props) {
			const { ctx, t } = props;
			const open = useDockOpen(ctx);
			const [state] = useDevState(open);
			if (!open) return null;
			const projects = state && Array.isArray(state.projects) ? state.projects : [];
			const servers = state && Array.isArray(state.servers) ? state.servers : [];
			const activity = state && Array.isArray(state.activity) ? state.activity : [];
			const running = servers.filter((item) => item.status === "running").length;
			const files = activity.reduce(
				(total, item) => total + (item && item.kind === "files" && Array.isArray(item.files) ? item.files.length : 0),
				0,
			);
			const agents = activity.filter((item) => item && (item.kind === "subagent" || item.kind === "workflow")).length;
			const go = () => {
				if (!openDock(ctx)) openPanel(ctx);
			};

			const item = (key, value) => h("span", { style: { color: C.label3 } }, value ? `${t(key)} ${value}` : t(key));
			const cells = [];
			cells.push(h("button", { key: "ws", style: SHELL.footItem, onClick: go }, `▣ ${projects.length} ${t("bar.workspaces")}`));
			cells.push(h("span", { key: "s1", style: SHELL.footSep }));
			cells.push(item("bar.servers", running));
			cells.push(h("span", { key: "s2", style: SHELL.footSep }));
			cells.push(item("bar.files", files));
			cells.push(h("span", { key: "s3", style: SHELL.footSep }));
			cells.push(item("bar.agents", agents));
			return h("div", { style: SHELL.foot }, cells);
		}

		// ------------------------------------------------------------ 插件主体
		// locale 声明成依赖：apply 里要读当前语言、注册中英词典；
		// 不声明时 ctx.locale 是否可用取决于组合，取不到就只能一路中文兜底。
		const inject = ["slots", "locale"];

		function makeT(ctx) {
			return (key) => {
				let locale = "zh";
				try {
					locale = String((ctx.locale && ctx.locale.getLocale && ctx.locale.getLocale()) || "zh");
				} catch {
					locale = "zh";
				}
				const dict = locale.toLowerCase().startsWith("en") ? EN : ZH;
				return dict[key] || ZH[key] || key;
			};
		}

		function apply(ctx) {
			const t = makeT(ctx);
			// 一行能认出「浏览器有没有拿到新 bundle」的日志；排查缓存问题时先看它。
			try {
				console.info("[dsh-dev-workbench] client bundle " + VERSION + " 已加载");
			} catch {
				/* 控制台不可用就跳过 */
			}

			// person-workbench 外壳不知道 DSH 客户端当前选中了哪个会话，所以用自定义事件
			// 把「打开某个会话」委托给这里。直接调 uiWorkspace.openSession，而不是改
			// dsh.sessions.current 后整页 reload——后者会丢掉输入框内容和滚动位置。
			let uiWorkspaceService = null;
			try {
				if (typeof ctx.inject === "function") {
					ctx.inject(["uiWorkspace"], (inner) => {
						if (inner && inner.uiWorkspace) uiWorkspaceService = inner.uiWorkspace;
					});
				}
			} catch (failure) {
				console.warn("[dsh-dev-workbench] 没拿到 uiWorkspace 服务", failure);
			}
			const openLinkedSession = (sessionId) => {
				if (typeof sessionId !== "string" || !sessionId) return;
				let target = uiWorkspaceService;
				if (!target && typeof ctx.get === "function") {
					try {
						target = ctx.get("uiWorkspace");
					} catch {
						target = null;
					}
				}
				if (!target || typeof target.openSession !== "function") {
					console.warn("[dsh-dev-workbench] uiWorkspace.openSession 不可用，无法切换会话");
					return;
				}
				try {
					// openSession 接 SessionTarget：普通会话要传 sessionId 字符串本身。
					// 传 { sessionId } 会被 replaceMain 当成 SubagentAddress，落到子 agent 选择态。
					target.openSession(sessionId);
				} catch (failure) {
					console.warn("[dsh-dev-workbench] 切换会话失败", failure);
				}
			};
			if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
				const onShellOpenSession = (event) => {
					openLinkedSession(event && event.detail && event.detail.sessionId);
				};
				window.addEventListener("person-workbench:open-session", onShellOpenSession);
				if (typeof ctx.effect === "function") {
					ctx.effect(
						() => () => window.removeEventListener("person-workbench:open-session", onShellOpenSession),
						"dsh-dev-workbench: linked session event",
					);
				}
				// 壳层派发事件时可能插件还没完成 apply；它同时把 sessionId 写进全局，
				// 这里补开一次，避免第一次关联因为时序丢掉。
				const lateSession = window.__personWorkbenchLastSession;
				if (typeof lateSession === "string" && lateSession) {
					window.setTimeout(() => openLinkedSession(lateSession), 500);
				}
			}

			// 词典注册让宿主侧（插件详情页的标题/描述）与插槽 label 也能本地化。
			try {
				if (ctx.locale && typeof ctx.locale.register === "function") {
					const register = () => ctx.locale.register(NS, { zh: ZH, en: EN });
					if (typeof ctx.effect === "function") ctx.effect(register, "dsh-dev-workbench: dictionaries");
					else register();
				}
			} catch {
				/* 词典注册失败不影响界面，组件自带中文兜底 */
			}

			// 左下角工作台开关：紧挨 Settings，位于 sidebar.footer.action。
			// 它是唯一的必备入口——不依赖右侧栏服务，任何降级路径下都能点。
			ctx.slots.inject("sidebar.footer.action", () =>
				ctx.slots.register(
					{ name: "sidebar.footer.action", id: "dev-workbench-dock", order: 90, label: () => t("dock.toggle") },
					(props) => h(DockToggle, { ctx, t, wide: props.wide }),
				),
			);

			// 侧栏入口 + 主面板必须同生共死：面板 key 一旦离开 main 槽，侧栏图标就是死链接，
			// 所以两者注册在同一个最内层回调里，disposer 一并上抛。
			ctx.slots.inject("main", () =>
				ctx.slots.inject("sidebar.panellist", () => {
					const stopMain = ctx.slots.register({ name: "main", key: PANEL_ID }, (props) =>
						h(SafePanel, { ...props, ctx, t }),
					);
					const stopIcon = ctx.slots.register(
						{ name: "sidebar.panellist", id: PANEL_ID, order: 60, label: () => t("panel.title") },
						() => h(WorkbenchGlyph, { size: 18 }),
					);
					return () => {
						stopIcon();
						stopMain();
					};
				}),
			);

			// 对话视图（conversation.view）：这是「对话区里开一个工作台」的正式做法。
			// 视图是一次只显示一个的标签页——切到自己时中间整块换成工作台，输入框和会话都还在，
			// 点回 Chat 就继续聊天。它不改模式、不顶掉对话，所以注册失败也只少一个标签。
			try {
				const stopView = ctx.slots.inject("conversation.view", () =>
					ctx.slots.register(
						{ name: "conversation.view", id: VIEW_ID, order: 5, label: () => t("view.workbench") },
						(props) => h(SafePanel, { ...props, ctx, t, variant: "view" }),
					),
				);
				if (typeof ctx.effect === "function") ctx.effect(() => stopView, "dsh-dev-workbench: conversation view");
			} catch (failure) {
				console.warn("[dsh-dev-workbench] 注册对话视图失败，工作台只在侧栏/整页提供", failure);
			}

			// 开发态外壳：会话标题栏右端 + 输入框下方。
			// 这两处都在宿主布局内部，上、下两边因此也能显示开发态信息，且不遮挡任何控件；
			// 宿主版本没有某个槽位时只少一条，不影响左下角开关和右侧停靠。
			const mountShell = () => {
				const seats = [
					["conversation.session.header.utilities", "dev-workbench-header", 30, DevHeaderBar],
					["conversation.composer.dock", "dev-workbench-footer", 40, DevFooterBar],
				];
				const stops = [];
				for (const [name, id, order, Component] of seats) {
					try {
						const stop = ctx.slots.inject(name, () =>
							ctx.slots.register({ name, id, order }, (props) => h(Component, { ...props, ctx, t })),
						);
						if (typeof stop === "function") stops.push(stop);
					} catch (failure) {
						console.warn("[dsh-dev-workbench] 开发态外壳槽位注册失败：" + name, failure);
					}
				}
				return () => {
					for (const stop of stops) stop();
				};
			};
			try {
				if (typeof ctx.effect === "function") ctx.effect(mountShell, "dsh-dev-workbench: dev shell");
				else mountShell();
			} catch (failure) {
				console.warn("[dsh-dev-workbench] 开发态外壳注册失败", failure);
			}

			// 停靠版：把工作台注册成右侧栏的一个标签页类型，开发模式打开它，
			// 中间的对话不会被顶掉。宿主没有 sidebarRight 服务时跳过，只保留整页工作台。
			// 停靠是增强能力：任何一步失败都只退回整页工作台，
			// 不能让异常冒到 apply 外面把左下角的开关一起带走。
			const mountDock = (source) => {
				const pick = (name) => {
					try {
						const holder = source || {};
						if (holder[name]) return holder[name];
						return typeof holder.get === "function" ? holder.get(name) || null : null;
					} catch {
						return null;
					}
				};
				const tabs = pick("sidebarRightTabs") || dockTabs;
				const right = pick("sidebarRight") || dockRight;
				if (!tabs || typeof tabs.register !== "function") {
					console.warn("[dsh-dev-workbench] 宿主没有 sidebarRightTabs，开发模式只提供整页工作台");
					return () => {};
				}
				if (right && typeof right.openTab === "function") dockRight = right;
				else if (!dockRight && right) dockRight = right;
				dockTabs = tabs;
				let stopType = null;
				try {
					stopType = tabs.register({
						id: TAB_ID,
						kind: TAB_KIND,
						title: () => t("panel.title"),
						keepMounted: true,
						guide: [{ id: "open", order: 30, title: () => t("panel.title"), description: () => t("panel.guide"), icon: WorkbenchGlyph }],
					});
				} catch (failure) {
					console.warn("[dsh-dev-workbench] 右侧栏标签页类型注册失败，开发模式退回整页", failure);
					return () => {};
				}
				let stopBody = null;
				try {
					stopBody = ctx.slots.inject("sidebar.right.pane.tab", () =>
						ctx.slots.register(
							// sessionId 让工作台知道“现在是哪个会话”，用来跟随会话所在的文件夹。
							{ name: "sidebar.right.pane.tab", key: TAB_ID, locale: NS, inject: (sessionId) => ({ sid: sessionId, t }) },
							(props) => h(SafePanel, { ...props, ctx, t, variant: "dock" }),
						),
					);
				} catch (failure) {
					console.warn("[dsh-dev-workbench] 右侧栏标签页内容注册失败，开发模式退回整页", failure);
				}
				return () => {
					if (typeof stopBody === "function") stopBody();
					if (typeof stopType === "function") stopType();
				};
			};

			try {
				if (typeof ctx.inject === "function") {
					// 依赖齐备才回调：客户端插件加载时右侧栏服务可能还没注册完。
					const seat = ctx.inject(["sidebarRightTabs", "sidebarRight"], (inner) => mountDock(inner));
			// 「文件」页签服务是可选依赖：宿主没装 dsh-better-sidebar 时这段不会回调，
			// 点文件就落到提示上，不会把插件启动一起拖住。
			try {
				ctx.inject(["betterSidebar"], (inner) => {
					if (inner && inner.betterSidebar) dockSidebar = inner.betterSidebar;
				});
			} catch (error) {
				console.warn("[dsh-dev-workbench] 没拿到宿主的文件页服务：" + String(error && error.message ? error.message : error));
			}
			// 会话服务（把指令发给 AI）也是可选依赖：拿不到时按钮会明确报错，不会静默。
			try {
				ctx.inject(["sessions"], (inner) => {
					if (inner && inner.sessions) sessionService = inner.sessions;
				});
			} catch (error) {
				console.warn("[dsh-dev-workbench] 没拿到会话服务：" + String(error && error.message ? error.message : error));
			}
					if (typeof ctx.effect === "function") ctx.effect(() => seat, "dsh-dev-workbench: dock services");
				} else if (typeof ctx.effect === "function") {
					ctx.effect(() => mountDock(ctx), "dsh-dev-workbench: dock tab");
				} else {
					mountDock(ctx);
				}
			} catch (failure) {
				console.warn("[dsh-dev-workbench] 右侧栏注册失败", failure);
			}

			// 不再有「模式」：工作台是右侧栏里的一个面板，开合由左下角按钮控制，
			// 中间对话始终保持原样（用户明确要的是“开发时也能看到对话”）。
			// 这里只做一件事：如果上次退出时工作台是开着的，刷新后恢复它。
			if (typeof window !== "undefined") {
				window.setTimeout(() => {
					api("/state")
						.then((state) => {
							if (state && state.mode) publishMode(state.mode);
							if (state && state.dockOpen) openDock(ctx);
						})
						.catch(() => {});
				}, 600);
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { formatTime };
		return module.exports;
	},
});




