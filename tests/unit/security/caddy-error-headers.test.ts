import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The pre-launch gate's 401 comes from Caddy's handle_errors, never from the app,
// so the app's own CSP does not cover it. The block must send one itself.
const caddy = readFileSync(join(process.cwd(), "deploy/getsetpaid.caddy"), "utf8");
const errorBlock = caddy.slice(caddy.indexOf("handle_errors {"), caddy.indexOf("respond \"{err.status_code}"));

describe("Caddy error responses", () => {
  it("send a CSP that loads nothing and cannot be framed", () => {
    expect(errorBlock).toContain(`Content-Security-Policy "default-src 'none'; frame-ancestors 'none'"`);
  });

  it("keep the other security headers", () => {
    for (const h of ["Strict-Transport-Security", "X-Content-Type-Options", "X-Frame-Options", "Referrer-Policy", "-Server"])
      expect(errorBlock).toContain(h);
  });
});
