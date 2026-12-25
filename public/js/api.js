/**
 * Tiny fetch helper for the Signal Trail JSON API.
 * Errors always carry { status, code, message } so callers can show a useful toast.
 */

export class ApiError extends Error {
  constructor(status, payload) {
    const data = payload && typeof payload === "object" ? payload : {};
    const message =
      (data.error && data.error.message) ||
      data.message ||
      "Request failed. Check your connection and try again.";
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = (data.error && data.error.code) || "request_failed";
    this.payload = data;
  }
}

async function request(path, { method = "GET", body, signal } = {}) {
  const options = {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers["Content-Type"] = "application/json";
  }
  if (signal) options.signal = signal;

  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error && error.name === "AbortError") throw error;
    throw new ApiError(0, {
      error: { code: "network", message: "Network error — check your connection and try again." },
    });
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) throw new ApiError(response.status, payload);
  return payload;
}

export const api = {
  get: (path, options) => request(path, { ...options, method: "GET" }),
  post: (path, body, options) => request(path, { ...options, method: "POST", body }),
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

/** Only allow http(s) URLs into attributes like src/href. */
export function safeUrl(value) {
  const text = String(value ?? "");
  return /^https?:\/\//i.test(text) ? text : "";
}
