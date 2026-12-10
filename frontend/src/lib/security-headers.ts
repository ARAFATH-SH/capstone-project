// Security headers of every page (slice 29.3, NFR-8): a Content-Security-Policy with a fresh
// nonce per request, set by src/proxy.ts. Next.js reads the nonce from the request's policy
// and puts it on its own scripts, so no inline script runs without it.

export type PolicyOptions = {
  nonce: string;
  // next dev: React needs eval for its debugging aids; never in a production build.
  dev: boolean;
  // The site is served over https: browsers then upgrade any http request.
  https: boolean;
  // The origins the browser talks to besides this one: the API's WebSocket
  // (NEXT_PUBLIC_WS_URL), the sync server (NEXT_PUBLIC_SYNC_URL) and object storage, which
  // serves presigned figures and images and takes presigned uploads (FR-12.2).
  connect: string[];
  storage: string;
};

// origin reduces a URL to the scheme, host and port a CSP source names; "" for one that is
// not a URL.
export function origin(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

// contentSecurityPolicy builds the page policy. Scripts need the nonce ('strict-dynamic'
// lets a script that has it load the app's chunks); styles allow inline because the editor
// (CodeMirror) and pdf.js write style elements and attributes at run time. Nothing may frame
// a page: no page of the app is shown in a frame of its own (docs/decisions.md).
export function contentSecurityPolicy(o: PolicyOptions): string {
  const connect = unique(["'self'", ...o.connect.map(origin), origin(o.storage)]);
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${o.nonce}' 'strict-dynamic'${o.dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${unique(["'self'", "blob:", "data:", origin(o.storage)]).join(" ")}`,
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    // The pdf.js worker is a module from this origin (features/project/workspace/compile/pdf).
    "worker-src 'self' blob:",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (o.https) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

function unique(sources: string[]): string[] {
  return [...new Set(sources.filter((s) => s !== ""))];
}

// HSTS asks browsers to use https for a year; only when the site is served over https.
export const HSTS = "max-age=31536000; includeSubDomains";

// pageHeaders are the headers of every page besides the policy.
export function pageHeaders(https: boolean): Record<string, string> {
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
  if (https) h["Strict-Transport-Security"] = HSTS;
  return h;
}

// newNonce is 16 random bytes in base64, fresh for each request.
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}
