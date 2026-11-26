// 冒烟测试：把真实插件客户端装进迷你 React，验证「工作区 = 文件夹」这条新流程。
// 不追求像素，只追求：渲染不抛错、点得到、请求体对。

import { readFileSync } from 'node:fs';
import { createRuntime, textOf, findAll, findButton, instanceOf, tick } from './mini.mjs';

const CLIENT = new URL('../lib/client.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '');
const PREFIX = '/dsh-dev-workbench';

const calls = [];
const publishCalls = [];
const buildCalls = [];
const deployCalls = [];
const rollbackCalls = [];
const gitCalls = [];
const gitActionCalls = [];
let state = null;

function response(body, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		headers: { get: () => 'application/json' },
		async json() {
			return body;
		},
		async text() {
			return JSON.stringify(body);
		},
	};
}

// 首帧回归用：把 /state 压后一点，模拟「目录已到、状态还没到」的那一帧。
let stateDelayMs = 0;

globalThis.fetch = async (url, init = {}) => {
	const method = (init.method || 'GET').toUpperCase();
	const body = init.body ? JSON.parse(init.body) : null;
	calls.push({ url: String(url), method, body });
	const path = String(url).replace(PREFIX, '');
	if (path === '/state') {
		if (stateDelayMs) await new Promise((resolve) => setTimeout(resolve, stateDelayMs));
		return response(state);
	}
	if (path.startsWith('/context') && path.includes('blank-empty')) return response({ ok: true, sessionId: 'blank-empty', directory: '', root: '', source: 'none' });
	if (path.startsWith('/context') && path.includes('nested-session')) return response({ ok: true, sessionId: 'nested-session', directory: 'D:/work/shop/src', root: 'D:/work/shop', source: 'session' });
	if (path.startsWith('/context')) return response({ ok: true, sessionId: 'session-1', directory: 'D:/work/shop', root: 'D:/work/shop', source: 'workspace' });
	if (path === '/select') return response({ ok: true, directory: (body && body.path) || '', root: 'D:/work/shop', source: 'session' });
	if (path === '/git') {
		gitCalls.push(body || {});
		return response({ ok: true, git: { isRepo: true, root: (body && body.path) || '', remote: (body && body.remote) || '', remoteName: 'origin', branch: 'main' } });
	}
	if (path === '/git/action') {
		// push/pull 由后端执行；这里只验证动作和路径传对了，不模拟真实 git。
		gitActionCalls.push(body || {});
		return response({ ok: true, action: body && body.action, detail: '已推送到 origin/main', branch: 'main', remote: 'git@gitee.com:me/shop.git' });
	}
	if (path === '/publish') {
		// 发布动作：四个目标共用这一个接口，body.target 决定跑哪一个。
		publishCalls.push(body && body.target);
		return response({ ok: true, result: { ok: true, detail: 'To gitee.com:me/shop.git\n * [new branch] main -> main', code: 0 } });
	}
	if (path === '/build') {
		// 构建立刻返回一条记录，结果靠 SSE 推；这里只要证明请求打对了。
		buildCalls.push(body && body.path);
		return response({ ok: true, job: { id: 'job-1', path: body && body.path, status: 'running', startedAt: Date.now() } }, 202);
	}
	if (path === '/deploy') {
		// 一键部署：宿主串行做「构建 → 发布」，这里只验证 target 与 skipBuild 传对了。
		deployCalls.push({ target: body && body.target, skipBuild: Boolean(body && body.skipBuild), path: body && body.path });
		return response({ ok: true, deploy: { id: 'dep-1', status: 'running', target: body && body.target, detail: '准备中' } }, 202);
	}
	if (path.startsWith('/snapshots')) {
		// 产物快照：有它才显示回滚入口。
		return response({
			ok: true,
			snapshots: [
				{ id: 'snap-b', at: Date.now() - 60000, files: 3, bytes: 2048 },
				{ id: 'snap-a', at: Date.now() - 3600000, files: 2, bytes: 1024 },
			],
		});
	}
	if (path === '/rollback') {
		rollbackCalls.push({ path: body && body.path });
		return response({ ok: true, deploy: { id: 'dep-2', status: 'running', detail: '已回滚' } }, 202);
	}
	if (path.startsWith('/diff')) {
		// 改动文件的逐行差异：宿主 workspaceChanges.diff 的形状，一行增一行删。
		return response({
			ok: true,
			diff: {
				kind: 'text',
				path: 'src/api.ts',
				display: 'src/api.ts',
				before: true,
				after: true,
				coarse: false,
				hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-export const api = 1;', '+export const api = 2;', '+export const base = "/v2";'] }],
			},
		});
	}
	if (path.startsWith('/inspect')) {
		// 会话进到子目录时，面板靠它显示这个目录自己的仓库与命令。
		return response({
			ok: true,
			detected: {
				path: 'D:/work/shop/src',
				name: 'src',
				kind: 'other',
				runnable: false,
				git: { isRepo: true, root: 'D:/work/shop', remote: 'git@gitee.com:me/shop.git', remoteName: 'origin', branch: 'main' },
			},
		});
	}
	if (path.startsWith('/scan')) {
		return response({
			ok: true,
			detected: { path: 'D:/work/shop', name: 'shop', framework: 'vite', devCommand: 'pnpm run dev', port: 5173, kind: 'web', runnable: false },
			runnable: [{ path: 'D:/work/shop/src', name: 'src', kind: 'web', devCommand: 'pnpm run dev', port: 5173 }],
		});
	}
	if (path.startsWith('/file')) {
		return response({ ok: true, path: 'D:/work/shop/src/api.ts', name: 'api.ts', bytes: 42, binary: false, text: 'export const api = 1;\n' });
	}
	if (path.startsWith('/fs')) return response({ path: 'C:/work', parent: 'C:/', home: 'C:/Users/demo', roots: [{ name: 'C:', path: 'C:/' }, { name: 'D:', path: 'D:/' }], crumbs: [{ name: 'C:', path: 'C:/' }, { name: 'work', path: 'C:/work' }], entries: [{ name: 'demo', path: 'C:/work/demo' }] });
	if (path.startsWith('/timeline')) {
		// 过程回放：形状与实时采集一致（kind/srcSeq/at），客户端按 srcSeq 与实时流去重。
		// 第一条思考故意和实时流里的 srcSeq=2 重复，用来验证不会出现两次。
		return response({
			ok: true,
			sessionId: 'session-test',
			items: [
				{ kind: 'user', srcSeq: 1, at: Date.now() - 9000, title: '你', detail: '把登录页的背景换成渐变' },
				{ kind: 'thinking', srcSeq: 2, at: Date.now() - 8000, title: '思考', detail: '先看一下现有实现。' },
				{ kind: 'tool', srcSeq: 3, at: Date.now() - 7000, title: 'read', detail: 'src/App.vue' },
			],
		});
	}
	if (path.startsWith('/transcript')) {
		// 对话记录夹具：一问一答 + 一条带工具调用的助手消息。
		return response({
			ok: true,
			sessionId: 'session-test',
			messages: [
				{ role: 'user', text: '把登录页的背景换成渐变' },
				{ role: 'assistant', text: '改好了，背景用的是品牌绿到深绿的渐变。', calls: [] },
				{ role: 'assistant', text: '', calls: ['pwsh', 'read'] },
			],
		});
	}
	if (path.startsWith('/find')) {
		// 文件名搜索：真实接口会遍历目录；这里只验证客户端把词带上、把结果画出来。
		const query = String(new URLSearchParams(path.split('?')[1] || '').get('q') || '');
		const items = query.trim()
			? [
					{ path: 'D:/work/shop/src/api.ts', name: 'api.ts', rel: 'src/api.ts' },
					{ path: 'D:/work/shop/src/api-client.ts', name: 'api-client.ts', rel: 'src/api-client.ts' },
				]
			: [];
		return response({ ok: true, items, scanned: 2, dirs: 1, truncated: false });
	}
	if (path.startsWith('/tree')) {
		// 目录树按需一层：根目录给 src + package.json，点开 src 才给它的两个文件。
		const target = String(new URLSearchParams(path.split('?')[1] || '').get('path') || '').replace(/\\/g, '/');
		const treeOf = {
			'D:/work/shop': [
				{ name: 'src', path: 'D:/work/shop/src', dir: true },
				{ name: 'package.json', path: 'D:/work/shop/package.json', dir: false },
			],
			'D:/work/shop/src': [
				{ name: 'main.ts', path: 'D:/work/shop/src/main.ts', dir: false },
				{ name: 'api.ts', path: 'D:/work/shop/src/api.ts', dir: false },
			],
		};
		return response({ ok: true, tree: { path: target, name: target.split('/').pop(), entries: treeOf[target] || [] } });
	}
	if (path === '/workspace') {
		// add 要像真实宿主一样：把新工作区放进 state，否则刷新后面板选不到它。
		if (body.action === 'add') {
			const created = { id: 'w-' + (state.projects.length + 1), path: body.path, name: 'packages/web', detected: { name: 'packages/web', children: [] } };
			state = { ...state, activeProjectId: created.id, projects: [...state.projects, created] };
			return response({ ok: true, project: created });
		}
		return response({ ok: true, project: { id: body.id } });
	}
	if (path === '/active' || path === '/mode' || path === '/server') return response({ ok: true });
	return response({ ok: true });
};
delete globalThis.EventSource;

const workspace = {
	id: 'w1',
	path: 'D:/work/shop',
	name: '',
	shell: 'cmd',
	devCommand: '',
	port: 0,
	previewUrl: '',
	// 远程部署（SSH）的配置：有地址和命令，发布行才可执行。
	sshHost: 'ci.example',
	sshUser: 'root',
	sshPort: 22,
	sshKeyPath: '',
	sshCommand: 'systemctl restart shop',
	jenkinsInsecure: false,
	createdAt: '2026-11-15T08:00:00Z',
	updatedAt: '2026-11-15T08:00:00Z',
	detected: {
		path: 'D:/work/shop',
		name: 'shop',
		folderName: 'shop',
		framework: 'vite',
		kind: 'web',
		runnable: true,
		manager: 'pnpm',
		devCommand: 'pnpm run dev',
		port: 5173,
		git: { isRepo: true, root: 'D:/work/shop', remote: 'git@gitee.com:me/shop.git', remoteName: 'origin', branch: 'main' },
		publish: { jenkinsUrl: 'http://ci.example', jenkinsJob: 'shop', deployCommand: '', hbuilderCommand: '' },
		children: [
			{ path: 'D:/work/shop/packages/web', name: 'web', folderName: 'web', framework: 'vite', kind: 'web', runnable: true, devCommand: 'pnpm run dev', port: 5173, branch: 'main' },
			{ path: 'D:/work/shop/packages/api', name: 'api', folderName: 'api', framework: 'nestjs', kind: 'web', runnable: true, devCommand: 'npm run start:dev', port: 3000 },
		],
	},
};

