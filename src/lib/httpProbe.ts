export const HTTP_PROBE_KINDS = [
  "http-response", "http-auth", "http-client", "http-gateway", "http-server",
  "missing-address", "dns", "timeout", "tls", "connection-refused", "connection", "unknown",
] as const;
export type HttpProbeKind = typeof HTTP_PROBE_KINDS[number];
type TransportFailure = Exclude<HttpProbeKind, `http-${string}` | "missing-address">;
export type HttpProbeResult = { kind: HttpProbeKind; ok: boolean; latency?: number; status?: number; error?: string };

const errors: Record<TransportFailure, string> = {
  dns: "DNS lookup failed", timeout: "Request timed out", tls: "TLS handshake or certificate check failed",
  "connection-refused": "Connection refused", connection: "Connection failed", unknown: "HTTP request failed",
};
const dns = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "ENODATA"]);
const timeout = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const tls = new Set(["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]);
const connection = new Set(["ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "UND_ERR_SOCKET"]);

export function classifyProbeError(error: unknown): TransportFailure {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  const categories = new Set<TransportFailure>();
  while (pending.length && seen.size < 16) {
    const entry = pending.shift();
    if (!entry || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    const { code, name, cause, errors: children } = entry as { code?: string; name?: string; cause?: unknown; errors?: unknown[] };
    if (name === "TimeoutError" || (code && timeout.has(code))) categories.add("timeout");
    if (typeof code === "string") {
      if (dns.has(code)) categories.add("dns");
      else if (tls.has(code) || /^(ERR_(TLS|SSL|OSSL)_|CERT_)/.test(code)) categories.add("tls");
      else if (code === "ECONNREFUSED") categories.add("connection-refused");
      else if (connection.has(code)) categories.add("connection");
    }
    if (cause) pending.push(cause);
    if (Array.isArray(children)) pending.push(...children.slice(0, 16));
  }
  if (categories.size === 1) return [...categories][0];
  // Multiple socket addresses can fail in different ways.
  return categories.size > 1 ? "connection" : "unknown";
}

export async function probeHttp(url: string | null | undefined, request = fetch): Promise<HttpProbeResult> {
  if (!url) return { kind: "missing-address", ok: false, error: "No address to check" };
  const started = Date.now();
  try {
    const response = await request(url, {
      redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(8000),
      headers: { "user-agent": "HomePlace/monitor" },
    });
    const status = response.status;
    void response.body?.cancel().catch(() => {});
    const gateway = status === 502 || status === 504 ||
      (status >= 520 && status <= 527 && response.headers.has("cf-ray") && response.headers.get("server")?.toLowerCase() === "cloudflare");
    const kind: HttpProbeKind = gateway ? "http-gateway" : status >= 500 ? "http-server"
      : status === 401 || status === 403 ? "http-auth" : status >= 400 ? "http-client" : "http-response";
    // Preserve the reachability contract for login pages, redirects and other 4xx answers.
    return { kind, ok: status < 500, status, latency: Date.now() - started, ...(status >= 500 ? { error: `HTTP ${status}` } : {}) };
  } catch (error) {
    const kind = classifyProbeError(error);
    return { kind, ok: false, latency: Date.now() - started, error: errors[kind] };
  }
}
