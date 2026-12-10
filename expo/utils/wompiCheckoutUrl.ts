export interface WompiCheckoutParams {
  publicKey: string;
  amountInCents: number;
  currency: string;
  reference: string;
  redirectUrl: string;
  signature: string;
  customerName?: string;
  customerPhone?: string;
}

/** Unique payment reference for one checkout attempt. */
export function createPaymentReference(now: number = Date.now(), random: () => number = Math.random): string {
  const suffix = Math.floor(random() * 1_000_000).toString().padStart(6, '0');
  return `DE${now}${suffix}`;
}

/**
 * Builds the Wompi Web Checkout URL. Built by hand because Wompi needs literal colons
 * in parameter names such as "signature:integrity".
 */
export function buildWompiCheckoutUrl(params: WompiCheckoutParams): string {
  const urlParams: string[] = [
    `public-key=${encodeURIComponent(params.publicKey)}`,
    `amount-in-cents=${encodeURIComponent(String(params.amountInCents))}`,
    `currency=${encodeURIComponent(params.currency)}`,
    `reference=${encodeURIComponent(params.reference)}`,
    `redirect-url=${encodeURIComponent(params.redirectUrl)}`,
    `signature:integrity=${encodeURIComponent(params.signature)}`,
  ];

  const name = params.customerName?.trim();
  if (name) {
    urlParams.push(`customer-data:full-name=${encodeURIComponent(name)}`);
  }

  const phone = params.customerPhone?.trim();
  if (phone) {
    const cleanPhone = phone.replace(/\D/g, '');
    urlParams.push(`customer-data:phone-number=${encodeURIComponent(`+57${cleanPhone}`)}`);
    urlParams.push(`customer-data:phone-number-prefix=${encodeURIComponent('+57')}`);
    urlParams.push(`customer-data:legal-id=${encodeURIComponent(cleanPhone)}`);
    urlParams.push(`customer-data:legal-id-type=${encodeURIComponent('CC')}`);
  }

  return `https://checkout.wompi.co/p/?${urlParams.join('&')}`;
}
