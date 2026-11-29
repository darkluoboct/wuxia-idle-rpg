import type { ChatSendDTO, WsServerEvent } from './protocol'

const entryMode = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('mode')
export const SEPARATE_GUEST_ENTRY = import.meta.env.PROD && import.meta.env.MODE === 'online'
export const IS_GUEST_BUILD = import.meta.env.MODE === 'guest'
export const IS_GUEST_ENTRY = entryMode === 'guest' || IS_GUEST_BUILD
export const IS_MOCK_MODE = !SEPARATE_GUEST_ENTRY && (IS_GUEST_ENTRY
  || (entryMode !== 'online' && import.meta.env.MODE !== 'online' && import.meta.env.VITE_USE_MOCK !== 'false'))

export function gameEntryUrl(path: '' | 'guest/') {
  const url = new URL(window.location.href)
  url.pathname = new URL(path, new URL(import.meta.env.BASE_URL, url.origin)).pathname
  return url
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface WsConnectOptions {
  heartbeatMs?: number
  staleMs?: number
  connectTimeoutMs?: number
  onHeartbeat?: () => Promise<boolean>
}

class WuxiaApiClient {
  private ws: WebSocket | null = null
  private wsHeartbeatTimer: ReturnType<typeof setInterval> | undefined
  private wsConnectTimer: ReturnType<typeof setTimeout> | undefined

  private clearWsTimers() {
    if (this.wsHeartbeatTimer !== undefined) {
      clearInterval(this.wsHeartbeatTimer)
      this.wsHeartbeatTimer = undefined
    }
    if (this.wsConnectTimer !== undefined) {
      clearTimeout(this.wsConnectTimer)
      this.wsConnectTimer = undefined
    }
  }

  async request<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, requestId?: string): Promise<T> {
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (requestId) headers['Idempotency-Key'] = requestId
    const response = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: AbortSignal.timeout(10_000),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      throw new ApiError(response.status, data?.code ?? '', data?.message ?? '江湖暂时连不上，请稍后再试')
    }
    if (data === null) throw new Error('接口没有返回存档')
    return data as T
  }

  connectWs(onEvent: (event: WsServerEvent) => void, onDisconnect: () => void, options: WsConnectOptions = {}) {
    this.closeWs()
    const url = new URL('/ws', window.location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(url)
    this.ws = socket
    const heartbeatMs = options.heartbeatMs ?? 30_000
    const staleMs = options.staleMs ?? 60_000
    const connectTimeoutMs = options.connectTimeoutMs ?? 10_000
    let lastActivityAt = Date.now()
    let probing = false
    let closed = false

    const finishDisconnect = () => {
      if (closed || this.ws !== socket) return
      closed = true
      this.ws = null
      this.clearWsTimers()
      onDisconnect()
    }

    this.wsConnectTimer = setTimeout(() => {
      if (this.ws !== socket || socket.readyState === WebSocket.OPEN) return
      socket.close()
      finishDisconnect()
    }, connectTimeoutMs)

    socket.onopen = () => {
      if (this.ws !== socket) return
      if (this.wsConnectTimer !== undefined) {
        clearTimeout(this.wsConnectTimer)
        this.wsConnectTimer = undefined
      }
      lastActivityAt = Date.now()
      this.wsHeartbeatTimer = setInterval(() => {
        if (this.ws !== socket) {
          this.clearWsTimers()
          return
        }
        if (typeof document !== 'undefined' && document.hidden) return
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          socket.close()
          finishDisconnect()
          return
        }
        if (socket.readyState !== WebSocket.OPEN) {
          socket.close()
          finishDisconnect()
          return
        }
        if (!probing && Date.now() - lastActivityAt >= staleMs && options.onHeartbeat) {
          probing = true
          void options.onHeartbeat().then((alive) => {
            if (this.ws !== socket) return
            if (alive) lastActivityAt = Date.now()
            else {
              socket.close()
              finishDisconnect()
            }
          }).catch(() => {
            if (this.ws === socket) {
              socket.close()
              finishDisconnect()
            }
          }).finally(() => {
            probing = false
          })
        }
      }, heartbeatMs)
    }

    socket.onmessage = (message) => {
      if (this.ws !== socket) return
      lastActivityAt = Date.now()
      let event: WsServerEvent
      try { event = JSON.parse(message.data) as WsServerEvent } catch { return }
      onEvent(event)
    }
    socket.onclose = finishDisconnect
  }

  closeWs() {
    this.clearWsTimers()
    const socket = this.ws
    this.ws = null
    socket?.close()
  }

  sendChat(data: ChatSendDTO) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify({ event: 'CHAT_SEND', data }))
    return true
  }
}

export const apiClient = new WuxiaApiClient()
