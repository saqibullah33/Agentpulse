export const time = (ts: number | null | undefined) =>
  ts
    ? new Date(ts).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
      '.' +
      String(new Date(ts).getMilliseconds()).padStart(3, '0')
    : '—'

export const ms = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${value} ms`

export const pct = (value: number | null) => (value === null ? '—' : `${value}%`)

export function ttlLabel(ttl: number | null): string {
  if (ttl === null) return '72 h (max)'
  if (ttl < 60) return `${ttl} s`
  if (ttl < 3600) return `${Math.round(ttl / 60)} min`
  return `${Math.round(ttl / 3600)} h`
}
