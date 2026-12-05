import Database from "better-sqlite3";
import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "./config.js";

/**
 * Local cache only. The truth lives on chain (splits, vault) and on HCS (ledger, decisions); this
 * file just remembers what Lien is working on so loops don't have to re-scan everything.
 */

export type LoanStatus = "awaiting-lock" | "open" | "repaid" | "closed" | "defaulted" | "cancelled";
export type ApplicationStatus = "offered" | "declined" | "pending-owner" | "accepted" | "expired";

export interface BorrowerRow {
  evm: string;
  ens_name: string;
  hedera_account: string;
  split_evm: string;
  split_contract_id: string;
  created_at: number;
}
export interface ApplicationRow {
  id: string;
  borrower_evm: string;
  ens_name: string;
  status: ApplicationStatus;
  loan_id: string | null;
  terms_json: string | null;
  evidence_json: string;
  reasons_json: string;
  created_at: number;
}
export interface LoanRow {
  loan_id: string;
  application_id: string;
  borrower_evm: string;
  ens_name: string;
  split_evm: string;
  split_contract_id: string;
  principal: string;
  interest: string;
  debt: string;
  share_bps: number;
  default_share_bps: number;
  /** guardian step-up share the borrower signed for (share_bps <= step <= default) */
  step_share_bps: number;
  /** guardian state: ok | watch (income fell: share stepped up, Lien Pay line cut) */
  guardian: "ok" | "watch";
  due_at: number;
  deadline: number;
  status: LoanStatus;
  repaid_total: string;
  drawn_total: string;
  fees_total: string;
  opened_at: number | null;
  closed_at: number | null;
  on_time: number | null;
}
export interface QuoteRow {
  id: string;
  loan_id: string;
  url: string;
  method: string;
  body: string | null;
  headers_json: string | null;
  amount: string;
  fee: string;
  seller: string;
  ref: string;
  nonce: string;
  deadline: number;
  status: "quoted" | "paid" | "failed";
  result_json: string | null;
}

export class Store {
  db: Database.Database;

