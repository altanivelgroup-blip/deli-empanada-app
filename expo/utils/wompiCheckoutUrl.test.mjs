import { describe, expect, test } from 'bun:test';
import { buildWompiCheckoutUrl, createPaymentReference } from './wompiCheckoutUrl.ts';

describe('buildWompiCheckoutUrl', () => {
  test('keeps literal colons and includes the server signature', () => {
    const url = buildWompiCheckoutUrl({
      publicKey: 'pub_test_abc',
      amountInCents: 1500000,
      currency: 'COP',
      reference: 'DE1765330000000123456',
      redirectUrl: 'https://deliempanada.com/confirmation',
      signature: 'a'.repeat(64),
      customerName: ' Cliente Prueba ',
      customerPhone: '300 123 4567',
    });
    expect(url.startsWith('https://checkout.wompi.co/p/?')).toBe(true);
    expect(url).toContain('public-key=pub_test_abc');
    expect(url).toContain('amount-in-cents=1500000');
    expect(url).toContain('currency=COP');
    expect(url).toContain('reference=DE1765330000000123456');
    expect(url).toContain('redirect-url=https%3A%2F%2Fdeliempanada.com%2Fconfirmation');
    expect(url).toContain(`signature:integrity=${'a'.repeat(64)}`);
    expect(url).toContain('customer-data:full-name=Cliente%20Prueba');
    expect(url).toContain('customer-data:phone-number=%2B573001234567');
    expect(url).toContain('customer-data:phone-number-prefix=%2B57');
  });

  test('never sends the phone number as the customer ID document (CC)', () => {
    const url = buildWompiCheckoutUrl({
      publicKey: 'pub_test_abc', amountInCents: 1500000, currency: 'COP', reference: 'DE1765330000000123456',
      redirectUrl: 'https://x.co', signature: 'c'.repeat(64), customerName: 'Cliente', customerPhone: '300 123 4567',
    });
    expect(url).not.toContain('legal-id');
    expect(url).not.toContain('legal-id-type');
    expect(url).not.toContain('=CC');
    expect(url).not.toContain('legal-id=3001234567');
    expect(url).toContain('customer-data:phone-number=%2B573001234567');
    expect(url).toContain('customer-data:phone-number-prefix=%2B57');
  });

  test('omits empty customer data', () => {
    const url = buildWompiCheckoutUrl({
      publicKey: 'pub_test_abc', amountInCents: 1, currency: 'COP', reference: 'DE123456',
      redirectUrl: 'https://x.co', signature: 'b'.repeat(64), customerName: '  ', customerPhone: '',
    });
    expect(url).not.toContain('customer-data');
  });
});

describe('createPaymentReference', () => {
  test('is DE + timestamp + 6 digits and matches the server pattern', () => {
    const ref = createPaymentReference(1765330000000, () => 0.0123);
    expect(ref).toBe('DE1765330000000012300');
    expect(/^DE[0-9A-Za-z_-]{6,60}$/.test(ref)).toBe(true);
  });
});