state = {
	mode: 'dev',
	activeProjectId: 'w1',
	projects: [workspace],
	servers: [],
	activity: [],
	notify: { webhook: '', enabled: true },
	// Jenkins 构建是后台跟出来的：这里给一条已完成的结果，发布行应显示它而不是「未配置」。
	builds: [{ id: 'b1', projectId: 'w1', path: 'D:/work/shop', name: 'shop', status: 'success', detail: 'SUCCESS · 5s', buildNumber: 42, startedAt: Date.now() }],
		jobs: [{ id: 'job-1', projectId: 'w1', path: 'D:/work/shop', name: 'shop', status: 'success', duration: 4200, exitCode: 0, artifacts: [{ name: 'dist', files: 12, bytes: 2048 }], output: 'vite build ok' }],
		deploys: [{ id: 'dep-1', projectId: 'w1', path: 'D:/work/shop', name: 'shop', target: 'jenkins', status: 'success', duration: 8000, detail: 'SUCCESS 5s' }],
};

// ---- 加载真实客户端 bundle ----
const runtime = createRuntime();
const source = readFileSync(CLIENT, 'utf8');
const loaded = {};
globalThis.window = {
	__ModuleLoader__: {
		load({ id, factory }) {
			loaded.id = id;
			loaded.exports = factory((name) => {
				if (name === 'react') return runtime.react;
				throw new Error('unexpected require: ' + name);
			});
		},
	},
	setTimeout: (fn) => setTimeout(fn, 0),
};
globalThis.document = { createElement: () => ({ dataset: {}, appendChild() {} }), head: { appendChild() {} }, querySelector: () => null };
new Function('window', 'document', source)(globalThis.window, globalThis.document);

const mod = loaded.exports;
const slots = {};
// 右侧栏停靠能力：宿主内置的 sidebarRightTabs / sidebarRight。测试里只需要记录调用。
let registeredTab = null;
let openedNativeFile = null;
let openedResource = null;
let openedTabKind = null;
let closedTabKind = null;
let selectedPanel = 'unset';
// 右侧栏当前打开的标签页：开关的「开/合」外观、开发态外壳是否出现，都读它。
let dockTabsOpen = [];
const dockListeners = [];
// 会话服务：Git 按钮会把指令投给 AI，这里记录投递内容。
const sentPrompts = [];
const setDock = (list) => {
	dockTabsOpen = list.slice();
	for (const fn of dockListeners) fn();
};
const ctx = {
	slots: {
		inject: (_name, cb) => cb(),
		register: (registration, component) => {
			slots[registration.name + '#' + (registration.key || registration.id || '')] = { registration, component };
			return () => {};
		},
	},
	locale: { getLocale: () => 'zh', register: () => {} },
	effect: (fn) => fn(),
	sidebarRightTabs: {
		register(definition) {
			registeredTab = definition;
			return () => {};
		},
	},
	sidebarRight: {
		mounted: {
			getSnapshot: () => dockTabsOpen.slice(),
			subscribe: (fn) => {
				dockListeners.push(fn);
				return () => {};
			},
		},
		openTab(kind) {
			openedTabKind = kind;
			setDock([kind]);
		},
		openResource(address) {
			openedResource = address;
		},
		closeTab(kind) {
			closedTabKind = kind;
			setDock(dockTabsOpen.filter((item) => item !== kind));
		},
	},
	layout: {
		selectPanel: (id) => {
			selectedPanel = id;
		},
	},
	sessions: {
		async using(_id, _options, operation) {
			return operation({
				binding: {
					session: {
						async prompt(parts, mode) {
							sentPrompts.push({ parts, mode });
							return { ok: true };
						},
					},
				},
			});
		},
	},
	betterSidebar: {
		openTab(payload) {
			openedNativeFile = payload;
		},
	},
	get(name) {
		if (name === 'sidebarRight') return this.sidebarRight;
		if (name === 'betterSidebar') return this.betterSidebar;
		if (name === 'sessions') return this.sessions;
		if (name === 'sidebarRightTabs') return this.sidebarRightTabs;
		if (name === 'layout') return this.layout;
		return undefined;
	},
};

const failures = [];
const check = (label, condition, detail) => {	if (condition) console.log('  ok   ' + label);
	else {
		console.log('  FAIL ' + label + (detail ? ' → ' + detail : ''));
		failures.push(label);
	}
};

console.log('exports:', Object.keys(mod).join(', '), '| inject:', JSON.stringify(mod.inject));
check('bundle id 正确', loaded.id === 'dsh-dev-workbench', loaded.id);
mod.apply(ctx);
check('注册七个槽位（视图 + 停靠 + 开发态外壳）', Object.keys(slots).length === 7, Object.keys(slots).join(','));
check('开发态顶栏注册在会话标题栏', Boolean(slots['conversation.session.header.utilities#dev-workbench-header']));
check('开发态底部状态条注册在输入框下方', Boolean(slots['conversation.composer.dock#dev-workbench-footer']));
check('注册了停靠标签页类型', Boolean(registeredTab) && registeredTab.id === 'dev-workbench' && registeredTab.keepMounted === true, JSON.stringify(registeredTab && { id: registeredTab.id, kind: registeredTab.kind }));
check('停靠标签页带引导条目', Boolean(registeredTab && registeredTab.guide && registeredTab.guide.length === 1 && typeof registeredTab.title === 'function'));

// ---- 对话视图：整块换成工作台，聊天/输入框仍在 ----
console.log('\n[对话视图：工作台]');
const viewSlot = slots['conversation.view#dev-workbench'];
check('注册了对话视图', Boolean(viewSlot));
check('视图标签叫「工作台」', Boolean(viewSlot && typeof viewSlot.registration.label === 'function' && viewSlot.registration.label() === '工作台'), viewSlot && String(viewSlot.registration.label && viewSlot.registration.label()));
if (viewSlot) {
	const viewElement = viewSlot.component({});
	runtime.mount(viewElement);
	const viewInstance = instanceOf(runtime, viewElement);
	await tick();
	await tick();
	const viewTree = viewInstance.node;
	const viewText = textOf(viewTree);
	check('视图里显示各块', ['文件', '发布', '运行与预览', '子 agent 编排'].every((title) => viewText.includes(title)), viewText.slice(0, 160));
	check('视图没有顶部工具条', !findButton(viewTree, '打开文件夹'), textOf(viewTree).slice(0, 80));
	check('视图里没有项目列表（没有“加入/选中项目”这一层）', !findButton(viewTree, '加入') && !viewText.includes('添加工作区'), viewText.slice(0, 160));
	check('视图不显示模式徽标（模式已去掉）', !viewText.includes('开发模式') && !viewText.includes('正常模式'), viewText.slice(0, 120));
	check('视图里没有「回到对话」（视图栏切换即可）', !findButton(viewTree, '回到对话'));
}

// ---- 顶层面板 ----
const panelElement = slots['main#dev-workbench'].component({});
runtime.mount(panelElement);
const panel = instanceOf(runtime, panelElement);
await tick();
await tick();
let tree = panel.node;

const flat = () => textOf(tree);
const click = async (node) => {
	if (!node || typeof node.props.onClick !== 'function') throw new Error('not clickable: ' + (node ? textOf(node) : 'null'));
	node.props.onClick({ preventDefault() {}, stopPropagation() {}, target: { value: '' } });
	await tick();
	tree = panel.node;
};

// 块是函数组件，重渲染后父树里留的是旧节点对象，所以按 props.title 找块实例读它自己的 node。
const blockInstance = (title) =>
	runtime.instances.filter((item) => typeof item.element?.type === 'function' && item.element.type.name === 'Block' && item.element.props?.title === title).pop();

console.log('\n[自由排布：可拖拽的六个框]');
let text = flat();
check('侧栏显示文件夹名', text.includes('shop'), text.slice(0, 120));
check('显示 git 分支标记', text.includes('main'));
check('显示探测端口', text.includes(':5173'));

const boardInstance = () =>
	runtime.instances.filter((item) => typeof item.element?.type === 'function' && item.element.type.name === 'TilesBoard').pop();
let board = boardInstance();
check('全屏形态用可拖拽画布（TilesBoard）', Boolean(board));
const boardsections = board ? findAll(board.node, (n) => n.type === 'section') : [];
check('五个框同时在场', boardsections.length >= 5, String(boardsections.length));
for (const title of ['文件', '发布', '运行与预览', '子 agent 编排']) {
	check('框在场：' + title, boardsections.some((node) => textOf(node).includes(title)));
}
check('有「重置布局」按钮', Boolean(board && findButton(board.node, '重置布局')));
check('不再有页签栏（找不到“总览”按钮）', findAll(tree, (n) => n.type === 'button' && textOf(n).trim() === '总览').length === 0);
check('整页形态没有顶部工具条（回到对话/打开文件夹都不在）', !findButton(tree, '回到对话') && !findButton(tree, '打开文件夹'));

// 拖标题栏：布局用百分比，假画布宽按 1000px 算：48px ≈ 4.8% → 0.5% 吸附到 5%。
const header = (section) => section.children.find((child) => child && child.props && typeof child.props.onPointerDown === 'function');
// 标题栏文字 = 框标题（右侧还可能挂 chip），用它精确定位某个框。
const sectionByTitle = (title) =>
	findAll(boardInstance().node, (n) => n.type === 'section').find((section) => {
		const bar = header(section);
		return Boolean(bar) && textOf(bar).trim().startsWith(title);
	});
const dragSection = () => sectionByTitle('文件');
const before = dragSection().props.style.left;
// 每次事件后组件会重渲染并换掉回调，所以要重新取标题栏再发下一个事件。
header(dragSection()).props.onPointerDown({ button: 0, pointerId: 1, clientX: 100, clientY: 100, currentTarget: { setPointerCapture() {} } });
await tick();
header(dragSection()).props.onPointerMove({ pointerId: 1, clientX: 148, clientY: 124 });
await tick();
header(dragSection()).props.onPointerUp({ pointerId: 1 });
await tick();
const after = dragSection().props.style.left;
check('拖标题栏能移动框', parseFloat(before) === 0 && parseFloat(after) === 5, `${before} → ${after}`);
check('拖完写进 localStorage', typeof localStorage === 'undefined' || Boolean(localStorage.getItem('dsh-dev-workbench:tiles:D:/work/shop')), 'no localStorage');

// 重置布局：位置回到默认，同时清掉存下来的布局。
const resetButton = findButton(boardInstance().node, '重置布局');
if (resetButton) await click(resetButton);
check('重置后回到默认位置', parseFloat(dragSection().props.style.left) === 0, dragSection().props.style.left);

// 铺满：布局全部用百分比，且按草图分三列（左 19.6% / 中 59.4% / 右 19.2%）。
// 这条断言就是为了防「框只占左边一截、底下大片留白」再回来——那次的根因是像素布局量错了容器。
const near = (actual, expected, tol = 0.2) => Math.abs(parseFloat(actual) - expected) <= tol;
const boxOf = (title) => sectionByTitle(title).props.style;
check('文件框在左列', near(boxOf('文件').left, 0) && near(boxOf('文件').width, 19.6), JSON.stringify(boxOf('文件')));
check('发布配置在左列下半', near(boxOf('发布').left, 0) && near(boxOf('发布').top, 58.9), JSON.stringify(boxOf('发布')));
check('运行与预览占满中列', near(boxOf('运行与预览').left, 20.5) && near(boxOf('运行与预览').width, 59.4) && near(boxOf('运行与预览').height, 100), JSON.stringify(boxOf('运行与预览')));
check('过程在右列上方', near(boxOf('过程').left, 80.8) && near(boxOf('过程').top, 0) && near(boxOf('过程').height, 75.9), JSON.stringify(boxOf('过程')));
check('右列不再单开改动文件块', !boardsections.some((node) => textOf(node).includes('改动文件')));
check('子 agent 编排在右列下方', near(boxOf('子 agent 编排').left, 80.8) && near(boxOf('子 agent 编排').top, 76.8) && near(boxOf('子 agent 编排').height, 23.2), JSON.stringify(boxOf('子 agent 编排')));
check('右列已无 AI 动态 / 思考框', !boardsections.some((node) => textOf(node).includes('AI 动态')) && !boardsections.some((node) => textOf(node).includes('思考')));

