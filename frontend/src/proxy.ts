import { type NextRequest, NextResponse } from "next/server";

import { syncUrl } from "@/features/project/workspace/collab/types";
import { socketUrl } from "@/features/realtime/url";
import { contentSecurityPolicy, newNonce, pageHeaders } from "@/lib/security-headers";

// Every page gets a Content-Security-Policy with a fresh nonce and the other security
// headers (slice 29.3). Next.js reads the nonce from the request's policy and puts it on its
// own scripts, which is why every page renders per request (root layout).
//
// STORAGE_ORIGIN is where the browser reaches object storage (the host of the presigned
// URLs the API signs: S3_ENDPOINT, as 127.0.0.1 locally). APP_BASE_URL says whether the site
// is served over https, which adds HSTS. Both are read on the server at request time.
export function proxy(request: NextRequest) {
  const nonce = newNonce();
  const https = (process.env.APP_BASE_URL ?? "").startsWith("https://");
  const policy = contentSecurityPolicy({
    nonce,
    dev: process.env.NODE_ENV === "development",
    https,
    connect: [socketUrl(), syncUrl()],
    storage: process.env.STORAGE_ORIGIN || "http://127.0.0.1:9000",
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  for (const [name, value] of Object.entries(pageHeaders(https))) response.headers.set(name, value);
  return response;
}

// Pages only: the API (/api/v1, which sets its own headers), the static chunks, image
// optimisation and the icon are left out.
export const config = {
  matcher: [
    {
      source: "/((?!api/|_next/static|_next/image|favicon.ico).*)",
    },
  ],
};
