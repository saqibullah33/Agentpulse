/**
 * A WebSocket transport for supabase-js' RealtimeClient that
 *  - reports every real socket open / close / frame to the inspector, and
 *  - can simulate a network failure: it closes the real WebSocket and refuses
 *    new connections for a while, so the SDK's own reconnect + rejoin logic runs.
 *
 * It never fabricates or withholds messages on an open socket. While "offline"
 * there is no socket at all.
 */

export interface SocketObserver {
  onConnecting?(url: string): void
  onOpen?(url: string): void
  onClose?(info: { code: number; reason: string; wasClean: boolean; simulated: boolean }): void
  onError?(message: string): void
  onSend?(data: string | ArrayBuffer | ArrayBufferView): void
  onMessage?(data: string | ArrayBuffer): void
}

export interface WebSocketCtor {
  new (url: string, protocols?: string | string[]): WebSocket
}

type Handler<E> = ((ev: E) => unknown) | null

export class NetworkController {
  private sockets = new Set<InstrumentedSocketBase>()
  private offlineUntil = 0

  get offline(): boolean {
    return Date.now() < this.offlineUntil
  }

  get openSockets(): number {
    let n = 0
    for (const s of this.sockets) if (s.readyState === 1) n++
    return n
  }

  /** Abruptly drop every live socket and stay unreachable for `ms`. */
  dropFor(ms: number): void {
    this.offlineUntil = Date.now() + ms
    for (const socket of [...this.sockets]) socket.simulateDrop()
  }

  restore(): void {
    this.offlineUntil = 0
  }

  /** @internal */
  register(socket: InstrumentedSocketBase) {
    this.sockets.add(socket)
  }

  /** @internal */
  unregister(socket: InstrumentedSocketBase) {
    this.sockets.delete(socket)
  }
}

abstract class InstrumentedSocketBase {
  abstract readyState: number
  abstract simulateDrop(): void
}

export function createInstrumentedTransport(
  observer: SocketObserver,
  network: NetworkController,
  Base: WebSocketCtor = globalThis.WebSocket as unknown as WebSocketCtor
): WebSocketCtor {
  class InstrumentedSocket extends InstrumentedSocketBase {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSING = 2
    readonly CLOSED = 3

    readonly url: string
    readonly protocol = ''
    readyState = 0
    onopen: Handler<Event> = null
    onmessage: Handler<MessageEvent> = null
    onclose: Handler<CloseEvent> = null
    onerror: Handler<Event> = null

    private real: WebSocket | null = null
    private finished = false
    private _binaryType: BinaryType = 'arraybuffer'

    constructor(url: string, protocols?: string | string[]) {
      super()
      this.url = url
      observer.onConnecting?.(redactUrl(url))

      if (network.offline) {
        // No socket is created at all: the "network" is unreachable.
        setTimeout(() => {
          observer.onError?.('network unreachable (simulated)')
          this.onerror?.({ type: 'error' } as Event)
          this.finish({ code: 1006, reason: 'network unreachable (simulated)', wasClean: false }, true)
        }, 30)
        return
      }

      network.register(this)
      const real = protocols ? new Base(url, protocols) : new Base(url)
      real.binaryType = this._binaryType
      this.real = real
      real.onopen = (ev) => {
        if (this.finished) return
        this.readyState = 1
        observer.onOpen?.(redactUrl(url))
        this.onopen?.(ev)
      }
      real.onmessage = (ev) => {
        if (this.finished) return
        observer.onMessage?.(ev.data)
        this.onmessage?.(ev)
      }
      real.onerror = (ev) => {
        if (this.finished) return
        observer.onError?.((ev as ErrorEvent).message || 'WebSocket error')
        this.onerror?.(ev)
      }
      real.onclose = (ev) => {
        this.finish({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean }, false)
      }
    }

    get binaryType(): BinaryType {
      return this._binaryType
    }

    set binaryType(value: BinaryType) {
      this._binaryType = value
      if (this.real) this.real.binaryType = value
    }

    get bufferedAmount(): number {
      return this.real?.bufferedAmount ?? 0
    }

    send(data: string | ArrayBuffer | ArrayBufferView) {
      if (!this.real || this.readyState !== 1) return
      observer.onSend?.(data)
      this.real.send(data as never)
    }

    close(code?: number, reason?: string) {
      if (this.finished) return
      this.readyState = 2
      if (!this.real) return
      if (code === undefined) this.real.close()
      else this.real.close(code, reason)
    }

    /** Close the real socket now and tell the SDK the connection was lost uncleanly. */
    simulateDrop() {
      if (this.finished) return
      try {
        this.real?.close()
      } catch {
        // already closing
      }
      this.finish({ code: 1006, reason: 'connection lost (simulated network failure)', wasClean: false }, true)
    }

    addEventListener() {}
    removeEventListener() {}

    private finish(info: { code: number; reason: string; wasClean: boolean }, simulated: boolean) {
      if (this.finished) return
      this.finished = true
      this.readyState = 3
      network.unregister(this)
      observer.onClose?.({ ...info, simulated })
      this.onclose?.({ type: 'close', ...info } as unknown as CloseEvent)
    }
  }

  return InstrumentedSocket as unknown as WebSocketCtor
}

/** Hide credentials that travel in the connection URL before they reach the inspector. */
export function redactUrl(url: string): string {
  return url.replace(/(apikey|access_token|token)=([^&]+)/gi, (_m, key: string, value: string) => {
    return `${key}=${value.slice(0, 14)}…`
  })
}
