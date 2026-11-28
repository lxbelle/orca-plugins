import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  populated: {
    storage: {
      lastUsageSnapshot: {
        updatedAt: 1795829600000,
        error: null,
        groups: [
          {
            key: 'gemini',
            name: 'Gemini Models',
            shortLabel: 'Gemini',
            description: 'Gemini 4 Neon, Gemini 4 Carbon, Gemini 3.8 Flash',
            fiveHour: {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remainingPercent: 75,
              usedPercent: 25,
              resetTime: '2026-11-28T05:17:36Z',
              description: '5h limit'
            },
            weekly: {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingPercent: 92,
              usedPercent: 8,
              resetTime: '2026-12-03T14:24:55Z',
              description: 'Weekly limit'
            },
            buckets: []
          },
          {
            key: 'claude',
            name: 'Claude and GPT models',
            shortLabel: 'Claude',
            description: 'Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
            fiveHour: {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remainingPercent: 22,
              usedPercent: 78,
              resetTime: '2026-11-28T07:54:33Z',
              description: '5h limit'
            },
            weekly: {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remainingPercent: 79,
              usedPercent: 21,
              resetTime: '2026-12-03T01:23:22Z',
              description: 'Weekly limit'
            },
            buckets: []
          }
        ]
      }
    }
  }
})
