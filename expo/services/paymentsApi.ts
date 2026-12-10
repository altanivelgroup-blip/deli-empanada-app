export type WompiTransactionStatus = 'APPROVED' | 'PENDING' | 'DECLINED' | 'VOIDED' | 'ERROR';

export class PaymentsApiError extends Error {
  code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const TRANSACTION_STATUSES: WompiTransactionStatus[] = ['APPROVED', 'PENDING', 'DECLINED', 'VOIDED', 'ERROR'];

function baseUrl(): string | undefined {
  const value = process.env.EXPO_PUBLIC_PAYMENTS_API_URL;
  return value ? value.replace(/\/+$/, '') : undefined;
}

export function isPaymentsApiConfigured(): boolean {
  return Boolean(baseUrl());
}

async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = baseUrl();
  if (!base) throw new PaymentsApiError('not_configured');

  let response: Response;
  try {
    response = await fetch(`${base}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new PaymentsApiError('network_error');
  }

  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !data) {
    throw new PaymentsApiError(data?.error ?? `http_${response.status}`);
  }
  return data;
}

export interface SignatureRequest {
  orderId: string;
  reference: string;
  amountInCents: number;
  currency: string;
}

export interface SignatureResponse {
  reference: string;
  amountInCents: number;
  currency: string;
  signature: string;
}

/** Asks the backend to verify the order and sign it. The integrity secret never reaches the app. */
export async function requestWompiSignature(request: SignatureRequest): Promise<SignatureResponse> {
  const data = await post<SignatureResponse>('createWompiSignature', { ...request });
  if (typeof data.signature !== 'string' || data.signature.length !== 64) {
    throw new PaymentsApiError('invalid_response');
  }
  return data;
}

export interface ConfirmResponse {
  transactionStatus: WompiTransactionStatus;
  orderStatus: string;
}

/** Asks the backend to check the transaction with Wompi and update the order. */
export async function confirmWompiPayment(orderId: string, transactionId: string): Promise<ConfirmResponse> {
  const data = await post<ConfirmResponse>('confirmWompiPayment', { orderId, transactionId });
  if (!TRANSACTION_STATUSES.includes(data.transactionStatus)) {
    throw new PaymentsApiError('invalid_response');
  }
  return data;
}

export function paymentErrorMessage(error: unknown): string {
  const code = error instanceof PaymentsApiError ? error.code : 'unknown';
  switch (code) {
    case 'not_configured':
      return 'El pago con tarjeta no está disponible en este momento. Puedes pagar en efectivo.';
    case 'network_error':
      return 'No pudimos conectar con el servidor de pagos. Revisa tu conexión e intenta nuevamente.';
    case 'amount_mismatch':
    case 'unknown_item':
    case 'invalid_quantity':
      return 'El total de tu pedido no coincide con los precios actuales. Revisa tu carrito e intenta nuevamente.';
    default:
      return 'No pudimos preparar tu pago. Por favor intenta nuevamente.';
  }
}
