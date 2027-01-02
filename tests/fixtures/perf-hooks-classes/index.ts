// The classes of node:perf_hooks, which are the globals too, and its histograms.
import * as ph from "node:perf_hooks";
const P = globalThis;
console.log(Object.keys(ph).sort().join(" "));
for (const n of ["Performance","PerformanceEntry","PerformanceMark","PerformanceMeasure","PerformanceObserver","PerformanceObserverEntryList","PerformanceResourceTiming","PerformanceServerTiming","PerformanceTiming"]) {
  const c = P[n]; if (!c) { console.log(n, "missing"); continue; }
  const d = Object.getOwnPropertyDescriptor(P, n);
  console.log(n, Object.getPrototypeOf(c)?.name, Reflect.ownKeys(c).filter(k => typeof k === "string").sort().join(), "|", Reflect.ownKeys(c.prototype).map(k => { const e = Object.getOwnPropertyDescriptor(c.prototype, k); return String(k) + ("value" in e ? "" : e.set ? "=" : "~") + (e.enumerable ? "" : "-"); }).sort().join(), "|", Object.getPrototypeOf(c.prototype)?.constructor?.name);
  try { new c(); console.log(" constructed"); } catch (e) { console.log(" ", e.name, e.message, e.code); }
}
const t = (n, f) => { try { console.log(n, f()); } catch (e) { console.log(n, "throws", e.name, "|", e.message, "|", e.code); } };
const m = performance.mark("a", { startTime: 5, detail: { x: 1 } });
t("mark", () => [m, m instanceof PerformanceMark, m instanceof PerformanceEntry, Object.keys(m), JSON.stringify(m), m.detail]);
t("new mark", () => JSON.stringify(new PerformanceMark("b", { startTime: 7 })));
t("mark neg", () => performance.mark("z", { startTime: -1 }));
t("mark none", () => performance.mark());
t("measure", () => { performance.mark("c", { startTime: 9 }); const v = performance.measure("ac", "a", "c"); return [v, v instanceof PerformanceMeasure, v.detail, JSON.stringify(v)]; });
t("measure opts", () => JSON.stringify(performance.measure("o", { start: 1, duration: 4, detail: "d" })));
t("measure opts2", () => JSON.stringify(performance.measure("o", { duration: 4, end: 10 })));
t("measure bad", () => performance.measure("o", { duration: 4, end: 10, start: 2 }));
t("measure empty", () => performance.measure("o", {}).duration > 0);
t("entries", () => performance.getEntries().map(e => e.name + e.entryType).join());
t("byname", () => performance.getEntriesByName("a", "mark").length + "," + performance.getEntriesByName("a", "measure").length);
t("clear", () => { performance.clearMarks("a"); performance.clearMeasures(); return performance.getEntries().map(e => e.name).join(); });
t("supported", () => [PerformanceObserver.supportedEntryTypes, ph.PerformanceObserver.supportedEntryTypes]);
t("tag", () => [String(performance), Object.prototype.toString.call(m), performance instanceof Performance, performance instanceof EventTarget, performance.toString()]);
t("own", () => [Object.keys(performance.toJSON()).sort()]);
t("observer bad", () => new PerformanceObserver());
t("observe none", () => new PerformanceObserver(() => {}).observe());
t("observe empty", () => new PerformanceObserver(() => {}).observe({}));
t("observe both", () => new PerformanceObserver(() => {}).observe({ entryTypes: ["mark"], type: "mark" }));
t("observe unknown", () => new PerformanceObserver(() => {}).observe({ entryTypes: ["zork"] }));
await new Promise(done => {
  const seen = [];
  const o = new ph.PerformanceObserver(function (list, obs) {
    seen.push([list.getEntries().map(e => e.name + ":" + e.entryType), list.getEntriesByType("mark").length, list.getEntriesByName("p1").length, list instanceof PerformanceObserverEntryList, obs === o, this === o]);
    if (seen.length === 1) { performance.mark("p3"); return; }
    o.disconnect(); performance.mark("p4"); setTimeout(() => { console.log("observed", JSON.stringify(seen), o.takeRecords()); done(); }, 20);
  });
  o.observe({ entryTypes: ["mark", "measure"] });
  performance.mark("p1"); performance.measure("p2", "p1");
});
await new Promise(done => {
  performance.mark("early");
  const o = new PerformanceObserver(list => { console.log("buffered", list.getEntriesByName("early").length); o.disconnect(); done(); });
  o.observe({ type: "mark", buffered: true });
});
const o2 = new PerformanceObserver(() => {}); o2.observe({ type: "mark" }); performance.mark("tr"); t("take", () => [o2.takeRecords().map(e => e.name), o2.takeRecords().length]); o2.disconnect();
t("timerify", () => { const f = ph.performance.timerify(function add(a, b) { return a + b; }); return [f(1, 2), f.name, f.length]; });
t("elu", () => ph.performance.eventLoopUtilization());
t("elu type", () => [typeof performance.nodeTiming.duration, performance.nodeTiming.name, ph.performance === performance]);
const h = ph.createHistogram();
t("hist", () => [h.min, h.minBigInt, h.max, h.mean, h.stddev, h.count, h.exceeds, h.percentile(50), [...h.percentiles]]);
for (let i = 1; i <= 1000; i++) h.record(i * i);
t("hist2", () => [h.min, h.max, h.mean, h.stddev, h.count, h.countBigInt, h.percentile(50), h.percentile(99.9), h.percentileBigInt(100), [...h.percentiles].flat().join(), h.percentilesBigInt.size]);
t("hist3", () => { const g = ph.createHistogram({ lowest: 2, highest: 1000, figures: 2 }); g.record(5); g.record(999); g.record(100000); g.record(3n); const r = [g.count, g.exceeds, g.min, g.max, g.mean, g.stddev, g.percentile(50), [...g.percentiles].flat().join()]; const d = g.add(h); g.reset(); return [r, d, g.count, g.mean, g.exceeds]; });
t("hist4", () => { const g = ph.createHistogram({ lowest: 1, highest: 100000, figures: 5 }); for (const v of [1, 77777, 99999, 12345]) g.record(v); return [g.mean, g.stddev, g.percentile(75), [...g.percentiles].flat().join()]; });
for (const [n, f] of Object.entries({ r0: () => h.record(0), r1: () => h.record("x"), r2: () => h.record(), p0: () => h.percentile(0), p1: () => h.percentile(101), p2: () => h.percentile("1"), p3: () => h.percentile(), a: () => h.add({}), a0: () => h.add(), c: () => ph.createHistogram(5), c1: () => ph.createHistogram({ lowest: 0 }), c2: () => ph.createHistogram({ lowest: 10, highest: 11 }), c3: () => ph.createHistogram({ figures: 6 }), g: () => Object.getPrototypeOf(h).record.call({}, 1), g2: () => Object.getPrototypeOf(h).count })) t(n, f);
t("hist tag", () => [Object.prototype.toString.call(h), h.constructor.name, Object.getPrototypeOf(h).constructor.length, Reflect.ownKeys(Object.getPrototypeOf(h)).map(String).sort().join()]);
t("ctor", () => { const made = new h.constructor(); return [made.constructor === h.constructor, made.count, made.min, made.minBigInt, made.max, made.maxBigInt, made.exceedsBigInt, made.mean, [...made.percentilesBigInt]]; });
const mon = ph.monitorEventLoopDelay({ resolution: 5 });
t("mon", () => [mon.enable(), mon.enable()]);
await new Promise(r => setTimeout(r, 60)); const until = performance.now() + 40; while (performance.now() < until); await new Promise(r => setTimeout(r, 30));
t("mon2", () => [mon.disable(), mon.disable(), mon.count > 3, mon.max > 25e6, mon.min > 0, mon.mean > 0]);
t("mon3", () => ph.monitorEventLoopDelay({ resolution: 0 }));
