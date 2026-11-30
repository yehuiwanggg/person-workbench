// 会话运行状态：turn/start 推 running=true、turn/end 推 running=false。
// 这条状态驱动发布块 Git 按钮的「进行中」——不能只看 sendToAgent 返回就清，
// 否则 AI 还在跑 git 时按钮就提前恢复可点（用户反馈：没结束不能点另一个）。
//
// 测试层次：直接加载 index.js 的 apply()（服务端 Workbench 在这里），
// 用打桩 ctx 接住宿主事件订阅和 webServer 路由，然后：
//   1) 走一次 GET /events，拿到一条假的 SSE 流（res.write 收帧）；
//   2) 触发 session/event 的 turn/start、turn/end；
//   3) 断言假流里收到 {type:'session', sessionId, running:true/false}。
import { apply } from '../index.js';

const failures = [];
const check = (label, condition, detail) => {
	if (condition) console.log('  ok   ' + label);
	else {
		console.log('  FAIL ' + label + (detail ? ' → ' + detail : ''));
		failures.push(label);
	}
};

// ---- 打桩宿主 ctx：收 effect / on / inject / 路由 ----
const hostHandlers = {};
const effects = [];
let routeHandler = null;

const ctx = {
	effect(fn, name) {
		effects.push({ fn, name });
		// apply 里的 effect 同步执行：init 用 void 异步跑，稍后 tick 等它完成订阅。
		try {
			fn();
		} catch (error) {
			console.log('effect 抛错：', name, String(error && error.message));
		}
		return () => {};
	},
	on(name, handler) {
		(hostHandlers[name] = hostHandlers[name] || []).push(handler);
		return () => {};
	},
	inject(_deps, cb) {
		// webServer 是可选依赖：这里提供一个最小 webServer，拿住 register 的 handler。
		try {
			cb({
				webServer: {
					register(definition) {
						routeHandler = definition && definition.handler;
						return () => {};
					},
				},
				effect(fn) {
					effects.push({ fn, name: 'inner' });
					try {
						fn();
					} catch { /* 测试桩忽略 */ }
					return () => {};
				},
			});
		} catch (error) {
			console.log('inject 抛错：', String(error && error.message));
		}
	},
	locale: { getLocale: () => 'zh', register: () => {} },
	slots: { inject: (_name, cb) => cb(), register: () => () => {} },
	get() {
		return undefined;
	},
};

// 让 index.js 把状态文件写到一个临时 DSH_HOME，避免污染真实 ~/.dsh。
process.env.DSH_HOME = process.env.DSH_HOME || 'D:/project/plugins/dsh-dev-workbench/.tmp-test-home';

apply(ctx, {});

// ---- 等 init() 的异步 load + subscribeHostEvents 跑完 ----
await new Promise((resolve) => setTimeout(resolve, 300));

check('注册了 session/event 监听', (hostHandlers['session/event'] || []).length > 0, String((hostHandlers['session/event'] || []).length));
check('注册了 SSE 路由处理函数', typeof routeHandler === 'function');

// ---- 走一次 GET /events，拿假的 SSE 流 ----
const frames = [];
const fakeRes = {
	headers: null,
	writeHead(_status, headers) {
		this.headers = headers;
	},
	write(chunk) {
		frames.push(String(chunk));
		return true;
	},
	on() {},
};
const fakeReq = { method: 'GET', url: '/dsh-dev-workbench/events', headers: { host: '127.0.0.1' }, on() {}, socket: { remoteAddress: '127.0.0.1' } };
await routeHandler(fakeReq, fakeRes);
// 首帧可能带 hello（state 快照）。把之后的 session 帧单独找出来。
const sessionFrames = () =>
	frames
		.flatMap((f) => String(f).split('\n\n'))
		.filter((f) => f.includes('"type":"session"'))
		.map((f) => {
			try {
				return JSON.parse(f.replace(/^data:\s*/, ''));
			} catch {
				return null;
			}
		})
		.filter(Boolean);

// ---- 触发一轮 turn：开始 → 结束（completed）→ 再结束（error 也算结束）----
const sessionEvent = (hostHandlers['session/event'] || [])[0];
const session = { id: 'session-status-probe' };
sessionEvent(session, { type: 'turn/start', seq: 1, data: {} });
sessionEvent(session, { type: 'turn/end', seq: 2, data: { reason: { kind: 'completed' } } });
sessionEvent(session, { type: 'turn/end', seq: 3, data: { reason: { kind: 'error' } } });

const got = sessionFrames().filter((m) => m.sessionId === 'session-status-probe');
check('turn/start 推了 running=true', got.some((m) => m.running === true), JSON.stringify(got));
check('turn/end 推了 running=false', got.some((m) => m.running === false), JSON.stringify(got));
// 两条 turn/end 都要推 false（completed 和 error 都算结束）。
check('completed 与 error 两种结束都推 false', got.filter((m) => m.running === false).length >= 2, JSON.stringify(got));

// 顺序：先 true 后 false，按钮才能在「进去→出来」后正确收尾。
const firstTrue = got.findIndex((m) => m.running === true);
const afterFalse = got.findIndex((m, i) => i > firstTrue && m.running === false);
check('先 running=true 再 running=false', firstTrue >= 0 && afterFalse > firstTrue, JSON.stringify(got));

console.log(failures.length ? `\n结果：${failures.length} 项失败` : '\n结果：全部通过');
// Workbench 的 watchdog / SSE keepalive 是 setInterval，会让 Node 进程一直活着。
// 测试跑完直接退出，避免挂住。失败用退出码 1 让 CI/脚本能判断。
process.exit(failures.length ? 1 : 0);
