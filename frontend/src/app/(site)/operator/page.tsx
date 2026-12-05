"use client";

import { Page } from "@/components/Shell";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, post, type Stats } from "@/lib/api";
import { ago, pct, prettyReason, usdc } from "@/lib/format";
import { Button, Failed, Mark, Panel, Skeleton } from "@/components/ui";

interface Pending {
  id: string;
  ens_name: string;
  created_at: number;
  terms: { principal: string; rateBps: number; debt: string; shareBps: number; termDays: number } | null;
  reasons: string[];
}

const KEY = "lien-owner-token";

export default function OwnerPage() {
  const [token, setToken] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const qc = useQueryClient();

  useEffect(() => {
    try {
      setToken(sessionStorage.getItem(KEY));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const queue = useQuery({
    queryKey: ["owner-queue", token],
    enabled: !!token,
    queryFn: () => api<Pending[]>("/owner/queue", { token: token! }),
    refetchInterval: 10_000,
    retry: false,
  });
  const stats = useQuery({ queryKey: ["stats"], queryFn: () => api<Stats>("/stats"), refetchInterval: 10_000 });

  const act = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: "approve" | "decline" }) => post(`/owner/applications/${id}/${verb}`, {}, token!),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["owner-queue"] });
      void qc.invalidateQueries({ queryKey: ["applications"] });
    },
  });
  const freeze = useMutation({
    mutationFn: (frozen: boolean) => post<{ frozen: boolean }>("/owner/freeze", { frozen }, token!),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["stats"] }),
  });

  const unauthorized = queue.error instanceof ApiError && queue.error.status === 401;

  if (!token || unauthorized)
    return (
      <Page title="Operator" intro="Lien runs itself. The operator reviews loans above the auto-approval limit and can pause new lending; nothing else.">
      <div className="mosaic">
        <Panel title="Owner console" span={12}>
          <form
            className="max-w-md space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                sessionStorage.setItem(KEY, draft);
              } catch {
                /* storage unavailable */
              }
              setToken(draft);
            }}
          >
            <p className="text-sm text-bone-2">
              Approve loans above the auto-approval limit and freeze all lending. Enter the owner token (OWNER_TOKEN in the Lien server&rsquo;s environment). It stays in this tab only.
            </p>
            {unauthorized && <p className="text-sm text-red">That token was refused. Check OWNER_TOKEN and try again.</p>}
            <label className="block">
              <span className="label">owner token</span>
              <input
                type="password"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                autoComplete="off"
                className="fig mt-1 block h-10 w-full border border-rule-strong bg-ground px-3 text-bone outline-none focus:border-amber"
              />
            </label>
            <Button type="submit" disabled={!draft}>
              Open console
            </Button>
          </form>
        </Panel>
      </div>
      </Page>
    );

  const frozen = stats.data?.frozen ?? false;
  return (
    <Page wide title="Operator" intro="Lien runs itself. The operator reviews loans above the auto-approval limit and can pause new lending; nothing else.">
    <div className="mosaic">
      <Panel title="Lending switch" span={4}>
        <div className="space-y-3 text-sm">
          <p className="flex items-center gap-2">
            New loans are <Mark state={frozen ? "declined" : "open"} />
            <span className="text-bone-3">{frozen ? "frozen" : "being decided automatically"}</span>
          </p>
          <p className="text-bone-2">Freezing stops every outgoing USDC move at the Hedera Agent Kit policy. Open loans keep repaying.</p>
          <Button kind={frozen ? "primary" : "danger"} busy={freeze.isPending} onClick={() => freeze.mutate(!frozen)}>
            {frozen ? "Resume lending" : "Freeze lending"}
          </Button>
          {freeze.error && <p className="text-red">{(freeze.error as Error).message}</p>}
          <button
            type="button"
            className="block text-xs text-bone-3 underline hover:text-amber"
            onClick={() => {
              try {
                sessionStorage.removeItem(KEY);
              } catch {
                /* storage unavailable */
              }
              setToken(null);
            }}
          >
            Sign out of the console
          </button>
        </div>
      </Panel>
      <Panel title={`Approval queue (${queue.data?.length ?? 0})`} span={8} aside={<span>loans above the auto-approval limit wait here</span>}>
        {queue.isPending ? (
          <Skeleton lines={4} />
        ) : queue.error ? (
          <Failed error={queue.error} what="the queue" />
        ) : queue.data.length === 0 ? (
          <p className="text-sm text-bone-2">Nothing waiting. Loans under the limit were decided automatically; every decision is on the HCS decision log.</p>
        ) : (
          <ul className="divide-y divide-rule">
            {queue.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start justify-between gap-4 py-3">
                <div className="min-w-0 text-sm">
                  <p>
                    <span className="font-medium">{a.ens_name}</span> <span className="fig text-bone-3">{ago(a.created_at)}</span>
                  </p>
                  {a.terms && (
                    <p className="fig mt-0.5 text-bone-2">
                      {usdc(a.terms.principal)} USDC, fee {pct(a.terms.rateBps)}, {pct(a.terms.shareBps)} of each payment, {a.terms.termDays}d
                    </p>
                  )}
                  <ul className="mt-1 text-xs text-bone-3">
                    {a.reasons.slice(0, 4).map((r, i) => (
                      <li key={i}>{prettyReason(r)}</li>
                    ))}
                  </ul>
                </div>
                <div className="flex gap-2">
                  <Button busy={act.isPending && act.variables?.id === a.id && act.variables.verb === "approve"} onClick={() => act.mutate({ id: a.id, verb: "approve" })}>
                    Approve loan
                  </Button>
                  <Button kind="secondary" busy={act.isPending && act.variables?.id === a.id && act.variables.verb === "decline"} onClick={() => act.mutate({ id: a.id, verb: "decline" })}>
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {act.error && <p className="mt-2 text-sm text-red">{(act.error as Error).message}</p>}
      </Panel>
    </div>
    </Page>
  );
}
