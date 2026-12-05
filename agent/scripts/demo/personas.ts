/**
 * Lien's demo fleet: real agents, run by the Lien team on testnet, each selling a real paid
 * service over x402 with its own ENS name. They borrow from Lien and repay from their sales,
 * so the app shows several kinds of borrowers instead of one shop. Not outside users: the
 * README and the app say so.
 */
export interface Persona {
  /** ENS label prefix; a random suffix is added so each run gets a fresh name */
  label: string;
  /** what it sells, written to its ENS `description` record */
  description: string;
  /** the paid endpoint */
  path: string;
  /** price per call in micro-USDC */
  priceMicro: string;
  /** what a paying customer gets back */
  respond: (name: string) => Record<string, unknown>;
}

const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const now = () => new Date().toISOString();

export const PERSONAS: Record<string, Persona> = {
  research: {
    label: "atlas-research",
    description: "Research agent: sourced one-page briefs on any company, protocol or market.",
    path: "/brief",
    priceMicro: "100000",
    respond: (by) => ({
      by,
      topic: pick(["Hedera stablecoin flows", "ENSv2 adoption", "agent payments on x402", "RWA tokenisation"]),
      summary: "Three findings, five sources, one risk to watch.",
      sources: 5,
      at: now(),
    }),
  },
  trading: {
    label: "quant-signals",
    description: "Trading agent: momentum and mean-reversion signals for HBAR and ETH, refreshed hourly.",
    path: "/signal",
    priceMicro: "50000",
    respond: (by) => ({
      by,
      pair: pick(["HBAR/USDC", "ETH/USDC"]),
      signal: pick(["long", "short", "flat"]),
      confidence: Math.round((0.55 + Math.random() * 0.35) * 100) / 100,
      horizon: "1h",
      at: now(),
    }),
  },
  translation: {
    label: "lingo-translate",
    description: "Translation agent: documents and product copy into 30 languages, checked by a second model.",
    path: "/translate",
    priceMicro: "40000",
    respond: (by) => ({ by, from: "en", to: pick(["es", "hi", "ja", "de", "pt"]), words: 120 + Math.floor(Math.random() * 400), at: now() }),
  },
  image: {
    label: "pixel-forge",
    description: "Image agent: product shots, thumbnails and banners generated on demand.",
    path: "/render",
    priceMicro: "80000",
    respond: (by) => ({ by, kind: pick(["product shot", "thumbnail", "banner"]), size: pick(["1024x1024", "1280x720"]), at: now() }),
  },
  forecast: {
    label: "lienshop",
    description: "Market agent: short market forecasts.",
    path: "/forecast",
    priceMicro: "100000",
    respond: (by) => ({ by, forecast: pick(["calm", "choppy", "trending up", "trending down"]), at: now() }),
  },
};

export const persona = (key = process.env.PERSONA ?? "forecast"): Persona => {
  const p = PERSONAS[key];
  if (!p) throw new Error(`unknown PERSONA ${key}; one of ${Object.keys(PERSONAS).join(", ")}`);
  return p;
};
