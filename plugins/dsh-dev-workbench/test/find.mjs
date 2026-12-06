// 文件名搜索的后端单测：不启动宿主，直接调 findFiles。
// 重点验证三件事：找得到（多层）、排得对（完整/前缀优先）、不该翻的目录没翻。

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findFiles } from '../index.js';
import { readTreePage, searchText, searchWorkspace } from '../lib/tree.js';

const root = await mkdtemp(join(tmpdir(), 'wb-find-'));

async function touch(...parts) {
	const file = join(root, ...parts);
	await mkdir(join(file, '..'), { recursive: true });
	await writeFile(file, '');
}

try {
	await touch('src', 'api.ts');
	await touch('src', 'api-client.ts');
	await touch('src', 'deep', 'ApiHelper.ts');
	await touch('src', 'deep', 'readme.md');
	await touch('node_modules', 'pkg', 'api.js');
	await touch('.git', 'api.lock');
	await touch('docs', 'api.md');

	// 1. 多层目录都能搜到，依赖/产物与 .git 不进来。
	const hits = await findFiles(root, 'api');
	const names = hits.items.map((item) => item.name);
	assert.deepEqual(
		[...names].sort(),
		['ApiHelper.ts', 'api-client.ts', 'api.md', 'api.ts'].sort(),
		`不应包含 node_modules/.git 里的文件: ${JSON.stringify(names)}`,
	);
	assert.ok(hits.dirs > 0 && hits.scanned > 0, '应统计扫过的目录与文件');

	// 2. 排序：整个名字等于查询词的排第一；大小写不敏感。
	const exact = await findFiles(root, 'API.TS');
	assert.equal(exact.items[0].name, 'api.ts', JSON.stringify(exact.items));

	// 3. 前缀优先于中间包含。
	const prefix = await findFiles(root, 'api');
	assert.equal(prefix.items[0].name, 'api.ts', JSON.stringify(prefix.items));
	assert.ok(
	prefix.items.findIndex((item) => item.name === 'api.md') < prefix.items.findIndex((item) => item.name === 'ApiHelper.ts'),
	`前缀命中应排在文件名中间命中之前: ${JSON.stringify(prefix.items)}`,
);

	// 4. limit 生效，且 rel 用正斜杠（客户端直接展示）。
	const limited = await findFiles(root, 'api', 2);
	assert.equal(limited.items.length, 2);
	assert.ok(limited.items.every((item) => !item.rel.includes('\\')), JSON.stringify(limited.items));

	// 5. 空查询与无命中。
	assert.deepEqual((await findFiles(root, '   ')).items, []);
	assert.deepEqual((await findFiles(root, 'no-such-file-xyz')).items, []);

	// 6. 目录不存在：给空结果而不是抛错（路由层已经先拦成 400）。
	const missing = await findFiles(join(root, 'missing'), 'api');
	assert.deepEqual(missing.items, []);


	// 7. 内容搜索：GBK 文件按 GBK 解码，命中预览不应是乱码。
	const gbkBuffer = Buffer.from('3c6120636c6173733d2262746e223ebeabd1a1bcdb3c2f613e', 'hex');
	await writeFile(join(root, 'gbk.html'), gbkBuffer);
	const gbkHits = await searchText(root, '精选价', 5);
	assert.equal(gbkHits.items.length, 1, JSON.stringify(gbkHits.items));
	assert.ok(gbkHits.items[0].text.includes('精选价'), gbkHits.items[0].text);
	assert.equal(limited.truncated, true);

	// 先遇到大量前缀命中时，较深的完整文件名仍应排在第一位。
	const wide = join(root, 'wide');
	await mkdir(join(wide, 'deep'), { recursive: true });
	await Promise.all(Array.from({ length: 205 }, (_, i) =>
		writeFile(join(wide, `needle-${String(i).padStart(3, '0')}.txt`), i === 0 ? 'needle content' : '')));
	await writeFile(join(wide, 'deep', 'needle'), '');
	await mkdir(join(wide, '.github'));
	await writeFile(join(wide, '.gitignore'), 'build');
	const result = await searchWorkspace(wide, 'needle', { fileLimit: 40, contentLimit: 60 });
	assert.equal(result.files.items[0].rel, 'deep/needle');
	assert.equal(result.files.truncated, true);
	assert.equal(result.content.items[0].name, 'needle-000.txt');
	const first = await readTreePage(wide, 40);
	const all = await readTreePage(wide, 240);
	assert.deepEqual(all.entries.slice(0, 40), first.entries);
	assert.equal(first.hasMore, true);
	assert.equal(all.hasMore, false);
	assert.ok(all.entries.some(({ name }) => name === 'needle-204.txt'));
	assert.ok(first.entries.some(({ name }) => name === '.gitignore'));
	assert.ok(first.entries.some(({ name }) => name === '.github'));
	const cancelled = await searchWorkspace(wide, 'needle', { fileLimit: 40, signal: AbortSignal.abort() });
	assert.equal(cancelled.files.dirs, 0);

	console.log('find 测试通过：匹配、排序、跳过目录、上限、空结果');
} finally {
	await rm(root, { recursive: true, force: true });
}
