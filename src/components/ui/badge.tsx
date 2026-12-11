import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

const badgeVariants = cva(
  "inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
  {
    variants: {
      variant: {
        neutral: "bg-bg-elevated text-text-muted",
        ready: "bg-success/15 text-success",
        processing: "bg-warning/15 text-warning",
        transcribing: "bg-warning/15 text-warning",
        uploading: "bg-accent/15 text-accent",
        failed: "bg-destructive/15 text-destructive",
        accent: "bg-accent/15 text-accent",
      },
    },
    defaultVariants: { variant: "neutral" },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
