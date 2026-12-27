import { aggregate, decodeFrame, type Frame } from './metricFrames';

let previous: Frame | undefined;
self.onmessage = ({ data }: MessageEvent<string | Uint8Array>) => {
  const next = decodeFrame(data, previous);
  next.summaries = aggregate(next);
  previous = next;
  self.postMessage(next);
};
