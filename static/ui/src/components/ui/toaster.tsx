import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { X } from "lucide-react";

type ToastItem = { id: number; message: string };

type ToastContextValue = {
  toast: (message: string, options?: { persist?: boolean }) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback((message: string, options?: { persist?: boolean }) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setItems((current) => [...current, { id, message }]);
    if (!options?.persist) {
      window.setTimeout(() => dismiss(id), 5000);
    }
  }, [dismiss]);

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-4 top-4 z-50 flex w-full max-w-sm flex-col gap-2" aria-live="polite">
        {items.map((item) => (
          <div
            key={item.id}
            className="pointer-events-auto flex items-start justify-between gap-3 rounded-md border border-black bg-white px-3 py-2 text-sm text-black shadow-none"
            role="status"
          >
            <span>{item.message}</span>
            <button type="button" className="text-black" aria-label="Dismiss notification" onClick={() => dismiss(item.id)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const value = useContext(ToastContext);
  if (!value) throw new Error("useToast must be used inside ToastProvider");
  return value;
}
