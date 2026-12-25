import { appendFileSync, existsSync, readFileSync } from "node:fs";

export type LedgerEntry = {
  at: string;
  resource: string;
  /** Atomic USDC (6 decimals). */
  amount: string;
  /**
   * settled: the seller returned a receipt.
   * unknown: a signed payment was sent and no answer came back, so it may have settled.
   */
  status: "settled" | "unknown";
  transaction?: string;
  payer?: string;
};

export class BudgetError extends Error {
  override name = "BudgetError";
}

/**
 * Daily spend cap. Money is reserved before anything is signed, so parallel
 * calls cannot overshoot the cap together. Unknown outcomes count as spent.
 */
export class Budget {
  readonly entries: LedgerEntry[] = [];
  private reserved = 0n;

  constructor(
    readonly dailyCap: bigint,
    private readonly now: () => number,
    private readonly file?: string,
  ) {
    if (file && existsSync(file)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (line.trim()) this.entries.push(JSON.parse(line) as LedgerEntry);
      }
    }
  }

  /** Spent in the last 24 hours, in atomic USDC. */
  spent(): bigint {
    const since = this.now() - 86_400_000;
    return this.entries
      .filter((e) => Date.parse(e.at) > since)
      .reduce((sum, e) => sum + BigInt(e.amount), 0n);
  }

  reserve(amount: bigint): () => void {
    if (this.spent() + this.reserved + amount > this.dailyCap) {
      throw new BudgetError(
        `daily budget of ${usd(this.dailyCap)} would be exceeded (${usd(this.spent())} spent, next call ${usd(amount)})`,
      );
    }
    this.reserved += amount;
    let open = true;
    return () => {
      if (open) this.reserved -= amount;
      open = false;
    };
  }

  record(entry: LedgerEntry): void {
    this.entries.push(entry);
    if (this.file) appendFileSync(this.file, JSON.stringify(entry) + "\n");
  }
}

export const toAtomic = (dollars: number): bigint => BigInt(Math.round(dollars * 1e6));
export const usd = (atomic: bigint): string => `$${(Number(atomic) / 1e6).toFixed(2)}`;
