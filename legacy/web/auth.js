// Reuse the web client's same-origin API authorization only in this tab.
let apiAuthorization;
const nativeFetch = window.fetch.bind(window);
window.fetch = function (input, opts) {
  try {
    const url = new URL(
      input instanceof Request ? input.url : input,
      location.href,
    );
    if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
      const value = new Headers(opts?.headers ?? input?.headers).get(
        "authorization",
      );
      if (value) apiAuthorization = value;
    }
  } catch {}
  return nativeFetch(input, opts);
};
