import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { test } from 'vitest';
import { locationProviders, pinelabs, type LocationPaymentKeys } from './online-payment-providers';

// Fake keys only: no call leaves the test, fetch answers from `answer`. The keys are the
// location's own: there is no shared server account (the user, 2026-12-16).
const noKeys = {
  payuClientId: null,
  payuClientSecret: null,
  payuMerchantId: null,
  razorpayKeyId: null,
  razorpayKeySecret: null,
};
const razorpaySite = {
  ...noKeys,
  onlinePaymentOption: 'RAZORPAY' as const,
  razorpayKeyId: 'rzp_test_fake',
  razorpayKeySecret: 'fake-secret',
};
/** PayU: the merchant key and salt sign each call (no sign-in step). */
const payuSite = {
  ...noKeys,
  onlinePaymentOption: 'PAYU' as const,
  payuClientId: 'merchant-key',
  payuClientSecret: 'merchant-salt',
};
/** The server's part: the email PayU puts on links, and its test service for the live one. */
const payuUrl = 'https://payu.example.test/merchant/postservice.php?form=2';
const server = new ConfigService({
  PAYU_INVOICE_EMAIL: 'payments@example.test',
  PAYU_POSTSERVICE_URL: payuUrl,
});

interface Call {
  body: string;
  headers: Record<string, string>;
  method: string;
  url: string;
}

let calls: Call[] = [];
let answer: (url: string) => Response | null = () => Response.json({});

globalThis.fetch = ((url: string, init: RequestInit = {}) => {
  calls.push({
    body: (init.body as string | undefined) ?? '',
    headers: (init.headers ?? {}) as Record<string, string>,
    method: init.method ?? 'GET',
    url,
  });
  const response = answer(url);
  // null stands for the provider not answering at all.
  return response ? Promise.resolve(response) : Promise.reject(new Error('timed out'));
}) as typeof fetch;

function provider(name: 'PAYU' | 'RAZORPAY') {
  calls = [];
  return locationProviders(server, name === 'PAYU' ? payuSite : razorpaySite).get(name)!;
}

test('a new link without a url or id is refused, not saved as "undefined"', async () => {
  answer = () => Response.json({ id: 'plink_1' });
  await assert.rejects(
    provider('RAZORPAY').create({ amount: 10, description: 'x', reference: 'y' }),
    (error: unknown) =>
      error instanceof BadGatewayException &&
      /Razorpay did not send a payment link/.test(error.message),
  );

  answer = () => Response.json({ Status: 'Success' });
  await assert.rejects(
    provider('PAYU').create({ amount: 10, description: 'x', reference: 'y' }),
    BadGatewayException,
  );
});

test('a link that is not https is refused: the guest’s phone is sent to it', async () => {
  for (const url of [
    'javascript:alert(1)',
    'http://rzp.io/i/abc',
    'data:text/html,x',
    '//rzp.io',
  ]) {
    answer = () => Response.json({ id: 'plink_1', short_url: url });
    await assert.rejects(
      provider('RAZORPAY').create({ amount: 10, description: 'x', reference: 'y' }),
      (error: unknown) =>
        error instanceof BadGatewayException &&
        /Razorpay did not send a payment link/.test(error.message),
      url,
    );
  }
  answer = () => Response.json({ Status: 'Success', URL: 'javascript:alert(1)' });
  await assert.rejects(
    provider('PAYU').create({ amount: 10, description: 'x', reference: 'y' }),
    BadGatewayException,
  );
});

/** PayU's key-and-salt API answers by command: the one in the last request's form. */
const invoiceAnswer =
  (
    verifyStatus = 'pending',
    create: unknown = { Status: 'Success', URL: 'https://secure.payu.example/i/1' },
  ) =>
  () => {
    const command = new URLSearchParams(calls.at(-1)!.body).get('command');
    const txnid = new URLSearchParams(calls.at(-1)!.body).get('var1') ?? '';
    if (command === 'create_invoice') return Response.json(create);
    if (command === 'verify_payment') {
      return Response.json({
        msg: '1 out of 1 Transactions Fetched Successfully',
        status: 1,
        transaction_details: { [txnid]: { mihpayid: '403993715', status: verifyStatus } },
      });
    }
    return Response.json({ msg: 'Invoice expired', status: 1 });
  };

