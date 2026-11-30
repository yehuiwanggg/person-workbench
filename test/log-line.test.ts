import assert from 'node:assert/strict'
import test from 'node:test'
import { logLineTone } from '../src/shared/log-line'

test('错误与异常行标红', () => {
  assert.equal(logLineTone('[ERROR] Failed to start the server'), 'error')
  assert.equal(logLineTone('java.lang.IllegalStateException: boom'), 'error')
  assert.equal(logLineTone('Caused by: java.net.BindException'), 'error')
  assert.equal(logLineTone('启动失败：端口被占用'), 'error')
})

test('堆栈行跟随错误颜色', () => {
  assert.equal(logLineTone('    at com.example.Main.main(Main.java:12)'), 'error')
  assert.equal(logLineTone('\t... 12 more'), 'error')
})

test('警告与成功行分别着色', () => {
  assert.equal(logLineTone('WARN  deprecated option'), 'warn')
  assert.equal(logLineTone('警告：未配置本地仓库'), 'warn')
  assert.equal(logLineTone('BUILD SUCCESS'), 'success')
  assert.equal(logLineTone('VITE v8.2.0 ready in 583 ms'), 'success')
  assert.equal(logLineTone('[workbench] 端口 18001 已就绪'), 'success')
})

test('普通输出不着色', () => {
  assert.equal(logLineTone('Compiling 134 source files'), null)
  assert.equal(logLineTone('0 errors, 2 warnings'), null)
  assert.equal(logLineTone(''), null)
  assert.equal(logLineTone('   '), null)
})