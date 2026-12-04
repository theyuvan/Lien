import { Suspense } from "react";
import { NameScreen } from "./NameScreen";
import { Skeleton } from "@/components/ui";

export default function Page({ params }: PageProps<"/terminal/name/[name]">) {
  return (
    <Suspense fallback={<Skeleton lines={8} />}>
      <NameScreen params={params} />
    </Suspense>
  );
}
