export async function sanadBrowserFetch(input: string, init: RequestInit): Promise<Response> {
  const origin = window.location.origin
  const url = new URL(input, origin)
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.origin !== origin ||
    url.username ||
    url.password
  ) {
    throw new TypeError('Expected a same-origin HTTP(S) URL without credentials')
  }

  return globalThis.fetch(url.href, {
    ...init,
    credentials: 'same-origin',
    // WebKit can send Origin: null on same-origin POSTs under no-referrer.
    mode: init.method?.toUpperCase() === 'POST' ? 'cors' : 'same-origin',
    redirect: init.redirect === 'manual' ? 'manual' : 'error',
    referrerPolicy: 'no-referrer',
  })
}
