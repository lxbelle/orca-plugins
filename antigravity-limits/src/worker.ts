import { execFile } from 'node:child_process'
import { accessSync, constants as fsConstants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  formatGroupStatusBar,
  parseAgyUsageJson,
  type UsageSnapshot
} from './protocol'

const STORAGE_KEY = 'lastUsageSnapshot'
const DEFAULT_POLL_SEC = 120
const EXEC_TIMEOUT_MS = 25_000

export type UsageFetcher = (agyPathSetting: string) => Promise<string>

let customFetcher: UsageFetcher | null = null
let activeTimer: ReturnType<typeof setInterval> | null = null

export function setUsageFetcherForTest(fetcher: UsageFetcher | null): void {
  customFetcher = fetcher
}

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveAgyBinary(customPath: string): string {
  const trimmed = customPath.trim()
  if (trimmed.length > 0) return trimmed

  const home = os.homedir()
  const candidates = [
    path.join(home, '.local', 'bin', 'agy'),
    path.join(home, '.antigravity', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  ]
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate
  }
  return 'agy'
}

function defaultFetchUsage(agyPathSetting: string): Promise<string> {
  const bin = resolveAgyBinary(agyPathSetting)
  const home = os.homedir()
  const extraPaths = [
    path.join(home, '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
  const currentPath = process.env.PATH ?? ''
  const mergedPath = [...extraPaths, currentPath].filter(Boolean).join(path.delimiter)

  return new Promise((resolve, reject) => {
    execFile(
      bin,
      ['-p', '/usage', '--output-format', 'json'],
      {
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, PATH: mergedPath }
      },
      (err, stdout, stderr) => {
        if (err) {
          const execErr = err as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null }
          const stderrText = stderr?.trim()
          let detail: string
          if (stderrText) {
            detail = stderrText.replace(/\s+/g, ' ')
          } else if (execErr.killed && execErr.signal === 'SIGTERM') {
            detail = `timed out after ${Math.round(EXEC_TIMEOUT_MS / 1000)}s`
          } else if (execErr.signal) {
            detail = `killed by ${execErr.signal}`
          } else {
            detail = err.message.replace(/\s+/g, ' ').trim()
          }
          reject(new Error(`Failed to run ${bin} /usage: ${detail}`))
          return
        }
        resolve(stdout)
      }
    )
  })
}

function isValidSnapshot(value: unknown): value is UsageSnapshot {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return typeof v.updatedAt === 'number' && Array.isArray(v.groups)
}

async function pushStatusBar(orca: OrcaWorkerApi, snapshot: UsageSnapshot): Promise<void> {
  if (!orca.host.has('statusBar.update')) return
  const gemini = snapshot.groups.find((g) => g.key === 'gemini')
  const claude = snapshot.groups.find((g) => g.key === 'claude')

  const geminiItem = formatGroupStatusBar(gemini, 'Gemini', snapshot.error, Date.now(), 'G')
  const claudeItem = formatGroupStatusBar(claude, 'Claude', snapshot.error, Date.now(), 'C')

  const results = await Promise.allSettled([
    orca.host.call('statusBar.update', { id: 'gemini', ...geminiItem }),
    orca.host.call('statusBar.update', { id: 'claude', ...claudeItem })
  ])
  for (const result of results) {
    if (result.status === 'rejected') {
      const msg = result.reason instanceof Error ? result.reason.message : String(result.reason)
      orca.log(`statusBar.update failed: ${msg}`)
    }
  }
}

async function readSettings(orca: OrcaWorkerApi): Promise<{ pollIntervalSec: number; agyPath: string }> {
  let pollIntervalSec = DEFAULT_POLL_SEC
  let agyPath = ''
  try {
    const rawPoll = await orca.settings.get('pollIntervalSec')
    if (typeof rawPoll === 'number' && Number.isFinite(rawPoll)) {
      pollIntervalSec = Math.max(30, Math.min(3600, Math.round(rawPoll)))
    }
    const rawPath = await orca.settings.get('agyPath')
    if (typeof rawPath === 'string') {
      agyPath = rawPath
    }
  } catch {
    // Fall back to defaults if settings capability is unavailable in a minimal mock host.
  }
  return { pollIntervalSec, agyPath }
}

