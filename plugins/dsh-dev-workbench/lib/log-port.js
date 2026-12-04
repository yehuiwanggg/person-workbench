/**
 * 从一行启动日志里解析出“它声称在监听”的端口。
 *
 * 两种常见写法：
 *   vite / next:  `Local:   http://127.0.0.1:5173/`
 *   Spring Boot: `Tomcat started on port 17888 (http) with context path ''`
 *
 * 只做解析，不判断真假——端口能不能连上、是不是本次进程的监听，
 * 由 server.js 里的 canClaimPort + probe 决定。
 *
 * 刻意只认「地址形态」和「listening on」这类说法：java 应用常把
 * `jdbc:mysql://127.0.0.1:3306/x` 打进日志，宽松匹配会把数据库端口
 * 当成本次服务端口，面板就会显示一个错到离谱的访问地址。
 */
const HOST = '(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\])'
const URL_FORM = new RegExp(`https?:\\/\\/${HOST}:(\\d{2,5})`, 'i')
const LISTEN_FORM = new RegExp(`(?:listening on|Local:|ready on|available at)\\s*${HOST}:(\\d{2,5})`, 'i')

function normalizeHost(raw) {
  if (raw === '0.0.0.0') return '127.0.0.1'
  if (raw === '[::1]') return '::1'
  return raw
}

export function loggedPortOf(line) {
  const text = String(line || '')
  if (!text) return null
  const hit = URL_FORM.exec(text) || LISTEN_FORM.exec(text)
  if (hit) {
    const port = Number(hit[2])
    return port > 0 && port < 65536 ? { host: normalizeHost(hit[1]), port } : null
  }
  // java 项目的启动面只打端口，不打 host:port；漏了这条会一直停在「启动中」。
  const boot = /(?:Tomcat|Netty|Undertow|Jetty|Web server)[^\n]{0,60}?started on port\s+(\d{2,5})/i.exec(text)
  if (boot) {
    const port = Number(boot[1])
    return port > 0 && port < 65536 ? { host: '127.0.0.1', port } : null
  }
  return null
}