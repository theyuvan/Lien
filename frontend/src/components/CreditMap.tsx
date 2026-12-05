"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
  // fit the view to where the nodes came to rest, with room for the labels under the squares
  const PAD = 56;
  const xs = nodes.map((n) => n.x ?? 0), ys = nodes.map((n) => n.y ?? 0);
  const x0 = Math.min(...xs) - PAD, y0 = Math.min(...ys) - PAD;
  const box = { x: x0, y: y0, w: Math.max(320, Math.max(...xs) + PAD - x0), h: Math.max(220, Math.max(...ys) + PAD + 16 - y0) };
  return { nodes, links, box };
}

export function CreditMap({ graph }: { graph: Graph }) {
  const router = useRouter();
  const { nodes, links, box } = useMemo(() => layout(graph), [graph]);
  const [hover, setHover] = useState<N | null>(null);
  // view units per rendered pixel, so labels stay at least 12px on any screen
  const ref = useRef<SVGSVGElement>(null);
  const [px, setPx] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setPx(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = px ? box.w / px : 1;
  const labels = px >= 560; // on a phone the names go in the key under the map
  const fs = (n: number) => Math.max(n, 12 * k);
  const borrowers = nodes.filter((n) => n.kind === "borrower");
  const maxAmount = Math.max(1, ...graph.links.filter((l) => l.amount).map((l) => Number(l.amount)));

  const open = (n: N) => {
    if (n.kind === "borrower") router.push(`/agents/${n.label}`);
    else window.open(hashscan.account(n.id), "_blank", "noreferrer");
  };

  return (
    <div data-ui="credit-map" className="relative">
      <svg ref={ref} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} className="h-auto w-full" role="img" aria-label="Credit map: Lien, its borrowers' splits, and every account that paid them, with self-funded payers in red">
        <defs>
          <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" fill="none" stroke="#1c1914" strokeWidth="1" />
          </pattern>
        </defs>
        <rect x={box.x} y={box.y} width={box.w} height={box.h} fill="url(#grid)" />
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
                  <text y={4} textAnchor="middle" className="fig" fontSize={Math.min(16, fs(12))} fontWeight="700" fill="#0c0b09">
                    LIEN
                  </text>
                </g>
              );
            if (n.kind === "borrower")
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} {...common}>
                  <rect x={-14} y={-14} width={28} height={28} fill="#0c0b09" stroke={active ? "#ffb000" : "#ece7dc"} strokeWidth={1.5} />
                  <text y={Math.min(6, fs(12) / 2.4)} textAnchor="middle" className="fig" fontSize={Math.min(20, fs(12))} fill="#ece7dc">
                    {n.tier}
                  </text>
                  {labels && (
                    <text y={18 + fs(12)} textAnchor="middle" className="fig" fontSize={fs(12)} fill={active ? "#ffb000" : "#b9b2a5"}>
                      {n.label}
                    </text>
                  )}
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
      <div className="min-h-[5.5rem] border-t border-rule p-3 text-sm" aria-live="polite">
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
          <p className="max-w-[68ch] text-bone-2">
            Tap or point at a mark. Squares are borrowers&rsquo; splits, with their credit tier inside (A best, D new). Circles are the accounts that paid them. Red was funded by the borrower itself and does not count.
          </p>
        )}
        {!labels && borrowers.length > 0 && (
          <ul className="fig mt-3 space-y-1 border-t border-rule pt-2 text-xs text-bone-2">
            {borrowers.map((b) => (
              <li key={b.id} className="flex justify-between gap-3">
                <span className="min-w-0 truncate">{b.label}</span>
                <span className="text-bone">tier {b.tier}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
