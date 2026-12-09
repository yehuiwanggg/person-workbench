// Java 多服务项目识别：Spring Cloud 微服务工程（Nacos 提供服务发现）通常由
// 若干可独立启动的 Spring Boot 模块 + 一组 Docker 基础设施组成。
//
// 本项目只做“识别 + 生成启动命令”，不解析 Spring 配置的全部语义，也不启动 Docker：
//   - 模块边界来自根 pom 的 <modules>，逐层递归到带 spring-boot-maven-plugin 的模块；
//   - 每个可启动模块的端口/app 名来自 bootstrap.yml / application.yml / .properties；
//   - 基础设施（Nacos/MySQL/Redis…）来自 docker-compose.yml，仅用于展示状态与依赖顺序。
// 解析刻意做成极简实现，避免引入 yaml 依赖——插件运行在 DSH 宿主内，不能假设
// 项目 node_modules 可用。

import { join } from 'node:path'
import { exists, readTextSafe } from './shared.js'
import { parseModules } from './maven-plan.js'

/** 已知基础设施镜像 → 类别。镜像名可能是 `nacos/nacos-server` 或 `mysql:5.7`。 */
const INFRA_IMAGES = [
  ['nacos', 'nacos'],
  ['mysql', 'mysql'],
  ['mariadb', 'mysql'],
  ['redis', 'redis'],
  ['nginx', 'nginx'],
  ['postgres', 'postgres'],
  ['rabbitmq', 'rabbitmq'],
  ['minio', 'minio'],
  ['elasticsearch', 'elasticsearch'],
  ['kafka', 'kafka'],
  ['zookeeper', 'zookeeper'],
  ['sentinel', 'sentinel'],
  ['consul', 'consul'],
]

/** 基础设施默认端口：compose 没写 ports 映射时兜底。 */
const DEFAULT_PORTS = {
  nacos: 8848,
  mysql: 3306,
  redis: 6379,
  nginx: 80,
  postgres: 5432,
  rabbitmq: 5672,
  minio: 9000,
  elasticsearch: 9200,
  kafka: 9092,
  zookeeper: 2181,
  sentinel: 8858,
  consul: 8500,
}

export function infraKindOf(image) {
  const text = String(image || '').toLowerCase()
  for (const [key, kind] of INFRA_IMAGES) {
    if (text.includes(key)) return kind
  }
  return ''
}

/**
 * 极简 YAML 标量读取：只保留 `a.b.c: value` 这样的标量路径，忽略列表和块文本。
 * 对 bootstrap.yml / application.yml 这类分层配置足够——RuoYi 的端口和 app 名
 * 都是普通标量，没有锚点、多行或复杂类型。
 */
export function yamlScalars(text) {
  const out = new Map()
  const stack = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('-')) continue
    const indent = raw.length - raw.trimStart().length
    const at = trimmed.indexOf(':')
    if (at <= 0) continue
    const key = trimmed.slice(0, at).trim()
    let value = trimmed.slice(at + 1).trim()
    if (!key || /\s/.test(key)) continue
    // 行尾注释：只有 " #" 才算，避免误伤 URL 里的 #
    const hash = value.indexOf(' #')
    if (hash >= 0) value = value.slice(0, hash).trim()
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
    if (!value) {
      stack.push({ indent, key })
      continue
    }
    const unquoted = value.replace(/^["']|["']$/g, '')
    out.set([...stack.map((item) => item.key), key].join('.'), unquoted)
  }
  return out
}

/** 从 .properties 文本读 key。 */
function propOf(text, key) {
  const match = String(text || '').match(new RegExp(`^\\s*${key.replace(/\./g, '\\.')}\\s*=\\s*([^#\\r\\n]+)`, 'm'))
  return match ? match[1].trim() : ''
}

function asPort(value) {
  const port = Number.parseInt(String(value || ''), 10)
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 0
}

/** 模块路径 → 分组，用于界面聚合展示与排序。 */
export function serviceGroupOf(rel) {
  const text = String(rel || '').toLowerCase()
  if (text.includes('gateway')) return '网关'
  if (text.includes('auth')) return '认证'
  if (text.includes('monitor') || text.includes('visual')) return '监控'
  if (text.includes('visual') || text.includes('admin')) return '监控'
  return '业务'
}

/**
 * docker-compose.yml 的 service 级解析：只取 image / container_name / ports /
 * depends_on。返回全部 service，调用方自行按镜像类别筛基础设施。
 */
