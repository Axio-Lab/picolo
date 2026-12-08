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
        </span>
      ) : null}
      <div className="relative">
        <button
          type="button"
          disabled={inactive}
          className="flex h-11 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left disabled:opacity-50"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby={label ? labelId : undefined}
          aria-label={label ? undefined : shown}
          onClick={() => setOpen((current) => !current)}
        >
          <span className="flex min-w-0 items-center gap-2">
            {selected?.icon}
            <span className={cn("truncate", !selected && "text-muted-foreground")}>{shown}</span>
          </span>
          <ChevronDown className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-180")} />
        </button>
        {open ? (
          <ul
            role="listbox"
            aria-labelledby={label ? labelId : undefined}
            className="absolute left-0 top-full z-30 mt-1 max-h-60 w-full overflow-y-auto overscroll-contain rounded-md border border-input bg-background py-1"
          >
            {isEmpty ? (
              <li className="px-3 py-2 text-muted-foreground" role="presentation">
                {loading ? placeholder : EMPTY_LABEL}
              </li>
            ) : (
              options.map((option) => {
                const active = option.value === value;
                return (
                  <li key={option.value || option.label} role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={cn("flex w-full px-3 py-2 text-left hover:bg-secondary", active && "bg-secondary")}
                      onClick={() => {
                        onChange(option.value);
                        setOpen(false);
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {option.icon}
                        <span className="truncate">{option.label}</span>
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        ) : null}
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
