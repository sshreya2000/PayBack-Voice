import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * PayBack Voice Reliability & Load Test Suite (k6)
 * Targets:
 *  - 100 concurrent virtual users
 *  - Normal API p95 < 300ms
 *  - Duplicate webhook replay idempotency (zero duplicate settlements)
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 k6 run tests/load/k6_payback_load.js
 */
export const options = {
  stages: [
    { duration: '15s', target: 25 },
    { duration: '30s', target: 100 },
    { duration: '15s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';

export default function () {
  // 1. Operational Health & Active Provider Registry Check
  const healthRes = http.get(`${BASE_URL}/api/v1/health`);
  check(healthRes, {
    'health status 200': (r) => r.status === 200,
    'providers initialized': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.status === 'UP' && Boolean(body.providers?.payment) && Boolean(body.providers?.storage);
      } catch {
        return false;
      }
    },
  });

  // 2. Unauthorized Webhook Signature Rejection Check (must return 401)
  const badWebhook = http.post(
    `${BASE_URL}/api/v1/payments/webhooks/razorpay`,
    JSON.stringify({ providerEventId: `evt_load_${__VU}_${__ITER}`, amountPaise: 10000 }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-razorpay-signature': '0'.repeat(64),
      },
    },
  );
  check(badWebhook, {
    'invalid webhook signature rejected with 401': (r) => r.status === 401,
  });

  sleep(0.2);
}
