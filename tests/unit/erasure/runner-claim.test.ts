import { describe, expect, it, vi } from "vitest";

const claim = vi.hoisted(() => ({ result: { data: [] as unknown[] | null, error: null as { message: string } | null } }));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ rpc: async () => claim.result }),
}));

import { runPendingErasureJobs } from "@/lib/erasure/runner";

describe("runPendingErasureJobs", () => {
  it("is ok when the queue is empty (control)", async () => {
    await expect(runPendingErasureJobs()).resolves.toMatchObject({ outcome: "ok", claimed: 0 });
  });
  it("is unavailable when the queue cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    claim.result = { data: null, error: { message: "down" } };
    await expect(runPendingErasureJobs()).resolves.toMatchObject({ outcome: "unavailable" });
  });
});