export default function activate(orca: OrcaWorkerApi): void {
  let latest: UsageSnapshot = { updatedAt: 0, groups: [], error: null }
  let inFlight: Promise<UsageSnapshot> | null = null

  async function loadCached(): Promise<UsageSnapshot> {
    try {
      const stored = await orca.storage.get(STORAGE_KEY)
      if (isValidSnapshot(stored)) {
        latest = stored
      }
    } catch {
      // Ignore storage read errors in minimal test hosts.
    }
    return latest
  }

  async function refresh(): Promise<UsageSnapshot> {
    if (inFlight) return inFlight

    inFlight = (async () => {
      const { agyPath } = await readSettings(orca)
      const fetcher = customFetcher ?? defaultFetchUsage
      let next: UsageSnapshot
      try {
        const stdout = await fetcher(agyPath)
        next = parseAgyUsageJson(stdout)
        if (next.error && latest.groups.length > 0) {
          next = { ...latest, error: next.error, updatedAt: Date.now() }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        orca.log(msg)
        next = {
          updatedAt: Date.now(),
          groups: latest.groups,
          error: msg
        }
      }

      latest = next
      try {
        await orca.storage.set(STORAGE_KEY, next)
      } catch {
        // Keep in-memory state if storage is unavailable.
      }
      await pushStatusBar(orca, next)
      try {
        orca.panels.post('usage.updated', next)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        orca.log(`panels.post failed: ${msg}`)
      }
      return next
    })().finally(() => {
      inFlight = null
    })

    return inFlight
  }

  function resetTimer(pollIntervalSec: number): void {
    if (activeTimer) {
      clearInterval(activeTimer)
      activeTimer = null
    }
    activeTimer = setInterval(() => {
      void refresh().catch((err) => {
        const msg = err instanceof Error ? err.message : String(err)
        orca.log(`Scheduled refresh failed: ${msg}`)
      })
    }, pollIntervalSec * 1000)
    if (typeof activeTimer.unref === 'function') {
      activeTimer.unref()
    }
  }

  orca.panels.handle('usage.get', async () => {
    if (latest.updatedAt === 0) {
      await loadCached()
    }
    if (latest.groups.length === 0 && !latest.error) {
      return await refresh()
    }
    return latest
  })

  orca.panels.handle('usage.refresh', async () => refresh())

  orca.commands.register('antigravity-limits.refresh', async () => {
    const snap = await refresh()
    if (snap.error) return `Antigravity Limits error: ${snap.error}`
    const summary = snap.groups
      .map((g) => {
        const bits: string[] = []
        if (g.fiveHour) bits.push(`5h ${g.fiveHour.usedPercent}%`)
        if (g.weekly) bits.push(`W ${g.weekly.usedPercent}%`)
        return `${g.shortLabel}: ${bits.join(', ')}`
      })
      .join(' | ')
    return summary || 'Antigravity Limits refreshed'
  })

  try {
    orca.settings.onDidChange?.(() => {
      void readSettings(orca)
        .then(({ pollIntervalSec }) => {
          resetTimer(pollIntervalSec)
          return refresh()
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          orca.log(`Settings change refresh failed: ${msg}`)
        })
    })
  } catch {
    // Optional in minimal mocks.
  }

  // Initial load: show cached values right away, then poll live `agy /usage`.
  void (async () => {
    const cached = await loadCached()
    if (cached.groups.length > 0) {
      await pushStatusBar(orca, { ...cached, error: null })
    }
    const { pollIntervalSec } = await readSettings(orca)
    resetTimer(pollIntervalSec)
    await refresh()
  })().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err)
    orca.log(`Initial load failed: ${msg}`)
  })
}

export function deactivate(): void {
  if (activeTimer) {
    clearInterval(activeTimer)
    activeTimer = null
  }
}
