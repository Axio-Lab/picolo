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
    if (!response || typeof response.ok !== "boolean") {
      return { ok: false, error: "Picolo returned an unexpected response." };
    }
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Picolo could not reach Forge.";
    return { ok: false, error: message };
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Long work runs in a queue; poll until it finishes or the time budget runs out.
export async function waitForJob<T>(jobId: string, { timeoutMs = 15 * 60 * 1000 } = {}): Promise<ActionResult<T>> {
  const started = Date.now();
  let delay = 1500;
  while (Date.now() - started < timeoutMs) {
    await sleep(delay);
    delay = Math.min(delay + 500, 4000);
    const response = await callForge<Job<T>>("getJob", { jobId });
    if (!response.ok || !response.result) return { ok: false, error: response.error || "The job could not be read." };
    if (response.result.status === "done") return { ok: true, result: response.result.result };
    if (response.result.status === "failed") return { ok: false, error: response.result.error || "The job failed." };
  }
  return { ok: false, error: "The job is still running. Check back in a minute." };
}

export async function openInJira(path: string) {
  try {
    const { router } = await import("@forge/bridge");
    await router.open(path);
  } catch {
    window.open(path, "_blank", "noopener");
  }
}