// 联动缩放：拖预览左边界，左边文件和发布同时缩；到 12% 最小宽度停住。
const handleOf = (title, edge) => findAll(sectionByTitle(title), (node) => node.props && node.props['data-edge'] === edge)[0];
const dragHandle = async (title, edge, dx, dy) => {
	let handle = handleOf(title, edge);
	handle.props.onPointerDown({ button: 0, pointerId: 2, clientX: 500, clientY: 300, currentTarget: { setPointerCapture() {} } });
	await tick();
	handle = handleOf(title, edge);
	handle.props.onPointerMove({ pointerId: 2, clientX: 500 + dx, clientY: 300 + dy });
	await tick();
	handle = handleOf(title, edge);
	handle.props.onPointerUp({ pointerId: 2 });
	await tick();
};
// 连续多次 pointermove 是真实拖动路径：每次都从按下时的布局重算，
// 邻居不能被上一帧已经缩过的尺寸再挤一遍。
const dragHandleSteps = async (title, edge, dx, dy, steps) => {
	let handle = handleOf(title, edge);
	handle.props.onPointerDown({ button: 0, pointerId: 3, clientX: 500, clientY: 300, currentTarget: { setPointerCapture() {} } });
	await tick();
	for (let i = 1; i <= steps; i++) {
		handle = handleOf(title, edge);
		handle.props.onPointerMove({ pointerId: 3, clientX: 500 + (dx * i) / steps, clientY: 300 + (dy * i) / steps });
		await tick();
	}
	handle = handleOf(title, edge);
	handle.props.onPointerUp({ pointerId: 3 });
	await tick();
};
check('四边都有缩放手柄', ['w', 'e', 'n', 's'].every((edge) => Boolean(handleOf('运行与预览', edge))));
await dragHandle('运行与预览', 'w', -200, 0);
check('拖预览左边界会把左列挤小', near(boxOf('运行与预览').left, 12.9) && near(boxOf('运行与预览').width, 67), JSON.stringify(boxOf('运行与预览')));
check('左列缩到 12% 最小值停住', near(boxOf('文件').width, 12) && near(boxOf('发布').width, 12), `${boxOf('文件').width} / ${boxOf('发布').width}`);
check('左列左边界不动', near(boxOf('文件').left, 0) && near(boxOf('发布').left, 0), `${boxOf('文件').left} / ${boxOf('发布').left}`);
await click(findButton(boardInstance().node, '重置布局'));
check('重置恢复联动前的布局', near(boxOf('运行与预览').left, 20.5) && near(boxOf('文件').width, 19.6), JSON.stringify(boxOf('运行与预览')));
await dragHandleSteps('运行与预览', 'w', -60, 0, 3);
check(
	'连续拖动不会重复挤邻居',
	near(boxOf('运行与预览').left, 14.5) && near(boxOf('运行与预览').width, 65.4) && near(boxOf('文件').width, 13.6),
	`${boxOf('运行与预览').left} / ${boxOf('运行与预览').width} / ${boxOf('文件').width}`,
);
await click(findButton(boardInstance().node, '重置布局'));
await dragHandle('文件', 's', 0, 400);
check('纵向联动把发布挤到最小高度', near(boxOf('文件').height, 91.1) && near(boxOf('发布').top, 92) && near(boxOf('发布').height, 8), JSON.stringify(boxOf('发布')));
await click(findButton(boardInstance().node, '重置布局'));
await dragHandle('过程', 's', 0, 70);
check('下边界拖大时下方卡片跟着缩小', near(boxOf('过程').height, 85.9) && near(boxOf('子 agent 编排').top, 86.8) && near(boxOf('子 agent 编排').height, 13.2), JSON.stringify(boxOf('子 agent 编排')));
await click(findButton(boardInstance().node, '重置布局'));
// 打开工作台视图时，应该把宿主自带的会话面板叫到右侧栏（中间整列让给预览）。
// 用户要求不再开原生会话面板：视图挂载时不应去抢右侧栏。
check('打开视图不会自动开原生会话面板', !openedTabKind, String(openedTabKind));
	// 设置收进右侧抽屉：文件框标题栏的 ⚙ 打开它。
	check('设置是抽屉：文件框标题栏有设置按钮', Boolean(findButton(tree, '设置')));
	const gear = findButton(tree, '设置');
	if (gear) await click(gear);
	text = flat();
	check('抽屉里有“自动识别”', text.includes('自动识别'), text.slice(0, 200));
	check('抽屉里有“覆盖项”', text.includes('覆盖项'));
	check('抽屉里有“高级与发布”', text.includes('高级与发布'));
	const placeholders = findAll(tree, (n) => n.type === 'input').map((n) => n.props.placeholder);
	check('占位符带探测值', placeholders.includes('pnpm run dev'), JSON.stringify(placeholders));
	check('抽屉里能看到探测到的启动命令', text.includes('pnpm run dev'), text.slice(0, 200));

// 发布块：Git 交给 AI（提交/推送/拉取），下面三行才是要宿主执行的发布目标。
const shipSection = sectionByTitle('发布');
const shipText = textOf(shipSection);
check('发布块不再有手动的 Gitee 推送行', !shipText.includes('Gitee 推送'), shipText.slice(0, 200));
// 只列配好的目标：Jenkins/SSH 已配置，WSL/HBuilderX 没配，不该再占两行死通道。
check('发布块只列配好的目标', ['Jenkins 构建', '远程部署（SSH）'].every((name) => shipText.includes(name)) && !shipText.includes('WSL 部署') && !shipText.includes('HBuilderX 打包'), shipText.slice(0, 240));
check('SSH 行显示服务器地址', shipText.includes('ci.example'), shipText.slice(0, 240));
check('Jenkins 行显示后台构建状态', shipText.includes('SUCCESS'), shipText.slice(0, 240));
const gitButtons = findAll(shipSection, (n) => n.type === 'button' && ['提交', '推送', '拉取更新'].includes(textOf(n).trim()));
check('Git 行有三个按钮（提交/推送/拉取）', gitButtons.length === 3, JSON.stringify(gitButtons.map((n) => textOf(n).trim())));
check('Git 行显示仓库分支', shipText.includes('main'), shipText.slice(0, 200));
// 推送/拉取由后端跑 Windows git，不再把指令交给 AI：AI 可能拐去 WSL，读不到
// Windows 凭据管理器里的登录信息，会卡在鉴权且不弹窗。
const pushButton = gitButtons.find((n) => textOf(n).trim() === '推送');
pushButton.props.onClick();
for (let i = 0; i < 4; i += 1) await tick();
check('点推送由后端执行', gitActionCalls.length === 1 && gitActionCalls[0].path === 'D:/work/shop' && gitActionCalls[0].action === 'push', JSON.stringify(gitActionCalls));
check('推送不再投递给 AI', sentPrompts.length === 0, JSON.stringify(sentPrompts.length));
const pullButton = gitButtons.find((n) => textOf(n).trim() === '拉取更新');
pullButton.props.onClick();
for (let i = 0; i < 4; i += 1) await tick();
check('点拉取由后端执行', gitActionCalls.length === 2 && gitActionCalls[1].action === 'pull', JSON.stringify(gitActionCalls));
check('拉取也不再投递给 AI', sentPrompts.length === 0, JSON.stringify(sentPrompts.length));
const commitButton = gitButtons.find((n) => textOf(n).trim() === '提交');
// 同一帧点两次：第一次必须在 setState 之前同步占锁，否则第二次会再发一遍指令。
commitButton.props.onClick();
commitButton.props.onClick();
await tick();
await tick();
const sent = sentPrompts[0];
check('点提交会把指令投给 AI', Boolean(sent) && sent.mode === 'queue', JSON.stringify(sentPrompts));
check('投递的指令带上仓库路径', Boolean(sent) && String(sent.parts[0].text).includes('D:/work/shop'), sent ? String(sent.parts[0].text).slice(0, 80) : '');
check('提交提示词要求用 Windows git、不要用 WSL', Boolean(sent) && String(sent.parts[0].text).includes('不要用 WSL') && String(sent.parts[0].text).includes('Windows 的 git'), sent ? String(sent.parts[0].text).slice(-120) : '');
check('同一帧连点提交只投递一次', sentPrompts.length === 1, JSON.stringify(sentPrompts.length));

// 进行中状态：点了提交后，提交按钮显示「提交中…」并锁住，另外两个动作和改地址也禁用。
// 这一步不能被 sendToAgent 返回就清掉——AI 真正跑 git 要走完整轮（turn/end 才结束）。
{
	const shipNow = sectionByTitle('发布');
	const btnsNow = findAll(shipNow, (n) => n.type === 'button');
	const commitNow = btnsNow.find((n) => textOf(n).trim() === '提交中…');
	check('提交中按钮变成「提交中…」', Boolean(commitNow), JSON.stringify(btnsNow.map((n) => textOf(n).trim())));
	const pushNow = btnsNow.find((n) => textOf(n).trim() === '推送');
	const pullNow = btnsNow.find((n) => textOf(n).trim() === '拉取更新');
	check('提交中时推送按钮禁用', Boolean(pushNow) && pushNow.props.disabled === true, JSON.stringify(pushNow && pushNow.props));
	check('提交中时拉取按钮禁用', Boolean(pullNow) && pullNow.props.disabled === true, JSON.stringify(pullNow && pullNow.props));
	check('提交中时推送按钮压暗并显示禁用光标', Boolean(pushNow) && pushNow.props.style.opacity < 1 && pushNow.props.style.cursor === 'not-allowed', JSON.stringify(pushNow && pushNow.props.style));
	check('提交中时推送按钮提示上一个操作没结束', Boolean(pushNow) && pushNow.props.title.includes('还没结束'), JSON.stringify(pushNow && pushNow.props.title));
	const configNow = btnsNow.find((n) => textOf(n).trim().includes('Git 地址'));
	check('提交中时改 Git 地址禁用', Boolean(configNow) && configNow.props.disabled === true, JSON.stringify(configNow && configNow.props));
	check('进行中的提交按钮不可重复点', Boolean(commitNow) && commitNow.props.disabled === true, JSON.stringify(commitNow && commitNow.props));
	// 即使绕过 disabled 直接调用别的动作，askGit 的同步 ref 也必须拦住。
	if (pullNow) pullNow.props.onClick();
	await tick();
	check('提交进行中点其它 Git 动作不会重复投递', sentPrompts.length === 1, JSON.stringify(sentPrompts.length));
}

