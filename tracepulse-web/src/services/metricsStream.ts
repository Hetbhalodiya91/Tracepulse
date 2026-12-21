import { useAuthStore } from '../stores/authStore';
import type { MetricsSnapshot } from '../types/api';

export async function readMetricsStream(
  clusterId: string,
  signal: AbortSignal,
  onSnapshot: (snapshot: MetricsSnapshot) => void,
) {
  const { sessionId, logout } = useAuthStore.getState();
  const params = new URLSearchParams({ clusterId });
  const response = await fetch(`/api/v1/events/stream?${params}`, {
    headers: { Accept: 'text/event-stream', 'X-TracePulse-Session': sessionId ?? '' },
    signal, mode: 'same-origin', redirect: 'error', cache: 'no-store',
  });
  if (response.status === 401 && useAuthStore.getState().sessionId === sessionId) {
    logout();
  }
  if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    throw new Error('Live metrics stream unavailable');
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
          onSnapshot(JSON.parse(data.join('\n')) as MetricsSnapshot);
        }
      }
    }
  } finally {
    if (!signal.aborted) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
