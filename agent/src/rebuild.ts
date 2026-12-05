import { config } from "./config.js";
import { Mirror } from "./hedera/mirror.js";
import type { LedgerEntry } from "./hedera/hcs.js";
import type { Books } from "./books.js";
import type { Store, LoanRow } from "./store.js";
import { log } from "./log.js";

/**
 * The local SQLite file is only a cache; the HCS ledger topic is the record. On a fresh machine
 * (empty database) Lien replays the ledger to rebuild its borrowers, loans and books, so moving
 * the server to a new host needs no data migration.
 */
export async function rebuildFromHcs(store: Store): Promise<boolean> {
  const topic = config().HCS_LEDGER_TOPIC;
  if (!topic || store.borrowers().length > 0) return false;
  const messages = await new Mirror().allTopicMessages(topic);
  if (!messages.length) return false;

  const loans = new Map<string, LoanRow>();
  let borrowers = 0;
  for (const m of messages) {
    const e = m.json as LedgerEntry & { ts?: number };
    if (!e || typeof e !== "object" || !("kind" in e)) continue;
    const ts = e.ts ?? Math.floor(Number(m.consensus_timestamp.split(".")[0]));
    switch (e.kind) {
      case "borrower.registered":
        store.upsertBorrower({ evm: e.evm, ens_name: e.borrower, hedera_account: e.hederaAccount, split_evm: e.splitEvm, split_contract_id: e.split, created_at: e.at });
        store.set(`hcs-registered:${e.evm.toLowerCase()}`, "1");
        borrowers++;
        break;
      case "loan.open": {
        const b = store.borrowerByName(e.borrower);
        loans.set(e.loanId, {
          loan_id: e.loanId,
          application_id: `hcs:${m.sequence_number}`,
          borrower_evm: b?.evm ?? "",
          ens_name: e.borrower,
          split_evm: b?.split_evm ?? "",
          split_contract_id: e.split,
          principal: e.principal,
          interest: (BigInt(e.debt) - BigInt(e.principal)).toString(),
          debt: e.debt,
          share_bps: e.shareBps,
          default_share_bps: e.defaultShareBps ?? config().DEFAULT_SHARE_BPS,
          step_share_bps: e.stepShareBps ?? e.shareBps,
          guardian: "ok",
          due_at: e.dueAt,
          deadline: e.dueAt,
          status: "open",
          repaid_total: "0",
          drawn_total: "0",
          fees_total: "0",
          opened_at: ts,
          closed_at: null,
          on_time: null,
        });
        break;
      }
      case "loan.draw": {
        const l = loans.get(e.loanId);
        if (l) {
          l.drawn_total = (BigInt(l.drawn_total) + BigInt(e.amount) + BigInt(e.fee)).toString();
          l.fees_total = (BigInt(l.fees_total) + BigInt(e.fee)).toString();
        }
        break;
      }
      case "repayment": {
        const l = loans.get(e.loanId);
        if (l) l.repaid_total = (BigInt(l.repaid_total) + BigInt(e.amount)).toString();
        break;
      }
      case "loan.closed": {
        const l = loans.get(e.loanId);
        if (l) Object.assign(l, { status: "closed", closed_at: ts, on_time: ts <= l.due_at ? 1 : 0 });
        break;
      }
      case "revenue":
        store.book("revenue", e.source, BigInt(e.amount), Number(e.amount) / 1e6, e.ref, String(m.sequence_number));
        break;
      case "cost":
        if (e.source !== "lien-pay-seller") store.book("cost", e.source, BigInt(e.amount), e.usd, e.ref, String(m.sequence_number));
        break;
    }
  }
  for (const l of loans.values()) store.insertLoan(l);
  log.info(`rebuilt from HCS ledger ${topic}`, { messages: messages.length, borrowers, loans: loans.size });
  return true;
}

/** Posts registration entries for borrowers known locally but not yet on HCS (one-time backfill). */
export async function backfillRegistrations(store: Store, books: Books) {
  for (const b of store.borrowers()) {
    if (store.get(`hcs-registered:${b.evm.toLowerCase()}`) === "1") continue;
    await books.post({ kind: "borrower.registered", borrower: b.ens_name, evm: b.evm, hederaAccount: b.hedera_account, split: b.split_contract_id, splitEvm: b.split_evm, at: b.created_at });
    store.set(`hcs-registered:${b.evm.toLowerCase()}`, "1");
    log.info(`backfilled borrower.registered for ${b.ens_name} to HCS`);
  }
}
