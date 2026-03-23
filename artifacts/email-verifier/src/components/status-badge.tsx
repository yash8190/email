import { cn } from "@/lib/utils";
import { CheckCircle2, XCircle, AlertTriangle, HelpCircle } from "lucide-react";

export type ReachableStatus = "safe" | "invalid" | "risky" | "unknown";

interface StatusBadgeProps {
  status: ReachableStatus;
  className?: string;
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  const config = {
    safe: {
      label: "Safe to send",
      colors: "bg-success/15 text-success border-success/20 dark:bg-success/10",
      icon: CheckCircle2
    },
    invalid: {
      label: "Invalid",
      colors: "bg-destructive/15 text-destructive border-destructive/20 dark:bg-destructive/10",
      icon: XCircle
    },
    risky: {
      label: "Risky",
      colors: "bg-warning/20 text-warning-foreground border-warning/30 dark:bg-warning/10",
      icon: AlertTriangle
    },
    unknown: {
      label: "Unknown",
      colors: "bg-muted text-muted-foreground border-border",
      icon: HelpCircle
    }
  };

  const current = config[status] || config.unknown;
  const Icon = current.icon;

  return (
    <span className={cn(
      "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border",
      current.colors,
      className
    )}>
      <Icon className="w-3.5 h-3.5" />
      {current.label}
    </span>
  );
}
