import Link from "next/link";
import { ShieldAlert } from "lucide-react";

export function NavBar() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/95 backdrop-blur-xs">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link href="/loans/active/risk" className="flex items-center gap-2 font-bold tracking-tight text-foreground">
          <span className="flex size-7 items-center justify-center rounded-lg bg-indigo-600 text-white">
            <ShieldAlert className="size-4" />
          </span>
          <span className="text-sm">RGSL LMS</span>
        </Link>
        <nav className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
          <Link href="/loans/active/risk" className="text-foreground font-semibold">
            LAS Risk Monitor
          </Link>
        </nav>
      </div>
    </header>
  );
}