test('PayU with the merchant key and salt: a signed invoice link, read and expired', async () => {
  calls = [];
  const payu = provider('PAYU');
  answer = invoiceAnswer();

  const link = await payu.create({
    amount: 250.5,
    customer: { mobile: '9876543210', name: 'Asha Rao' },
    description: 'Cafe · Till 1',
    reference: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9',
  });
  assert.equal(link.paymentUrl, 'https://secure.payu.example/i/1');
  // PayU's order number: short and plain, from the payment's own id.
  assert.equal(link.providerRef, 'fnb1b2c3d4e5f6047188293a4');

  const [create] = calls;
  const form = new URLSearchParams(create!.body);
  assert.equal(create!.url, payuUrl);
  assert.equal(create!.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(form.get('key'), 'merchant-key');
  assert.equal(form.get('command'), 'create_invoice');
  // Signed: sha512(key|command|var1|salt).
  assert.equal(
    form.get('hash'),
    createHash('sha512')
      .update(['merchant-key', 'create_invoice', form.get('var1'), 'merchant-salt'].join('|'))
      .digest('hex'),
  );
  assert.deepEqual(JSON.parse(form.get('var1')!), {
    amount: '250.50',
    email: 'payments@example.test',
    firstname: 'Asha Rao',
    phone: '9876543210',
    productinfo: 'Cafe · Till 1',
    send_email_now: '0',
    send_sms: '0',
    txnid: 'fnb1b2c3d4e5f6047188293a4',
    validation_period: 1,
  });

  assert.deepEqual(await payu.read(link.providerRef), {
    closed: false,
    paid: false,
    reference: null,
  });
  answer = invoiceAnswer('success');
  assert.deepEqual(await payu.read(link.providerRef), {
    closed: false,
    paid: true,
    reference: '403993715',
  });

  await payu.cancel(link.providerRef, 250.5);
  const expire = new URLSearchParams(calls.at(-1)!.body);
  assert.deepEqual(
    [expire.get('command'), expire.get('var1')],
    ['expire_invoice', link.providerRef],
  );
});

test('a PayU link paid on the guest’s own phone sends them back to their order page', async () => {
  // The user, 2026-12-09: after paying, the guest was left on PayU's own page.
  calls = [];
  const payu = provider('PAYU');
  answer = invoiceAnswer();
  const returnUrl = 'https://fnb.example.test/fandb/order/r-1?token=t&order=o-1&key=k';

  const sent = (at: number) =>
    JSON.parse(new URLSearchParams(calls[at]!.body).get('var1')!) as Record<string, unknown>;

  await payu.create({ amount: 10, description: 'Cafe', reference: 'ref-1', returnUrl });
  // PayU posts the guest back: the same page, paid or not (the page asks the server).
  assert.deepEqual([sent(0).surl, sent(0).furl], [returnUrl, returnUrl]);

  // A till's link (no page to go back to) sends none.
  await payu.create({ amount: 10, description: 'Cafe', reference: 'ref-2' });
  assert.ok(!('surl' in sent(1)) && !('furl' in sent(1)));

  // PayU's firewall answers 403 to a request naming a raw AWS address (2026-12-29): left out.
  await payu.create({
    amount: 10,
    description: 'Cafe',
    reference: 'ref-3',
    returnUrl: 'https://k8s-x-1.ap-south-1.elb.amazonaws.com/fandb/order/r-1?token=t',
  });
  assert.ok(!('surl' in sent(2)) && !('furl' in sent(2)));
});

test("PayU's reason for refusing a link reaches the cashier", async () => {
  calls = [];
  const payu = provider('PAYU');
  answer = invoiceAnswer('pending', 'Invalid email.');

  await assert.rejects(
    payu.create({ amount: 10, description: 'x', reference: 'y' }),
    (error: unknown) =>
      error instanceof BadGatewayException && /PayU refused it: Invalid email./.test(error.message),
  );
});

test('Razorpay is asked for a link in paise, with Basic auth from the key id and secret', async () => {
  const razorpay = provider('RAZORPAY');
  answer = () => Response.json({ id: 'plink_1', short_url: 'https://rzp.io/i/abc' });

  const link = await razorpay.create({
    amount: 123.45,
    description: 'Cafe · Till 1',
    reference: 'pay-1',
  });

  assert.deepEqual(link, { paymentUrl: 'https://rzp.io/i/abc', providerRef: 'plink_1' });
  const [call] = calls;
  assert.equal(call!.url, 'https://api.razorpay.com/v1/payment_links');
  assert.equal(call!.method, 'POST');
  assert.equal(
    call!.headers.authorization,
    `Basic ${Buffer.from('rzp_test_fake:fake-secret').toString('base64')}`,
  );
  assert.deepEqual(JSON.parse(call!.body), {
    amount: 12345,
    currency: 'INR',
    description: 'Cafe · Till 1',
    reference_id: 'pay-1',
  });
});

test('Razorpay gets the payer’s name and phone, and is told not to message them', async () => {
  const razorpay = provider('RAZORPAY');
  answer = () => Response.json({ id: 'plink_2', short_url: 'https://rzp.io/i/def' });

  await razorpay.create({
    amount: 50,
    customer: { mobile: '9876543210', name: 'Asha Verma' },
    description: 'Cafe · Till 1',
    reference: 'pay-2',
  });

  const body = JSON.parse(calls[0]!.body) as Record<string, unknown>;
  assert.deepEqual(body.customer, { contact: '+919876543210', name: 'Asha Verma' });
  // The guest pays from the till's QR or their own phone: Razorpay sends them nothing.
  assert.deepEqual(body.notify, { email: false, sms: false });
});

test('a Razorpay link reads as paid, closed or still open from its status', async () => {
  const razorpay = provider('RAZORPAY');

  answer = () => Response.json({ payments: [{ payment_id: 'pay_XYZ' }], status: 'paid' });
  assert.deepEqual(await razorpay.read('plink_1'), {
    closed: false,
    paid: true,
    reference: 'pay_XYZ',
  });
  assert.equal(calls[0]!.url, 'https://api.razorpay.com/v1/payment_links/plink_1');

  for (const status of ['cancelled', 'expired']) {
    answer = () => Response.json({ status });
    assert.deepEqual(await razorpay.read('plink_1'), {
      closed: true,
      paid: false,
      reference: null,
    });
  }

  answer = () => Response.json({ status: 'created' });
  assert.deepEqual(await razorpay.read('plink_1'), { closed: false, paid: false, reference: null });

  await razorpay.cancel('plink_1', 10);
  const last = calls.at(-1)!;
  assert.equal(last.url, 'https://api.razorpay.com/v1/payment_links/plink_1/cancel');
  assert.equal(last.method, 'POST');
});

test('a phone checkout opens a Razorpay order (no link page), and offers its public key', async () => {
  const razorpay = provider('RAZORPAY');
  answer = () => Response.json({ id: 'order_9', status: 'created' });

  const opened = await razorpay.create({
    amount: 120,
    customer: { mobile: '9876543210', name: 'Asha' },
    description: 'Ppg Main Restaurant · Counter 1',
    embedded: true,
    reference: 'pay-1',
  });

  assert.deepEqual(opened, { paymentUrl: '', providerRef: 'order_9' });
  assert.equal(calls[0]!.url, 'https://api.razorpay.com/v1/orders');
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    amount: 12000,
    currency: 'INR',
    notes: { description: 'Ppg Main Restaurant · Counter 1' },
    receipt: 'pay-1',
  });
  // The key id goes to the guest's browser for Razorpay's checkout; the secret never does.
  assert.equal(razorpay.publicKey, 'rzp_test_fake');

  answer = () => Response.json({ status: 'created' });
  await assert.rejects(
    razorpay.create({ amount: 1, description: 'x', embedded: true, reference: 'y' }),
    BadGatewayException,
  );
});

