/**
 * Codec for Realtime protocol 2.0.0 frames.
 * https://supabase.com/docs/guides/realtime/protocol#200
 *
 * supabase-js does its own encoding/decoding. This module exists so that
 *  - the WebSocket inspector can show what is actually on the wire, and
 *  - the mock Realtime server (development only) can speak the same protocol.
 */

export const FRAME_USER_BROADCAST_PUSH = 3
export const FRAME_USER_BROADCAST = 4
const ENCODING_JSON = 1

export interface DecodedFrame {
  kind: 'text' | 'user_broadcast_push' | 'user_broadcast' | 'unknown'
  joinRef: string | null
  ref: string | null
  topic: string
  event: string
  payload: unknown
  /** Frame metadata: `persist` on a push, `id` / `replayed` on a delivery. */
  meta?: Record<string, unknown>
  /** For broadcasts: the user-level event name. */
  userEvent?: string
  bytes: number
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toUint8(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export function decodeFrame(raw: string | ArrayBuffer | ArrayBufferView): DecodedFrame {
  if (typeof raw === 'string') {
    const parsed = parseJson(raw)
    if (Array.isArray(parsed) && parsed.length === 5) {
      const [joinRef, ref, topic, event, payload] = parsed
      const frame: DecodedFrame = {
        kind: 'text',
        joinRef: joinRef ?? null,
        ref: ref ?? null,
        topic,
        event,
        payload,
        bytes: encoder.encode(raw).length,
      }
      if (event === 'broadcast' && payload && typeof payload === 'object') {
        const p = payload as { event?: string; meta?: Record<string, unknown> }
        frame.userEvent = p.event
        frame.meta = p.meta
      }
      return frame
    }
    return { kind: 'unknown', joinRef: null, ref: null, topic: '', event: '', payload: parsed, bytes: raw.length }
  }

  const bytes = toUint8(raw)
  const kind = bytes[0]
  let offset: number
  let joinRef: string | null = null
  let ref: string | null = null
  let sizes: { topic: number; userEvent: number; meta: number; encoding: number }

  if (kind === FRAME_USER_BROADCAST_PUSH) {
    const joinRefSize = bytes[1]
    const refSize = bytes[2]
    sizes = { topic: bytes[3], userEvent: bytes[4], meta: bytes[5], encoding: bytes[6] }
    offset = 7
    joinRef = decoder.decode(bytes.subarray(offset, offset + joinRefSize))
    offset += joinRefSize
    ref = decoder.decode(bytes.subarray(offset, offset + refSize))
    offset += refSize
  } else if (kind === FRAME_USER_BROADCAST) {
    sizes = { topic: bytes[1], userEvent: bytes[2], meta: bytes[3], encoding: bytes[4] }
    offset = 5
  } else {
    return { kind: 'unknown', joinRef: null, ref: null, topic: '', event: '', payload: null, bytes: bytes.length }
  }

  const topic = decoder.decode(bytes.subarray(offset, offset + sizes.topic))
  offset += sizes.topic
  const userEvent = decoder.decode(bytes.subarray(offset, offset + sizes.userEvent))
  offset += sizes.userEvent
  const metaText = decoder.decode(bytes.subarray(offset, offset + sizes.meta))
  offset += sizes.meta
  const body = bytes.subarray(offset)
  const payload =
    sizes.encoding === ENCODING_JSON ? parseJson(decoder.decode(body)) : `<${body.length} bytes>`
  const meta = sizes.meta > 0 ? (parseJson(metaText) as Record<string, unknown>) : undefined

  return {
    kind: kind === FRAME_USER_BROADCAST_PUSH ? 'user_broadcast_push' : 'user_broadcast',
    joinRef,
    ref,
    topic,
    event: 'broadcast',
    userEvent,
    meta,
    payload,
    bytes: bytes.length,
  }
}

function assertSize(name: string, value: Uint8Array) {
  if (value.length > 255) throw new Error(`${name} length ${value.length} exceeds maximum of 255`)
}

/** Server -> client broadcast delivery (binary frame 0x04) with a JSON payload. */
export function encodeUserBroadcast(
  topic: string,
  userEvent: string,
  payload: unknown,
  meta?: Record<string, unknown>
): Uint8Array {
  const t = encoder.encode(topic)
  const e = encoder.encode(userEvent)
  const m = encoder.encode(meta && Object.keys(meta).length ? JSON.stringify(meta) : '')
  const p = encoder.encode(JSON.stringify(payload))
  assertSize('topic', t)
  assertSize('userEvent', e)
  assertSize('metadata', m)
  const out = new Uint8Array(5 + t.length + e.length + m.length + p.length)
  out.set([FRAME_USER_BROADCAST, t.length, e.length, m.length, ENCODING_JSON], 0)
  let offset = 5
  for (const part of [t, e, m, p]) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function encodeTextFrame(
  joinRef: string | null,
  ref: string | null,
  topic: string,
  event: string,
  payload: unknown
): string {
  return JSON.stringify([joinRef, ref, topic, event, payload])
}
