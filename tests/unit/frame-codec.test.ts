import { describe, expect, it } from 'vitest'
import { decodeFrame, encodeTextFrame, encodeUserBroadcast } from '@/lib/realtime/frame-codec'

describe('frame codec (Realtime protocol 2.0.0)', () => {
  it('round-trips a broadcast delivery with replay metadata', () => {
    const bytes = encodeUserBroadcast('realtime:agent-run:1', 'agent_step', { seq: 4, title: 'héllo' }, { id: 'abc', replayed: true })
    const frame = decodeFrame(bytes)
    expect(frame).toMatchObject({
      kind: 'user_broadcast',
      topic: 'realtime:agent-run:1',
      userEvent: 'agent_step',
      payload: { seq: 4, title: 'héllo' },
      meta: { id: 'abc', replayed: true },
      bytes: bytes.length,
    })
  })

  it('decodes a live delivery without metadata', () => {
    const frame = decodeFrame(encodeUserBroadcast('realtime:t', 'e', { a: 1 }))
    expect(frame.meta?.replayed).toBeUndefined()
    expect(frame.payload).toEqual({ a: 1 })
  })

  it('accepts ArrayBuffer and views with an offset', () => {
    const bytes = encodeUserBroadcast('realtime:t', 'e', { a: 1 })
    const padded = new Uint8Array(bytes.length + 3)
    padded.set(bytes, 3)
    expect(decodeFrame(padded.subarray(3)).payload).toEqual({ a: 1 })
    expect(decodeFrame(bytes.slice().buffer).payload).toEqual({ a: 1 })
  })

  it('decodes text frames', () => {
    const frame = decodeFrame(encodeTextFrame('1', '2', 'realtime:t', 'phx_join', { config: { private: true } }))
    expect(frame).toMatchObject({ kind: 'text', joinRef: '1', ref: '2', topic: 'realtime:t', event: 'phx_join' })
  })

  it('does not throw on garbage', () => {
    expect(decodeFrame('not json').kind).toBe('unknown')
    expect(decodeFrame(new Uint8Array([99, 1, 2])).kind).toBe('unknown')
  })

  it('rejects header fields longer than one byte allows', () => {
    expect(() => encodeUserBroadcast('t'.repeat(256), 'e', {})).toThrow(/exceeds/)
  })
})
