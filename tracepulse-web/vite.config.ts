import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { zipSync } from 'fflate';

const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://localhost:8080';
const agent = (name: string) => readFileSync(new URL('../host-agent/' + name, import.meta.url));
const bundle = zipSync({
  '__main__.py': agent('tracepulse_host.py'),
  'uptime.py': agent('uptime.py'),
}, { level: 0, mtime: new Date(2000, 0, 1) });
const digest = createHash('sha256').update(bundle).digest('hex');
const fileName = 'tracepulse-host.pyz';

export default defineConfig({
  define: { __HOST_SHA256__: JSON.stringify(digest) },
  plugins: [react(), tailwindcss(), {
    name: 'host-agent-download',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: bundle });
    },
    configureServer(server) {
      server.middlewares.use('/' + fileName, (_req, res) => {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.end(Buffer.from(bundle));
      });
    },
  }],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('recharts') || id.includes('d3-')) return 'charts-vendor';
            if (id.includes('lucide-react')) return 'icons-vendor';
            if (id.includes('@tanstack')) return 'query-vendor';
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('react-is')) return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '^/status/ready$': { target: apiTarget, rewrite: () => '/actuator/health/readiness' },
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
});
