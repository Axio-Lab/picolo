import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "../../lib/utils";

export type DropdownOption = { value: string; label: string; icon?: ReactNode };

const EMPTY_LABEL = "No records exist";

type DropdownProps = {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  placeholder?: string;
  loading?: boolean;
  disabled?: boolean;
  className?: string;
};

export function Dropdown({
  value,
  options,
  onChange,
  label,
  hint,
  placeholder = "Choose",
  loading = false,
  disabled,
  className,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const isEmpty = options.length === 0;
  const selected = options.find((option) => option.value === value);
  const shown = selected?.label ?? (isEmpty && !loading ? EMPTY_LABEL : placeholder);
  const inactive = disabled || loading;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cn("flex w-full flex-col gap-1 text-sm", className)}>
      {label ? (
        <span id={labelId} className="font-medium">
          {label}