test('a Razorpay order is paid only once Razorpay holds a captured payment; an authorised one is captured', async () => {
  const razorpay = provider('RAZORPAY');
  const payments = (items: object[]) => () => Response.json({ items });

  answer = payments([]);
  assert.deepEqual(await razorpay.read('order_9'), { closed: false, paid: false, reference: null });
  assert.equal(calls[0]!.url, 'https://api.razorpay.com/v1/orders/order_9/payments');

  answer = payments([
    { id: 'pay_x', status: 'failed' },
    { id: 'pay_y', status: 'captured' },
  ]);
  assert.deepEqual(await razorpay.read('order_9'), {
    closed: false,
    paid: true,
    reference: 'pay_y',
  });

  calls = [];
  answer = (url) =>
    url.endsWith('/capture')
      ? Response.json({ id: 'pay_z', status: 'captured' })
      : Response.json({ items: [{ amount: 12000, id: 'pay_z', status: 'authorized' }] });
  assert.deepEqual(await razorpay.read('order_9'), {
    closed: false,
    paid: true,
    reference: 'pay_z',
  });
  assert.equal(calls[1]!.url, 'https://api.razorpay.com/v1/payments/pay_z/capture');
  assert.deepEqual(JSON.parse(calls[1]!.body), { amount: 12000, currency: 'INR' });

  // An order has no cancel at Razorpay: letting it go asks nothing of Razorpay.
  calls = [];
  await razorpay.cancel('order_9', 120);
  assert.equal(calls.length, 0);
});

