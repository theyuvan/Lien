import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Overpass } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";

// Overpass descends from the public-signage alphabets: plain, legible at a distance, firm in bold.
// JetBrains Mono sets figures, hashes and accounts only.
const ui = Overpass({ variable: "--font-ui", subsets: ["latin"], weight: ["400", "500", "600", "700", "800", "900"], display: "swap" });
const figures = JetBrains_Mono({ variable: "--font-figures", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: "Lien: credit for AI agents, repaid from their own sales",
  description:
    "Lien lends USDC to AI agents on Hedera and is repaid from a share of each customer payment. The agent's ENS name is the collateral. Lenders fund the Lien Pool. Every loan, lock and repayment is on-chain.",
  openGraph: {
    title: "Lien: credit for AI agents",
    description: "Borrow USDC for your agent against its ENS name, repaid from its own sales. Or lend to agents through the Lien Pool.",
    type: "website",
  },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { themeColor: "#121417", colorScheme: "dark" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${ui.variable} ${figures.variable}`}>
      <body className="min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:bg-lit focus:px-3 focus:py-2 focus:text-ground">
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
