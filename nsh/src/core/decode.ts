export type Row = Record<string, unknown>

export function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function check(valid: unknown, reason = '设备返回了无法验证的数据'): asserts valid {
  if (!valid) throw new Error(reason)
}

export function object(value: unknown): Row {
  check(record(value))
  return value
}

export function rows(value: unknown): Row[] {
  check(Array.isArray(value) && value.every(record))
  return value
}

export function unique<T extends { id: string }>(list: T[]): T[] {
  check(new Set(list.map((item) => item.id)).size === list.length)
  return list
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

export function id(value: unknown): string {
  check(typeof value === 'string' && value.trim() && !Object.hasOwn(Object.prototype, value))
  return value
}

export function time(value: unknown): number {
  const raw = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : 0
  if (!Number.isFinite(raw)) return 0
  return raw > 1e9 && raw < 1e11 ? raw * 1000 : raw
}

export function integer(value: unknown): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  return value
}

export function agent(value: unknown): string | undefined {
  if (!record(value)) return
  switch (value.kind) {
    case 'builtin':
      return 'Kivio Agent'
    case 'chat':
      return 'Kivio Chat'
    case 'external':
      return str(value.externalAgentId ?? value.external_agent_id)
  }
}

export function errorCode(error: unknown): string | undefined {
  return record(error) ? str(error.code) : undefined
}

export function retryAfterSeconds(error: unknown): number | undefined {
  if (!record(error)) return undefined
  const raw = error.retryAfter
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(300, Math.round(raw)) : undefined
}

export function reason(error: unknown): string {
  switch (errorCode(error)) {
    case 'MISMATCH':
      return '电脑身份不一致，请重新核验'
    case 'REVOKED':
      return '授权已撤销，请重新配对'
    case 'APPROVAL':
      return '请在电脑上确认设备验证码'
    case 'LOGIN':
      return '请重新登录 Kivio Link'
    case 'UPGRADE':
      return '协议版本不兼容，请更新设备'
    case 'REJECTED':
      return '电脑已拒绝操作，请核对权限与原始记录'
    case 'REQUEST_REJECTED':
      return '该操作先前已被拒绝，请确认后重新发起'
    case 'STALE':
      return '连接已更新，请重新检查状态'
    case 'STALE_RUN':
      return '该任务已结束或不再有效，请刷新查看最新状态'
    case 'CONFLICT':
      return '状态冲突，请刷新后重试'
    case 'TOO_LARGE':
      return '请求或返回内容过大'
    case 'CLOCK':
      return '设备时间与服务器偏差较大，请开启自动校时'
    case 'PROXY_AUTH':
      return '代理认证失败，请检查代理账号和密码'
    case 'RATE_LIMITED': {
      const secs = retryAfterSeconds(error)
      return secs ? `请求过于频繁，请 ${secs} 秒后再试` : '请求过于频繁，请稍后再试'
    }
    case 'NETWORK':
      return '设备暂时离线'
    default:
      return '同步未完成，请刷新重试'
  }
}
