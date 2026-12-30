import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 10,
  duration: '30s',
  thresholds: { http_req_failed: ['rate<0.01'], checks: ['rate>0.99'] },
};

export default function () {
  const response = http.get(__ENV.TARGET_URL || 'http://127.0.0.1:18080/');
  check(response, { 'sample workload serves HTTP 200': (result) => result.status === 200 });
  sleep(0.15);
}
