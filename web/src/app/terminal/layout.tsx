import { Shell } from "@/components/Shell";

export default function TerminalLayout({ children }: LayoutProps<"/terminal">) {
  return <Shell>{children}</Shell>;
}
