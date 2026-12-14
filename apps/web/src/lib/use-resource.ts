import { useCallback, useEffect, useState } from "react";
import { ApiError } from "./api";

export type Resource<T> =
  | { state: "loading"; data?: undefined; error?: undefined }
  | { state: "ready"; data: T; error?: undefined }
  | { state: "error"; data?: undefined; error: ApiError };

/** Loads data for a page and reloads when `key` changes. `reload()` refetches. */
export function useResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
): Resource<T> & { reload: () => void } {
  const [resource, setResource] = useState<Resource<T>>({ state: "loading" });
  const [nonce, setNonce] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `load` is recreated each render; `key` identifies the request.
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    setResource((current) => (current.state === "ready" ? current : { state: "loading" }));
    load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResource({ state: "ready", data });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setResource({
          state: "error",
          error:
            error instanceof ApiError
              ? error
              : new ApiError(0, "unknown", "Something went wrong loading this page."),
        });
      });
    return () => controller.abort();
  }, [key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...resource, reload };
}
