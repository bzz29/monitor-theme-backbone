// 全新安装时预建的占位值；Worker 看到它就当作还没填写，不会去连主控
export const SETUP_PLACEHOLDER = '待填写'
export const SETUP_ERROR_HEADER = 'X-Probe-Setup'

export type ProbeBackend = 'mmwx' | 'komari' | 'nezha' | 'nezha-v0' | 'serverstatus'

export function parseProbeBackend(raw?: string): ProbeBackend {
  const norm = (raw || '').trim().toLowerCase()
  if (norm === 'komari') return 'komari'
  if (norm === 'nezha' || norm === 'nezha-v1' || norm === 'nezhav1') return 'nezha'
  if (norm === 'nezha-v0' || norm === 'nezhav0') return 'nezha-v0'
  if (norm === 'serverstatus' || norm === 'serverstatus-rust' || norm === 'ssr' || norm === 'hotaru') {
    return 'serverstatus'
  }
  return 'mmwx'
}

const filled = (value: string | undefined): value is string => {
  const text = value?.trim()
  return !!text && text !== SETUP_PLACEHOLDER
}

function validOrigin(value: string): boolean {
  try {
    const { protocol, hostname } = new URL(value)
    return protocol === 'https:' || hostname === '127.0.0.1' || hostname === 'localhost'
  } catch {
    return false
  }
}

export function resolveProbeOrigin(env: { PROBE_ORIGIN?: string; MMWX_ORIGIN?: string }): string | undefined {
  if (filled(env.PROBE_ORIGIN)) return env.PROBE_ORIGIN.trim()
  if (filled(env.MMWX_ORIGIN)) return env.MMWX_ORIGIN.trim()
  return undefined
}

export function backendRequiresToken(backend: ProbeBackend): boolean {
  return backend === 'mmwx' || backend === 'nezha-v0'
}

/** 返回还没填好的设置项名称；地址格式不对也算没填好。 */
export function missingSetupVars(env: {
  PROBE_BACKEND?: string
  PROBE_ORIGIN?: string
  MMWX_ORIGIN?: string
  PROBE_TOKEN?: string
}): string[] {
  const backend = parseProbeBackend(env.PROBE_BACKEND)
  const origin = resolveProbeOrigin(env)
  const missing: string[] = []
  if (!origin || !validOrigin(origin)) {
    missing.push(backend === 'mmwx' && !filled(env.PROBE_ORIGIN) ? 'MMWX_ORIGIN' : 'PROBE_ORIGIN')
  }
  if (backendRequiresToken(backend) && !filled(env.PROBE_TOKEN)) {
    missing.push('PROBE_TOKEN')
  }
  return missing
}

export function setupErrorMessage(names: string): string {
  const list = names.split(',').join('、')
  return `还没填好 ${list}，请到 Cloudflare Worker 的「设置 → 变量和密钥」修改后重新部署（主控地址须以 https:// 开头）`
}