// 后端会话状态：turn/start 推 running=true、turn/end 推 running=false。
// 发布块的 Git 进行中态挂在这条状态上——不能只看 sendToAgent 返回就清，
// 否则 AI 还在跑 git 时按钮就提前恢复可点（M-009 的反馈）。
// 注意：这里加载的是 lib/client.js 的 apply（只管 UI 槽位），服务端 Workbench 的
// session/event 订阅在 index.js 里，smoke 不加载它。turn/start、turn/end 的广播逻辑
// 用 test/session-status.test.mjs 单独测（直接 import index.js 的 apply + 打桩 ctx）。
console.log('\n[会话运行状态：turn/start/turn/end 由 session-status 测试覆盖]');
const shipButtons = findAll(shipSection, (n) => n.type === 'button' && textOf(n).trim() === '执行');
check('发布块一行一个执行键', shipButtons.length === 2, String(shipButtons.length));
check('配好的目标都能点', shipButtons.filter((n) => n.props.disabled === true).length === 0, JSON.stringify(shipButtons.map((n) => n.props.disabled)));
check('Jenkins 任务名用探测值', shipText.includes('shop'), shipText.slice(0, 200));
const runnablePublish = shipButtons.find((n) => !n.props.disabled);
runnablePublish.props.onClick();
await tick();
	check('点执行会 POST /deploy（先构建再部署）', JSON.stringify(deployCalls.map((c) => c.target)) === JSON.stringify(['jenkins']), JSON.stringify(deployCalls));
	check('部署默认带上构建', Boolean(deployCalls[0]) && deployCalls[0].skipBuild === false, JSON.stringify(deployCalls[0]));
	check('发布块有跳过构建开关', shipText.indexOf('跳过构建') >= 0, shipText.slice(0, 200));
	check('发布块显示本机构建状态', shipText.indexOf('构建完成') >= 0, shipText.slice(0, 300));
	check('发布块显示上次部署', shipText.indexOf('上次部署') >= 0, shipText.slice(0, 300));

const saveButton = findButton(tree, '保存');
check('有保存按钮', Boolean(saveButton));
if (saveButton) {
	calls.length = 0;
	await click(saveButton);
	const updated = calls.find((c) => c.url.endsWith('/workspace') && c.method === 'POST');
	check('保存提交 update 请求', Boolean(updated) && updated.body.action === 'update' && updated.body.id === 'w1', JSON.stringify(updated && updated.body));
}

console.log('\n[文件框不再夹带子项目]');
const adoptNow = findAll(tree, (n) => n.props && textOf(n).trim() === '加入' && typeof n.props.onClick === 'function');
check('文件框里没有“加入”按钮', adoptNow.length === 0, String(adoptNow.length));
check('文件框里没有子项目小节', !textOf(tree).includes('子项目'), textOf(tree).slice(0, 120));

console.log('\n[没有登记的工作区：不再出现项目列表那一层]');
state = { mode: 'dev', activeProjectId: '', projects: [], servers: [], activity: [], notify: { webhook: '', enabled: true } };
const emptyElement = slots['main#dev-workbench'].component({});
runtime.mount(emptyElement);
const emptyPanel = instanceOf(runtime, emptyElement);
await tick();
await tick();
const emptyText = textOf(emptyPanel.node);
	check('没有项目列表与“添加工作区”入口（工作区跟随会话）', !emptyText.includes('添加工作区') && !emptyText.includes('子项目'), emptyText.slice(0, 160));
	const blankElement = slots['main#dev-workbench'].component({ sessionId: 'blank-empty' });
	runtime.mount(blankElement);
	const blankPanel = instanceOf(runtime, blankElement);
	await tick();
	await tick();
	const blankText = textOf(blankPanel.node);
	check('没有目录时是空态', blankText.includes('跟随当前会话的文件夹'), blankText.slice(0, 160));
	const blankSettings = findButton(blankPanel.node, '设置');
	check('没有目录时也有“设置”入口', Boolean(blankSettings), blankText.slice(0, 160));
	if (blankSettings) {
		await click(blankSettings);
		const blankOpen = textOf(blankPanel.node);
		check('空状态设置里能选文件夹', blankOpen.includes('选择文件夹'), blankOpen.slice(0, 200));
	}

// 文件区：树 + 类型图标 + 改动标记 + 点一下只读预览。
state = {
	mode: 'dev',
	activeProjectId: 'w1',
	projects: [workspace],
	servers: [{ id: 'w1', path: 'D:/work/shop', status: 'running', port: 5173, url: 'http://127.0.0.1:5173/', kind: 'web', command: 'pnpm run dev', startedAt: Date.now(), pid: 1 }],
	activity: [{ kind: 'files', at: Date.now(), files: [{ path: 'D:/work/shop/src/api.ts', added: 2, deleted: 1 }] }],
	notify: { webhook: '', enabled: true },
};
const mapSlot = slots['sidebar.right.pane.tab#dev-workbench'];
if (mapSlot) {
	const mapElement = mapSlot.component({ sessionId: 'session-1' });
	runtime.mount(mapElement);
	const mapInstance = instanceOf(runtime, mapElement);
	await tick();
	await tick();
	// 文件树自己带状态（折叠、当前预览的文件）：拿到 /tree 后重渲染的是它自己的节点，
	// 父面板那棵树里留的是首帧，所以按组件实例取最新输出，再拼上父面板文字一起断言。
	const treeOwn = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock').pop();
	const treeOnly = treeOwn && treeOwn.node ? textOf(treeOwn.node) : '';
	const treeText = `${textOf(mapInstance.node)} ${treeOnly}`;
	check('文件区列出顶层目录与文件', treeText.includes('src') && treeText.includes('package.json'), treeText.slice(0, 200));
	check('文件夹默认收起', !treeText.includes('main.ts'), treeText.slice(0, 200));
	check('文件夹带图标', treeText.includes('📂'), treeText.slice(0, 200));
	check('根目录只列一层（子层按需加载）', !treeOnly.includes('api.ts'), treeOnly.slice(0, 200));
	check('文件区标出改动数', treeText.includes('1 处改动'), treeText.slice(0, 200));

	// 文件名搜索：输入后树换成结果，点结果交给宿主打开，清空后回到树。
	const searchInput = findAll(treeOwn ? treeOwn.node : mapInstance.node, (n) => n.type === 'input' && n.props.placeholder === '搜索文件')[0];
	check('文件区有文件名搜索框', Boolean(searchInput), treeOnly.slice(0, 160));
	if (searchInput) {
		calls.length = 0;
		searchInput.props.onChange({ target: { value: 'api' } });
		await new Promise((resolve) => setTimeout(resolve, 300));
		for (let i = 0; i < 3; i += 1) await tick();
		const findCall = calls.find((call) => call.url.includes('/find?'));
		check(
			'搜索请求 /find 并带上查询词',
			Boolean(findCall) && decodeURIComponent(findCall.url).includes('q=api'),
			JSON.stringify(calls.map((call) => call.url)),
		);
		const searchTrees = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock');
		const searchTree = searchTrees.filter((item) => item.node && textOf(item.node).includes('api-client.ts')).pop() || searchTrees.pop();
		const searchText = searchTree && searchTree.node ? textOf(searchTree.node) : '';
		check('搜索结果列出文件名与所在目录', searchText.includes('api.ts') && searchText.includes('src'), searchText.slice(0, 240));
		const resultRow = findAll(searchTree ? searchTree.node : mapInstance.node, (n) => n.props && typeof n.props.onClick === 'function' && textOf(n).includes('api-client.ts'))[0];
		check('搜索结果行可点', Boolean(resultRow), searchText.slice(0, 240));
		if (resultRow) {
			openedResource = null;
			resultRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
			await tick();
			check('点搜索结果交给宿主的文件页签', Boolean(openedResource) && openedResource.includes('api-client.ts'), String(openedResource));
			const cleared = runtime.instances
				.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock')
				.filter((item) => item.node && textOf(item.node).includes('搜索文件'))
				.pop();
			const clearedText = cleared && cleared.node ? textOf(cleared.node) : '';
			check('打开后搜索框清空、回到树', !clearedText.includes('api-client.ts'), clearedText.slice(0, 220));
		}

		// 键盘操作：回车打开高亮的第一条，Esc 只清搜索词（别冒泡把面板一起关掉）。
		const inputWithResults = () => {
			const trees = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock');
			const tree = trees.filter((item) => item.node && textOf(item.node).includes('api-client.ts')).pop();
			return tree ? findAll(tree.node, (n) => n.type === 'input' && n.props.placeholder === '搜索文件')[0] : null;
		};
		searchInput.props.onChange({ target: { value: 'api' } });
		await new Promise((resolve) => setTimeout(resolve, 300));
		for (let i = 0; i < 3; i += 1) await tick();
		const enterInput = inputWithResults();
		if (enterInput) {
			openedResource = null;
			let prevented = false;
			enterInput.props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true; } });
			await tick();
			check('回车打开高亮的第一条结果', Boolean(openedResource) && openedResource.includes('src/api.ts'), String(openedResource));
			check('回车拦下默认提交', prevented);
		} else {
			check('回车打开高亮的第一条结果', false, '没有带结果的搜索框');
		}
		searchInput.props.onChange({ target: { value: 'api' } });
		await new Promise((resolve) => setTimeout(resolve, 300));
		for (let i = 0; i < 3; i += 1) await tick();
		const escInput = inputWithResults();
		if (escInput) {
			let prevented = false;
			let stopped = false;
			escInput.props.onKeyDown({
				key: 'Escape',
				preventDefault() { prevented = true; },
				stopPropagation() { stopped = true; },
			});
			await tick();
			const latest = runtime.instances
				.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock')
				.filter((item) => item.node && textOf(item.node).includes('搜索文件'))
				.pop();
			const latestText = latest && latest.node ? textOf(latest.node) : '';
			check('Esc 清空搜索词并拦下冒泡', prevented && stopped && !latestText.includes('api-client.ts'), latestText.slice(0, 220));
		} else {
			check('Esc 清空搜索词并拦下冒泡', false, '没有带结果的搜索框');
		}
	}

	// 展开文件夹：点一下 src 就能看到里面的文件与行内 diff。
	const folderRow = findAll(treeOwn ? treeOwn.node : mapInstance.node, (n) => n.props && typeof n.props.onClick === 'function' && textOf(n).includes('src'))[0];
	check('文件夹可展开', Boolean(folderRow));
	if (folderRow) {
		calls.length = 0;
		folderRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
		await tick();
		await tick();
		await tick();
		check('点开文件夹才请求子目录', calls.some((call) => call.url.includes('/tree?path=D:/work/shop/src') || call.url.includes('path=D%3A%2Fwork%2Fshop%2Fsrc')), JSON.stringify(calls.map((c) => c.url)));
		const allTrees = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock');
		const expandedOwn =
			allTrees.filter((item) => item.node && textOf(item.node).includes('main.ts')).pop() || allTrees.pop();
		const expandedText = expandedOwn && expandedOwn.node ? textOf(expandedOwn.node) : '';
		check('展开后列出子文件', expandedText.includes('main.ts'), expandedText.slice(0, 220));
		check('被改动的文件带行内 diff', expandedText.includes('+2/-1'), expandedText.slice(0, 260));
		// 点文件夹同时把它设成会话的工作目录：会话里说「改这个项目」就有落点了。
		const selectCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/select'));
		check('点文件夹会把会话目录切过去', Boolean(selectCall) && selectCall.body && selectCall.body.path === 'D:/work/shop/src', JSON.stringify(calls.map((c) => c.method + ' ' + c.url + ' ' + JSON.stringify(c.body || {}))));
	}

	// 点文件 → 交给宿主自带的「文件」页签（它能看图片/PDF/视频/Office），我们自己不请求 /file。
	const latestTree = runtime.instances
		.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock')
		.filter((item) => item.node && textOf(item.node).includes('api.ts'))
		.pop();
	const fileRow = findAll(latestTree ? latestTree.node : mapInstance.node, (n) => n.props && typeof n.props.onClick === 'function' && textOf(n).includes('api.ts'))[0];
	check('文件行可点击', Boolean(fileRow));
	if (fileRow) {
		openedNativeFile = null;
		openedResource = null;
		calls.length = 0;
		fileRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
		await tick();
		check(
			'点文件交给宿主的文件页签',
			Boolean(openedResource) && /\/D:\/work\/shop\/src\/api\.ts$/.test(openedResource),
			String(openedResource),
		);
		check('交给宿主时不请求 /file', !calls.some((call) => call.url.includes('/file?path=')), JSON.stringify(calls.map((c) => c.method + ' ' + c.url)));
		// 提示条必须浮层化：它是绝对定位、不占文档流，否则出现/消失会把下面的内容顶上顶下。
		const floatingNotice = findAll(
			mapInstance.node,
			(n) => n.type === 'div' && n.props && n.props.style && n.props.style.position === 'absolute' && textOf(n).includes('已交给宿主的「文件」页签'),
		)[0];
		check('提示浮层不占布局（绝对定位）', Boolean(floatingNotice), textOf(mapInstance.node).slice(0, 220));
		// 居中收窄是刻意的：通栏浮层会盖住左上角的项目名，看起来像标题被吞了。
		check(
			'提示浮层居中收窄，不盖项目名',
			Boolean(floatingNotice && floatingNotice.props.style.left === '50%' && String(floatingNotice.props.style.maxWidth || '').startsWith('min(')),
			floatingNotice ? JSON.stringify(floatingNotice.props.style) : 'missing',
		);

		// 宿主没装那套插件时（资源打开与 betterSidebar 都没有），给一条明确提示，而不是假装打开了。
		const savedSidebar = ctx.betterSidebar;
		const savedResource = ctx.sidebarRight.openResource;
		ctx.betterSidebar = undefined;
		ctx.sidebarRight.openResource = undefined;
		calls.length = 0;
		fileRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
		await tick();
		await tick();
		const afterText = textOf(mapInstance.node);
		check('宿主缺文件页签时给出提示', afterText.includes('宿主没有可用的'), afterText.slice(0, 240));
		check('提示时也不请求 /file', !calls.some((call) => call.url.includes('/file?path=')), JSON.stringify(calls.map((c) => c.method + ' ' + c.url)));
		ctx.betterSidebar = savedSidebar;
		ctx.sidebarRight.openResource = savedResource;

		// 工作台里不再有「文件预览」页签：预览完全交给宿主。
	// 工具条按钮已经收成图标，标签在 title / aria-label 上。
	const findAction = (root, label) =>
		findAll(root, (n) => n.type === 'button' && (n.props.title === label || n.props['aria-label'] === label)).pop();

		const previewBlocks = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'PreviewTile');
		const previewText = previewBlocks.map((item) => textOf(item.node)).join(' ');
	check('前端服务有浏览器页签', previewText.includes('浏览器'), previewText.slice(0, 120));
	// 构建是独立动作：不启动服务也要能构建，状态就显示在工具栏里。
	const previewNode = previewBlocks.length ? previewBlocks[previewBlocks.length - 1].node : null;
	const buildAction = previewNode ? findAction(previewNode, '构建') : null;
	check('运行与预览里有构建按钮', Boolean(buildAction), previewText.slice(0, 200));
	check('运行与预览显示上次构建产物', previewText.indexOf('dist') >= 0, previewText.slice(0, 200));
	check('构建按钮可点', Boolean(buildAction) && !buildAction.props.disabled, previewText.slice(0, 200));
	if (buildAction) {
		calls.length = 0;
		buildAction.props.onClick();
		for (let i = 0; i < 3; i += 1) await tick();
			check('点构建会 POST /build', JSON.stringify(buildCalls) === JSON.stringify(['D:/work/shop']), JSON.stringify(buildCalls));
		}

