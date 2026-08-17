/**
 * In-process latency and counter registry.
 *
 * Deliberately dependency-free and bounded: each series keeps a ring buffer of
 * the most recent samples, so memory is constant regardless of traffic. This is
 * enough to answer "which endpoint is slow, and how slow" from `/metrics`
 * without standing up a metrics backend. It is per-process — with more than one
 * replica, scrape each one.
 */

const MAX_SAMPLES = 1000;
const MAX_SERIES = 200;

interface Series {
  samples: Float64Array;
  count: number;
  cursor: number;
  total: number;
  max: number;
  errors: number;
}

const createSeries = (): Series => ({
  samples: new Float64Array(MAX_SAMPLES),
  count: 0,
  cursor: 0,
  total: 0,
  max: 0,
  errors: 0,
});

const series = new Map<string, Series>();

const seriesFor = (name: string): Series | null => {
  let entry = series.get(name);
  if (entry) return entry;
  // Cardinality guard: a stray unbounded label must not grow this map forever.
  if (series.size >= MAX_SERIES) return null;
  entry = createSeries();
  series.set(name, entry);
  return entry;
};

export const recordLatency = (
  name: string,
  durationMs: number,
  failed = false,
): void => {
  const entry = seriesFor(name);
  if (!entry) return;

  entry.samples[entry.cursor] = durationMs;
  entry.cursor = (entry.cursor + 1) % MAX_SAMPLES;
  entry.count += 1;
  entry.total += durationMs;
  if (durationMs > entry.max) entry.max = durationMs;
  if (failed) entry.errors += 1;
};

const percentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index];
};

export interface SeriesSnapshot {
  count: number;
  errors: number;
  errorRate: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

const round = (n: number): number => Math.round(n * 100) / 100;

export const snapshot = (): Record<string, SeriesSnapshot> => {
  const out: Record<string, SeriesSnapshot> = {};

  for (const [name, entry] of series) {
    const window = Math.min(entry.count, MAX_SAMPLES);
    const values = Array.from(entry.samples.slice(0, window)).sort(
      (a, b) => a - b,
    );

    out[name] = {
      count: entry.count,
      errors: entry.errors,
      errorRate: entry.count ? round((entry.errors / entry.count) * 100) : 0,
      meanMs: entry.count ? round(entry.total / entry.count) : 0,
      p50Ms: round(percentile(values, 50)),
      p95Ms: round(percentile(values, 95)),
      p99Ms: round(percentile(values, 99)),
      maxMs: round(entry.max),
    };
  }

  return out;
};

export const resetMetrics = (): void => {
  series.clear();
};

/** Times a promise and files the result under `name`. */
export const timed = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
  const startedAt = process.hrtime.bigint();
  let failed = false;
  try {
    return await fn();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    recordLatency(name, durationMs, failed);
  }
};
