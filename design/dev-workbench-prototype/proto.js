/*
 * 原型交互层：只改界面状态，不代表真实执行。
 * 所有屏共用；需要状态的地方用 data-* 标记，脚本按标记工作。
 * 这样原型文件保持纯静态，删掉这个文件就退回截图版。
 */
(function () {
  const $ = (sel, root = document) => root.querySelector(sel)
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel))
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))

  /* 项目栏：识别到的项目 */
  const PROJECTS = {
    fe: { name: '前端 dev', href: '01-run.html', port: ':5173', on: true },
    api: { name: '后端 API', href: '02-backend.html', port: ':8000', on: false },
    build: { name: '构建任务', href: '04-tasks.html', port: '', on: false },
  }

  /* ── 提示条 ─────────────────────────────────────────── */
  let toastEl = null
  let toastTimer = 0
  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div')
      toastEl.className = 'pw-toast'
      document.body.appendChild(toastEl)
    }
    toastEl.innerHTML = '<span class="ok">✓</span><span></span>'
    toastEl.lastChild.textContent = text
    toastEl.classList.add('is-on')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200)
  }

  /* ── 菜单：data-menu 指向同屏的 .pw-menu ─────────────── */
  function closeMenus(except) {
    $$('.pw-menu.is-open').forEach((m) => {
      if (m !== except) m.classList.remove('is-open')
    })
  }
  function openMenu(menu, anchor) {
    if (!menu) return
    const box = anchor.getBoundingClientRect()
    menu.classList.add('is-open')
    menu.style.minWidth = Math.max(180, box.width, Number(menu.dataset.minWidth || 0)) + 'px'
    const host = menu.offsetParent || document.body
    const hostBox = host === document.body ? { left: 0, top: 0 } : host.getBoundingClientRect()
    const left = box.left - hostBox.left
    const top = box.bottom - hostBox.top + 6
    const maxLeft = (host.clientWidth || window.innerWidth) - menu.offsetWidth - 8
    menu.style.left = Math.max(8, Math.min(left, maxLeft)) + 'px'
    menu.style.top = top + 'px'
  }

  /* ── 运行目标 ────────────────────────────────────────── */
  function setChipState(chip, running) {
    const dot = $('.dot, .pdot', chip)
    const port = $('.port, .pkind', chip)
    const label = chip.dataset.port || (port ? port.textContent : '')
    chip.classList.toggle('is-off', !running)
    chip.classList.toggle('is-on', running)
    if (dot) {
      if (dot.classList.contains('pdot')) dot.style.background = running ? 'var(--ok)' : 'var(--faint)'
      else dot.className = 'dot ' + (running ? 'run' : 'idle')
    }
    if (port) port.textContent = running ? label : '未运行'
    const chipId = chip.dataset.id || chip.dataset.chip
    if (chipId) {
      $$('[data-run-state="' + chipId + '"]').forEach((el) => {
        el.textContent = running ? el.dataset.on || '运行中' : el.dataset.off || '已停止'
      })
    }
  }

  /* ── 运行栏：npm / mvn 任务，输出写进构建日志 ────────── */
  async function runOpTask(btn, name, pane) {
    const old = btn.textContent
    btn.disabled = true
    btn.textContent = '运行中…'
    if (pane) appendLog([['INFO', name + ' 开始']], pane)
    await wait(700)
    if (pane) appendLog([['INFO', '正在执行 ' + name]], pane)
    await wait(900)
    if (pane) appendLog([['OK', name + ' 完成 · 0 errors']], pane)
    btn.disabled = false
    btn.textContent = old
    toast(name + ' 完成')
  }

  /* ── 日志抽屉 ────────────────────────────────────────── */
  function appendLog(lines, target) {
    // target 让任务卡把自己的输出写在卡片里，不混进服务日志
    const body = target || $('[data-log-body]:not([hidden])') || $('[data-log-body]')
    if (!body) return
    const stamp = new Date()
    const hh = String(stamp.getHours()).padStart(2, '0')
    const mm = String(stamp.getMinutes()).padStart(2, '0')
    const ss = String(stamp.getSeconds()).padStart(2, '0')
    if (body.dataset.logpane) {
      const drawer = body.closest('.drawer')
      const tab = drawer && $('[data-logtab="' + body.dataset.logpane + '"]', drawer)
      const ln = tab && $('.ln', tab)
      if (ln) ln.textContent = String(body.querySelectorAll('.log-line').length + lines.length)
    }
    lines.forEach(([level, text]) => {
      const row = document.createElement('div')
      row.className = 'log-line'
      const cls = level === 'WARN' ? 'warn' : level === 'ERR' ? 'err' : level === 'OK' ? 'ok' : 'info'
      row.innerHTML =
        '<span class="ts">' + hh + ':' + mm + ':' + ss + '</span>' +
        '<span class="lvl ' + cls + '">' + level + '</span>' +
        '<span></span>'
      row.lastChild.textContent = text
      body.appendChild(row)
    })
    body.scrollTop = body.scrollHeight
  }

  /* ── 任务：构建 / 清理 / Maven ───────────────────────── */
  async function runTask(card, btn) {
    if (card.dataset.busy === '1') return
    card.dataset.busy = '1'
    const label = btn.textContent
    const name = btn.dataset.task || card.dataset.task || '构建'
    const out = card.querySelector('[data-task-out]')
    const logBox = (out && out.querySelector('.task-log')) || $('[data-log-body]')
    const dot = $('.task-head .dot', card)

    // 第一次运行先摊开输出区，让人看到 clean 删了什么、install 装到哪
    if (out) out.hidden = false
    card.classList.add('is-open')
    // 重跑时清掉上一次的输出，避免两轮日志叠在一起
    if (out && out.querySelector('.task-log')) out.querySelector('.task-log').innerHTML = ''
    if (dot) dot.className = 'dot run'

    const bar = document.createElement('div')
    bar.className = 'pw-progress'
    bar.innerHTML = '<i></i>'
    card.insertBefore(bar, out || null)

    btn.textContent = '运行中…'
    btn.classList.add('is-busy')
    appendLog([['INFO', name + ' 开始']], logBox)
    await wait(700)
    bar.querySelector('i').style.width = '55%'

    let steps = []
    try {
      steps = JSON.parse(btn.dataset.log || card.dataset.log || '[]')
    } catch {
      steps = []
    }
    for (let i = 0; i < steps.length; i += 1) {
      const [level, text] = steps[i]
      await wait(520)
      appendLog([[level, text]], logBox)
      bar.querySelector('i').style.width = Math.min(92, 55 + (i + 1) * 12) + '%'
    }

    await wait(360)
    bar.querySelector('i').style.width = '100%'
    await wait(260)
    bar.remove()
    card.dataset.busy = '0'
    btn.textContent = label
    btn.classList.remove('is-busy')
    if (dot) dot.className = 'dot ok'
    card.dataset.lastDone = String(Date.now())

    const tag = $('.task-meta .tag', card) || $('.tag', card)
    const result = btn.dataset.result || card.dataset.result
    if (tag && result) {
      tag.textContent = result
      tag.className = 'tag ok'
    }
    if (!steps.length) appendLog([['OK', name + ' 完成']], logBox)
    toast(name + '完成')
  }

  /* ── 文件 tab ────────────────────────────────────────── */
  function switchFileTab(tab) {
    const group = tab.closest('[data-tabs]')
    if (!group) return
    $$('.ftab', group).forEach((t) => t.classList.toggle('is-on', t === tab))
    const target = tab.dataset.pane
    $$('[data-pane-body]').forEach((body) => {
      body.hidden = body.dataset.paneBody !== target
    })
    const path = $('[data-file-path]')
    if (path && tab.dataset.path) path.textContent = tab.dataset.path
  }

  /* ── 设备预览 ────────────────────────────────────────── */
  const DEVICES = {
    iphone: { w: 330, h: 714, label: 'iPhone 15 Pro 393×852 · DPR 3' },
    pixel: { w: 322, h: 702, label: 'Pixel 8 412×915 · DPR 2.6' },
    galaxy: { w: 318, h: 690, label: 'Galaxy S24 384×854 · DPR 3' },
    ipad: { w: 430, h: 600, label: 'iPad mini 744×1133 · DPR 2' }
  }
  function setDevice(key) {
    const dev = DEVICES[key]
    if (!dev) return
    const phone = $('.phone')
    if (!phone) return
    phone.style.width = dev.w + 'px'
    phone.style.height = dev.h + 'px'
    const cap = $('[data-device-label]')
    if (cap) cap.textContent = dev.label
    toast('切到 ' + dev.label.split(' ').slice(0, 2).join(' '))
  }

  /* ── 设计画布：缩放 / 平移 / 选屏 ───────────────────── */
  function initCanvas() {
    const canvas = $('[data-canvas]')
    const world = $('[data-world]')
    if (!canvas || !world) return
    let zoom = Number(canvas.dataset.zoom || 0.72)
    let x = Number(canvas.dataset.x || 0)
    let y = Number(canvas.dataset.y || 0)
    const label = $('[data-zoom-label]')

    const apply = () => {
      world.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + zoom + ')'
      canvas.style.backgroundSize = 18 * zoom + 'px ' + 18 * zoom + 'px'
      canvas.style.backgroundPosition = x + 'px ' + y + 'px'
      if (label) label.textContent = Math.round(zoom * 100) + '%'
    }
    const zoomBy = (factor, cx, cy) => {
      const box = canvas.getBoundingClientRect()
      const px = cx == null ? box.width / 2 : cx - box.left
      const py = cy == null ? box.height / 2 : cy - box.top
      const next = Math.min(3, Math.max(0.2, zoom * factor))
      x = px - ((px - x) * next) / zoom
      y = py - ((py - y) * next) / zoom
      zoom = next
      apply()
    }
    const fit = () => {
      const box = canvas.getBoundingClientRect()
      const w = world.scrollWidth
      const h = world.scrollHeight
      zoom = Math.min(1, Math.min((box.width - 60) / w, (box.height - 90) / h))
      x = Math.max(30, (box.width - w * zoom) / 2 - 280)
      y = 28
      apply()
    }
    apply()

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY)
        else {
          x -= e.shiftKey ? e.deltaY : e.deltaX
          y -= e.shiftKey ? 0 : e.deltaY
          apply()
        }
      },
      { passive: false }
    )

    let drag = null
    canvas.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.dside, .zoom, button, a')) return
      drag = { x: e.clientX - x, y: e.clientY - y }
      canvas.setPointerCapture(e.pointerId)
      canvas.classList.add('is-panning')
    })
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return
      x = e.clientX - drag.x
      y = e.clientY - drag.y
      apply()
    })
    canvas.addEventListener('pointerup', () => {
      drag = null
      canvas.classList.remove('is-panning')
    })

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-zoom]')
      if (btn) {
        const mode = btn.dataset.zoom
        if (mode === 'fit') fit()
        else zoomBy(mode === 'in' ? 1.2 : 1 / 1.2)
        if (mode === 'reset') {
          zoom = 1
          apply()
        }
        return
      }
      const card = e.target.closest('.dcard')
      if (card && !e.target.closest('.dcard-head .ib')) {
        $$('.dcard').forEach((c) => c.classList.toggle('is-sel', c === card))
        $$('.sel-outline').forEach((o) => o.remove())
        const view = $('.dview', card)
        const ring = document.createElement('div')
        ring.className = 'sel-outline'
        if (view) view.appendChild(ring)
        const caption = $('[data-sel-rel]')
        if (caption) caption.textContent = $('.rel', card) ? $('.rel', card).textContent : ''
        const tool = $('[data-tool="pick"]')
        if (tool) setTool(tool)
      }
    })
  }

  function setTool(btn) {
    const group = btn.closest('.dtool')
    if (!group) return
    $$('.btn', group).forEach((b) => {
      if (b.dataset.tool || b.dataset.seg) b.classList.toggle('primary', b === btn)
    })
  }

  /* ── 快捷键录制：按一次组合键写回当前行 ─────────────── */
  function recordKeys(btn) {
    const row = btn.closest('.krow')
    const cell = row && row.querySelector('.kbd')
    if (!cell) return
    const old = cell.innerHTML
    const oldLabel = btn.textContent
    cell.innerHTML = '<kbd>按下…</kbd>'
    btn.textContent = '取消'
    const finish = (html, label, message) => {
      cell.innerHTML = html
      btn.textContent = label
      document.removeEventListener('keydown', onKey, true)
      if (message) toast(message)
    }
    const onKey = (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      if (ev.key === 'Escape') {
        finish(old, oldLabel, '没有改动')
        return
      }
      const parts = []
      if (ev.ctrlKey) parts.push('Ctrl')
      if (ev.metaKey) parts.push('⌘')
      if (ev.altKey) parts.push('Alt')
      if (ev.shiftKey && ev.key.length === 1) parts.push('Shift')
      const key = ev.key.length === 1 ? ev.key.toUpperCase() : ev.key
      parts.push(key)
      finish(parts.map((p) => '<kbd>' + p + '</kbd>').join(''), oldLabel, '快捷键已改为 ' + parts.join(' + '))
    }
    document.addEventListener('keydown', onKey, true)
  }

  /* ── 全局点击代理 ────────────────────────────────────── */
  document.addEventListener('click', async (e) => {
    const menuBtn = e.target.closest('[data-menu]')
    if (menuBtn) {
      e.preventDefault()
      const menu = $(menuBtn.dataset.menu)
      const wasOpen = menu && menu.classList.contains('is-open')
      closeMenus()
      if (menu && !wasOpen) openMenu(menu, menuBtn)
      return
    }
    if (!e.target.closest('.pw-menu')) closeMenus()

    /* 项目栏：切换日志标签（运行 / 构建 / 任务） */
    const logtab = e.target.closest('[data-logtab]')
    if (logtab) {
      const tabs = logtab.closest('.logtabs')
      if (tabs) {
        $$('[data-logtab]', tabs).forEach((t) => t.classList.toggle('is-on', t === logtab))
        const drawer = tabs.closest('.drawer')
        if (drawer) $$('[data-logpane]', drawer).forEach((p) => (p.hidden = p.dataset.logpane !== logtab.dataset.logtab))
      }
    }

    /* 项目栏：从识别列表选一个项目，加进顶部 tab */
    const pickBtn = e.target.closest('[data-pick]')
    if (pickBtn) {
      e.preventDefault()
      const key = pickBtn.dataset.pick
      const bar = pickBtn.closest('.targets') || $('.targets')
      const row = pickBtn.closest('.pick-row')
      const exists = bar && $('[data-pchip="' + key + '"], [data-chip="' + key + '"]', bar)
      if (exists) {
        toast('已经在项目栏里了')
      } else if (bar) {
        const p = PROJECTS[key]
        if (p) {
          const a = document.createElement('a')
          a.className = 'ptab is-off'
          a.href = p.href
          a.dataset.pchip = key
          a.dataset.chip = key
          a.dataset.port = p.port
          a.innerHTML = '<span class="pdot"></span>' + p.name + (p.port ? '<span class="pkind">' + p.port + '</span>' : '') + '<span class="x" data-pclose="' + key + '">×</span>'
          const addBtn = $('.tchip.add', bar)
          bar.insertBefore(a, addBtn)
          toast('已把 ' + p.name + ' 加到项目栏')
        }
        if (row) {
          row.classList.add('is-in')
          const b = $('.pick-btn', row)
          if (b) { b.className = 'btn sm ghost pick-btn'; b.textContent = '已选' }
        }
      }
      closeMenus()
      return
    }

    /* 项目栏：关掉一个 tab */
    const pclose = e.target.closest('[data-pclose]')
    if (pclose) {
      e.preventDefault()
      const tab = pclose.closest('.ptab')
      if (tab) {
        const key = pclose.dataset.pclose
        const bar = tab.closest('.targets') || $('.targets')
        tab.remove()
        const row = bar && $('[data-pick-row="' + key + '"]', bar)
        if (row) {
          row.classList.remove('is-in')
          const b = $('.pick-btn', row)
          if (b) { b.className = 'btn sm primary pick-btn'; b.textContent = '选择' }
        }
        toast('已从项目栏移除')
      }
      return
    }

    /* 运行栏：启动 / 停止 / 重启 */
    const op = e.target.closest('[data-op]')
    if (op) {
      const kind = op.dataset.op
      const chip = document.querySelector('[data-chip="' + (op.dataset.opTarget || '') + '"]')
      if (chip) setChipState(chip, kind !== 'stop')
      toast(kind === 'stop' ? '已停止' : kind === 'restart' ? '已重启' : '已启动')
      return
    }

    /* 运行栏：npm / mvn 任务，切到构建日志并写入输出 */
    const opRun = e.target.closest('[data-op-run]')
    if (opRun) {
      const name = opRun.dataset.opName || opRun.dataset.opRun
      const tabs = $('.logtabs')
      const drawer = tabs && tabs.closest('.drawer')
      const buildTab = drawer && $('[data-logtab="build"]', drawer)
      if (buildTab) buildTab.click()
      const buildPane = drawer && $('[data-logpane="build"]', drawer)
      if (buildPane) {
        const empty = $('.log-empty', buildPane)
        if (empty) empty.remove()
      }
      await runOpTask(opRun, name, buildPane)
      return
    }

    const reopen = e.target.closest('[data-reopen]')
    if (reopen) {
      e.preventDefault()
      const modal = $(reopen.dataset.reopen)
      const dim = modal && modal.parentElement.querySelector('.dim')
      if (modal) modal.hidden = false
      if (dim) dim.hidden = false
      return
    }

    const close = e.target.closest('[data-close]')
    if (close) {
      const modal = close.closest('.modal')
      const dim = modal && modal.parentElement.querySelector('.dim')
      if (modal) modal.hidden = true
      if (dim) dim.hidden = true
      return
    }

    const toastBtn = e.target.closest('[data-toast]')
    if (toastBtn) toast(toastBtn.dataset.toast)

    const nav = e.target.closest('[data-nav]')
    if (nav) {
      const host = nav.closest('.modal') || document
      $$('[data-nav]', host).forEach((n) => n.classList.toggle('is-on', n === nav))
      $$('[data-nav-pane]', host).forEach((pane) => {
        pane.hidden = pane.dataset.navPane !== nav.dataset.nav
      })
      return
    }

    const rec = e.target.closest('[data-record-keys]')
    if (rec) {
      recordKeys(rec)
      return
    }

    const seg = e.target.closest('[data-seg]')
    if (seg) {
      const group = seg.dataset.seg
      if (group) {
        $$('[data-seg="' + group + '"]').forEach((el) => {
          el.classList.toggle('is-on', el === seg)
          if (el.tagName === 'BUTTON') el.classList.toggle('primary', el === seg)
        })
      }
    }

    const tool = e.target.closest('[data-tool]')
    if (tool) setTool(tool)

    const sw = e.target.closest('[data-switch]')
    if (sw) {
      const off = sw.classList.toggle('off')
      if (sw.dataset.switch === 'safe') $$('.safe').forEach((el) => (el.hidden = off))
      if (sw.dataset.switch === 'grid') sw.closest('[data-canvas]') && sw.closest('[data-canvas]').classList.toggle('no-grid', off)
    }

    const dev = e.target.closest('[data-device]')
    if (dev) setDevice(dev.dataset.device)

    const newSession = e.target.closest('[data-new-session]')
    if (newSession) {
      const list = $('[data-session-list]')
      if (list) {
        const row = document.createElement('div')
        row.className = 'srow is-on'
        row.dataset.row = '1'
        row.innerHTML = '<span class="ico">新</span><div class="mid"><div class="ti">新会话 · 未命名</div>' +
          '<div class="sub"><span class="pj">tradeBeacon</span><span>·</span><span>开发</span><span>·</span><span>0 条消息</span><span>·</span><span>刚刚</span></div></div>' +
          '<span class="tag ok">进行中</span><span class="act"><button class="btn sm ghost" type="button" data-archive="1">归档</button></span>'
        list.insertBefore(row, list.children[1])
        $$('[data-row]', list).forEach((r) => r.classList.toggle('is-on', r === row))
      }
      toast('已新建会话，切到右侧聊天')
      return
    }
    const row = e.target.closest('[data-row]')
    if (row && !e.target.closest('button, a, input')) {
      const parent = row.parentElement
      if (parent) $$('[data-row]', parent).forEach((r) => r.classList.toggle('is-on', r === row))
      return
    }
    const tab = e.target.closest('.ftab')
    if (tab) switchFileTab(tab)

    const runToggle = e.target.closest('[data-run-toggle]')
    if (runToggle) {
      const chip = document.querySelector('[data-chip="' + runToggle.dataset.runToggle + '"]')
      if (chip) {
        const next = chip.classList.contains('is-off')
        setChipState(chip, next)
        toast(next ? '已启动 ' + ($('.name', chip) || {}).textContent : '已停止 ' + ($('.name', chip) || {}).textContent)
      }
      closeMenus()
      return
    }

    const run = e.target.closest('[data-run]')
    if (run) {
      const chip = document.querySelector('[data-chip="' + run.dataset.run + '"]')
      if (chip) {
        const next = chip.classList.contains('is-off')
        setChipState(chip, next)
        if (next) appendLog([['INFO', ($('.name', chip) || {}).textContent + ' listening on http://127.0.0.1:' + (chip.dataset.port || '5173')]])
        toast(next ? '已启动' : '已停止')
      }
      return
    }

    const taskBtn = e.target.closest('[data-task]')
    if (taskBtn) {
      const card = taskBtn.closest('.pblock2, .tcard, .card, .pblock') || taskBtn.parentElement
      await runTask(card, taskBtn)
    }

    const drawer = e.target.closest('[data-drawer]')
    if (drawer) {
      const box = $(drawer.dataset.drawer)
      if (box) {
        const open = box.hidden
        box.hidden = !open
        drawer.textContent = open ? '折叠' : '展开'
      }
    }

    /* 环境：选择工具目录 */
    const pick = e.target.closest('[data-cycle]')
    if (pick) {
      const list = JSON.parse(pick.dataset.cycle)
      pick.dataset.i = String((Number(pick.dataset.i || 0) + 1) % list.length)
      const field = pick.parentElement
      const next = list[Number(pick.dataset.i)]
      const input = field.querySelector('input')
      const span = field.querySelector('.inp, .path, .val')
      if (input) input.value = next
      else if (span) span.textContent = next
      toast('已重新选择路径')
    }

    /* 会话：归档 / 新建 */
    const archive = e.target.closest('[data-archive]')
    if (archive) {
      const row = archive.closest('.srow')
      if (row) {
        row.style.opacity = '0.35'
        row.querySelector('.tag') && (row.querySelector('.tag').textContent = '已归档')
        archive.remove()
        const nav = $$('.navrow').find((n) => n.textContent.includes('已归档'))
        if (nav) {
          const n = nav.querySelector('.n')
          if (n) n.textContent = String(Number(n.textContent) + 1)
        }
        toast('已归档，绿点会消失')
      }
    }

    /* 记忆候选：接受 / 忽略 */
    const accept = e.target.closest('[data-accept]')
    const ignore = e.target.closest('[data-ignore]')
    if (accept || ignore) {
      const card = (accept || ignore).closest('.ccard')
      if (card) {
        const text = ($('.cbody', card) || {}).textContent || ''
        card.style.opacity = '0'
        card.style.transform = 'translateY(-4px)'
        setTimeout(() => card.remove(), 160)
        if (accept) {
          const list = $('[data-memory-list]')
          if (list) {
            const group = document.createElement('div')
            group.className = 'mitem is-new'
            group.innerHTML = '<div class="txt"></div><div class="meta"><span>来自今天的会话</span><span class="r"><span class="tag ok">已生效</span></span></div>'
            group.firstChild.textContent = text
            list.prepend(group)
          }
          toast('已接受，写进项目记忆')
        } else {
          toast('已忽略，下次提炼会跳过')
        }
        const count = $('[data-cand-count]')
        if (count) count.textContent = String(Math.max(0, Number(count.textContent) - 1))
      }
    }
  })

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenus()
      $$('.dim:not([hidden])').forEach((d) => {
        d.hidden = true
        const modal = d.parentElement.querySelector('.modal')
        if (modal) modal.hidden = true
      })
    }
  })

  document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-device-select]')
    if (sel) setDevice(sel.value)
  })

  document.addEventListener('input', (e) => {
    const sess = e.target.closest('[data-session-search]')
    if (sess) {
      const q = sess.value.trim().toLowerCase()
      $$('.srow').forEach((row) => {
        row.hidden = q !== '' && !row.textContent.toLowerCase().includes(q)
      })
      return
    }
    const mem = e.target.closest('[data-memory-search]')
    if (mem) {
      const q = mem.value.trim().toLowerCase()
      $$('.mitem').forEach((row) => {
        row.hidden = q !== '' && !row.textContent.toLowerCase().includes(q)
      })
      return
    }
    const input = e.target.closest('[data-filter]')
    if (!input) return
    const list = $(input.dataset.filter)
    if (!list) return
    const q = input.value.trim().toLowerCase()
    $$('.hit, .srow, .row', list).forEach((row) => {
      row.hidden = q !== '' && !row.textContent.toLowerCase().includes(q)
    })
  })

  /* ── 编辑命令：命令块原地变输入框 ─────────────────── */
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-edit-cmd]')
    if (!btn) return
    const row = btn.closest('.trow, .target, .tcard, .pblock') || btn.parentElement
    const code = row && (row.querySelector('code') || row.querySelector('.cmd') || row.querySelector('.mono'))
    if (!code || code.dataset.editing === '1') return
    code.dataset.editing = '1'
    const input = document.createElement('input')
    input.className = 'input mono'
    input.value = code.textContent.trim()
    input.style.width = Math.max(200, Math.min(430, code.offsetWidth + 60)) + 'px'
    const done = (save) => {
      if (input.dataset.done === '1') return
      input.dataset.done = '1'
      if (save && input.value.trim()) code.textContent = input.value.trim()
      input.replaceWith(code)
      code.dataset.editing = '0'
      toast(save ? '命令已更新，下次启动生效' : '没有改动')
    }
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') done(true)
      if (ev.key === 'Escape') done(false)
    })
    input.addEventListener('blur', () => done(true))
    code.replaceWith(input)
    input.focus()
    input.select()
  })

  /* ── 手动加目标 ───────────────────────────────────── */
  document.addEventListener('click', (e) => {
    const add = e.target.closest('[data-add-target]')
    if (!add) return
    const row = add.parentElement
    const input = row.querySelector('input')
    const list = $('[data-target-list]')
    if (!input || !input.value.trim()) {
      toast('先填一条命令')
      return
    }
    if (!list) return
    const card = list.lastElementChild.cloneNode(true)
    const num = $('.num', card)
    card.classList.remove('is-sel')
    if (num) num.textContent = String($$('[data-target-list] > .tcard, [data-target-list] > .card').length + 1)
    const cmd = card.querySelector('code') || card.querySelector('.cmd') || card.querySelector('.mono')
    if (cmd) cmd.textContent = input.value.trim()
    list.appendChild(card)
    input.value = ''
    toast('已加到目标栏')
  })

  /* ── 复制 / 开关类小动作 ───────────────────────────── */
  document.addEventListener('click', (e) => {
    const copy = e.target.closest('[data-copy]')
    if (copy) {
      const text = copy.dataset.copy || copy.textContent.trim()
      if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {})
      toast('已复制')
    }
    const vol = e.target.closest('[data-vol]')
    if (vol) {
      const box = vol.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
      const fill = $('i', vol)
      const knob = $('b', vol)
      const num = vol.parentElement.querySelector('.n')
      if (fill) fill.style.width = Math.round(ratio * 100) + '%'
      if (knob) knob.style.left = Math.round(ratio * 100) + '%'
      if (num) num.textContent = Math.round(ratio * 100) + '%'
    }
    const checkAll = e.target.closest('[data-check-all]')
    if (checkAll) {
      const on = !checkAll.classList.contains('on')
      checkAll.classList.toggle('on', on)
      checkAll.textContent = on ? '✓' : ''
      const modal = checkAll.closest('.modal') || document
      $$('[data-check]', modal).forEach((el) => {
        el.classList.toggle('on', on)
        el.textContent = on ? '✓' : ''
      })
      const count = $('[data-check-count]')
      if (count) count.textContent = String($$('[data-check].on', modal).length)
    }
    const check = e.target.closest('[data-check]')
    if (check) {
      check.classList.toggle('on')
      check.textContent = check.classList.contains('on') ? '✓' : ''
      const count = $('[data-check-count]')
      if (count) {
        const n = $$('[data-check].on').length
        count.textContent = String(n)
        const btn = $('[data-commit]')
        if (btn) btn.classList.toggle('is-disabled', n === 0)
      }
    }
    const commit = e.target.closest('[data-commit]')
    if (commit) {
      const modal = commit.closest('.modal')
      const dim = modal && modal.parentElement.querySelector('.dim')
      if (modal) modal.hidden = true
      if (dim) dim.hidden = true
      toast('已提交到本地 main')
    }
    const stop = e.target.closest('[data-service-stop]')
    if (stop) {
      const tag = $('[data-service-tag]')
      const dot = $('[data-service-dot]')
      if (tag) {
        tag.textContent = '已停止'
        tag.className = 'tag'
      }
      if (dot) dot.className = 'dot stop'
      toast('已停止服务')
    }
  })

  /* ── 右键菜单（文件编辑器）────────────────────────── */
  document.addEventListener('contextmenu', (e) => {
    const host = e.target.closest('[data-ctx-host]')
    if (!host) return
    e.preventDefault()
    const menu = $(host.dataset.ctxHost)
    if (!menu) return
    menu.hidden = false
    const box = host.getBoundingClientRect()
    menu.style.left = Math.max(8, e.clientX - box.left) + 'px'
    menu.style.top = Math.max(8, e.clientY - box.top) + 'px'
  })
  document.addEventListener('click', (e) => {
    if (e.target.closest('.ctx')) return
    $$('.ctx:not([hidden])').forEach((m) => (m.hidden = true))
  })

  /* 页面初始化 */
  if (document.querySelector('[data-canvas]')) initCanvas()

  const hash = location.hash.replace('#', '')
  if (hash === 'run') {
    const chip = document.querySelector('[data-chip="fe"]')
    if (chip) setChipState(chip, true)
  }
})()
