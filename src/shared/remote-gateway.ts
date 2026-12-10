/** 本机网关的局域网访问设置：桌面端与设置页共用。 */
export interface RemoteGatewayState {
  /** 是否允许来自局域网的请求。关掉时只接受本机回环。 */
  lanEnabled: boolean
  /** App 访问网关时使用的 Bearer 令牌；只在本机设置页展示。 */
  token: string
  port: number
  /** 当前网卡可用的网关地址，已带 /remote-gateway 后缀。 */
  urls: string[]
  /** 已绑定的控制面工作台 id；空字符串表示未绑定。 */
  workbenchId: string
  /** 绑定时的控制面地址，网关用它拉 JWKS 验配对凭证。 */
  controlPlaneUrl: string
  /** 手机远程的公网网关地址；空表示只能局域网用。 */
  publicUrl: string
  /** 已配对且持有设备令牌的手机数量。 */
  pairedDevices: number
}

export interface RemoteGatewayApi {
  getState: () => Promise<RemoteGatewayState>
  setLanEnabled: (enabled: boolean) => Promise<RemoteGatewayState>
  rotateToken: () => Promise<RemoteGatewayState>
  setPublicUrl: (url: string) => Promise<RemoteGatewayState>
}
