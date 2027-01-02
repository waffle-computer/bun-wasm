// The histogram of node:perf_hooks: Bun's JSNodePerformanceHooksHistogram over HdrHistogram_c, whose
// buckets, percentiles and rounding these are (docs/bun-patches/node-perf-hooks.md). Counts are doubles.
(function (internal: BunWasm.Internal) {
  "use strict";
  const DEFAULT = { Lowest: 1, Highest: 2 ** 63, Figures: 3 } as const;
  /** Bun's range for event loop delays: up to an hour, in nanoseconds. */
  const LoopDelay = { Highest: 3_600_000_000_000, Figures: 3 } as const;
  const INT64_MIN_UNSIGNED = 2 ** 63;
  const INT64_MAX = 2n ** 63n - 1n;
  const NANOSECONDS_PER_MILLISECOND = 1e6;
  const ALL = 100;

  /** Counts of values, in buckets whose width grows with the value: hdr_histogram. */
  class Buckets {
    readonly unit: number;
    readonly half: number;
    readonly counts: Float64Array;
    total = 0;
    constructor(lowest: number, highest: number, figures: number) {
      this.unit = Math.floor(Math.log2(lowest));
      this.half = 2 ** (Math.ceil(Math.log2(2 * 10 ** figures)) - 1);
      let size = 1;
      for (let limit = 2 * this.half * 2 ** this.unit; limit <= highest; limit *= 2) size++;
      this.counts = new Float64Array((size + 1) * this.half);
    }
    /** The bucket of a value, as the power of two of its width, and the first value of its slot. */
    #slot(value: number) {
      let width = 2 ** this.unit;
      while (value >= 2 * this.half * width) width *= 2;
      return { width, first: Math.floor(value / width) * width };
    }
    #index(value: number) {
      const { width, first } = this.#slot(value);
      const bucket = Math.log2(width) - this.unit;
      return bucket * this.half + first / width;
    }
    #valueAt(index: number) {
      const bucket = Math.max(Math.floor(index / this.half) - 1, 0);
      return (index - bucket * this.half) * 2 ** (bucket + this.unit);
    }
    highest(value: number) {
      const { width, first } = this.#slot(value);
      return first + width - 1;
    }
    middle(value: number) {
      const { width, first } = this.#slot(value);
      return first + Math.floor(width / 2);
    }
    record(value: number, count = 1) {
      const index = this.#index(value);
      if (index >= this.counts.length) return false;
      this.counts[index] += count;
      this.total += count;
      return true;
    }
    reset() {
      this.counts.fill(0);
      this.total = 0;
    }
    /** Each value that was recorded, by the first of its slot, and how often. */
    *recorded(): Generator<[value: number, count: number]> {
      let left = this.total;
      for (let index = 0; left > 0; index++) {
        const count = this.counts[index];
        if (count === 0) continue;
        left -= count;
        yield [this.#valueAt(index), count];
      }
    }
    mean() {
      let sum = 0;
      for (const [value, count] of this.recorded()) sum += count * this.middle(value);
      return sum / this.total;
    }
    deviation() {
      const mean = this.mean();
      let sum = 0;
      for (const [value, count] of this.recorded()) sum += (this.middle(value) - mean) ** 2 * count;
      return Math.sqrt(sum / this.total);
    }
    percentile(percentile: number) {
      const wanted = Math.max(1, Math.floor(percentile / ALL * this.total + 0.5));
      let seen = 0;
      for (const [value, count] of this.recorded()) {
        seen += count;
        if (seen >= wanted) return this.highest(value);
      }
      return 0;
    }
    /** hdr_iter_percentile_init with one tick for each half of what is left, and then 100. */
    percentiles() {
      const found = new Map<number, bigint>();
      let seen = 0, next = 0, last = 0;
      for (const [value, count] of this.recorded()) {
        seen += count;
        last = this.highest(value);
        const reached = ALL * seen / this.total;
        // The last value answers only the next step, and then 100.
        const steps = seen < this.total ? Infinity : 1;
        for (let step = 0; step < steps && next <= reached; step++) {
          found.set(next, BigInt(last));
          next += ALL / 2 ** (Math.trunc(Math.log2(ALL / (ALL - next))) + 1);
        }
      }
      return found.set(ALL, BigInt(last));
    }
  }

  return function create(makeError: BunWasm.MakeBuiltinError) {
    const missing = (message: string) => Object.assign(new TypeError(message), { code: "ERR_MISSING_ARGS" });

    function wholeValue(value: unknown) {
      if (typeof value !== "number" && typeof value !== "bigint") throw makeError("ERR_INVALID_ARG_TYPE", "TypeError", "value", "number or BigInt", value);
      const whole = Math.trunc(Number(value));
      if (!(whole >= 1)) throw Object.assign(new RangeError("value is out of range (must be >= 1)"), { code: "ERR_OUT_OF_RANGE" });
      return whole;
    }

    function checkPercentile(value: unknown) {
      const outOfRange = (range: string) => makeError("ERR_OUT_OF_RANGE", "RangeError", "percentile", range, value);
      if (typeof value !== "number") throw makeError("ERR_INVALID_ARG_TYPE", "TypeError", "percentile", "number", value);
      if (!(value >= 0 && value <= ALL)) throw outOfRange(">= 0 && <= 100");
      if (value === 0) throw outOfRange("> 0 && <= 100");
      return value;
    }

    class Histogram {
      #buckets: Buckets;
      /** Bun counts these itself, so `add` also counts what did not fit. */
      #total = 0;
      #min = Infinity;
      #max = 0;
      #exceeds = 0;
      #previous = 0;
      constructor(lowest: unknown = DEFAULT.Lowest, highest: unknown = DEFAULT.Highest, figures: unknown = DEFAULT.Figures) {
        this.#buckets = new Buckets(Number(lowest), Number(highest), Number(figures));
      }
      static #of(value: unknown, member: string): Histogram {
        if (value !== null && typeof value === "object" && #buckets in value) return value;
        throw Object.assign(new TypeError(`Can only call Histogram.${member} on instances of Histogram`), { code: "ERR_INVALID_THIS" });
      }
      static recordDelay(histogram: Histogram, nanoseconds: number) {
        if (nanoseconds >= 1) histogram.#count(Math.trunc(nanoseconds));
      }
      #count(value: number) {
        if (!this.#buckets.record(value)) return void this.#exceeds++;
        this.#total++;
        this.#min = Math.min(this.#min, value);
        this.#max = Math.max(this.#max, value);
      }
      record(value: unknown) {
        const histogram = Histogram.#of(this, "record");
        if (arguments.length === 0) throw missing("record requires at least one argument");
        histogram.#count(wholeValue(value));
      }
      recordDelta() {
        const histogram = Histogram.#of(this, "recordDelta");
        const now = internal.native.now() * NANOSECONDS_PER_MILLISECOND;
        if (histogram.#previous !== 0) histogram.#count(Math.trunc(now - histogram.#previous));
        histogram.#previous = now;
      }
      add(other: unknown) {
        const histogram = Histogram.#of(this, "add");
        if (arguments.length === 0) throw missing("add requires at least one argument");
        if (other === null || typeof other !== "object" || !(#buckets in other)) throw makeError("ERR_INVALID_ARG_TYPE", "TypeError", "argument", "Histogram", other);
        return histogram.#merge(other);
      }
      #merge(other: Histogram) {
        let dropped = 0;
        for (const [value, count] of Array.from(other.#buckets.recorded())) {
          if (!this.#buckets.record(value, count)) dropped += count;
        }
        this.#total += other.#buckets.total;
        this.#exceeds += other.#exceeds;
        this.#min = Math.min(this.#min, other.#min);
        this.#max = Math.max(this.#max, other.#max);
        return dropped;
      }
      reset() {
        const histogram = Histogram.#of(this, "reset");
        histogram.#buckets.reset();
        histogram.#min = Infinity;
        histogram.#max = histogram.#total = histogram.#exceeds = histogram.#previous = 0;
      }
      percentile(percentile: unknown) {
        const histogram = Histogram.#of(this, "percentile");
        if (arguments.length === 0) throw missing("percentile requires an argument");
        return histogram.#buckets.percentile(checkPercentile(percentile));
      }
      percentileBigInt(percentile: unknown) {
        const histogram = Histogram.#of(this, "percentileBigInt");
        if (arguments.length === 0) throw missing("percentileBigInt requires an argument");
        return BigInt(histogram.#buckets.percentile(checkPercentile(percentile)));
      }
      static {
        const readers: Record<string, (histogram: Histogram) => unknown> = {
          count: histogram => histogram.#total,
          countBigInt: histogram => BigInt(histogram.#total),
          min: histogram => histogram.#total === 0 ? INT64_MIN_UNSIGNED : histogram.#min,
          minBigInt: histogram => histogram.#total === 0 ? INT64_MAX : BigInt(histogram.#min),
          max: histogram => histogram.#max,
          maxBigInt: histogram => BigInt(histogram.#max),
          mean: histogram => histogram.#buckets.mean(),
          stddev: histogram => histogram.#buckets.deviation(),
          exceeds: histogram => histogram.#exceeds,
          exceedsBigInt: histogram => BigInt(histogram.#exceeds),
          percentiles: histogram => histogram.#buckets.percentiles(),
          percentilesBigInt: histogram => histogram.#buckets.percentiles(),
        };
        for (const [name, read] of Object.entries(readers)) {
          Object.defineProperty(this.prototype, name, { get(this: unknown) { return read(Histogram.#of(this, name)); }, configurable: true });
        }
        Object.defineProperty(this.prototype, Symbol.toStringTag, { value: "RecordableHistogram", configurable: true });
        Object.defineProperty(this, "length", { value: Object.keys(DEFAULT).length, configurable: true });
      }
    }

    // One monitor, as Bun's: each tick records how much later than the resolution it came.
    let ticking: { unref(): void } | undefined;
    function stopLoopDelay() {
      internal.timers.clearInterval(ticking);
      ticking = undefined;
    }
    function startLoopDelay(histogram: Histogram, resolution: number) {
      stopLoopDelay();
      histogram.reset();
      let last = 0;
      const every = internal.timers.setInterval(() => {
        const now = internal.native.now();
        if (last !== 0) Histogram.recordDelay(histogram, (now - last - resolution) * NANOSECONDS_PER_MILLISECOND);
        last = now;
      }, resolution);
      every.unref();
      ticking = every;
    }
    return {
      createHistogram: (lowest: number, highest: number, figures: number) => new Histogram(lowest, highest, figures),
      monitorEventLoopDelay: () => new Histogram(1, LoopDelay.Highest, LoopDelay.Figures),
      enableEventLoopDelay: startLoopDelay,
      disableEventLoopDelay: stopLoopDelay,
    };
  };
})
