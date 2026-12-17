import { createHmac, randomUUID } from 'node:crypto';

const DELIVERY_TIMEOUT_MS = 5_000;

export interface WebhookDeliveryOutcome {
  statusCode: number | null;
  response: string | null;
  success: boolean;
}

/** Signs and sends one webhook POST. Shared by the first-attempt dispatcher
 * and the retry sweep so both sign and deliver identically. */
export async function sendWebhookRequest(
  webhook: { url: string; secret: string },
  eventType: string,
  payload: Record<string, unknown>,
): Promise<WebhookDeliveryOutcome> {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', webhook.secret).update(body).digest('hex');

  try {
    const res = await fetch(webhook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Indus-Signature': `sha256=${signature}`,
        'X-Indus-Event': eventType,
        'X-Indus-Delivery': randomUUID(),
      },
      body,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    const statusCode = res.status;
    const response = (await res.text().catch(() => '')).slice(0, 2000);
    return { statusCode, response, success: res.ok };
  } catch (err) {
    const response =
      err instanceof Error ? err.message.slice(0, 2000) : 'Unknown delivery error';
    return { statusCode: null, response, success: false };
  }
}
