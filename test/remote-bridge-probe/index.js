/**
 * M0 前置验证探针（临时，不属于产品插件）。
 *
 * 只验证两件事：
 * 1. 根级 `approval/request` 监听器加 `{ prepend: true }` 后，是否先于
 *    Agent scope 上的监听器执行；
 * 2. 插件进程能否直接调用 `ctx.get('sessionController').create/list`。
 *
 * 这里不接真实模型，也不改产品插件；验证完即可删除。
 */

import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope'

const PROBE_REASON = 'remote-bridge-probe'
const ROUTE_PREFIX = '/remote-bridge-probe'

const state = {
  seen: 0,
  intercepted: 0,
  last: null,
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(payload)
}

function errorText(error) {
  return error && error.message ? error.message : String(error)
}

function servicesOf(ctx) {
  const approval = ctx.get('approval')
  const sessionController = ctx.get('sessionController')
  const agents = ctx.get('agents')
  const typertGateway = ctx.get('typertGateway')
  return {
    approval: Boolean(approval),
    approvalMethods: approval ? ['request'].filter((name) => typeof approval[name] === 'function') : [],
    sessionController: Boolean(sessionController),
    sessionControllerMethods: sessionController
      ? ['list', 'create', 'resolveAgent'].filter((name) => typeof sessionController[name] === 'function')
      : [],
    agents: Boolean(agents),
    typertGateway: Boolean(typertGateway),
    hasLiveClient:
      typertGateway && typeof typertGateway.hasLiveClient === 'function'
        ? typertGateway.hasLiveClient()
        : null,
  }
}

export const name = 'remote-bridge-probe'

export function apply(ctx) {
  // 产品桥会用同样的方式注册；这里只记录，不接管带真实 reason 的审批。
  ctx.on('approval/request', (request, next) => {
    state.seen += 1
    state.last = {
      toolName: request && request.toolName,
      callId: request && request.callId,
      reason: request && request.reason,
    }
    if (request && request.reason === PROBE_REASON) {
      state.intercepted += 1
      return 'allowed-once'
    }
    return next()
  }, { prepend: true })

  ctx.inject(['webServer'], (ctx) => {
    const server = ctx.get('webServer')
    if (!server || typeof server.register !== 'function') return

    const dispose = server.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/status`,
      handler: (req, res) => {
        sendJson(res, 200, {
          ok: true,
          services: servicesOf(ctx),
          approval: { ...state },
        })
      },
    })
    ctx.effect(() => dispose, 'remote-bridge-probe: status route')

    const disposeRun = server.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/run`,
      handler: async (req, res) => {
        const diagnostics = { services: servicesOf(ctx) }
        try {
          const sessionController = ctx.get('sessionController')
          const agents = ctx.get('agents')
          if (!sessionController || typeof sessionController.create !== 'function') {
            throw new Error('sessionController.create 不可用')
          }
          if (!agents || typeof agents.get !== 'function') {
            throw new Error('agents.get 不可用')
          }

          const created = await sessionController.create({})
          diagnostics.created = created
          const agent = agents.get(created.sessionId)
          if (!agent) throw new Error(`created session ${created.sessionId} has no live agent`)

          const listed = await sessionController.list({})
          diagnostics.listCount = Array.isArray(listed && listed.items) ? listed.items.length : null

          // 模拟桌面端：Agent scope 上的监听器，只有根级监听器让路时才应被调用。
          const scope = createScope(ctx, agent)
          const desktopCalls = []
          scope.ctx.on('approval/request', (request, next) => {
            desktopCalls.push({
              toolName: request && request.toolName,
              reason: request && request.reason,
            })
            return 'rejected'
          })

          let outcome
          try {
            outcome = await ctx.waterfall(
              scopeTarget(agent, agent),
              'approval/request',
              {
                agent,
                toolName: 'remote-bridge-probe',
                callId: `probe-${Date.now()}`,
                reason: PROBE_REASON,
              },
              async () => 'unavailable',
            )
          } finally {
            await scope.dispose()
          }

          diagnostics.waterfall = { outcome, desktopCalls }
          diagnostics.pass = outcome === 'allowed-once' && desktopCalls.length === 0
          sendJson(res, 200, { ok: true, diagnostics })
        } catch (error) {
          diagnostics.error = errorText(error)
          sendJson(res, 500, { ok: false, diagnostics })
        }
      },
    })
    ctx.effect(() => disposeRun, 'remote-bridge-probe: run route')
    const disposeQuestion = server.register({
      kind: 'exact',
      path: `${ROUTE_PREFIX}/question`,
      handler: async (req, res) => {
        try {
          const userQuestions = ctx.get('userQuestions')
          if (!userQuestions || typeof userQuestions.ask !== 'function') {
            throw new Error('userQuestions.ask 不可用')
          }
          // 不传 agent，走根级 waterfall；这正是桥插件根级 prepend 监听器
          // 能拿到的路径，也避免临时探针依赖某个真实会话。
          const answer = await userQuestions.ask({
            questions: [
              {
                id: 'probe-q1',
                question: '探针：选 A 还是 B？',
                options: [{ label: 'A' }, { label: 'B' }],
                multiSelect: false,
              },
            ],
          })
          sendJson(res, 200, { ok: true, answer })
        } catch (error) {
          sendJson(res, 500, { ok: false, error: errorText(error), code: error && error.code })
        }
      },
    })
    ctx.effect(() => disposeQuestion, 'remote-bridge-probe: question route')
  })
}