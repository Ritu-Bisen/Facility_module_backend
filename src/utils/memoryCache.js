/**
 * Simple in-memory TTL cache with in-flight promise deduplication
 * for slowly changing master/reference lookup queries.
 */
class MemoryCache {
  constructor() {
    this.store = new Map();
    this.inflight = new Map();
  }

  /**
   * Return cached value if fresh, otherwise run loader (deduped) and cache for ttlMs.
   */
  async getOrLoad(key, ttlMs, loader) {
    const now = Date.now();
    const hit = this.store.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value;
    }

    if (this.inflight.has(key)) {
      return this.inflight.get(key);
    }

    const promise = (async () => {
      try {
        const value = await loader();
        this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    return promise;
  }

  invalidate(keyPrefix) {
    if (!keyPrefix) {
      this.store.clear();
      return;
    }
    for (const k of this.store.keys()) {
      if (k.startsWith(keyPrefix)) this.store.delete(k);
    }
  }
}

module.exports = new MemoryCache();
