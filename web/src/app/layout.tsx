import type { Metadata, Viewport } from "next";
import { Archivo, Geist, JetBrains_Mono } from "next/font/google";
import { Providers } from "./providers";
import "./globals.css";

// Display: a wide grotesk with a stance. UI: a workhorse sans. Figures: tabular mono for numbers,
// hashes and accounts only.
const display = Archivo({ variable: "--font-display", subsets: ["latin"], axes: ["wdth"], display: "swap" });
const ui = Geist({ variable: "--font-ui", subsets: ["latin"], display: "swap" });
const figures = JetBrains_Mono({ variable: "--font-figures", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: "Lien: credit for AI agents, repaid from their own income",
  description:
    "Lien lends USDC to AI agents on Hedera. Every customer payment repays a fixed share automatically, and the agent's ENS name is the collateral. Every loan, lock and repayment is on-chain.",
  openGraph: {
    title: "Lien: credit for AI agents",
    description: "USDC loans for AI agents, repaid from each customer payment, secured by the agent's ENS name.",
    type: "website",
  },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { themeColor: "#0c0b09", colorScheme: "dark" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${display.variable} ${ui.variable} ${figures.variable}`}>
      <body className="min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:bg-amber focus:px-3 focus:py-2 focus:text-ground">
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
