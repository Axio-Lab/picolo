import { cn } from "../../lib/utils";

export type Tone = "neutral" | "success" | "warning" | "danger";

export function Badge({ children, tone = "neutral" }: { children: string; tone?: Tone }) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-md border bg-background px-2 py-0.5 text-xs font-medium",
        tone === "neutral" && "border-foreground/40 text-foreground",
        tone === "success" && "border-success text-success",
        tone === "warning" && "border-warning text-warning",
        tone === "danger" && "border-destructive text-destructive",
      )}
    >
      {children}
    </span>
  );
}