test('a refusal passes on the provider’s reason; no answer at all is a service outage', async () => {
  const razorpay = provider('RAZORPAY');

  answer = () =>
    Response.json({ error: { description: 'Authentication failed' } }, { status: 401 });
  await assert.rejects(
    razorpay.read('plink_1'),
    (error: unknown) =>
      error instanceof BadGatewayException &&
      error.message === 'Razorpay refused it: Authentication failed',
  );

  // A body that is not JSON still names the HTTP status.
  answer = () => new Response('<html>Bad gateway</html>', { status: 502 });
  await assert.rejects(
    razorpay.read('plink_1'),
    (error: unknown) => error instanceof BadGatewayException && /HTTP 502/.test(error.message),
  );

  answer = () => null;
  await assert.rejects(
    razorpay.create({ amount: 10, description: 'x', reference: 'y' }),
    (error: unknown) =>
      error instanceof ServiceUnavailableException && /Razorpay did not answer/.test(error.message),
  );
});

// Pine Labs Plutus Cloud: the till's card machine takes the payment. Fake machine, fake base url.
const machine = {
  imei: 'TEST-IMEI',
  merchantId: '29610',
  merchantStorePosCode: '1221258437',
  securityToken: 'fake-token',
};
const plutus = () => {
  calls = [];
  return pinelabs('https://plutus.example.test/V1', machine);
};
const sent = (index = 0) => JSON.parse(calls[index]!.body) as Record<string, unknown>;

test('Pine Labs: a payment goes to the machine in paise, for cards, under a short bill number', async () => {
  answer = () =>
    Response.json({
      ResponseCode: 0,
      ResponseMessage: 'APPROVED',
      PlutusTransactionReferenceID: 823486,
    });

  const started = await plutus().create({
    amount: 105.5,
    description: 'Cafe · Till 1',
    reference: '0f8e2c1a-9b7d-4e6f-a1b2-c3d4e5f60718',
  });

  assert.deepEqual(started, { paymentUrl: '', providerRef: '823486' });
  assert.equal(calls[0]!.url, 'https://plutus.example.test/V1/UploadBilledTransaction');
  assert.deepEqual(sent(), {
    AllowedPaymentMode: '1',
    Amount: 10550,
    AutoCancelDurationInMinutes: 3,
    IMEI: 'TEST-IMEI',
    MerchantID: '29610',
    MerchantStorePosCode: '1221258437',
    SecurityToken: 'fake-token',
    SequenceNumber: 1,
    TransactionNumber: '0f8e2c1a9b7d4e6fa1b2',
    UserID: '',
  });
});

// Smart's machine with zero-click on still waited for its PTRN (2026-12-14): Plutus pushes a bill
// to a terminal only when the upload names it by Client ID and Store ID, which is the start of its POS code (2026-12-29).
test('Pine Labs: a machine with its Client ID gets the bill pushed, and its cancel too', async () => {
  answer = () =>
    Response.json({
      ResponseCode: 0,
      ResponseMessage: 'APPROVED',
      PlutusTransactionReferenceID: 9,
    });
  const provider = pinelabs('https://plutus.example.test/V1', {
    ...machine,
    clientId: '4296453',
    merchantStorePosCode: '1501344453',
  });
  calls = [];

  await provider.create({ amount: 1, description: 'x', reference: 'y' });
  assert.equal(sent().ClientId, '4296453');
  assert.equal(sent().StoreId, '1501344');

  await provider.cancel('9', 1);
  assert.equal(sent(1).ClientId, '4296453');
  assert.equal(sent(1).StoreId, '1501344');

  // A POS code of another shape says nothing about the store: none is guessed.
  calls = [];
  await pinelabs('https://plutus.example.test/V1', {
    ...machine,
    clientId: '4296453',
    merchantStorePosCode: '1501',
  }).create({ amount: 1, description: 'x', reference: 'y' });
  assert.equal(sent().ClientId, '4296453');
  assert.equal('StoreId' in sent(), false);

  // Without them the bill still uploads, for the cashier to fetch by its PTRN.
  calls = [];
  await plutus().create({ amount: 1, description: 'x', reference: 'y' });
  assert.equal('ClientId' in sent(), false);
  assert.equal('StoreId' in sent(), false);
});

