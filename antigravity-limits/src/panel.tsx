import {
  atom,
  Badge,
  Button,
  Card,
  Heading,
  plugin,
  Progress,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import {
  formatResetCountdown,
  toneForUsed,
  type QuotaBucket,
  type QuotaGroup,
  type UsageSnapshot
} from './protocol'

const snapshot = atom<UsageSnapshot | null>(null)
const refreshing = atom(false)

async function refreshNow(): Promise<void> {
  if (read(refreshing)) return
  set(refreshing, true)
  try {
    const next = await plugin.request('usage.refresh')
    set(snapshot, next)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const prev = read(snapshot)
    set(snapshot, {
      updatedAt: Date.now(),
      groups: prev?.groups ?? [],
      error: message
    })
  } finally {
    set(refreshing, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('usage.updated', (next) => {
      set(snapshot, next)
    })
  )
  void plugin.request('usage.get').then((initial) => set(snapshot, initial))
}

function BucketRow({ bucket }: { bucket: QuotaBucket }) {
  const label = bucket.window === '5h' ? '5-hour window' : bucket.window === 'weekly' ? 'Weekly window' : bucket.name
  const resetText = formatResetCountdown(bucket.resetTime)
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Text size="sm" weight="medium">
          {label}
        </Text>
        <Badge tone={toneForUsed(bucket.usedPercent)}>
          {`${bucket.usedPercent}% used`}
        </Badge>
      </Row>
      <Progress label={label} labelHidden value={bucket.usedPercent} />
      <Text muted size="xs">
        {`${bucket.remainingPercent}% left · resets in ${resetText}`}
      </Text>
    </Stack>
  )
}

function GroupCard({ group }: { group: QuotaGroup }) {
  return (
    <Card title={group.name} description={group.description || undefined}>
      <Stack gap="sm">
        {group.fiveHour ? <BucketRow bucket={group.fiveHour} /> : null}
        {group.weekly ? <BucketRow bucket={group.weekly} /> : null}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isBusy = read(refreshing)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Antigravity Limits</Heading>
        <Button
          size="sm"
          variant="outline"
          icon="refresh"
          disabled={isBusy}
          onPress={refreshNow}
        >
          {isBusy ? 'Refreshing…' : 'Refresh'}
        </Button>
      </Row>

      {data?.error ? (
        <Card title="Warning">
          <Text tone="warning" size="xs">
            {data.error}
          </Text>
        </Card>
      ) : null}

      {data === null ? (
        <Text muted size="sm">
          Loading Antigravity quota…
        </Text>
      ) : data.groups.length === 0 ? (
        <Text muted size="sm">
          No quota data yet. Make sure `agy` is installed and signed in, then press Refresh.
        </Text>
      ) : (
        <Stack gap="sm">
          {data.groups.map((group) => (
            <GroupCard key={group.name} group={group} />
          ))}
        </Stack>
      )}

      <Text muted size="xs">
        Polled locally via `agy -p /usage --output-format json` (0 tokens). Click either footer
        item to refresh immediately.
      </Text>
    </Stack>
  )
}
