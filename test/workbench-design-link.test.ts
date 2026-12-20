import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import {
  createDesignProjectDir,
  parseDesignLink,
  resolveDesignRootFromPicked,
  writeDesignLink,
  writeDevDesignLink,
} from '../src/main/workbench/design-link'

function temp(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('设计 AGENTS.md 关联区块写入、读取与解除，保留用户原有内容', (t) => {
  const design = temp(t, 'pw-link-design-')
  writeFileSync(join(design, 'AGENTS.md'), '# 我的设计规范\n\n不要改这段。\n', 'utf8')
  writeDesignLink(design, { devRoot: 'D:\\proj\\mall', devName: '商城', designName: '酒店原型' })
  const linked = readFileSync(join(design, 'AGENTS.md'), 'utf8')
  assert.match(linked, /不要改这段/)
  assert.deepEqual(parseDesignLink(linked), {
    devRoot: 'D:\\proj\\mall',
    devName: '商城',
    designName: '酒店原型',
  })
  writeDesignLink(design, null)
  const unlinked = readFileSync(join(design, 'AGENTS.md'), 'utf8')
  assert.equal(parseDesignLink(unlinked), null)
  assert.match(unlinked, /不要改这段/)
})

test('开发项目 AGENTS.md 可登记多个设计并单独移除', (t) => {
  const dev = temp(t, 'pw-link-dev-')
  writeFileSync(join(dev, 'AGENTS.md'), '# 开发约定\n', 'utf8')
  writeDevDesignLink(dev, 'D:\\Designs\\A', true, 'A')
  writeDevDesignLink(dev, 'D:\\Designs\\B', true, 'B')
  let text = readFileSync(join(dev, 'AGENTS.md'), 'utf8')
  assert.match(text, /design: D:\\Designs\\A -- A/)
  assert.match(text, /design: D:\\Designs\\B -- B/)
  writeDevDesignLink(dev, 'D:\\Designs\\A', false)
  text = readFileSync(join(dev, 'AGENTS.md'), 'utf8')
  assert.doesNotMatch(text, /Designs\\A/)
  assert.match(text, /Designs\\B/)
  assert.match(text, /开发约定/)
})

test('独立设计目录新建不覆盖同名项目，打开项目根时解析到 design 子目录', (t) => {
  const base = temp(t, 'pw-design-dir-')
  const first = createDesignProjectDir(base, '酒店原型')
  const second = createDesignProjectDir(base, '酒店原型')
  assert.notEqual(first, second)
  assert.match(second, /-2$/)
  const projectRoot = temp(t, 'pw-design-picked-')
  mkdirSync(join(projectRoot, 'design'))
  assert.equal(resolveDesignRootFromPicked(projectRoot), join(projectRoot, 'design'))
  assert.equal(resolveDesignRootFromPicked(join(projectRoot, 'design')), join(projectRoot, 'design'))
})
