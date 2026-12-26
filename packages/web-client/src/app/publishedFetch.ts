// A new deployment reaches the edge over some seconds: the page can be the new one while the files
// it names are not there yet. The page names only files its deployment holds, so a missing one is
// asked for again until the deployment has settled.

// Waits before each further request, about half a minute in all
const RETRY_MS = [1000, 2000, 4000, 8000, 15000];

/** Whether the host lacks the file: a 404, or a page of its own sent in the file's place. */
function isMissing(response: Response): boolean {
  return (
    response.status === 404 ||
    (response.ok && (response.headers.get('Content-Type') ?? '').startsWith('text/html'))
  );
}

/** `fetch` for the published asset set; the dev server's files are asked for once. */
export async function publishedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  waits: readonly number[] = import.meta.env.PROD ? RETRY_MS : [],
): Promise<Response> {
  let response = await fetch(input, init);
  for (const wait of waits) {
    if (!isMissing(response)) return response;
    void response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, wait));
    response = await fetch(input, init);
  }
  if (response.ok && isMissing(response)) {
    throw new Error(`${response.url} is not published: the host sent a page in its place`);
  }
  return response;
}