test('Pine Labs: a refused upload passes its message on and saves nothing', async () => {
  answer = () =>
    Response.json({
      ResponseCode: 1,
      ResponseMessage: 'INVALID IMEI',
      PlutusTransactionReferenceID: -1,
    });

  await assert.rejects(
    plutus().create({ amount: 10, description: 'x', reference: 'y' }),
    (error: unknown) =>
      error instanceof BadGatewayException &&
      /Pine Labs refused it: INVALID IMEI/.test(error.message),
  );

  answer = () => null;
  await assert.rejects(
    plutus().create({ amount: 10, description: 'x', reference: 'y' }),
    (error: unknown) =>
      error instanceof ServiceUnavailableException &&
      /Pine Labs did not answer/.test(error.message),
  );
});

test('Pine Labs: the status settles as paid, closed, or still waiting on the machine', async () => {
  const status = (body: Record<string, unknown>) => {
    answer = () => Response.json(body);
    return plutus().read('823486');
  };

  assert.deepEqual(
    await status({
      ResponseCode: 0,
      ResponseMessage: 'TXN APPROVED',
      TransactionData: [
        { Tag: 'TID', Value: '12345678' },
        { Tag: 'ApprovalCode', Value: '00A1B2' },
        { Tag: 'RRN', Value: '530112345678' },
      ],
    }),
    { closed: false, paid: true, reference: '530112345678' },
  );
  assert.deepEqual(sent(), { ...pick(machine), PlutusTransactionReferenceID: 823486 });
  // Approved without card data: the Plutus reference stands in for it.
  assert.deepEqual(await status({ ResponseCode: 0, ResponseMessage: 'TXN APPROVED' }), {
    closed: false,
    paid: true,
    reference: '823486',
  });
  // Only an approval is paid: a refusal worded with "APPROVED" in it is not.
  for (const message of ['NOT APPROVED', 'TXN NOT APPROVED', 'APPROVED? NO']) {
    assert.equal((await status({ ResponseCode: 0, ResponseMessage: message })).paid, false);
  }
  assert.equal((await status({ ResponseCode: 0, ResponseMessage: ' approved ' })).paid, true);
  assert.deepEqual(await status({ ResponseCode: 1001, ResponseMessage: 'TXN UPLOADED' }), {
    closed: false,
    paid: false,
    reference: null,
  });
  for (const message of ['TXN CANCELLED', 'TXN DECLINED', 'TXN EXPIRED', 'TRANSACTION FAILED']) {
    assert.equal(
      (await status({ ResponseCode: 1, ResponseMessage: message })).closed,
      true,
      message,
    );
  }
  // An error that says nothing about the payment keeps it waiting: never closed by a hiccup.
  assert.deepEqual(await status({ ResponseCode: 1, ResponseMessage: 'ERROR' }), {
    closed: false,
    paid: false,
    reference: null,
  });
});

test('Pine Labs: cancelling clears the machine, unless the guest has just paid', async () => {
  answer = () => Response.json({ ResponseCode: 0, ResponseMessage: 'APPROVED' });
  const provider = plutus();
  await provider.cancel('823486', 105.5);
  assert.equal(calls[0]!.url, 'https://plutus.example.test/V1/CancelTransaction');
  assert.equal(sent().PlutusTransactionReferenceID, 823486);
  assert.equal(sent().Amount, 10550);
  assert.equal(sent().TakeToHomeScreen, true);

  // Refused because it went through: the cancel fails so the payment is read as paid.
  answer = (url) =>
    url.endsWith('/CancelTransaction')
      ? Response.json({ ResponseCode: 1, ResponseMessage: 'TXN ALREADY APPROVED' })
      : Response.json({ ResponseCode: 0, ResponseMessage: 'TXN APPROVED' });
  await assert.rejects(plutus().cancel('823486', 10), BadGatewayException);

  // Refused because there is nothing left on the machine: it is gone either way.
  answer = (url) =>
    url.endsWith('/CancelTransaction')
      ? Response.json({ ResponseCode: 1, ResponseMessage: 'TRANSACTION NOT FOUND' })
      : Response.json({ ResponseCode: 1, ResponseMessage: 'TXN CANCELLED' });
  await plutus().cancel('823486', 10);
});