export function parseCompose(text) {
  const services = []
  let current = null
  let inServices = false
  let listMode = ''
  for (const raw of String(text || '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    const indent = raw.length - raw.trimStart().length
    if (!inServices) {
      if (/^services:\s*$/.test(trimmed)) inServices = true
      continue
    }
    if (trimmed && indent === 0 && !trimmed.startsWith('services:')) break
    if (!trimmed || trimmed.startsWith('#')) continue
    if (indent === 2) {
      const match = trimmed.match(/^([\w.-]+):\s*$/)
      if (match) {
        current = { key: match[1], name: match[1], image: '', ports: [], dependsOn: [] }
        services.push(current)
        listMode = ''
      }
      continue
    }
    if (!current) continue
    if (indent === 4) {
      listMode = ''
      const image = trimmed.match(/^image:\s*(.+)$/)
      if (image) {
        current.image = image[1].trim().replace(/^["']|["']$/g, '')
        continue
      }
      const container = trimmed.match(/^container_name:\s*(.+)$/)
      if (container) {
        current.name = container[1].trim().replace(/^["']|["']$/g, '')
        continue
      }
      if (/^ports:\s*$/.test(trimmed)) {
        listMode = 'ports'
        continue
      }
      if (/^depends_on:\s*$/.test(trimmed)) {
        listMode = 'depends'
        continue
      }
      continue
    }
    if (indent >= 6 && listMode && trimmed.startsWith('-')) {
      const item = trimmed.slice(1).trim().replace(/^["']|["']$/g, '')
      if (listMode === 'ports') {
        const numbers = item.match(/\d+/g)
        if (numbers) {
          // "8848:8848" / "127.0.0.1:8848:8848"：主机端口是倒数第二个数
          const host = numbers.length >= 2 ? numbers[numbers.length - 2] : numbers[0]
          const port = asPort(host)
          if (port) current.ports.push(port)
        }
      } else if (listMode === 'depends') {
        current.dependsOn.push(item)
      }
    }
  }
  return { services }
}

/** RuoYi / Spring Cloud 的 compose 常见位置。 */
const COMPOSE_CANDIDATES = [
  'docker/docker-compose.yml',
  'docker/docker-compose.yaml',
  'docker-compose.yml',
  'docker-compose.yaml',
  'deploy/docker-compose.yml',
  'deploy/docker-compose.yaml',
]

async function findComposeFile(root) {
  for (const rel of COMPOSE_CANDIDATES) {
    if (await exists(join(root, rel))) return rel
  }
  return ''
}

/** 模块相对路径归一化，用于匹配 compose 里的容器名（ruoyi-modules-system ↔ ruoyi-modules/ruoyi-system）。 */
function normKey(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[\\/]+/)
    .flatMap((part) => part.split('-'))
    .filter((part) => part && part !== 'ruoyi')
    .join('')
}

/** 读取模块的 bootstrap/application 配置，拿到 server.port 与 spring.application.name。 */
async function serviceConfigOf(root, rel) {
  const base = join(root, rel, 'src', 'main', 'resources')
  const names = [
    'bootstrap.yml',
    'bootstrap.yaml',
    'application.yml',
    'application.yaml',
    'application-dev.yml',
    'application-dev.yaml',
    'application.properties',
  ]
  const scalars = new Map()
  let props = ''
  for (const name of names) {
    const file = join(base, name)
    if (!(await exists(file))) continue
    const text = await readTextSafe(file)
    if (name.endsWith('.properties')) props += `\n${text}`
    for (const [key, value] of yamlScalars(text)) {
      if (!scalars.has(key)) scalars.set(key, value)
    }
  }
  const port = asPort(scalars.get('server.port')) || asPort(propOf(props, 'server.port'))
  const name = scalars.get('spring.application.name') || propOf(props, 'spring.application.name') || ''
  return { port, name }
}

/** 递归收集带 spring-boot-maven-plugin 的模块（相对根目录）。 */
async function bootModulesOf(root, relDir, modules, depth, out) {
  for (const moduleName of modules) {
    if (out.length >= 40) return
    const rel = relDir ? `${relDir}/${moduleName}` : moduleName
    const pomFile = join(root, rel, 'pom.xml')
    if (!(await exists(pomFile))) continue
    const pom = await readTextSafe(pomFile)
    const nested = parseModules(pom)
    const boot = /spring-boot-maven-plugin/.test(pom)
    if (boot) {
      out.push(rel)
      continue
    }
    // 聚合模块（ruoyi-modules、ruoyi-visual）本身没有启动插件，继续往下找。
    if (nested.length && depth < 3) await bootModulesOf(root, rel, nested, depth + 1, out)
  }
}

/**
 * 识别 Spring Cloud 多服务工程。rootPomText 由调用方传入（mavenPlan 已读过根 pom）。
 * 返回 { services, infra, composeFile }；不是多服务工程时 services/infra 为空数组。
 */
export async function detectSpringServices(root, rootPomText) {
  const modules = parseModules(rootPomText)
  if (!modules.length) return { services: [], infra: [], composeFile: '' }

  const moduleRels = []
  await bootModulesOf(root, '', modules, 0, moduleRels)

  const composeFile = await findComposeFile(root)
  const compose = composeFile ? parseCompose(await readTextSafe(join(root, composeFile))) : { services: [] }

  // compose 里的应用容器 → 主机端口，用于 bootstrap.yml 缺 server.port 的模块兜底。
  const composePort = new Map()
  for (const item of compose.services) composePort.set(normKey(item.key), item.ports[0] || 0)

  const services = []
  for (const rel of moduleRels) {
    const config = await serviceConfigOf(root, rel)
    const port = config.port || composePort.get(normKey(rel)) || 0
    services.push({
      key: rel,
      name: config.name || rel.split('/').pop(),
      module: rel,
      port,
      group: serviceGroupOf(rel),
      command: `mvn -pl ${rel} spring-boot:run`,
      buildCommand: `mvn -pl ${rel} -am -DskipTests install`,
      role: 'app',
    })
  }

  const infra = []
  for (const item of compose.services) {
    const kind = infraKindOf(item.image)
    if (!kind) continue
    infra.push({
      key: item.key,
      name: item.name,
      image: item.image,
      kind,
      port: item.ports[0] || DEFAULT_PORTS[kind] || 0,
      dependsOn: item.dependsOn.slice(),
      role: 'infra',
    })
  }

  // 启动顺序：业务/认证在前，监控其次，网关最后（网关依赖下游服务注册）。
  const weight = (item) => (item.group === '网关' ? 2 : item.group === '监控' ? 1 : 0)
  services.sort((left, right) => weight(left) - weight(right) || moduleRels.indexOf(left.key) - moduleRels.indexOf(right.key))

  return { services, infra, composeFile }
}