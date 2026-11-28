import { createHash } from 'node:crypto'

export const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export class GameError extends Error {
  statusCode: number
  code: string

  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

export function objectBody(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new GameError(400, 'INVALID_INPUT', '提交的内容有误')
  }
  return value as Record<string, unknown>
}

export function requestFingerprint(method: string, url: string, body: unknown) {
  const input = JSON.stringify([method, url, body ?? null], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  )
  return createHash('sha256').update(input).digest('hex')
}

/** 游戏服务默认只听 127.0.0.1，由同机的反向代理转发；只信本机代理传来的 X-Forwarded-For，登录限流与后台审计才按侠客的真实 IP 计 */
export const TRUST_PROXY = process.env.TRUST_PROXY || 'loopback'