console.log('\n[后端服务只看终端]');
	state = { ...state, servers: [{ id: 'w1', path: 'D:/work/shop', status: 'running', port: 8000, url: '', kind: 'python', command: 'python main.py', startedAt: Date.now(), pid: 2 }] };
	const backendElement = slots['main#dev-workbench'].component({});
	runtime.mount(backendElement);
	const backendPanel = instanceOf(runtime, backendElement);
	await tick();
	await tick();
	for (let i = 0; i < 10 && !textOf(backendPanel.node).includes('python main.py'); i += 1) await tick();
	const backendText = textOf(backendPanel.node);
	check('后端服务没有浏览器页签', !backendText.includes('浏览器'), backendText.slice(0, 200));
	check('后端服务显示终端页签', backendText.includes('终端'), backendText.slice(0, 200));
	check('终端里显示当前命令', backendText.includes('python main.py'), backendText.slice(0, 200));
	// 日志太吵要能清：终端视图里必须有一个「清空」，点了只清输出、不动进程。
	const clearButton = findAction(backendPanel.node, '清空');
	check('终端里有清空按钮', Boolean(clearButton), backendText.slice(0, 200));
	calls.length = 0;
	clearButton.props.onClick();
	for (let i = 0; i < 4; i += 1) await tick();
	const clearCall = calls.find((call) => call.method === 'POST' && call.url.endsWith('/server') && call.body && call.body.action === 'clear');
	check('清空走的是 clear 动作', Boolean(clearCall), JSON.stringify(calls.map((call) => call.method + ' ' + call.url + ' ' + JSON.stringify(call.body || {}))));
	}
}

console.log('\n[切换服务时页面跟着换]');
	// 两个前端服务同时在跑：切页签必须真的换 iframe，而不是沿用上一个的地址。
	state = {
		...state,
		servers: [
			{ id: 'w1', path: 'D:/work/shop', status: 'running', port: 5173, url: 'http://127.0.0.1:5173/', kind: 'web', command: 'pnpm run dev', startedAt: 2, pid: 1 },
			{ id: 'w2', path: 'D:/work/shop/packages/web', status: 'running', port: 3100, url: 'http://localhost:3100/', kind: 'web', command: 'npm run dev', startedAt: 1, pid: 2 },
		],
	};
	const switchElement = slots['main#dev-workbench'].component({});
	runtime.mount(switchElement);
	const switchPanel = instanceOf(runtime, switchElement);
	for (let i = 0; i < 6; i += 1) await tick();
	// 每个「服务页」是一个绝对定位的容器：display 决定它是不是当前可见的那个。
	const panesOf = (node) => {
		const found = [];
		const walk = (current) => {
			if (!current || typeof current !== 'object') return;
			const style = current.props && current.props.style;
			if (current.type === 'div' && style && style.position === 'absolute' && style.inset === 0 && style.flexDirection === 'column') {
				const frames = findAll(current, (element) => element && element.type === 'iframe');
				found.push({ display: style.display, src: frames.length ? String(frames[0].props.src || '') : '' });
				return;
			}
			for (const child of current.children || []) walk(child);
		};
		walk(node);
		return found.filter((pane) => pane.src);
	};
	const firstPanes = panesOf(switchPanel.node);
	check('两个前端各有一个 iframe', firstPanes.length === 2, JSON.stringify(firstPanes));
	check('只有当前服务那个可见', firstPanes.filter((pane) => pane.display !== 'none').length === 1, JSON.stringify(firstPanes));
	check('默认显示第一个服务的地址', (firstPanes.find((pane) => pane.display !== 'none') || {}).src === 'http://127.0.0.1:5173/', JSON.stringify(firstPanes));

	// 页签带上一层目录：两个 web 服务不再同名，title 里还有完整路径。
	const secondTab = findButton(switchPanel.node, 'packages/web');
	check('第二服务页签带上层目录', Boolean(secondTab), 'packages/web');
	check('页签 title 是完整路径', Boolean(secondTab) && secondTab.props.title === 'D:/work/shop/packages/web', String(secondTab && secondTab.props.title));
	secondTab.props.onClick();
	for (let i = 0; i < 6; i += 1) await tick();
	const secondPanes = panesOf(switchPanel.node);
	const secondVisible = secondPanes.find((pane) => pane.display !== 'none') || {};
	check('切页签后 iframe 换成新地址', secondVisible.src === 'http://localhost:3100/', JSON.stringify(secondPanes));
	check('地址照记录里的 url 来（不改写成 127.0.0.1）', secondVisible.src.indexOf('localhost') > 0, secondVisible.src);

	const firstTab = findButton(switchPanel.node, 'shop');
	check('能点回第一个服务', Boolean(firstTab), 'shop');
	firstTab.props.onClick();
	for (let i = 0; i < 6; i += 1) await tick();
	const backPanes = panesOf(switchPanel.node);
	check('切回去地址还在', (backPanes.find((pane) => pane.display !== 'none') || {}).src === 'http://127.0.0.1:5173/', JSON.stringify(backPanes));

console.log('\n[启动中显示转圈]');
	// 启动中还没有可用端口，界面必须明确画出「还在跑」，而不是一个静态黄点。
	state = {
		...state,
		servers: [{ id: 's1', path: 'D:/work/shop', status: 'starting', port: 0, url: '', kind: 'web', command: 'pnpm run dev', startedAt: 3 }],
	};
	const startingElement = slots['main#dev-workbench'].component({});
	runtime.mount(startingElement);
	const startingPanel = instanceOf(runtime, startingElement);
	for (let i = 0; i < 6; i += 1) await tick();
	const startingText = textOf(startingPanel.node);
	const startingSpins = findAll(startingPanel.node, (element) => element && element.type === 'animateTransform');
	check('启动中的页签写出状态', startingText.includes('启动中'), startingText.slice(0, 160));
	check('启动中至少有两个转圈（页签 + 状态行）', startingSpins.length >= 2, String(startingSpins.length));

	state = {
		...state,
		servers: [{ id: 's1', path: 'D:/work/shop', status: 'installing', port: 0, url: '', kind: 'web', command: 'pnpm run dev', startedAt: 3 }],
	};
	const installingElement = slots['main#dev-workbench'].component({});
	runtime.mount(installingElement);
	const installingPanel = instanceOf(runtime, installingElement);
	for (let i = 0; i < 6; i += 1) await tick();
	check('安装依赖时页签写出状态', textOf(installingPanel.node).includes('安装依赖'), textOf(installingPanel.node).slice(0, 160));
	check('安装依赖时有转圈', findAll(installingPanel.node, (element) => element && element.type === 'animateTransform').length > 0);
	check(
		'安装依赖时启停键仍是停止',
		findAll(installingPanel.node, (element) => element && element.type === 'button' && (element.props.title === '停止' || element.props['aria-label'] === '停止')).length > 0,
	);