function pick(settings: typeof machine) {
  return {
    IMEI: settings.imei,
    MerchantID: settings.merchantId,
    MerchantStorePosCode: settings.merchantStorePosCode,
    SecurityToken: settings.securityToken,
  };
}

test('a location offers only the gateway it picked, on its own keys; without them it says what is missing', async () => {
  const offered = (location: Parameters<typeof locationProviders>[1]) => [
    ...locationProviders(server, location).keys(),
  ];

  assert.deepEqual(offered({ ...noKeys, onlinePaymentOption: 'NONE' }), []);
  assert.deepEqual(offered(razorpaySite), ['RAZORPAY']);
  assert.deepEqual(offered(payuSite), ['PAYU']);

  // Picked without its keys: still listed, so the till says why, but nothing goes to any account,
  // not even one whose keys the server holds (the user, 2026-12-16: no shared account).
  const serverKeys = new ConfigService({
    PAYU_INVOICE_EMAIL: 'fnb@example.test',
    PAYU_KEY: 'server-key',
    PAYU_SALT: 'server-salt',
    RAZORPAY_KEY_ID: 'rzp_live_server',
    RAZORPAY_KEY_SECRET: 'server-secret',
  });
  const refused = async (
    location: LocationPaymentKeys & { onlinePaymentOption: 'PAYU' | 'RAZORPAY' },
    config: ConfigService,
    message: RegExp,
  ) => {
    calls = [];
    const gateway = locationProviders(config, location).get(location.onlinePaymentOption)!;
    assert.match(gateway.setupMissing ?? '', message);
    for (const attempt of [
      () => gateway.create({ amount: 1, description: 'x', reference: 'y' }),
      () => gateway.read('ref-1'),
      () => gateway.cancel('ref-1', 1),
      () => gateway.refund!({ amount: 1, key: 'k-1', paymentId: 'p-1' }),
    ]) {
      await assert.rejects(
        attempt(),
        (error: unknown) => error instanceof BadRequestException && message.test(error.message),
      );
    }
    assert.deepEqual(calls, []);
  };
  const razorpayMissing =
    /^Razorpay is not set up for this location: its Razorpay key ID and key secret are not saved\./;
  await refused({ ...razorpaySite, razorpayKeySecret: null }, serverKeys, razorpayMissing);
  await refused({ ...razorpaySite, razorpayKeyId: '  ' }, serverKeys, razorpayMissing);
  await refused(
    { ...payuSite, payuClientSecret: null },
    serverKeys,
    /^PayU is not set up for this location: its PayU key and salt are not saved\./,
  );
  // PayU puts an email on every link: the server's, here not set.
  await refused(
    payuSite,
    new ConfigService({}),
    /^PayU is not set up on this server: it has no email for PayU's links\./,
  );

  // Its own Razorpay keys are the ones used.
  calls = [];
  answer = () => Response.json({ id: 'plink_1', short_url: 'https://rzp.io/i/abc' });
  await locationProviders(server, {
    ...noKeys,
    onlinePaymentOption: 'RAZORPAY',
    razorpayKeyId: 'rzp_live_site',
    razorpayKeySecret: 'site-secret',
  })
    .get('RAZORPAY')!
    .create({ amount: 1, description: 'x', reference: 'y' });
  assert.equal(
    calls[0]!.headers.authorization,
    `Basic ${Buffer.from('rzp_live_site:site-secret').toString('base64')}`,
  );

  // Its own PayU account is the merchant key and salt PayU gives a business (2026-12-09: Smart's
  // were sent as an OAuth client and PayU answered 401). Each call is signed with them, on PayU's
  // live invoice service unless the server names another; the MID is not needed.
  calls = [];
  answer = () => Response.json({ URL: 'https://payu.example.test/invoice/1' });
  const withEmail = new ConfigService({ PAYU_INVOICE_EMAIL: 'fnb@example.test' });
  const smart = {
    ...noKeys,
    onlinePaymentOption: 'PAYU' as const,
    payuClientId: 'abc123',
    payuClientSecret: 'site-salt',
    payuMerchantId: '12345678',
  };
  await locationProviders(withEmail, smart)
    .get('PAYU')!
    .create({ amount: 1, description: 'x', reference: 'y' });
  const signed = new URLSearchParams(calls[0]!.body);
  assert.equal(calls[0]!.url, 'https://info.payu.in/merchant/postservice.php?form=2');
  assert.equal(signed.get('key'), 'abc123');
  assert.equal(signed.get('command'), 'create_invoice');
  assert.equal(
    signed.get('hash'),
    createHash('sha512')
      .update(['abc123', 'create_invoice', signed.get('var1'), 'site-salt'].join('|'))
      .digest('hex'),
  );
  assert.match(signed.get('var1')!, /"email":"fnb@example.test"/);

  // No PayU email on the server (AWS, 2026-12-29: every guest was refused): the portal's own sender.
  calls = [];
  const senderOnly = new ConfigService({ MAIL_SENDER: 'portal@example.test' });
  await locationProviders(senderOnly, { ...smart, payuClientId: 'def456' })
    .get('PAYU')!
    .create({ amount: 1, description: 'x', reference: 'y' });
  assert.match(new URLSearchParams(calls[0]!.body).get('var1')!, /"email":"portal@example.test"/);
});

