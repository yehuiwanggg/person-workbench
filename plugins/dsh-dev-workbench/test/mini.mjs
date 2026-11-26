// 迷你 React：只实现客户端插件用到的那几个 hook。
// 关键近似：useState 真触发重渲染；useEffect 按 deps 决定是否再跑（否则每次渲染都重取数据会自激）。

export function createRuntime() {
	const instances = [];
	let current = null;

	function createElement(type, props, ...children) {
		const flat = [];
		const push = (child) => {
			if (child === null || child === undefined || child === false || child === true) return;
			if (Array.isArray(child)) {
				child.forEach(push);
				return;
			}
			flat.push(child);
		};
		children.forEach(push);
		return { type, props: props || {}, children: flat };
	}

	function beginCall(instance, element) {
		instance.element = element;
		instance.cellIndex = 0;
		instance.refIndex = 0;
		instance.effectIndex = 0;
		instance.memoIndex = 0;
		instance.cbIndex = 0;
		instance.pending = [];
		const previous = current;
		current = instance;
		return () => {
			current = previous;
		};
	}

	function endCall(instance) {
		for (const item of instance.pending) {
			if (item.cleanup) item.cleanup();
			const cleanup = item.fn();
			item.cleanup = typeof cleanup === 'function' ? cleanup : null;
		}
		instance.pending = [];
	}

	function renderElement(element, existing) {
		if (element === null || element === undefined) return null;
		if (typeof element === 'string' || typeof element === 'number') return { text: String(element) };
		if (typeof element.type === 'function') {
			const instance = existing || { cells: [], effectCells: {}, mounted: false };
			if (!existing) instances.push(instance);
			const restore = beginCall(instance, element);
			let output;
			try {
				output = element.type({ ...element.props, children: element.children });
			} finally {
				restore();
			}
			instance.node = renderElement(output, null);
			instance.mounted = true;
			endCall(instance);
			return instance.node;
		}
		return { type: element.type, props: element.props, children: element.children.map((child) => renderElement(child, null)) };
	}

	function mount(element) {
		return renderElement(element, null);
	}

	// 重渲染指定实例（useState 的 setter 会走到这里）。
	function rerender(instance) {
		if (!instance.element) return;
		const restore = beginCall(instance, instance.element);
		let output;
		try {
			output = instance.element.type({ ...instance.element.props, children: instance.element.children });
		} finally {
			restore();
		}
		instance.node = renderElement(output, null);
		endCall(instance);
	}

	const react = {
		createElement,
		useState(initial) {
			const instance = current;
			const index = instance.cellIndex++;
			if (!(index in instance.cells)) instance.cells[index] = { value: typeof initial === 'function' ? initial() : initial };
			const cell = instance.cells[index];
			const set = (next) => {
				const value = typeof next === 'function' ? next(cell.value) : next;
				if (Object.is(value, cell.value)) return;
				cell.value = value;
				if (instance.mounted) rerender(instance);
			};
			return [cell.value, set];
		},
		useEffect(fn, deps) {
			const instance = current;
			const index = instance.effectIndex++;
			const previous = instance.effectCells[index];
			const changed = !previous || deps === undefined || depsChanged(previous.deps, deps);
			if (changed) {
				instance.effectCells[index] = { deps };
				instance.pending.push({ fn, cleanup: previous ? previous.cleanup : null });
			}
			return undefined;
		},
		useMemo(fn, deps) {
			const instance = current;
			const index = instance.memoIndex++;
			instance.memoCells ||= [];
			const previous = instance.memoCells[index];
			if (previous && deps !== undefined && !depsChanged(previous.deps, deps)) return previous.value;
			const value = fn();
			instance.memoCells[index] = { value, deps };
			return value;
		},
		useCallback(fn, deps) {
			const instance = current;
			const index = instance.cbIndex++;
			instance.cbCells ||= [];
			const previous = instance.cbCells[index];
			if (previous && deps !== undefined && !depsChanged(previous.deps, deps)) return previous.fn;
			instance.cbCells[index] = { fn, deps };
			return fn;
		},
		useRef(initial) {
			const instance = current;
			instance.refCells ||= [];
			const index = instance.refIndex++;
			if (!instance.refCells[index]) instance.refCells[index] = { current: initial };
			return instance.refCells[index];
		},
	};

	function depsChanged(previous, next) {
		if (!previous || !next) return previous !== next;
		if (previous.length !== next.length) return true;
		for (let i = 0; i < previous.length; i += 1) if (!Object.is(previous[i], next[i])) return true;
		return false;
	}

	return { react, createElement, mount, instances, rerender, textOf, instanceOf };
}

export function instanceOf(runtime, element) {
	return runtime.instances.filter((item) => item.element === element).pop() || null;
}

export function textOf(node) {
	if (!node) return '';
	if (node.text !== undefined) return node.text;
	return (node.children || []).map(textOf).join('');
}

export function findAll(node, predicate, out = []) {
	if (!node) return out;
	if (predicate(node)) out.push(node);
	for (const child of node.children || []) findAll(child, predicate, out);
	return out;
}

export function findButton(node, label) {
	return findAll(node, (item) => item.type === 'button' && textOf(item).trim() === label)[0] || null;
}

export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