console.log('\n[停靠版：右侧栏里的工作台]');
// 恢复带子项目的状态，停靠版要能独立渲染。
state = { mode: 'dev', activeProjectId: 'w1', projects: [workspace], servers: [], activity: [], notify: { webhook: '', enabled: true } };
const dockSlot = slots['sidebar.right.pane.tab#dev-workbench'];
check('停靠面板注册在 sidebar.right.pane.tab', Boolean(dockSlot));
if (dockSlot) {
	const dockElement = dockSlot.component({});
	runtime.mount(dockElement);
	const dockInstance = instanceOf(runtime, dockElement);
	await tick();
	await tick();
	const dockTree = dockInstance.node;
	const dockText = textOf(dockTree);
	check('停靠版没有工作区下拉（工作区跟随会话）', findAll(dockTree, (n) => n.type === 'select').length === 0);
	check('停靠版显示会话目录名', dockText.includes('shop'), dockText.slice(0, 80));
	check('停靠版仍显示各块', ['文件', '发布', '运行与预览'].every((title) => dockText.includes(title)), dockText.slice(0, 160));
	const openButtons = findAll(dockTree, (n) => n.type === 'button' && textOf(n).trim() === '打开文件夹');
	check('停靠版没有左侧工作区栏（只有树）', openButtons.length === 0, String(openButtons.length));
	// 竖排时块必须整宽：column 方向下写 flex-basis 会变成高度，块会被撑高成空白。
	const dockSections = findAll(dockTree, (n) => n.type === 'section');
	check(
		'停靠版块是整宽竖排',
		dockSections.length > 0 && dockSections.every((n) => n.props.style && n.props.style.width === '100%'),
		String(dockSections.length),
	);
}

let toggleSeat = null;
const toggleSlot = slots['sidebar.footer.action#dev-workbench-dock'];
check('工作台开关注册在左下角', Boolean(toggleSlot));
check(
	'开关标签叫「工作台」',
	Boolean(toggleSlot && typeof toggleSlot.registration.label === 'function' && toggleSlot.registration.label() === '工作台'),
	toggleSlot && String(toggleSlot.registration.label && toggleSlot.registration.label()),
);
if (toggleSlot) {
	setDock([]);
	openedTabKind = null;
	selectedPanel = 'unset';
	const toggleElement = toggleSlot.component({ wide: true });
	runtime.mount(toggleElement);
	const toggleInstance = instanceOf(runtime, toggleElement);
	await tick();
	const toggleButton = findAll(toggleInstance.node, (n) => n.type === 'button')[0];
	check('收起状态下开关写着「打开工作台」', Boolean(toggleButton) && textOf(toggleButton).includes('打开工作台'), toggleButton ? textOf(toggleButton) : 'no button');
	if (toggleButton) {
		toggleButton.props.onClick({ preventDefault() {}, stopPropagation() {} });
		await tick();
		await tick();
		check('点开关会打开右侧栏停靠页', openedTabKind === 'dev-workbench', String(openedTabKind));
		// 打开工作台时中间必须让回对话，否则用户看到的还是整页工作台。
		check('打开工作台时中间面板回到对话', selectedPanel === null, String(selectedPanel));
		const openedButton = findAll(toggleInstance.node, (n) => n.type === 'button')[0];
		check('打开后开关变成「收起工作台」', Boolean(openedButton) && textOf(openedButton).includes('收起工作台'), openedButton ? textOf(openedButton) : 'no button');
		toggleSeat = toggleInstance;
	}
}

console.log('\n[开发态外壳：顶栏 + 底部状态条（跟着工作台开合）]');
{
	// 外壳只在工作台打开时出现：先把停靠页摆成打开状态。
	setDock(['dev-workbench']);
	state = {
		...state,
		servers: [{ id: 'w1', status: 'running', port: 5173, url: 'http://127.0.0.1:5173/' }],
		activity: [{ kind: 'files', files: [{ path: 'a.ts' }, { path: 'b.ts' }] }, { kind: 'tool' }, { kind: 'subagent' }],
	};
	const headerSlot = slots['conversation.session.header.utilities#dev-workbench-header'];
	const footerSlot = slots['conversation.composer.dock#dev-workbench-footer'];
	const headerElement = headerSlot.component({});
	runtime.mount(headerElement);
	const header = instanceOf(runtime, headerElement);
	await tick();
	await tick();
	const headerText = textOf(header.node);
	check('工作台打开时顶栏出现', Boolean(header.node), headerText);
	check('顶栏显示当前工作区', headerText.includes('shop'), headerText);
	check('顶栏显示端口', headerText.includes(':5173'), headerText);
	check('顶栏显示停止按钮（服务运行中）', headerText.includes('停止'), headerText);
	check('顶栏有预览入口', headerText.includes('预览'), headerText);
	const closeButton = findButton(header.node, '收起工作台');
	check('顶栏有收起工作台入口', Boolean(closeButton));

	const footerElement = footerSlot.component({});
	runtime.mount(footerElement);
	const footer = instanceOf(runtime, footerElement);
	await tick();
	await tick();
	const footerText = textOf(footer.node);
	check('底部条显示工作区数', footerText.includes('个工作区'), footerText);
	check('底部条显示运行中服务', footerText.includes('个服务运行中'), footerText);
	check('底部条显示改动文件数', footerText.includes('个文件改动'), footerText);
	check('底部条显示子 agent 数', footerText.includes('个子 agent'), footerText);
	if (closeButton) {
		closedTabKind = null;
		closeButton.props.onClick({ preventDefault() {}, stopPropagation() {} });
		await tick();
		check('点顶栏收起会把停靠页关掉', closedTabKind === 'dev-workbench', String(closedTabKind));
	}
}

console.log('\n[开关：反向往回合]');
{
	check('开关重渲染后仍在原位', Boolean(toggleSeat));
	if (toggleSeat) {
		setDock(['dev-workbench']);
		closedTabKind = null;
		await tick();
		const closeButton = findAll(toggleSeat.node, (n) => n.type === 'button')[0];
		check('打开状态下开关显示「收起工作台」', Boolean(closeButton) && textOf(closeButton).includes('收起工作台'), closeButton ? textOf(closeButton) : 'no button');
		if (closeButton) {
			closeButton.props.onClick({ preventDefault() {}, stopPropagation() {} });
			await tick();
			await tick();
		}
		check('点开关会把停靠页收起', closedTabKind === 'dev-workbench', String(closedTabKind));
	}
}