  constructor(file = config().DB_PATH) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS borrowers (
        evm TEXT PRIMARY KEY, ens_name TEXT NOT NULL, hedera_account TEXT NOT NULL,
        split_evm TEXT NOT NULL, split_contract_id TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS applications (
        id TEXT PRIMARY KEY, borrower_evm TEXT NOT NULL, ens_name TEXT NOT NULL, status TEXT NOT NULL,
        loan_id TEXT, terms_json TEXT, evidence_json TEXT NOT NULL, reasons_json TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS loans (
        loan_id TEXT PRIMARY KEY, application_id TEXT NOT NULL, borrower_evm TEXT NOT NULL, ens_name TEXT NOT NULL,
        split_evm TEXT NOT NULL, split_contract_id TEXT NOT NULL, principal TEXT NOT NULL, interest TEXT NOT NULL,
        debt TEXT NOT NULL, share_bps INTEGER NOT NULL, default_share_bps INTEGER NOT NULL, due_at INTEGER NOT NULL,
        deadline INTEGER NOT NULL, status TEXT NOT NULL, repaid_total TEXT NOT NULL DEFAULT '0',
        drawn_total TEXT NOT NULL DEFAULT '0', fees_total TEXT NOT NULL DEFAULT '0',
        opened_at INTEGER, closed_at INTEGER, on_time INTEGER);
      CREATE TABLE IF NOT EXISTS quotes (
        id TEXT PRIMARY KEY, loan_id TEXT NOT NULL, url TEXT NOT NULL, method TEXT NOT NULL, body TEXT, headers_json TEXT,
        amount TEXT NOT NULL, fee TEXT NOT NULL, seller TEXT NOT NULL, ref TEXT NOT NULL, nonce TEXT NOT NULL,
        deadline INTEGER NOT NULL, status TEXT NOT NULL, result_json TEXT);
      CREATE TABLE IF NOT EXISTS books (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, source TEXT,
        amount TEXT NOT NULL, usd REAL NOT NULL, ref TEXT, hcs_seq TEXT);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // columns added after the first schema; ALTER fails harmlessly when they already exist
    for (const col of ["step_share_bps INTEGER NOT NULL DEFAULT 0", "guardian TEXT NOT NULL DEFAULT 'ok'"]) {
      try {
        this.db.exec(`ALTER TABLE loans ADD COLUMN ${col}`);
      } catch {
        /* already there */
      }
    }
  }

  // --- kv -------------------------------------------------------------------------------------
  get(key: string): string | undefined {
    return (this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }
  set(key: string, value: string) {
    this.db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  nextLoanId(): bigint {
    // Unique across restarts and environments: seconds since epoch × 1000 + counter.
    const n = BigInt(this.get("loan_counter") ?? "0") + 1n;
    this.set("loan_counter", n.toString());
    return BigInt(Math.floor(Date.now() / 1000)) * 1000n + (n % 1000n);
  }
  get frozen(): boolean {
    return this.get("frozen") === "1";
  }
  setFrozen(v: boolean) {
    this.set("frozen", v ? "1" : "0");
  }

  // --- borrowers ------------------------------------------------------------------------------
  upsertBorrower(b: BorrowerRow) {
    this.db
      .prepare(
        `INSERT INTO borrowers (evm, ens_name, hedera_account, split_evm, split_contract_id, created_at)
         VALUES (@evm, @ens_name, @hedera_account, @split_evm, @split_contract_id, @created_at)
         ON CONFLICT(evm) DO UPDATE SET ens_name = excluded.ens_name, hedera_account = excluded.hedera_account`,
      )
      .run(b);
  }
  borrower(evm: string) {
    return this.db.prepare("SELECT * FROM borrowers WHERE lower(evm) = lower(?)").get(evm) as BorrowerRow | undefined;
  }
  borrowerByName(name: string) {
    return this.db.prepare("SELECT * FROM borrowers WHERE lower(ens_name) = lower(?)").get(name) as BorrowerRow | undefined;
  }
  borrowers() {
    return this.db.prepare("SELECT * FROM borrowers ORDER BY created_at").all() as BorrowerRow[];
  }

  // --- applications ---------------------------------------------------------------------------
  insertApplication(a: ApplicationRow) {
    this.db
      .prepare(
        `INSERT INTO applications (id, borrower_evm, ens_name, status, loan_id, terms_json, evidence_json, reasons_json, created_at)
         VALUES (@id, @borrower_evm, @ens_name, @status, @loan_id, @terms_json, @evidence_json, @reasons_json, @created_at)`,
      )
      .run(a);
  }
  application(id: string) {
    return this.db.prepare("SELECT * FROM applications WHERE id = ?").get(id) as ApplicationRow | undefined;
  }
  applications(status?: ApplicationStatus) {
    return (status
      ? this.db.prepare("SELECT * FROM applications WHERE status = ? ORDER BY created_at DESC").all(status)
      : this.db.prepare("SELECT * FROM applications ORDER BY created_at DESC LIMIT 200").all()) as ApplicationRow[];
  }
  setApplication(id: string, fields: Partial<ApplicationRow>) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db.prepare(`UPDATE applications SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...fields, id });
  }

  // --- loans ----------------------------------------------------------------------------------
  insertLoan(l: LoanRow) {
    this.db
      .prepare(
        `INSERT INTO loans (loan_id, application_id, borrower_evm, ens_name, split_evm, split_contract_id, principal, interest, debt,
          share_bps, default_share_bps, step_share_bps, guardian, due_at, deadline, status, repaid_total, drawn_total, fees_total, opened_at, closed_at, on_time)
         VALUES (@loan_id, @application_id, @borrower_evm, @ens_name, @split_evm, @split_contract_id, @principal, @interest, @debt,
          @share_bps, @default_share_bps, @step_share_bps, @guardian, @due_at, @deadline, @status, @repaid_total, @drawn_total, @fees_total, @opened_at, @closed_at, @on_time)`,
      )
      .run(l);
  }
  loan(id: string) {
    return this.db.prepare("SELECT * FROM loans WHERE loan_id = ?").get(id) as LoanRow | undefined;
  }
  loans(status?: LoanStatus) {
    return (status
      ? this.db.prepare("SELECT * FROM loans WHERE status = ? ORDER BY opened_at").all(status)
      : this.db.prepare("SELECT * FROM loans ORDER BY COALESCE(opened_at, 0) DESC").all()) as LoanRow[];
  }
  loansFor(evm: string) {
    return this.db.prepare("SELECT * FROM loans WHERE lower(borrower_evm) = lower(?) ORDER BY COALESCE(opened_at,0) DESC").all(evm) as LoanRow[];
  }
  setLoan(id: string, fields: Partial<LoanRow>) {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    this.db.prepare(`UPDATE loans SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE loan_id = @loan_id`).run({ ...fields, loan_id: id });
  }
  outstandingPrincipal(): bigint {
    // principal not yet returned = sum over open loans of max(0, principal − principal part repaid)
    let total = 0n;
    for (const l of this.loans("open")) {
      const repaid = BigInt(l.repaid_total);
      const debt = BigInt(l.debt) + BigInt(l.drawn_total);
      const principal = BigInt(l.principal) + BigInt(l.drawn_total) - BigInt(l.fees_total);
      const principalRepaid = debt === 0n ? 0n : (repaid * principal) / debt;
      total += principal > principalRepaid ? principal - principalRepaid : 0n;
    }
    return total;
  }

  // --- quotes ---------------------------------------------------------------------------------
  insertQuote(q: QuoteRow) {
    this.db
      .prepare(
        `INSERT INTO quotes (id, loan_id, url, method, body, headers_json, amount, fee, seller, ref, nonce, deadline, status, result_json)
         VALUES (@id, @loan_id, @url, @method, @body, @headers_json, @amount, @fee, @seller, @ref, @nonce, @deadline, @status, @result_json)`,
      )
      .run(q);
  }
  quote(id: string) {
    return this.db.prepare("SELECT * FROM quotes WHERE id = ?").get(id) as QuoteRow | undefined;
  }
  setQuote(id: string, fields: Partial<QuoteRow>) {
    const keys = Object.keys(fields);
    this.db.prepare(`UPDATE quotes SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...fields, id });
  }

  // --- books (local mirror of the HCS ledger, for quick totals) --------------------------------
  book(kind: "revenue" | "cost", source: string, amount: bigint, usd: number, ref: string, hcsSeq: string) {
    this.db
      .prepare("INSERT INTO books (ts, kind, source, amount, usd, ref, hcs_seq) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(Math.floor(Date.now() / 1000), kind, source, amount.toString(), usd, ref, hcsSeq);
  }
  totals() {
    const rows = this.db.prepare("SELECT kind, source, SUM(usd) usd, COUNT(*) n FROM books GROUP BY kind, source").all() as {
      kind: string;
      source: string;
      usd: number;
      n: number;
    }[];
    const revenue = rows.filter((r) => r.kind === "revenue").reduce((s, r) => s + r.usd, 0);
    const cost = rows.filter((r) => r.kind === "cost").reduce((s, r) => s + r.usd, 0);
    return { revenueUsd: revenue, costUsd: cost, profitUsd: revenue - cost, bySource: rows };
  }
}
