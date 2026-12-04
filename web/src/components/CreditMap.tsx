"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from "d3-force";
import type { Graph, GraphLink, GraphNode } from "@/lib/api";
import { hashscan, usdc } from "@/lib/format";

type N = GraphNode & SimulationNodeDatum;
type L = Omit<GraphLink, "source" | "target"> & SimulationLinkDatum<N>;

const W = 1000;
const H = 620;

/** Static force layout: run the simulation to rest once, then draw. */
function layout(graph: Graph) {
  const nodes: N[] = graph.nodes.map((n) => ({ ...n }));
  const links: L[] = graph.links.map((l) => ({ ...l }));
  const sim = forceSimulation(nodes)
    .force(
      "link",
      forceLink<N, L>(links)
        .id((d) => d.id)
        .distance((l) => (l.kind === "loan" ? 210 : l.kind === "funding" ? 46 : 70))
        .strength((l) => (l.kind === "loan" ? 0.35 : 0.9)),
    )
    .force("charge", forceManyBody<N>().strength((d) => (d.kind === "lien" ? -900 : d.kind === "borrower" ? -420 : -60)))
    .force("collide", forceCollide<N>().radius((d) => (d.kind === "borrower" ? 36 : d.kind === "lien" ? 40 : 10)))
    .force("x", forceX(W / 2).strength(0.04))
    .force("y", forceY(H / 2).strength(0.06))
    .stop();
  const lien = nodes.find((n) => n.kind === "lien");
  if (lien) {
    lien.fx = W / 2;
    lien.fy = H / 2;
  }
  for (let i = 0; i < 400; i++) sim.tick();
  for (const n of nodes) {
    n.x = Math.max(30, Math.min(W - 30, n.x ?? 0));
    n.y = Math.max(30, Math.min(H - 30, n.y ?? 0));
  }
  return { nodes, links };
}

export function CreditMap({ graph }: { graph: Graph }) {
  const router = useRouter();
  const { nodes, links } = useMemo(() => layout(graph), [graph]);
  const [hover, setHover] = useState<N | null>(null);
  const maxAmount = Math.max(1, ...graph.links.filter((l) => l.amount).map((l) => Number(l.amount)));

  const open = (n: N) => {
    if (n.kind === "borrower") router.push(`/terminal/name/${n.label}`);
    else window.open(hashscan.account(n.id), "_blank", "noreferrer");
  };

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Credit map: Lien, its borrowers' splits, and every account that paid them, with self-funded payers in red">
        <defs>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" fill="none" stroke="#1c1914" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="url(#grid)" />
        <g>
          {links.map((l, i) => {
            const s = l.source as N;
            const t = l.target as N;
            if (l.kind === "loan")
              return <line key={i} x1={s.x} y1={s.y} x2={t.x} y2={t.y} stroke="#ffb000" strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="2 6" />;
            if (l.kind === "funding") return <line key={i} x1={s.x} y1={s.y} x2={t.x} y2={t.y} stroke="#ff5a4a" strokeWidth={1.25} />;
            const w = 0.75 + 2.5 * (Number(l.amount ?? 0) / maxAmount);
            const flagged = s.flagged;
            return (
              <line
                key={i}
                x1={s.x}
                y1={s.y}
                x2={t.x}
                y2={t.y}
                stroke={flagged ? "#ff5a4a" : "#8a8377"}
                strokeOpacity={flagged ? 0.7 : 0.6}
                strokeWidth={w}
                strokeDasharray="6 5"
                className="[animation:flow_2.8s_linear_infinite] motion-reduce:[animation:none]"
              />
            );
          })}
        </g>
        <g>
          {nodes.map((n) => {
            const active = hover?.id === n.id;
            const common = {
              onMouseEnter: () => setHover(n),
              onMouseLeave: () => setHover(null),
              onFocus: () => setHover(n),
              onBlur: () => setHover(null),
              onClick: () => open(n),
              onKeyDown: (e: React.KeyboardEvent) => (e.key === "Enter" || e.key === " ") && open(n),
              tabIndex: 0,
              role: "button",
              "aria-label": n.kind === "borrower" ? `${n.label}, tier ${n.tier}` : n.flagged ? `${n.label}, flagged: ${n.reason}` : `${n.kind} ${n.label}`,
              style: { cursor: "pointer" },
            };
            if (n.kind === "lien")
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} {...common}>
                  <rect x={-26} y={-26} width={52} height={52} fill="#ffb000" />
                  <text y={4} textAnchor="middle" className="fig" fontSize="12" fontWeight="700" fill="#0c0b09">
                    LIEN
                  </text>
                </g>
              );
            if (n.kind === "borrower")
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} {...common}>
                  <rect x={-14} y={-14} width={28} height={28} fill="#0c0b09" stroke={active ? "#ffb000" : "#ece7dc"} strokeWidth={1.5} />
                  <text y={5} textAnchor="middle" className="fig" fontSize="12" fill="#ece7dc">
                    {n.tier}
                  </text>
                  <text y={30} textAnchor="middle" className="fig" fontSize="11" fill={active ? "#ffb000" : "#b9b2a5"}>
                    {n.label}
                  </text>
                </g>
              );
            const r = n.kind === "funder" ? 5 : 6;
            return (
              <circle
                key={n.id}
                cx={n.x}
                cy={n.y}
                r={active ? r + 2 : r}
                fill={n.flagged ? "#ff5a4a" : n.kind === "funder" ? "#0c0b09" : "#ece7dc"}
                stroke={n.kind === "funder" ? "#ff5a4a" : active ? "#ffb000" : "none"}
                strokeWidth={1.5}
                {...common}
              />
            );
          })}
        </g>
      </svg>
      <div className="pointer-events-none border-t border-rule bg-ground/95 p-3 text-sm md:absolute md:bottom-3 md:left-3 md:max-w-sm md:border md:border-rule-strong" aria-live="polite">
        {hover ? (
          <>
            <div className="fig text-bone">{hover.label}</div>
            <div className="label mt-0.5">{hover.kind === "borrower" ? `split · tier ${hover.tier}` : hover.kind}</div>
            {hover.flagged && <p className="mt-2 text-red">{hover.reason}</p>}
            {hover.kind === "payer" && !hover.flagged && <p className="mt-2 text-bone-2">Independent payer: its funding traced two hops back without reaching the borrower.</p>}
            {hover.kind === "payer" &&
              graph.links
                .filter((l) => l.source === hover.id && l.kind === "payment")
                .map((l) => (
                  <p key={l.target} className="fig mt-1 text-xs text-bone-3">
                    paid {usdc(l.amount)} USDC in {l.count} payments
                  </p>
                ))}
          </>
        ) : (
          <p className="text-bone-2">Point at a dot. Squares are borrowers' splits, circles the accounts that paid them. Red was funded by the borrower itself and does not count.</p>
        )}
      </div>
    </div>
  );
}