console.log('\n[过程时间线 + 每轮改动卡片]');
{
	// 这一段用真实形状的 activity：两段连续思考、一条工具调用、一轮 5 个文件的改动汇总，外加一条带表格的回复。
	// 工具调用故意也带 files：只读工具不该再被算成改动，卡片只认宿主的 workspace/changes。
	state = {
		mode: 'dev',
		activeProjectId: 'w1',
		projects: [workspace],
		servers: [],
		activity: [
			{ kind: 'thinking', srcSeq: 2, at: Date.now() - 5000, title: '思考', detail: '先看一下现有实现。' },
			{ kind: 'thinking', at: Date.now() - 4500, title: '思考', detail: '再看一下接口。\n第二行推演。' },
			{ kind: 'tool', at: Date.now() - 3000, title: 'edit', detail: '改了 new.ts', files: [{ path: 'D:/work/shop/src/new.ts' }] },
			{
				kind: 'files',
				at: Date.now() - 1000,
				seq: 42,
				sessionId: 'session-1',
				title: '本轮改动',
				total: 5,
				added: 2,
				deleted: 1,
				files: [
					{ index: 0, path: 'D:/work/shop/src/api.ts', display: 'src/api.ts', added: 2, deleted: 1 },
					{ index: 1, path: 'D:/work/shop/src/b.ts', display: 'src/b.ts', added: 1, deleted: 0 },
					{ index: 2, path: 'D:/work/shop/src/c.ts', display: 'src/c.ts', added: 1, deleted: 0 },
					{ index: 3, path: 'D:/work/shop/src/d.ts', display: 'src/d.ts', added: 0, deleted: 0 },
					{ index: 4, path: 'D:/work/shop/src/e.ts', display: 'src/e.ts', added: 1, deleted: 0 },
				],
			},
			{
				kind: 'reply',
				at: Date.now() - 500,
				seq: 7,
				title: '回复',
				detail: '## 结论\n\n- 第一项 **粗体**\n- 第二项 `code`\n\n| 项目 | 状态 |\n| --- | --- |\n| api | 通过 |\n\n```ts\nconst answer = 42;\n```',
			},
		],
		notify: { webhook: '', enabled: true },
	};
	const slot = slots['sidebar.right.pane.tab#dev-workbench'];
	check('\u6d3b\u52a8\u5df2\u6709\u6570\u636e', Boolean(slot));
	if (slot) {
		const element = slot.component({});
		runtime.mount(element);
		const instance = instanceOf(runtime, element);
		await tick();
		await tick();
		const panelText = textOf(instance.node);
		check('时间线框在场', panelText.includes('过程'), panelText.slice(0, 160));
		check('改动文件不再单开块', !panelText.includes('改动文件'), panelText.slice(0, 160));
		const timeline = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'TimelineBlock').pop();
		const timelineText = timeline && timeline.node ? textOf(timeline.node) : '';
		check('\u65f6\u95f4\u7ebf\u5217\u51fa\u601d\u8003', timelineText.includes('\u601d\u8003'), timelineText.slice(0, 160));
		check('\u65f6\u95f4\u7ebf\u5217\u51fa\u5de5\u5177', timelineText.includes('\u5de5\u5177'), timelineText.slice(0, 160));
		const latestTimeline = () =>
			runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'TimelineBlock').pop();
		check('\u8fc7\u7a0b\u9762\u677f\u663e\u793a\u7528\u6237\u6d88\u606f', timelineText.includes('\u628a\u767b\u5f55\u9875\u7684\u80cc\u666f\u6362\u6210\u6e10\u53d8'), timelineText.slice(0, 200));
		check(
			'过程面板有四个过滤入口',
			['全部 6', '思考 2', '工具 2', '改动 1'].every((label) => Boolean(findButton(timeline.node, label))),
			timelineText.slice(0, 120),
		);
		check(
			'用户消息排在工具调用之前',
			timelineText.indexOf('把登录页的背景换成渐变') >= 0 && timelineText.indexOf('把登录页的背景换成渐变') < timelineText.indexOf('read'),
			timelineText.slice(0, 260),
		);
		check('\u8fde\u7eed\u601d\u8003\u6298\u6210\u4e00\u884c', timelineText.includes('\u601d\u8003 \u00d72'), timelineText.slice(0, 200));
		check(
			'\u6298\u53e0\u65f6\u53ea\u9884\u89c8\u6700\u8fd1\u4e00\u6761\u601d\u8003',
			timelineText.includes('\u518d\u770b\u4e00\u4e0b\u63a5\u53e3\u3002') && !timelineText.includes('\u5148\u770b\u4e00\u4e0b\u73b0\u6709\u5b9e\u73b0\u3002'),
			timelineText.slice(0, 200),
		);
		const thoughtGroup = findAll(timeline.node, (node) => node.props && node.props.title === '\u5c55\u5f00\u8fde\u7eed\u601d\u8003')[0];
		check('\u8fde\u7eed\u601d\u8003\u53ef\u5c55\u5f00', Boolean(thoughtGroup));
		if (thoughtGroup) {
			thoughtGroup.props.onClick();
			await tick();
			await tick();
			const expandedText = textOf(latestTimeline().node);
			check(
				'\u5c55\u5f00\u540e\u80fd\u770b\u5230\u6bcf\u6761\u601d\u8003\u7684\u9884\u89c8',
				expandedText.includes('\u5148\u770b\u4e00\u4e0b\u73b0\u6709\u5b9e\u73b0\u3002') && expandedText.includes('\u518d\u770b\u4e00\u4e0b\u63a5\u53e3\u3002'),
				expandedText.slice(0, 200),
			);
			check('连续思考展开后每条仍默认收起', !expandedText.includes('第二行推演。'), expandedText.slice(0, 240));
			check(
				'历史与实时按 srcSeq 去重',
				expandedText.split('先看一下现有实现。').length - 1 === 1,
				expandedText.slice(0, 240),
			);
			const oneThought = findAll(latestTimeline().node, (node) => node.props && node.props.title === '\u5c55\u5f00\u601d\u8003' && textOf(node).includes('\u518d\u770b\u4e00\u4e0b\u63a5\u53e3\u3002'))[0];
			check('\u5355\u6761\u601d\u8003\u6709\u5c55\u5f00\u5165\u53e3', Boolean(oneThought));
			if (oneThought) {
				oneThought.props.onClick();
				await tick();
				await tick();
				const deepText = textOf(latestTimeline().node);
				check('\u5355\u6761\u601d\u8003\u5c55\u5f00\u540e\u6574\u6bb5\u6362\u884c', deepText.includes('\u7b2c\u4e8c\u884c\u63a8\u6f14\u3002'), deepText.slice(0, 240));
			}
		}
		check('回复不再混进过程流', !timelineText.includes('结论') && !timelineText.includes('const answer = 42'), timelineText.slice(0, 200));
		check('历史工具调用已回放', timelineText.includes('read · src/App.vue'), timelineText.slice(0, 240));
		check('工具行带参数预览', timelineText.includes('edit · 改了 new.ts'), timelineText.slice(0, 240));
		check(
			'按轮分组：用户消息开启一轮、后续过程缩进在轮内',
			Boolean(findAll(timeline.node, (node) => node.props && node.props.style && String(node.props.style.borderTop || '').includes('1px solid'))[0]) &&
				Boolean(findAll(timeline.node, (node) => node.props && node.props.style && String(node.props.style.borderLeft || '').includes('1px solid'))[0]),
		);
		check('过程流里不再有 Markdown 渲染的代码块', findAll(timeline.node, (node) => node.type === 'pre').length === 0);
		const toolChip = findButton(timeline.node, '工具 2');
		check('\u5de5\u5177\u8fc7\u6ee4\u5165\u53e3\u53ef\u70b9', Boolean(toolChip));
		if (toolChip) {
			toolChip.props.onClick();
			await tick();
			await tick();
			const toolText = textOf(latestTimeline().node);
			check('筛工具只剩工具调用', toolText.includes('edit') && toolText.includes('read') && !toolText.includes('思考 ×') && !toolText.includes('结论'), toolText.slice(0, 200));
			const allChip = findButton(latestTimeline().node, '\u5168\u90e8 6');
			if (allChip) {
				allChip.props.onClick();
				await tick();
				await tick();
			}
		}
		const thinkChip = findButton(latestTimeline().node, '\u601d\u8003 2');
		check('\u601d\u8003\u8fc7\u6ee4\u5165\u53e3\u53ef\u70b9', Boolean(thinkChip));
		if (thinkChip) {
			thinkChip.props.onClick();
			await tick();
			await tick();
			const thinkText = textOf(latestTimeline().node);
			check(
				'\u7b5b\u601d\u8003\u65f6\u6309\u6761\u663e\u793a',
				thinkText.includes('\u5148\u770b\u4e00\u4e0b\u73b0\u6709\u5b9e\u73b0\u3002') && thinkText.includes('\u518d\u770b\u4e00\u4e0b\u63a5\u53e3\u3002') && !thinkText.includes('edit'),
				thinkText.slice(0, 200),
			);
			check('\u7b5b\u601d\u8003\u65f6\u9ed8\u8ba4\u6536\u8d77', !thinkText.includes('\u7b2c\u4e8c\u884c\u63a8\u6f14\u3002'), thinkText.slice(0, 240));
			const thinkOne = findAll(latestTimeline().node, (node) => node.props && node.props.title === '\u5c55\u5f00\u601d\u8003' && textOf(node).includes('\u518d\u770b\u4e00\u4e0b\u63a5\u53e3\u3002'))[0];
			if (thinkOne) {
				thinkOne.props.onClick();
				await tick();
				await tick();
				const thinkDeep = textOf(latestTimeline().node);
				check('\u7b5b\u601d\u8003\u65f6\u4e5f\u80fd\u5c55\u5f00\u5355\u6761\u601d\u8003', thinkDeep.includes('\u7b2c\u4e8c\u884c\u63a8\u6f14\u3002'), thinkDeep.slice(0, 240));
			}
		}
		const latestCard = () =>
			runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'ChangedFilesCard').pop();
		const card = latestCard();
		const cardText = card && card.node ? textOf(card.node) : '';
		check('每轮改动显示成卡片', cardText.includes('已编辑 5 个文件') && cardText.includes('+2') && cardText.includes('-1'), cardText.slice(0, 220));
		check('卡片默认只列前 4 个文件', cardText.includes('api.ts') && cardText.includes('d.ts') && !cardText.includes('e.ts'), cardText.slice(0, 240));
		check('工具调用不再被算成改动', !cardText.includes('new.ts') && !cardText.includes('本轮'), cardText.slice(0, 240));
		const row = findAll(card ? card.node : instance.node, (n) => n.props && typeof n.props.onClick === 'function' && n.props.role === 'button' && textOf(n).includes('api.ts'))[0];
		check('改动卡片行可点开', Boolean(row));
		if (row) {
			row.props.onClick();
			await tick();
			await tick();
			const diffCall = calls.filter((call) => call.url.includes('/diff')).pop();
			check('点开卡片行会取差异', Boolean(diffCall) && diffCall.url.includes('seq=42') && diffCall.url.includes('index=0'), diffCall ? diffCall.url : 'no call');
			const after = latestCard();
			const afterText = after && after.node ? textOf(after.node) : '';
			check('差异行真的渲染出来', afterText.includes('+export const api = 2;'), afterText.slice(0, 240));
			check('卡片里没有假的「打开」入口', !findButton(after.node, '打开'), afterText.slice(0, 240));
		}
		const more = findButton(latestCard().node, '全部 5 个文件');
		check('超过 4 个文件有展开入口', Boolean(more));
		if (more) {
			more.props.onClick();
			await tick();
			await tick();
			const expandedCard = latestCard();
			const expandedCardText = expandedCard && expandedCard.node ? textOf(expandedCard.node) : '';
			check('展开后列出完整文件并给收回入口', expandedCardText.includes('e.ts') && Boolean(findButton(expandedCard.node, '收起')), expandedCardText.slice(0, 240));
		}
	}
}

console.log('\n[每轮改动分开成卡]');
{
	// 两轮各一条 files 汇总：旧实现会把两轮合并成一份列表，看不出是哪一轮改的。
	state = {
		...state,
		activity: [
			{ kind: 'files', seq: 51, sessionId: 'session-1', total: 1, added: 1, deleted: 0, files: [{ index: 0, path: 'D:/work/shop/src/one.ts', display: 'src/one.ts', added: 1, deleted: 0 }] },
			{ kind: 'tool', seq: 52, at: Date.now(), title: 'edit', detail: '中间夹一次工具调用' },
			{ kind: 'files', seq: 53, sessionId: 'session-1', total: 1, added: 0, deleted: 2, files: [{ index: 0, path: 'D:/work/shop/src/two.ts', display: 'src/two.ts', added: 0, deleted: 2 }] },
		],
	};
	const turnSlot = slots['sidebar.right.pane.tab#dev-workbench'];
	if (turnSlot) {
		runtime.mount(turnSlot.component({}));
		await tick();
		await tick();
		const cards = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'ChangedFilesCard').slice(-2);
		check('两轮各自一张卡', cards.length === 2 && textOf(cards[0].node).includes('one.ts') && textOf(cards[1].node).includes('two.ts'), cards.map((card) => textOf(card.node).slice(0, 60)).join(' | '));
	}
}

console.log('\n[过程面板只留最近 N 条]');
{
	// 90 条工具调用：时间线只保留最近 80 条，最早的一批不该再渲染。
	state = {
		...state,
		activity: Array.from({ length: 90 }, (_, index) => ({
			kind: 'tool',
			seq: index + 1,
			at: Date.now() + index,
			title: `cmd-${String(index).padStart(3, '0')}`,
			detail: '',
		})),
	};
	const capSlot = slots['sidebar.right.pane.tab#dev-workbench'];
	if (capSlot) {
		const capElement = capSlot.component({});
		runtime.mount(capElement);
		await tick();
		await tick();
		const capTimeline = runtime.instances.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'TimelineBlock').pop();
		const capText = textOf(capTimeline.node);
		check('只保留最近 80 条', capText.includes('cmd-089') && !capText.includes('cmd-000'), capText.slice(0, 160));
	}
}

console.log('\n[多环境部署目标 + 产物快照回滚]');
state = {
	mode: 'dev',
	activeProjectId: 'w9',
	projects: [
		{
			...workspace,
			id: 'w9',
			path: 'D:/work/shop',
			name: 'shop',
			// 两套目标：同一项目在 staging 用 WSL、prod 用 SSH，参数只写差异部分。
			targets: [
				{ id: 'tg-stage', name: '预发', env: 'staging', type: 'wsl-deploy', command: 'echo stage-ok' },
				{ id: 'tg-prod', name: '线上', env: 'prod', type: 'ssh-deploy', sshHost: 'ci.example', sshUser: 'root', command: 'systemctl restart shop' },
			],
		},
	],
	servers: [],
	activity: [],
	notify: { webhook: '', enabled: true },
};
const targetSlot = slots['sidebar.right.pane.tab#dev-workbench'];
if (targetSlot) {
	const targetElement = targetSlot.component({ sessionId: 'session-1' });
	runtime.mount(targetElement);
	const targetInstance = instanceOf(runtime, targetElement);
	await tick();
	await tick();
	await tick();
	const targetText = textOf(targetInstance.node);
	check('发布块按目标渲染（env · 名字）', targetText.includes('staging · 预发') && targetText.includes('prod · 线上'), targetText.slice(0, 400));
	const titled = findAll(targetInstance.node, (n) => Boolean(n && n.props) && typeof n.props.title === 'string').map((n) => n.props.title).join(' | ');
	check('目标行用目标自己的命令', titled.includes('echo stage-ok') || titled.includes('ci.example'), titled.slice(0, 300));
	check('不再显示旧的四个固定通道', !targetText.includes('HBuilderX 打包'), targetText.slice(0, 400));
	check('发布块显示产物快照', targetText.includes('产物快照'), targetText.slice(0, 400));
	const runTargets = findAll(targetInstance.node, (n) => n.type === 'button' && textOf(n).trim() === '执行');
	check('每个目标一个执行键', runTargets.length === 2, String(runTargets.length));
	if (runTargets[1]) {
		calls.length = 0;
		deployCalls.length = 0;
		runTargets[1].props.onClick();
		await tick();
		check('点目标行用目标 id 部署', Boolean(deployCalls[0]) && deployCalls[0].target === 'tg-prod', JSON.stringify(deployCalls[0]));
	}
	const rollbackButton = findAll(targetInstance.node, (n) => n.type === 'button' && textOf(n).trim() === '回滚')[0];
	check('快照行有回滚按钮', Boolean(rollbackButton));
	if (rollbackButton) {
		rollbackCalls.length = 0;
		rollbackButton.props.onClick();
		await tick();
		await tick();
		check('点回滚会 POST /rollback（带工作区路径）', Boolean(rollbackCalls[0]) && rollbackCalls[0].path === 'D:/work/shop', JSON.stringify(rollbackCalls));
	}
}

