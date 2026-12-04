"use client";

import type { ReactNode } from "react";

interface IconTooltipProps {
  label: string;
  side?: "top" | "bottom";
  children: ReactNode;
}

export function IconTooltip({
  label,
  side = "top",
  children,
}: IconTooltipProps) {
  const posClass =
    side === "bottom"
      ? "top-full mt-1.5"
      : "bottom-full mb-1.5";

  return (
    <span className="group/tip relative inline-flex shrink-0">
      {children}
      <span
        role="tooltip"
        aria-hidden="true"
        className={`pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-md border border-[var(--ui-border)] bg-[var(--ui-foreground)] px-2 py-1 text-[11px] font-medium leading-none text-[var(--ui-background)] opacity-0 shadow-md transition-opacity duration-150 group-hover/tip:opacity-100 group-focus-within/tip:opacity-100 ${posClass}`}
      >
        {label}
      </span>
    </span>
  );
}
