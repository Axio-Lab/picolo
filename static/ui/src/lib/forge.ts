export type ActionResult<T> = {
  ok: boolean;
  result?: T;
  error?: string;
};

export type Job<T> = {
  id: string;
  kind: string;
  status: "queued" | "running" | "done" | "failed";
  result?: T;
  error?: string;
};

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Picolo took too long to answer. Try again.")), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function callForge<T>(name: string, input: Record<string, unknown> = {}): Promise<ActionResult<T>> {
  try {
    const { invoke } = await import("@forge/bridge");
    const response = (await withTimeout(invoke(name, input), 30000)) as ActionResult<T>;
