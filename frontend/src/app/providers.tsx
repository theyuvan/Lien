"use client";

import { useEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "@/lib/wagmi";

let browserQueryClient: QueryClient | undefined;
function getQueryClient() {
  const make = () => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, refetchOnWindowFocus: false, retry: 1 } } });
  if (typeof window === "undefined") return make();
  browserQueryClient ??= make();
  return browserQueryClient;
}

/**
 * MetaMask's own page script rejects with "Failed to connect to MetaMask" when its extension is
 * asleep or locked, outside any call Lien makes. Swallow only that rejection so it does not take
 * over the page; the wallet button shows its own error when the user actually connects.
 */
function useWalletNoiseGuard() {
  useEffect(() => {
    const onReject = (e: PromiseRejectionEvent) => {
      const msg = String((e.reason as { message?: string } | undefined)?.message ?? e.reason ?? "");
      if (/MetaMask/i.test(msg) && /connect/i.test(msg)) e.preventDefault();
    };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, []);
}

export function Providers({ children }: { children: ReactNode }) {
  useWalletNoiseGuard();
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={getQueryClient()}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
