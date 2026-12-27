// Keep a bounded, local record of main-thread stalls. No user data leaves the browser.
const stalls: number[] = [];
let observer: PerformanceObserver | undefined;
let busyUntil = 0;
export function observeUi() {
  if (observer || !globalThis.PerformanceObserver?.supportedEntryTypes.includes('longtask')) return;
  observer = new PerformanceObserver(list => {
    for (const item of list.getEntries()) {
      const end = item.startTime + item.duration;
      stalls.push(end);
      if (stalls.length > 256) stalls.shift();
      if (item.duration >= 100 || (stalls.length >= 3 && end - stalls[stalls.length - 3] < 1000)) busyUntil = end + 3000;
    }
  });
  observer.observe({ type: 'longtask' });
}

export function graphInterval() {
  return performance.now() < busyUntil ? 500 : 250;
}

export function recentStalls() {
  if (!observer) return null;
  const cutoff = performance.now() - 10000;
  while (stalls.length && stalls[0] < cutoff) stalls.shift();
  return stalls.length;
}

const paints: number[] = [];
const heaps: number[] = [];
let lastHeap = -Infinity;
let suspectGrowth = false;

export function recordPaint(source: number) {
  const age = Date.now() - source;
  if (age >= 0 && Number.isFinite(age) && !document.hidden) {
    paints.push(age);
    if (paints.length > 120) paints.shift();
  }
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  if (!memory || performance.now() - lastHeap < 30000) return;
  lastHeap = performance.now();
  heaps.push(memory.usedJSHeapSize);
  if (heaps.length > 20) heaps.shift();
  suspectGrowth = heaps.length === 20 && Math.min(...heaps.slice(10)) > Math.max(...heaps.slice(0, 10)) + 32 * 1024 ** 2;
}

export function paintSummary() {
  const sorted = [...paints].sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  return (p95 == null ? 'waiting for source timestamps' : p95 + ' ms') +
    (suspectGrowth ? ' · Sustained browser heap growth detected' : '');
}
