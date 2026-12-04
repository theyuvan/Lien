"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { LoansTable } from "@/components/Loans";
import { Panel, Skeleton } from "@/components/ui";

function Loans() {
  const loan = useSearchParams().get("loan");
  return <LoansTable highlight={loan} />;
}

export default function LoansPage() {
  return (
    <div className="mosaic">
      <Panel title="All loans" span={12} aside={<span>each split pays Lien its share until the debt is zero</span>}>
        <Suspense fallback={<Skeleton lines={6} />}>
          <Loans />
        </Suspense>
      </Panel>
    </div>
  );
}
