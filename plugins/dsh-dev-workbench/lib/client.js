// dsh-dev-workbench — 浏览器半边（仅会话切换桥）。
//
// 工作台界面已经迁到 person-workbench 的原生 Electron 左栏，DSH 侧不再需要
// 工作台视图、侧栏入口、停靠页签或开发态外壳。这里只保留壳层和 DSH Web UI
// 之间唯一还需要的东西：
//
//   person-workbench 壳层派发 `person-workbench:open-session` 事件
//     → 本模块收到后调用 DSH 的 `uiWorkspace.openSession(sessionId)`
//
// 每次请求带单调递增的 seq，桥只执行最新请求，并把结果写到
// window.__personWorkbenchOpenResult，供壳层确认「确实交给官方 UI 打开了」。
// 这样旧请求的延迟重试不会再把聊天抢回旧会话。

window.__ModuleLoader__.load({
	id: "dsh-dev-workbench",
	factory: (_require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const VERSION = "0.38.0";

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

			const resolveService = () => {
				if (uiWorkspaceService) return uiWorkspaceService;
				if (typeof ctx.get === "function") {
					try {
						uiWorkspaceService = ctx.get("uiWorkspace");
					} catch {
						uiWorkspaceService = null;
					}
				}
				return uiWorkspaceService;
			};

			const isLatest = (seq) => {
				if (typeof seq !== "number" || !Number.isFinite(seq)) return true;
				const latest = window.__personWorkbenchLastSessionSeq;
				return typeof latest !== "number" || seq >= latest;
			};

			const recordResult = (result) => {
				try {
					window.__personWorkbenchOpenResult = result;
				} catch {
					/* 页面不允许写全局时忽略，壳层会按超时处理 */
				}
				try {
					window.dispatchEvent(new CustomEvent("person-workbench:open-session-result", { detail: result }));
				} catch {
					/* 事件不可用时忽略 */
				}
			};

			const openLinkedSession = (sessionId, seq) => {
				if (typeof sessionId !== "string" || !sessionId) return;
				// 旧请求（或页面初始化时的缓存）不得覆盖更新的选择。
				if (!isLatest(seq)) return;
				const target = resolveService();
				if (!target || typeof target.openSession !== "function") {
					console.warn("[dsh-dev-workbench] uiWorkspace.openSession 不可用，无法切换会话");
					recordResult({ seq, sessionId, ok: false, error: "uiWorkspace.openSession 不可用" });
					return;
				}
				try {
					// openSession 接 SessionTarget：普通会话要传 sessionId 字符串本身。
					// 传 { sessionId } 会被 replaceMain 当成 SubagentAddress，落到子 agent 选择态。
					target.openSession(sessionId);
					recordResult({ seq, sessionId, ok: true });
				} catch (failure) {
					console.warn("[dsh-dev-workbench] 切换会话失败", failure);
					recordResult({
						seq,
						sessionId,
						ok: false,
						error: failure instanceof Error ? failure.message : String(failure),
					});
				}
			};

			if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
				const onShellOpenSession = (event) => {
					const detail = event && event.detail ? event.detail : {};
					openLinkedSession(detail.sessionId, detail.seq);
				};
				window.addEventListener("person-workbench:open-session", onShellOpenSession);
				if (typeof ctx.effect === "function") {
					ctx.effect(
						() => () => window.removeEventListener("person-workbench:open-session", onShellOpenSession),
						"dsh-dev-workbench: linked session event",
					);
				}
				// 壳层事件可能早于 apply；只补开仍是最新的那一次，若已有更新请求则丢弃。
				const lateSession = window.__personWorkbenchLastSession;
				const lateSeq = window.__personWorkbenchLastSessionSeq;
				if (typeof lateSession === "string" && lateSession) {
					window.setTimeout(() => {
						if (window.__personWorkbenchLastSession !== lateSession) return;
						if (window.__personWorkbenchLastSessionSeq !== lateSeq) return;
						if (window.__personWorkbenchOpenResult && window.__personWorkbenchOpenResult.seq === lateSeq) return;
						openLinkedSession(lateSession, lateSeq);
					}, 500);
				}
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
