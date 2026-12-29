import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 45000,
  use: { baseURL: 'http://127.0.0.1:15179', browserName: 'chromium' },
  webServer: [
    {
      command: 'node e2e/telemetry-fixture.mjs',
      url: 'http://127.0.0.1:19096/health',
    },
    {
      command: 'java -jar ../tracepulse-server/target/tracepulse-server-0.1.0-SNAPSHOT.jar --server.address=127.0.0.1 --server.port=18086 --spring.profiles.active=local --spring.datasource.url="jdbc:h2:mem:tracepulse_e2e;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1" --tracepulse.intelligence.prometheus-url=http://127.0.0.1:19096 --tracepulse.intelligence.poll-ms=250',
      url: 'http://127.0.0.1:18086/actuator/health',
      timeout: 120000,
    },
    {
      command: 'node node_modules/vite/bin/vite.js ' + (process.env.TEST_WEB_BUILD === '1' ? 'preview ' : '') +
        '--host 127.0.0.1 --port 15179 --strictPort',
      env: { VITE_API_PROXY_TARGET: 'http://127.0.0.1:18086' },
      url: 'http://127.0.0.1:15179',
    },
  ],
});