console.log('\n[任意文件夹都能配置：选中子目录直接保存]');
{
	state = { mode: 'dev', activeProjectId: 'w1', projects: [workspace], servers: [], activity: [], notify: { webhook: '', enabled: true } };
	const nestedElement = slots['main#dev-workbench'].component({ sessionId: 'nested-session' });
	runtime.mount(nestedElement);
	const nestedPanel = instanceOf(runtime, nestedElement);
	await tick();
	await tick();
	// 会话停在子目录时，搜索仍覆盖项目根：选中态可能折叠在树里看不见，
	// 范围跟着选中目录走会让根目录的文件凭空消失。
	const nestedTree = runtime.instances
		.filter((item) => item.element && typeof item.element.type === 'function' && item.element.type.name === 'FileTreeBlock')
		.pop();
	const nestedSearchInput = nestedTree
		? findAll(nestedTree.node, (n) => n.type === 'input' && n.props.placeholder === '搜索文件')[0]
		: null;
	check('子目录会话里也有搜索框', Boolean(nestedSearchInput), nestedTree ? textOf(nestedTree.node).slice(0, 200) : '没有文件树');
	if (nestedSearchInput) {
		calls.length = 0;
		nestedSearchInput.props.onChange({ target: { value: 'api' } });
		await new Promise((resolve) => setTimeout(resolve, 300));
		for (let i = 0; i < 3; i += 1) await tick();
		const rootFind = calls.find((call) => call.url.includes('/find?'));
		check(
			'搜索请求始终用项目根路径',
			Boolean(rootFind) && decodeURIComponent(rootFind.url).includes('path=D:/work/shop&'),
			JSON.stringify(calls.map((call) => call.url)),
		);
	}
	const settingsEntries = findAll(nestedPanel.node, (n) => n.type === 'button' && textOf(n).trim() === '设置');
	check('文件框与发布块各有设置入口', settingsEntries.length >= 2, String(settingsEntries.length));
	const nestedSettings = findButton(nestedPanel.node, '设置');
	check('子目录也有“设置”入口', Boolean(nestedSettings), textOf(nestedPanel.node).slice(0, 160));
	if (nestedSettings) {
		await click(nestedSettings);
		const drawerText = textOf(nestedPanel.node);
		check('抽屉里写着正在配置哪个目录', drawerText.includes('D:/work/shop/src'), drawerText.slice(0, 200));
		const saveButton = findButton(nestedPanel.node, '保存');
		check('抽屉里有保存', Boolean(saveButton));
		if (saveButton) {
			calls.length = 0;
			await click(saveButton);
			await tick();
			const added = calls.find((call) => call.method === 'POST' && call.url.endsWith('/workspace') && call.body && call.body.action === 'add');
			check('没记录时保存给这个文件夹补记录', Boolean(added) && added.body.path === 'D:/work/shop/src', JSON.stringify(calls.map((call) => call.body)));
		}
	}
}

console.log('\n[发布块：一个目标都没配]');
{
	// 四个通道都空着：不再铺四行「未配置」，只留一条去设置。
	const bare = {
		...workspace,
		sshHost: '',
		sshUser: '',
		sshCommand: '',
		deployCommand: '',
		hbuilderCommand: '',
		detected: { ...workspace.detected, publish: {} },
	};
	state = { mode: 'dev', activeProjectId: 'w1', projects: [bare], servers: [], activity: [], notify: { webhook: '', enabled: true } };
	const bareElement = slots['sidebar.right.pane.tab#dev-workbench'].component({ sessionId: 'session-1' });
	runtime.mount(bareElement);
	const barePanel = instanceOf(runtime, bareElement);
	for (let i = 0; i < 4; i += 1) await tick();
	const bareText = textOf(barePanel.node);
	check('没配目标时收成一条空态', bareText.includes('还没有部署目标'), bareText.slice(0, 300));
	check('空态不再画四个死通道', !bareText.includes('Jenkins 构建') && !bareText.includes('WSL 部署'), bareText.slice(0, 300));
	check('空态没有执行键', findAll(barePanel.node, (n) => n.type === 'button' && textOf(n).trim() === '执行').length === 0);
	const emptyButton = findAll(barePanel.node, (n) => n.type === 'button' && textOf(n).includes('还没有部署目标'))[0];
	check('空态本身是设置入口', Boolean(emptyButton));
	if (emptyButton) {
		await click(emptyButton);
		const bareAfter = textOf(barePanel.node);
		check('点空态打开设置抽屉', bareAfter.includes('自动识别'), bareAfter.slice(0, 200));
	}
}

console.log('\n[项目切换下拉]');
{
	const child = {
		...workspace,
		id: 'w2',
		path: 'D:/work/shop/packages/web',
		name: 'web',
		updatedAt: '2026-11-16T08:00:00Z',
	};
	state = { mode: 'dev', activeProjectId: 'w1', projects: [workspace, child], servers: [], activity: [], notify: { webhook: '', enabled: true } };
	const switchElement = slots['main#dev-workbench'].component({ sessionId: 'session-1' });
	runtime.mount(switchElement);
	const switchPanel = instanceOf(runtime, switchElement);
	for (let i = 0; i < 4; i += 1) await tick();
	const trigger = findAll(switchPanel.node, (n) => n.type === 'button' && n.props && n.props.title === '切换文件夹')[0];
	check('标题是可点的项目切换', Boolean(trigger), textOf(switchPanel.node).slice(0, 160));
	if (trigger) {
		await click(trigger);
		const menuText = textOf(switchPanel.node);
		check('下拉里有工作区根', menuText.includes('工作区根'), menuText.slice(0, 200));
		check('下拉里列出最近文件夹', menuText.includes('packages/web'), menuText.slice(0, 200));
		const item = findAll(switchPanel.node, (n) => n.type === 'button' && n.props && n.props.title === 'D:/work/shop/packages/web')[0];
		check('最近文件夹可点', Boolean(item));
		if (item) {
			calls.length = 0;
			item.props.onClick();
			for (let i = 0; i < 3; i += 1) await tick();
			const selected = calls.find((call) => call.method === 'POST' && call.url.endsWith('/select'));
			check('切换文件夹会 POST /select', Boolean(selected) && selected.body.path === 'D:/work/shop/packages/web', JSON.stringify(calls.filter((call) => call.method === 'POST').map((call) => call.body)));
		}
	}
}

console.log('\n[没有 Git 仓库时的发布行]');
{
	// 不是仓库时不画提交/推送/拉取，只留手动配置入口；配置成功后由 refresh 重新探测。
	const noGit = {
		...workspace,
		id: 'w-nogit',
		detected: { ...workspace.detected, git: { isRepo: false, root: '', remote: '', remoteName: 'origin', branch: '' } },
	};
	state = { ...state, activeProjectId: noGit.id, projects: [noGit], servers: [], activity: [] };
	const gitSlot = slots['sidebar.right.pane.tab#dev-workbench'];
	const gitElement = gitSlot.component({});
	runtime.mount(gitElement);
	for (let i = 0; i < 3; i += 1) await tick();
	const ship = runtime.instances.filter((item) => item.element && item.element.type && item.element.type.name === 'Ship').pop();
	const shipText = ship && ship.node ? textOf(ship.node) : '';
	check('不是仓库时不画提交/推送/拉取', !findButton(ship.node, '提交') && !findButton(ship.node, '推送') && !findButton(ship.node, '拉取更新'), shipText.slice(0, 240));
	const config = findButton(ship.node, '配置 Git 地址');
	check('不是仓库时有手动配置入口', Boolean(config), shipText.slice(0, 240));
	if (config) {
		config.props.onClick();
		await tick();
		const input = findAll(ship.node, (node) => node.type === 'input')[0];
		check('配置入口会展开地址输入框', Boolean(input), textOf(ship.node).slice(0, 240));
		if (input) {
			input.props.onChange({ target: { value: 'https://gitee.com/me/manual.git' } });
			await tick();
			gitCalls.length = 0;
			const save = findButton(ship.node, '保存');
			check('地址输入后有保存按钮', Boolean(save));
			if (save) {
				save.props.onClick();
				for (let i = 0; i < 3; i += 1) await tick();
				check('保存会 POST /git（带路径与地址）', gitCalls.length === 1 && gitCalls[0].path === noGit.path && gitCalls[0].remote === 'https://gitee.com/me/manual.git', JSON.stringify(gitCalls));
				check('保存后收起输入框', !findButton(ship.node, '保存'), textOf(ship.node).slice(0, 240));
			}
		}
	}
	// 有仓库但没远端：只保留提交，推送/拉取仍然不画。
	const noRemote = { ...noGit, detected: { ...noGit.detected, git: { isRepo: true, root: noGit.path, remote: '', remoteName: 'origin', branch: 'main' } } };
	state = { ...state, projects: [noRemote] };
	runtime.mount(gitSlot.component({}));
	for (let i = 0; i < 3; i += 1) await tick();
	const ship2 = runtime.instances.filter((item) => item.element && item.element.type && item.element.type.name === 'Ship').pop();
	const ship2Text = ship2 && ship2.node ? textOf(ship2.node) : '';
	check('有仓库没远端时只留提交', Boolean(findButton(ship2.node, '提交')) && !findButton(ship2.node, '推送') && !findButton(ship2.node, '拉取更新'), ship2Text.slice(0, 240));
	check('没远端时仍能手动配置', Boolean(findButton(ship2.node, '配置 Git 地址')), ship2Text.slice(0, 240));
}

console.log('\n[数据还没到时工作台不闪错误]');
{
	// 切到工作台时 /context 通常先回来，/state 还在路上：
	// 这一帧如果直接取 data.builds，会被 SafePanel 抓成一段 TypeError 闪一下。
	state = { mode: 'dev', activeProjectId: 'w1', projects: [workspace], servers: [], activity: [], notify: { webhook: '', enabled: true } };
	stateDelayMs = 80;
	const delayedElement = slots['main#dev-workbench'].component({ sessionId: 'session-1' });
	runtime.mount(delayedElement);
	const delayedPanel = instanceOf(runtime, delayedElement);
	for (let i = 0; i < 3; i += 1) await tick();
	const early = textOf(delayedPanel.node);
	check('首帧没有渲染异常', !early.includes('TypeError') && !early.includes('Cannot read') && !early.includes('at WorkbenchPanel'), early.slice(0, 240));
	await new Promise((resolve) => setTimeout(resolve, 120));
	stateDelayMs = 0;
	for (let i = 0; i < 3; i += 1) await tick();
	const afterState = textOf(delayedPanel.node);
	check('数据到后工作台正常渲染', afterState.includes('文件') && afterState.includes('发布'), afterState.slice(0, 160));
}

console.log('\n结果：' + (failures.length === 0 ? '全部通过' : failures.length + ' 项失败'));
process.exit(failures.length === 0 ? 0 : 1);


