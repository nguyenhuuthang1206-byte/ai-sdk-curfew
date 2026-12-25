import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequired } from "@x402/core/types";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { Budget, type LedgerEntry } from "./budget.js";

export const BASE = "eip155:8453";
export const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** The Base wallet Blockchain IQ publishes in its catalogue. Payments to any other address are refused. */
export const BIQ_PAY_TO = "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";

/** Anything that can sign EIP-712: a viem local account, or a wallet that never shows you its key. */
export type Signer = {
  readonly address: `0x${string}`;
  signTypedData(message: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: string;
    message: Record<string, unknown>;
  }): Promise<`0x${string}`>;
};

export type Receipt = { transaction: string; payer?: string; network: string; amount: bigint };
export type Paid<T> = { body: T; receipt: Receipt };

/** Refused before signing. Nothing was spent. */
export class PaymentRefused extends Error {
  override name = "PaymentRefused";
}
/** Signed and sent, but no usable answer. The money may be gone. */
export class PaymentUnknown extends Error {
  override name = "PaymentUnknown";
}

export type ClientOptions = {
  signer: Signer;
  budget: Budget;
  /** Hard price cap for one call, in atomic USDC. */
  maxPerCall: bigint;
  baseUrl: string;
  payTo: string;
  fetch: typeof fetch;
  timeoutMs: number;
  retryDelayMs: number;
  now: () => number;
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export class BiqClient {
  private readonly http: x402HTTPClient;

  constructor(private readonly o: ClientOptions) {
    this.http = new x402HTTPClient(new x402Client().register(BASE, new ExactEvmScheme(o.signer)));
  }

  async buy<T>(resource: string): Promise<Paid<T>> {
    const url = new URL(resource, this.o.baseUrl).toString();
    const quote = await this.send(url);
    if (quote.status !== 402) {
      throw new PaymentRefused(`expected HTTP 402 with a price, got ${quote.status}`);
    }

    let terms: PaymentRequired;
    try {
      terms = this.http.getPaymentRequiredResponse((h) => quote.headers.get(h));
    } catch (cause) {
      throw new PaymentRefused("the 402 response carries no readable payment terms", { cause });
    }

    const { offer, amount } = this.check(terms, url);
    const release = this.o.budget.reserve(amount);
    try {
      // The signed authorization has one nonce, so it can settle once at most.
      // Retries resend these exact headers and never sign a second payment.
      const payload = await this.http.createPaymentPayload({ ...terms, accepts: [offer] });
      return await this.settle<T>(url, resource, amount, this.http.encodePaymentSignatureHeader(payload));
    } finally {
      release();
    }
  }

  private check(terms: PaymentRequired, url: string) {
    if (terms.resource?.url && terms.resource.url.split("?")[0] !== url.split("?")[0]) {
      throw new PaymentRefused(`payment terms are for another resource: ${terms.resource.url}`);
    }
    const offer = terms.accepts.find(
      (a) => a.scheme === "exact" && a.network === BASE && same(a.asset, USDC_BASE),
    );
    if (!offer) throw new PaymentRefused("no USDC on Base offer in the payment terms");
    if (!same(offer.payTo, this.o.payTo)) {
      throw new PaymentRefused(`unexpected payee ${offer.payTo}`);
    }
    if (!/^[1-9]\d*$/.test(offer.amount)) throw new PaymentRefused(`invalid price ${offer.amount}`);
    const amount = BigInt(offer.amount);
    if (amount > this.o.maxPerCall) {
      throw new PaymentRefused(`price ${amount} is above the per-call cap ${this.o.maxPerCall} (atomic USDC)`);
    }
    return { offer, amount };
  }

  private async settle<T>(
    url: string,
    resource: string,
    amount: bigint,
    headers: Record<string, string>,
  ): Promise<Paid<T>> {
    let failure = "no response";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, this.o.retryDelayMs));
      let res: Response;
      let text: string;
      try {
        res = await this.send(url, headers);
        text = await res.text();
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        continue;
      }

      const receipt = this.receipt(res, amount);
      if (receipt) {
        this.record(resource, amount, "settled", receipt);
        if (!res.ok) throw new PaymentUnknown(`paid in ${receipt.transaction}, but the seller answered ${res.status}`);
        try {
          return { body: JSON.parse(text) as T, receipt };
        } catch {
          throw new PaymentUnknown(`paid in ${receipt.transaction}, but the body is not JSON`);
        }
      }
      // A 402 on the first try means the seller rejected the payment. After a
      // lost response it can also mean "nonce already used", so stay careful.
      if (res.status === 402 && attempt === 0) {
        throw new PaymentRefused("the seller rejected the payment (check the wallet's USDC balance on Base)");
      }
      failure = `HTTP ${res.status} without a settlement receipt`;
    }
    this.record(resource, amount, "unknown");
    throw new PaymentUnknown(`payment sent, outcome unknown: ${failure}`);
  }

  private receipt(res: Response, amount: bigint): Receipt | undefined {
    try {
      const r = this.http.getPaymentSettleResponse((h) => res.headers.get(h));
      if (!r.success || !r.transaction) return undefined;
      return { transaction: r.transaction, payer: r.payer, network: r.network, amount };
    } catch {
      return undefined;
    }
  }

  private record(resource: string, amount: bigint, status: LedgerEntry["status"], r?: Receipt) {
    this.o.budget.record({
      at: new Date(this.o.now()).toISOString(),
      resource,
      amount: amount.toString(),
      status,
      ...(r && { transaction: r.transaction, payer: r.payer }),
    });
  }

  private send(url: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.o.fetch(url, {
      headers: { accept: "application/json", ...headers },
      redirect: "error",
      signal: AbortSignal.timeout(this.o.timeoutMs),
    });
  }
}
