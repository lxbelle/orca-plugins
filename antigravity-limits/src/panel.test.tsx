import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { UsageSnapshot } from './protocol'

const INITIAL_SNAPSHOT: UsageSnapshot = {
  updatedAt: 1795829600000,
  error: null,
  groups: [
    {
      key: 'gemini',
      name: 'Gemini Models',
      shortLabel: 'Gemini',
      compactLabel: 'G',
      description: 'Gemini 4 Neon',
      fiveHour: {
        id: 'gemini-5h',
        name: 'Five Hour Limit Remaining',
        window: '5h',
        remainingPercent: 75,
        usedPercent: 25,
        resetTime: '2026-11-28T05:17:36Z',
        description: ''
      },
      weekly: {
        id: 'gemini-weekly',
        name: 'Weekly Limit Remaining',
        window: 'weekly',
        remainingPercent: 92,
        usedPercent: 8,
        resetTime: '2026-12-03T14:24:55Z',
        description: ''
      },
      buckets: []
    }
  ]
}

test('renders quota groups and refreshes on button press', async () => {
  let refreshed = false
  const host = mockHost({
    requests: {
      'usage.get': () => INITIAL_SNAPSHOT,
      'usage.refresh': () => {
        refreshed = true
        return {
          ...INITIAL_SNAPSHOT,
          groups: [
            {
              ...INITIAL_SNAPSHOT.groups[0],
              fiveHour: { ...INITIAL_SNAPSHOT.groups[0].fiveHour!, remainingPercent: 60, usedPercent: 40 }
            }
          ]
        }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '25% used' }))
  assert.ok(view.find({ text: '8% used' }))

  await view.press({ text: 'Refresh' })
  assert.equal(refreshed, true)
  assert.ok(view.find({ text: '40% used' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
