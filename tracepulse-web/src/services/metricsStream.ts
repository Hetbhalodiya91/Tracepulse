import { readBinary } from './metricsWire';
import { useAuthStore } from '../stores/authStore';
import type { MetricsSnapshot } from '../types/api';
import { decodeFrame, type Frame } from './metricFrames';

type Listener = (snapshot: MetricsSnapshot) => void;
type Stream = { controller: AbortController; listeners: Set<Listener>; done: Promise<void> };
const streams = new Map<string, Stream>();

// An open inspector and its workload list can consume the same session's stream.
export async function readMetricsStream(clusterId: string, signal: AbortSignal, onSnapshot: Listener) {
  if (signal.aborted) return;
  const key = JSON.stringify([useAuthStore.getState().sessionId, clusterId]);
  let entry = streams.get(key);
  if (!entry) {
    const controller = new AbortController();
    const listeners = new Set<Listener>();
    const done = openStream(clusterId, controller.signal, snapshot => {
      for (const listener of listeners) listener(snapshot);
    }).finally(() => {
      if (streams.get(key)?.controller === controller) streams.delete(key);
    });
    entry = { controller, listeners, done };
    streams.set(key, entry);
  }
  const stream = entry;
  stream.listeners.add(onSnapshot);
  let cancel!: () => void;
  const cancelled = new Promise<void>(resolve => { cancel = resolve; });
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await Promise.race([stream.done, cancelled]);
  } finally {
    signal.removeEventListener('abort', cancel);
    stream.listeners.delete(onSnapshot);
    if (!stream.listeners.size) {
      if (streams.get(key) === stream) streams.delete(key);
      stream.controller.abort();
    }
  }
}

async function openStream(
  clusterId: string,
  signal: AbortSignal,
  onSnapshot: (snapshot: MetricsSnapshot) => void,
) {
  const { sessionId, logout } = useAuthStore.getState();
  const params = new URLSearchParams({ clusterId, delta: 'true' });
  const request = (accept: string) => fetch(`/api/v1/events/stream?${params}`, {
    headers: { Accept: accept, 'X-TracePulse-Session': sessionId ?? '' },
    signal, mode: 'same-origin', redirect: 'error', cache: 'no-store',
  });
  let response = await request('application/octet-stream');
  if (response.status === 406) {
    await response.body?.cancel();
    response = await request('text/event-stream');
  }
  const binary = response.headers.get('Content-Type')?.startsWith('application/octet-stream');
  if (response.status === 401 && useAuthStore.getState().sessionId === sessionId) {
    logout();
  }
  if (!response.ok || !response.body || !binary && !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    throw new Error('Live metrics stream unavailable');
  }


  let previous: Frame | undefined;
  let worker: Worker | undefined;
  let workerFailed = false;
  async function consume(text: string | Uint8Array) {
    // Start on a full frame. Await each result so the browser cannot queue unlimited worker messages.
    if (!previous && text.length > (binary ? 768 : 3072) && typeof Worker !== 'undefined') {
      try { worker = new Worker(new URL('./metrics.worker.ts', import.meta.url), { type: 'module' }); }
      catch { workerFailed = true; }
    }
    if (worker && !workerFailed) {
      const active = worker;
      const result = await new Promise<Frame | undefined>(resolve => {
        const cancel = () => resolve(undefined);
        signal.addEventListener('abort', cancel, { once: true });
        active.onmessage = event => {
          signal.removeEventListener('abort', cancel);
          resolve(event.data);
        };
        active.onerror = () => {
          signal.removeEventListener('abort', cancel);
          workerFailed = true;
          active.terminate();
          resolve(undefined);
        };
        active.postMessage(text);
      });
      if (signal.aborted) return;
      previous = result ?? decodeFrame(text, previous);
    } else previous = decodeFrame(text, previous);
    onSnapshot(previous);
  }
  if (binary) {
    try { await readBinary(response.body, consume); }
    finally { worker?.terminate(); }
    return;
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      while (true) {
        const separator = /\r?\n\r?\n/.exec(buffer);
        if (!separator) break;
        const event = buffer.slice(0, separator.index).split(/\r?\n/);
        buffer = buffer.slice(separator.index + separator[0].length);
        if (event.some((line) => line.trimEnd() === 'event:metrics' || line.trimEnd() === 'event: metrics')) {
          const data = event.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart());
          await consume(data.join('\n'));
        }
      }
    }
  } finally {
    worker?.terminate();
    if (!signal.aborted) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
