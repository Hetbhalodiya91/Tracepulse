import { Reader } from 'protobufjs/minimal';
import type { MetricsSnapshot, WorkloadMetrics } from '../types/api';

const instant = (r: Reader) => new Date(Number(r.int64())).toISOString();

function row(r: Reader) {
  let workloadId = '', namespace = '', name = '';
  const sample: WorkloadMetrics = {
    timestamp: '', cpuPercent: null, memoryBytes: null, requestsPerSecond: null,
    p95LatencyMs: null, desiredReplicas: 0, readyReplicas: 0,
  };
  while (r.pos < r.len) {
    const tag = r.uint32();
    switch (tag) {
      case 10: workloadId = r.string(); break;
      case 18: namespace = r.string(); break;
      case 26: name = r.string(); break;
      case 32: sample.timestamp = instant(r); break;
      case 41: sample.cpuPercent = r.double(); break;
      case 49: sample.memoryBytes = r.double(); break;
      case 57: sample.requestsPerSecond = r.double(); break;
      case 65: sample.p95LatencyMs = r.double(); break;
      case 72: sample.desiredReplicas = r.int32(); break;
      case 80: sample.readyReplicas = r.int32(); break;
      case 88: sample.lastRequestCompletedAt = instant(r); break;
      case 96: sample.requestScrapedAt = instant(r); break;
      case 104: sample.cpuScrapedAt = instant(r); break;
      case 112: sample.memoryScrapedAt = instant(r); break;
      default: r.skipType(tag & 7);
    }
  }
  return { workloadId, namespace, name, sample };
}

export function decodeBinary(bytes: Uint8Array) {
  const r = Reader.create(bytes);
  const frame: MetricsSnapshot & { sampleTimes?: string[] } = { clusterId: '', timestamp: '', workloads: [] };
  while (r.pos < r.len) {
    const tag = r.uint32();
    switch (tag) {
      case 10: frame.clusterId = r.string(); break;
      case 16: frame.timestamp = instant(r); break;
      case 25: frame.collectionDurationMs = r.double(); break;
      case 34: frame.workloads.push(row(Reader.create(r.bytes()))); break;
      case 40: (frame.sampleTimes ??= []).push(instant(r)); break;
      default: r.skipType(tag & 7);
    }
  }
  return frame;
}

// Read exactly one message at a time, even when a network chunk splits a header.
export async function readBinary(body: ReadableStream<Uint8Array>, consume: (bytes: Uint8Array) => Promise<void>) {
  const reader = body.getReader();
  const header = new Uint8Array(4);
  let target = header, used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      let offset = 0;
      while (offset < value.length) {
        const n = Math.min(target.length - used, value.length - offset);
        target.set(value.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        if (used !== target.length) continue;
        used = 0;
        if (target === header) {
          const length = new DataView(header.buffer).getUint32(0);
          if (!length || length > 16777216) throw Error('Invalid metrics frame size');
          target = new Uint8Array(length);
        } else {
          await consume(target);
          target = header;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
