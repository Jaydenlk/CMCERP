export interface ResendSendParams {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

export interface ResendSendResult {
  readonly id: string;
}

export interface ResendMailClient {
  send(params: ResendSendParams): Promise<ResendSendResult>;
}
