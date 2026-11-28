// Shared types, parser, and formatting helpers for panel and worker.

export type QuotaTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export interface QuotaBucket {
  id: string
  name: string
  window: '5h' | 'weekly' | string
  remainingPercent: number
  usedPercent: number
  resetTime: string | null
  description: string
}

export interface QuotaGroup {
  key: 'gemini' | 'claude' | 'other'
  name: string
  shortLabel: string
  compactLabel: string
  description: string
  fiveHour: QuotaBucket | null
  weekly: QuotaBucket | null
  buckets: QuotaBucket[]
}

export interface UsageSnapshot {
  updatedAt: number
  groups: QuotaGroup[]
  error: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'usage.get': { output: UsageSnapshot }
    'usage.refresh': { output: UsageSnapshot }
  }
  interface PluginPanelEvents {
    'usage.updated': UsageSnapshot
  }
}

interface RawAgyBucket {
  id?: unknown
  name?: unknown
  description?: unknown
  window?: unknown
  remaining_fraction?: unknown
  reset_time?: unknown
}

interface RawAgyGroup {
  name?: unknown
  description?: unknown
  buckets?: unknown
}

interface RawAgyOutput {
  status?: unknown
  error?: unknown
  command?: {
    name?: unknown
    data?: {
      groups?: unknown
    }
  }
}

function classifyGroup(
  name: string,
  buckets: QuotaBucket[]
): { key: QuotaGroup['key']; shortLabel: string; compactLabel: string } {
  const lower = name.toLowerCase()
  const ids = buckets.map((b) => b.id.toLowerCase()).join(' ')
  if (lower.includes('gemini') || ids.includes('gemini')) {
    return { key: 'gemini', shortLabel: 'Gemini', compactLabel: 'G' }
  }
  if (lower.includes('claude') || lower.includes('gpt') || ids.includes('3p')) {
    return { key: 'claude', shortLabel: 'Claude', compactLabel: 'C' }
  }
  const label = name || 'Antigravity'
  return { key: 'other', shortLabel: label, compactLabel: label.slice(0, 1).toUpperCase() }
}

function clampPercent(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0
  return Math.max(0, Math.min(100, Math.round(fraction * 100)))
}

export function parseAgyUsageJson(stdout: string, nowMs = Date.now()): UsageSnapshot {
  let parsed: RawAgyOutput
  try {
    parsed = JSON.parse(stdout) as RawAgyOutput
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { updatedAt: nowMs, groups: [], error: `Invalid agy JSON output: ${msg}` }
  }

  if (parsed.status && parsed.status !== 'SUCCESS') {
    const detail = typeof parsed.error === 'string' && parsed.error ? parsed.error : String(parsed.status)
    return { updatedAt: nowMs, groups: [], error: `agy /usage failed: ${detail}` }
  }

  const rawGroups = parsed.command?.data?.groups
  if (!Array.isArray(rawGroups)) {
    return { updatedAt: nowMs, groups: [], error: 'agy /usage output had no quota groups' }
  }

  const groups: QuotaGroup[] = []
  for (const raw of rawGroups as RawAgyGroup[]) {
    const name = typeof raw.name === 'string' ? raw.name : 'Unknown'
    const description = typeof raw.description === 'string' ? raw.description : ''
    const rawBuckets = Array.isArray(raw.buckets) ? (raw.buckets as RawAgyBucket[]) : []
    const buckets: QuotaBucket[] = rawBuckets.map((b) => {
      const fraction = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : 0
      const remainingPercent = clampPercent(fraction)
      return {
        id: typeof b.id === 'string' ? b.id : '',
        name: typeof b.name === 'string' ? b.name : '',
        window: typeof b.window === 'string' ? b.window : '',
        remainingPercent,
        usedPercent: 100 - remainingPercent,
        resetTime: typeof b.reset_time === 'string' ? b.reset_time : null,
        description: typeof b.description === 'string' ? b.description : ''
      }
    })

    const fiveHour =
      buckets.find((b) => b.window === '5h' || b.id.endsWith('-5h')) ?? null
    const weekly =
      buckets.find((b) => b.window === 'weekly' || b.id.endsWith('-weekly')) ?? null
    const { key, shortLabel, compactLabel } = classifyGroup(name, buckets)

    groups.push({ key, name, shortLabel, compactLabel, description, fiveHour, weekly, buckets })
  }

  return { updatedAt: nowMs, groups, error: null }
}

export function toneForUsed(usedPercent: number): QuotaTone {
  if (usedPercent >= 85) return 'danger'
  if (usedPercent >= 65) return 'warning'
  return 'success'
}

export function toneForRemaining(remainingPercent: number): QuotaTone {
  return toneForUsed(100 - remainingPercent)
}

