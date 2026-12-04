import { config } from "./config.js";
import { Store } from "./store.js";
import { Lien } from "./lien.js";
import { Keeper } from "./keeper.js";
import { createApp } from "./server/api.js";
import { log } from "./log.js";
import { rebuildFromHcs, backfillRegistrations } from "./rebuild.js";

async function main() {
  const c = config();
  if (!c.HCS_LEDGER_TOPIC || !c.HCS_DECISIONS_TOPIC) log.warn("HCS topics not set: run `npm run setup:topics` and add them to .env");
  const store = new Store();
  await rebuildFromHcs(store).catch((e) => log.error("rebuild from HCS failed", e));
  const lien = new Lien(store);
  await backfillRegistrations(store, lien.books).catch((e) => log.error("HCS backfill failed", e));
  const keeper = new Keeper(lien);
  const app = createApp(lien);
  app.listen(c.PORT, () => {
    log.info(`Lien listening on :${c.PORT}`, { account: c.LIEN_ACCOUNT_ID, network: c.HEDERA_NETWORK, mcp: `${c.PUBLIC_URL}/mcp` });
    keeper.start();
  });
  const shutdown = () => {
    keeper.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  log.error("fatal", e);
  process.exit(1);
});
