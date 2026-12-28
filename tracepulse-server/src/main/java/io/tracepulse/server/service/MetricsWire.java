package io.tracepulse.server.service;

import com.google.protobuf.CodedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.time.Instant;
import static io.tracepulse.server.service.LiveMetricsService.*;

// Four-byte network-order length followed by one metrics.proto Frame.
final class MetricsWire {
    static byte[] encode(Object event) throws IOException {
        var buffer = new ByteArrayOutputStream();
        buffer.write(new byte[4]);
        var out = CodedOutputStream.newInstance(buffer);
        if (event instanceof Delta d) {
            frame(out, d.clusterId(), d.timestamp(), d.collectionDurationMs(), d.workloads());
            for (var time : d.sampleTimes()) time(out, 5, time);
        } else {
            var s = (Snapshot) event;
            frame(out, s.clusterId(), s.timestamp(), s.collectionDurationMs(), s.workloads());
        }
        out.flush();
        byte[] bytes = buffer.toByteArray();
        ByteBuffer.wrap(bytes).putInt(bytes.length - 4);
        return bytes;
    }

    private static void time(CodedOutputStream out, int field, Instant time) throws IOException {
        if (time != null) out.writeInt64(field, time.toEpochMilli());
    }

    private static void frame(CodedOutputStream out, String cluster, Instant timestamp, Double duration,
                              java.util.List<WorkloadSample> rows) throws IOException {
        out.writeString(1, cluster);
        time(out, 2, timestamp);
        if (duration != null) out.writeDouble(3, duration);
        var buffer = new ByteArrayOutputStream();
        var row = CodedOutputStream.newInstance(buffer, 512);
        for (var item : rows) {
            row.writeString(1, item.workloadId());
            row.writeString(2, item.namespace());
            row.writeString(3, item.name());
            var s = item.sample();
            time(row, 4, s.timestamp());
            if (s.cpuPercent() != null) row.writeDouble(5, s.cpuPercent());
            if (s.memoryBytes() != null) row.writeDouble(6, s.memoryBytes());
            if (s.requestsPerSecond() != null) row.writeDouble(7, s.requestsPerSecond());
            if (s.p95LatencyMs() != null) row.writeDouble(8, s.p95LatencyMs());
            row.writeInt32(9, s.desiredReplicas());
            row.writeInt32(10, s.readyReplicas());
            time(row, 11, s.lastRequestCompletedAt());
            time(row, 12, s.requestScrapedAt());
            time(row, 13, s.cpuScrapedAt());
            time(row, 14, s.memoryScrapedAt());
            row.flush();
            out.writeByteArray(4, buffer.toByteArray());
            buffer.reset();
        }
    }
}
