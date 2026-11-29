type RequestMetadata = {
  title?: string;
  originalTitle?: string;
  year?: number;
  tvdbId?: number;
  poster?: string;
};

export function createRequestMetadataCache(now = Date.now) {
  const entries = new Map<string, {
    result: Promise<RequestMetadata | null>;
    expiresAt: number;
  }>();

  return function read(key: string, load: () => Promise<RequestMetadata | null>) {
    const cached = entries.get(key);
    if (cached && cached.expiresAt > now()) return cached.result;

    entries.delete(key);
    if (entries.size >= 256) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) entries.delete(oldest);
    }

    const entry = {
      expiresAt: Infinity,
      result: Promise.resolve().then(load).catch(() => null).then((value) => {
        entry.expiresAt = now() + (value ? 30 * 60_000 : 30_000);
        return value;
      }),
    };
    entries.set(key, entry);
    return entry.result;
  };
}
