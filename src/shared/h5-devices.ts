/**
 * H5 预览的设备档案。
 *
 * 这里存的是逻辑视口（CSS px），不是物理分辨率；iframe 的宽度/高度必须
 * 等于这个值，移动端项目才会走对应的媒体查询。DPR 只作为档案信息展示，
 * 浏览器里的 iframe 无法真正改写 window.devicePixelRatio。
 */
export interface H5SafeArea {
  top: number
  right: number
  bottom: number
  left: number
}

export interface H5Device {
  id: string
  name: string
  width: number
  height: number
  dpr: number
  safeArea: H5SafeArea
  platform: 'ios' | 'android'
}

export const H5_DEVICES: H5Device[] = [
  {
    id: 'iphone-15',
    name: 'iPhone 15',
    width: 393,
    height: 852,
    dpr: 3,
    safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
    platform: 'ios',
  },
  {
    id: 'iphone-se',
    name: 'iPhone SE',
    width: 375,
    height: 667,
    dpr: 2,
    safeArea: { top: 20, right: 0, bottom: 0, left: 0 },
    platform: 'ios',
  },
  {
    id: 'pixel-8',
    name: 'Pixel 8',
    width: 412,
    height: 915,
    dpr: 2.625,
    safeArea: { top: 24, right: 0, bottom: 16, left: 0 },
    platform: 'android',
  },
  {
    id: 'galaxy-s24',
    name: 'Galaxy S24',
    width: 360,
    height: 780,
    dpr: 3,
    safeArea: { top: 24, right: 0, bottom: 16, left: 0 },
    platform: 'android',
  },
  {
    id: 'ipad-mini',
    name: 'iPad mini',
    width: 744,
    height: 1133,
    dpr: 2,
    safeArea: { top: 24, right: 0, bottom: 20, left: 0 },
    platform: 'ios',
  },
]

export const DEFAULT_H5_DEVICE_ID = 'iphone-15'

export function findH5Device(id: string | null | undefined): H5Device {
  return H5_DEVICES.find((item) => item.id === id) ?? H5_DEVICES[0]
}

export function h5DeviceLabel(device: H5Device): string {
  return `${device.name} · ${device.width}×${device.height} · DPR ${device.dpr}`
}

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.hostname === '127.0.0.1' ||
      url.hostname === 'localhost' ||
      url.hostname === '::1' ||
      url.hostname === '0.0.0.0'
    )
  } catch {
    return false
  }
}

/** 把本机开发地址换成手机可访问的局域网地址，端口、路径保持不变。 */
export function toPhoneUrl(previewUrl: string, lanAddress: string | null): string {
  if (!lanAddress) return previewUrl
  try {
    const url = new URL(previewUrl)
    if (isLoopbackUrl(previewUrl)) url.hostname = lanAddress
    return url.toString()
  } catch {
    return previewUrl
  }
}