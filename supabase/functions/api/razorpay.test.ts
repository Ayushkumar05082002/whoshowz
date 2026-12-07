import { assert, assertEquals, assertRejects } from '@std/assert';
import { createRazorpay, GatewayError, hmacHex, RAZORPAY_API, safeEqual, verifyWebhookSignature } from './razorpay.ts';

Deno.test('hmacHex matches RFC 4231 test case 2', async () => {
  assertEquals(
    await hmacHex('Jefe', 'what do ya want for nothing?'),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
});

Deno.test('safeEqual: equal, unequal and different lengths', async () => {
  assert(await safeEqual('abc', 'abc'));
  assert(!(await safeEqual('abc', 'abd')));
  assert(!(await safeEqual('abc', 'abcd')));
  assert(!(await safeEqual('', 'x')));
});

Deno.test('Checkout signature: HMAC(order_id|payment_id, key secret)', async () => {
  const rzp = createRazorpay({ keyId: 'rzp_test_k', keySecret: 'shh', fetch: () => Promise.reject(new Error('no network')) });
  const good = await hmacHex('shh', 'order_ABC123|pay_XYZ789');
  assert(await rzp.verifyPaymentSignature('order_ABC123', 'pay_XYZ789', good));
  assert(await rzp.verifyPaymentSignature('order_ABC123', 'pay_XYZ789', good.toUpperCase()), 'hex case does not matter');
  assert(!(await rzp.verifyPaymentSignature('order_ABC123', 'pay_OTHER1', good)), 'bound to the payment id');
  assert(!(await rzp.verifyPaymentSignature('order_OTHER1', 'pay_XYZ789', good)), 'bound to the order id');
});

Deno.test('webhook signature: raw bytes, exact match only', async () => {
  const body = '{"event":"payment.captured","payload":{}}';
  const sig = await hmacHex('whsec', body);
  assert(await verifyWebhookSignature('whsec', body, sig));
  assert(await verifyWebhookSignature('whsec', new TextEncoder().encode(body), sig), 'bytes and string agree');
  assert(!(await verifyWebhookSignature('whsec', body + ' ', sig)), 'one extra byte fails');
  assert(!(await verifyWebhookSignature('other', body, sig)), 'wrong secret fails');
  assert(!(await verifyWebhookSignature('whsec', body, null)));
  assert(!(await verifyWebhookSignature('whsec', body, 'not-hex')));
});

type Seen = { url: string; method: string; headers: Headers; body: unknown };

function fakeFetch(respond: (s: Seen) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const s: Seen = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    seen.push(s);
    return respond(s);
  }) as typeof fetch;
  return { f, seen };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

Deno.test('createOrder: POST /orders with Basic auth, INR, receipt + notes', async () => {
  const { f, seen } = fakeFetch(() => json(200, { id: 'order_N1234567', amount: 29900, currency: 'INR', receipt: 'r', status: 'created' }));
  const rzp = createRazorpay({ keyId: 'rzp_test_k', keySecret: 'shh', fetch: f });
  const order = await rzp.createOrder({ amountPaise: 29900, receipt: 'b-1', notes: { booking: 'b-1' } });
  assertEquals(order.id, 'order_N1234567');
  assertEquals(seen[0]!.url, `${RAZORPAY_API}/orders`);
  assertEquals(seen[0]!.method, 'POST');
  assertEquals(seen[0]!.headers.get('authorization'), `Basic ${btoa('rzp_test_k:shh')}`);
  assertEquals(seen[0]!.body, { amount: 29900, currency: 'INR', receipt: 'b-1', notes: { booking: 'b-1' } });
});

Deno.test('refund: idempotency header, normal speed', async () => {
  const { f, seen } = fakeFetch(() => json(200, { id: 'rfnd_R1234567', payment_id: 'pay_P1234567', amount: 29900, status: 'processed' }));
  const rzp = createRazorpay({ keyId: 'k', keySecret: 's', fetch: f });
  const r = await rzp.refund({ paymentId: 'pay_P1234567', amountPaise: 29900, idempotencyKey: 'ledger-1', notes: { reason: 'duplicate' } });
  assertEquals(r.status, 'processed');
  assertEquals(seen[0]!.url, `${RAZORPAY_API}/payments/pay_P1234567/refund`);
  assertEquals(seen[0]!.headers.get('x-refund-idempotency'), 'ledger-1');
  assertEquals(seen[0]!.body, { amount: 29900, speed: 'normal', notes: { reason: 'duplicate' } });
});

Deno.test('orderPayments unwraps the collection', async () => {
  const { f, seen } = fakeFetch(() => json(200, { entity: 'collection', count: 1, items: [{ id: 'pay_P1234567', status: 'captured' }] }));
  const rzp = createRazorpay({ keyId: 'k', keySecret: 's', fetch: f });
  const items = await rzp.orderPayments('order_N1234567');
  assertEquals(items.length, 1);
  assertEquals(seen[0]!.url, `${RAZORPAY_API}/orders/order_N1234567/payments`);
});

Deno.test('errors: Razorpay error body → GatewayError(status, code); network → status 0', async () => {
  const bad = createRazorpay({
    keyId: 'k', keySecret: 's',
    fetch: fakeFetch(() => json(400, { error: { code: 'BAD_REQUEST_ERROR', description: 'The amount must be atleast INR 1.00' } })).f,
  });
  const e1 = await assertRejects(() => bad.createOrder({ amountPaise: 0, receipt: 'r', notes: {} }), GatewayError);
  assertEquals([e1.status, e1.code], [400, 'BAD_REQUEST_ERROR']);

  const html = createRazorpay({ keyId: 'k', keySecret: 's', fetch: fakeFetch(() => new Response('<html>502</html>', { status: 502 })).f });
  const e2 = await assertRejects(() => html.fetchPayment('pay_P1234567'), GatewayError);
  assertEquals([e2.status, e2.code], [502, 'http_error']);

  const down = createRazorpay({ keyId: 'k', keySecret: 's', fetch: () => Promise.reject(new TypeError('connection reset')) });
  const e3 = await assertRejects(() => down.fetchPayment('pay_P1234567'), GatewayError);
  assertEquals([e3.status, e3.code], [0, 'network']);
});
