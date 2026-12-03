// A request that gets no answer within `ms` fails. Without this, a phone whose link to the F&B
// computer went quiet (USB pulled out under `adb reverse`) waited for ever: no error, the last list
// stayed on screen, and new orders never rang.
export async function timedFetch(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
