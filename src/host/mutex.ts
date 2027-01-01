export class KeyedMutex {
  private readonly chains = new Map<string, Promise<unknown>>()

  size(): number {
    return this.chains.size
  }

  runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve()
    const run = prev.then(() => fn())
    const tail = run.then(
      value => value,
      () => null,
    )
    this.chains.set(key, tail)
    void tail.then(() => {
      if (this.chains.get(key) === tail) {
        this.chains.delete(key)
      }
    })
    return run
  }
}
