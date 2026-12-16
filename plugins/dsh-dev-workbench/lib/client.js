// dsh-dev-workbench — 浏览器半边（仅会话切换桥）。
//
// 工作台界面已经迁到 person-workbench 的原生 Electron 左栏，DSH 侧不再需要
// 工作台视图、侧栏入口、停靠页签或开发态外壳。这里只保留壳层和 DSH Web UI
// 之间唯一还需要的东西：
//
//   person-workbench 壳层派发 `person-workbench:open-session` 事件
//     → 本模块收到后调用 DSH 的 `uiWorkspace.openSession(sessionId)`
//
// 这样左侧切换项目/会话时，右侧官方 DSH 会话仍能跟着切换；不重绘任何工作台 UI。

window.__ModuleLoader__.load({
	id: "dsh-dev-workbench",
	factory: (_require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const VERSION = "0.37.0";

		// 不声明 slots/locale 等 UI 服务；uiWorkspace 由下面的 apply 手动注入，
		// 拿不到时只警告，不阻止插件加载。
		const inject = [];

		function apply(ctx) {
			try {
				console.info("[dsh-dev-workbench] session bridge " + VERSION + " 已加载");
			} catch {
				/* 控制台不可用时跳过 */
			}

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
				// 壳层事件可能早于 apply；补开壳层缓存的最后一个 sessionId。
				const lateSession = window.__personWorkbenchLastSession;
				if (typeof lateSession === "string" && lateSession) {
					window.setTimeout(() => openLinkedSession(lateSession), 500);
				}
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
