import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import {
  parseAgyUsageJson,
  formatGroupStatusBar,
  STATUS_BAR_TEXT_MAX,
  STATUS_BAR_TOOLTIP_MAX
} from './protocol'

const SAMPLE_AGY_JSON = JSON.stringify({
  conversation_id: '',
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          description: 'Gemini 4 Neon, Gemini 4 Carbon',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.9166,
              reset_time: '2026-12-03T14:24:55Z',
              description: 'Weekly'
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.7545,
              reset_time: '2026-11-28T02:17:36Z',
              description: '5h'
            }
          ]
        },
        {
          name: 'Claude and GPT models',
          description: 'Claude Opus 5.5',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.7898,
              reset_time: '2026-12-03T01:23:22Z',
              description: 'Weekly'
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.14,
              reset_time: '2026-11-28T04:54:33Z',
              description: '5h'
            }
          ]
        }
      ]
    }
  }
})

test('parses agy /usage JSON and formats status bar tones accurately', () => {
  const snap = parseAgyUsageJson(SAMPLE_AGY_JSON, Date.parse('2026-11-28T01:00:00Z'))
  assert.equal(snap.error, null)
  assert.equal(snap.groups.length, 2)

  const gemini = snap.groups.find((g) => g.key === 'gemini')
  const claude = snap.groups.find((g) => g.key === 'claude')
  assert.equal(gemini?.fiveHour?.remainingPercent, 75)
  assert.equal(gemini?.weekly?.remainingPercent, 92)
  assert.equal(claude?.fiveHour?.remainingPercent, 14)
  assert.equal(claude?.weekly?.remainingPercent, 79)

  const gBar = formatGroupStatusBar(gemini, 'Gemini', null, Date.parse('2026-11-28T01:00:00Z'), 'G')
  assert.equal(gBar.text, 'G d: 25%, w: 8%')
  assert.equal(gBar.tone, 'success')
  assert.ok(gBar.tooltip.includes('███░░░░░░░ 25%'))
  assert.ok(gBar.tooltip.includes('█░░░░░░░░░ 8%'))

  const cBar = formatGroupStatusBar(claude, 'Claude', null, Date.parse('2026-11-28T01:00:00Z'), 'C')
  assert.equal(cBar.text, 'C d: 86%, w: 21%')
  assert.equal(cBar.tone, 'danger')
  assert.ok(cBar.tooltip.includes('█████████░ 86%'))
  assert.ok(cBar.tooltip.includes('██░░░░░░░░ 21%'))
})

test('worker fetches usage, updates footer status bar items, and posts to panels', async () => {
  main.setUsageFetcherForTest(async () => SAMPLE_AGY_JSON)
  try {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    const result = await worker.request('usage.refresh')
    assert.equal(result.error, null)
    assert.equal(result.groups.length, 2)

    const statusCalls = host.calls.filter((c) => c.method === 'statusBar.update')
    assert.ok(statusCalls.length >= 2)
    assert.ok(
      statusCalls.some(
        (c) =>
          (c.params as Record<string, unknown>)?.id === 'gemini' &&
          (c.params as Record<string, unknown>)?.text === 'G d: 25%, w: 8%' &&
          (c.params as Record<string, unknown>)?.tone === 'success'
      )
    )
    assert.ok(
      statusCalls.some(
        (c) =>
          (c.params as Record<string, unknown>)?.id === 'claude' &&
          (c.params as Record<string, unknown>)?.text === 'C d: 86%, w: 21%' &&
          (c.params as Record<string, unknown>)?.tone === 'danger'
      )
    )
    assert.ok(worker.posts.some((p) => p.event === 'usage.updated'))
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    main.setUsageFetcherForTest(null)
  }
})

test('clamps status bar text and tooltip within Orca schema limits even with long errors', () => {
  const snap = parseAgyUsageJson(SAMPLE_AGY_JSON, Date.parse('2026-11-28T01:00:00Z'))
  const claude = snap.groups.find((g) => g.key === 'claude')
  const longError =
    'Failed to run /Users/you/.local/bin/agy /usage: Command failed: ' +
    '/Users/you/.local/bin/agy -p /usage --output-format json\n' +
    'extra stderr details '.repeat(20)

  const withGroup = formatGroupStatusBar(claude, 'Claude', longError, Date.parse('2026-11-28T01:00:00Z'))
  assert.ok(withGroup.text.length <= STATUS_BAR_TEXT_MAX)
  assert.ok(withGroup.tooltip.length <= STATUS_BAR_TOOLTIP_MAX)
  assert.ok(!/[\r\n\t]/.test(withGroup.tooltip))

  const withoutGroup = formatGroupStatusBar(undefined, 'Claude', longError, Date.parse('2026-11-28T01:00:00Z'))
  assert.ok(withoutGroup.text.length <= STATUS_BAR_TEXT_MAX)
  assert.ok(withoutGroup.tooltip.length <= STATUS_BAR_TOOLTIP_MAX)
  assert.ok(!/[\r\n\t]/.test(withoutGroup.tooltip))
})

test('worker survives poisoned cached snapshot, huge fetcher errors, and statusBar.update rejections', async () => {
  const hugeError =
    'Failed to run /Users/you/.local/bin/agy /usage: Command failed: ' +
    '/Users/you/.local/bin/agy -p /usage --output-format json\n'.repeat(5)
  const poisonedSnapshot = {
    ...parseAgyUsageJson(SAMPLE_AGY_JSON, Date.parse('2026-11-28T01:00:00Z')),
    error: hugeError
  }
  main.setUsageFetcherForTest(async () => {
    throw new Error(hugeError)
  })
  try {
    // 1. Real schema validation via mockHost must accept all statusBar.update payloads with zero refusals.
    const cleanHost = mockHost({
      storage: { lastUsageSnapshot: poisonedSnapshot }
    })
    const worker1 = await mountWorker(main, { host: cleanHost })
    const res1 = await worker1.request('usage.refresh')
    assert.ok(res1.error?.includes('Failed to run'))
    assert.deepEqual(worker1.refusals, [])
    await worker1.deactivate()

    // 2. Even if statusBar.update itself rejects, the worker catches and logs instead of crashing.
    const rejectingHost = mockHost({
      results: {
        'statusBar.update': () => {
          throw new Error('simulated statusBar rejection')
        }
      }
    })
    const worker2 = await mountWorker(main, { host: rejectingHost })
    const res2 = await worker2.request('usage.refresh')
    assert.ok(res2.error?.includes('Failed to run'))
    assert.ok(worker2.logs.some((l) => l.includes('statusBar.update failed')))
    await worker2.deactivate()
  } finally {
    main.setUsageFetcherForTest(null)
  }
})
