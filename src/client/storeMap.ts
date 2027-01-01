export function boundedPut<T>(map: ReadonlyMap<string, T>, key: string, value: T, max: number, protect?: ReadonlySet<string>): Map<string, T> {
  const next = new Map(map)
  next.delete(key)
  next.set(key, value)
  const cap = Math.max(0, Math.floor(max))
  while (next.size > cap) {
    const keys = Array.from(next.keys())
    const victim = keys.find(k => protect === undefined || !protect.has(k)) ?? keys[0]
    next.delete(victim)
  }
  return next
}

export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  const workerCount = Math.min(items.length, Math.max(1, Math.floor(limit)))
  let cursor = 0
  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(items[index])
    }
  }
  const workers: Array<Promise<void>> = []
  for (let i = 0; i < workerCount; i += 1) {
    workers.push(runWorker())
  }
  await Promise.all(workers)
  return results
}
