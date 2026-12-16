// Supabase closes connections that sit idle, and a long PF API call between
// two queries is enough: the next query can then fail with "fetch failed"
// before reaching the database. Trying again opens a new connection. Any
// other error is thrown straight away. Only wrap work that's safe to repeat.
const ATTEMPTS = 3;
const WAIT_MS = 250;

export async function retryDropped<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      const message = (e as { message?: unknown } | null)?.message;
      if (attempt >= ATTEMPTS || typeof message !== 'string' || !message.includes('fetch failed')) throw e;
      await new Promise(r => setTimeout(r, WAIT_MS * attempt));
    }
  }
}