export function formatResetCountdown(resetIso: string | null, nowMs = Date.now()): string {
  if (!resetIso) return 'unknown'
  const ts = Date.parse(resetIso)
  if (!Number.isFinite(ts)) return resetIso
  const diffMs = ts - nowMs
  if (diffMs <= 0) return 'now'
  const totalMin = Math.ceil(diffMs / 60_000)
  const days = Math.floor(totalMin / (60 * 24))
  const hours = Math.floor((totalMin % (60 * 24)) / 60)
  const mins = totalMin % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

export const STATUS_BAR_TEXT_MAX = 64
export const STATUS_BAR_TOOLTIP_MAX = 256

export interface StatusBarPayload {
  text: string
  tone: QuotaTone
  tooltip: string
  visible: boolean
}

const CONTROL_CHARS_RE = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu

function sanitizeSingleLine(value: string): string {
  return value
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ')
    .replace(CONTROL_CHARS_RE, '')
    .replace(/ {2,}/g, ' ')
    .trim()
}

function truncateText(value: string, maxLen: number): string {
  const clean = sanitizeSingleLine(value)
  if (clean.length <= maxLen) return clean
  if (maxLen <= 1) return clean.slice(0, maxLen)
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

export function renderUnicodeBar(percent: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const filled = Math.round((clamped / 100) * width)
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`
}

export function formatGroupStatusBar(
  group: QuotaGroup | undefined,
  fallbackLabel: string,
  error: string | null,
  nowMs = Date.now(),
  fallbackCompactLabel = fallbackLabel.slice(0, 1).toUpperCase()
): StatusBarPayload {
  const cleanError = error ? sanitizeSingleLine(error) : null

  if (!group) {
    if (cleanError) {
      const suffix = ' — Click to retry'
      const prefix = `${fallbackLabel}: `
      const maxErrLen = Math.max(16, STATUS_BAR_TOOLTIP_MAX - prefix.length - suffix.length)
      return {
        text: truncateText(`${fallbackCompactLabel}: !`, STATUS_BAR_TEXT_MAX),
        tone: 'warning',
        tooltip: truncateText(`${prefix}${truncateText(cleanError, maxErrLen)}${suffix}`, STATUS_BAR_TOOLTIP_MAX),
        visible: true
      }
    }
    return {
      text: truncateText(`${fallbackCompactLabel}: —`, STATUS_BAR_TEXT_MAX),
      tone: 'neutral',
      tooltip: truncateText(`${fallbackLabel}: loading… — Click to refresh`, STATUS_BAR_TOOLTIP_MAX),
      visible: true
    }
  }

  const compactLabel = group.compactLabel || fallbackCompactLabel
  const tooltipParts: string[] = [group.shortLabel]
  let highestUsed = 0

  if (group.fiveHour) {
    highestUsed = Math.max(highestUsed, group.fiveHour.usedPercent)
    tooltipParts.push(
      `5h ${renderUnicodeBar(group.fiveHour.usedPercent)} ${group.fiveHour.usedPercent}% (${formatResetCountdown(group.fiveHour.resetTime, nowMs)})`
    )
  }
  if (group.weekly) {
    highestUsed = Math.max(highestUsed, group.weekly.usedPercent)
    tooltipParts.push(
      `W ${renderUnicodeBar(group.weekly.usedPercent)} ${group.weekly.usedPercent}% (${formatResetCountdown(group.weekly.resetTime, nowMs)})`
    )
  }

  const compactParts: string[] = []
  if (group.fiveHour) {
    compactParts.push(`d: ${group.fiveHour.usedPercent}%`)
  }
  if (group.weekly) {
    compactParts.push(`w: ${group.weekly.usedPercent}%`)
  }
  const compactValue = compactParts.length > 0 ? compactParts.join(', ') : '—'

  if (cleanError) {
    const baseLen = tooltipParts.join(' · ').length
    const warnPrefix = ' · Warning: '
    const clickSuffix = ' · Click to refresh'
    const budget = STATUS_BAR_TOOLTIP_MAX - baseLen - warnPrefix.length - clickSuffix.length
    if (budget >= 16) {
      tooltipParts.push(`Warning: ${truncateText(cleanError, budget)}`)
    } else {
      tooltipParts.push('Refresh failed')
    }
  }
  tooltipParts.push('Click to refresh')

  return {
    text: truncateText(`${compactLabel} ${compactValue}`, STATUS_BAR_TEXT_MAX),
    tone: toneForUsed(highestUsed),
    tooltip: truncateText(tooltipParts.join(' · '), STATUS_BAR_TOOLTIP_MAX),
    visible: true
  }
}
