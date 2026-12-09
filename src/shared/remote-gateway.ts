/** 本机网关的局域网访问设置：桌面端与设置页共用。 */
export interface RemoteGatewayState {
  /** 是否允许来自局域网的请求。关掉时只接受本机回环。 */
  lanEnabled: boolean
  /** App 访问网关时使用的 Bearer 令牌；只在本机设置页展示。 */
  token: string
  port: number
  /** 当前网卡可用的网关地址，已带 /remote-gateway 后缀。 */
  urls: string[]
}

export interface RemoteGatewayApi {
  getState: () => Promise<RemoteGatewayState>
  setLanEnabled: (enabled: boolean) => Promise<RemoteGatewayState>
  rotateToken: () => Promise<RemoteGatewayState>
}