// Refund button on Orders & reports (the user, 2026-12-09): the gateway sends it back, no webhook.
test('Razorpay refunds the payment in paise, and the same refund asked twice is one refund', async () => {
  const razorpay = provider('RAZORPAY');
  answer = () => Response.json({ id: 'rfnd_1', status: 'processed' });

  const refundId = await razorpay.refund!({
    amount: 58.5,
    key: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', // gitleaks:allow
    paymentId: 'pay_9',
  });

  assert.equal(refundId, 'rfnd_1');
  const [call] = calls;
  assert.equal(call!.url, 'https://api.razorpay.com/v1/payments/pay_9/refund');
  assert.equal(call!.method, 'POST');
  assert.equal(call!.headers['x-refund-idempotency'], '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9');
  assert.deepEqual(JSON.parse(call!.body), {
    amount: 5850,
    receipt: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9',
  });

  // A failed refund, or one Razorpay refuses, is not a refund.
  answer = () => Response.json({ id: 'rfnd_2', status: 'failed' });
  await assert.rejects(
    razorpay.refund!({ amount: 58.5, key: 'k-1234567890', paymentId: 'pay_9' }), // gitleaks:allow
    (error: unknown) =>
      error instanceof BadGatewayException && /Razorpay did not refund it/.test(error.message),
  );
  answer = () =>
    Response.json(
      { error: { description: 'The refund amount provided is greater than amount captured.' } },
      { status: 400 },
    );
  await assert.rejects(
    razorpay.refund!({ amount: 58.5, key: 'k-1234567890', paymentId: 'pay_9' }), // gitleaks:allow
    (error: unknown) =>
      error instanceof BadGatewayException &&
      error.message ===
        'Razorpay refused it: The refund amount provided is greater than amount captured.',
  );
});

test('PayU refunds the payment by its PayU id, under a token of ours PayU takes once', async () => {
  calls = [];
  const payu = provider('PAYU');
  answer = () => Response.json({ msg: 'Refund Request Queued', request_id: '131541', status: 1 });

  const refundId = await payu.refund!({
    amount: 250.5,
    key: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', // gitleaks:allow
    paymentId: '403993715',
  });

  assert.equal(refundId, '131541');
  const form = new URLSearchParams(calls[0]!.body);
  assert.equal(calls[0]!.url, payuUrl);
  assert.deepEqual(
    [form.get('key'), form.get('command'), form.get('var1'), form.get('var3')],
    ['merchant-key', 'cancel_refund_transaction', '403993715', '250.50'],
  );
  // At most 23 characters, from the payment's own id: asked again, PayU refuses the token.
  assert.equal(form.get('var2'), 'rf1b2c3d4e5f6047188293a');
  assert.equal(
    form.get('hash'),
    createHash('sha512')
      .update(['merchant-key', 'cancel_refund_transaction', '403993715', 'merchant-salt'].join('|'))
      .digest('hex'),
  );
  // No webhook: the answer to the call is all there is.
  assert.equal(form.get('var5'), null);

  // PayU says no with status 0 and a message.
  answer = () => Response.json({ msg: 'token already used or request pending', status: 0 });
  await assert.rejects(
    payu.refund!({ amount: 250.5, key: 'k', paymentId: '403993715' }),
    (error: unknown) =>
      error instanceof BadGatewayException &&
      error.message === 'PayU refused it: token already used or request pending',
  );
});
