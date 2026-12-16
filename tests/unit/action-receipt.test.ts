import { expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerReceipt } from "@/app/api/mcp/tools/action-receipt";

const tx = vi.hoisted(() => ({
  select: vi.fn().mockReturnThis(), from: vi.fn().mockReturnThis(),
  where: vi.fn().mockReturnThis(), for: vi.fn(),
  update: vi.fn().mockReturnThis(), set: vi.fn().mockReturnThis(),
}));
vi.mock("@/db", () => ({ db: { transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } }));
vi.mock("@/app/api/mcp/tools/owner", () => ({ getMcpOwnerId: () => "owner" }));

it("accepts confirmed links once and rejects stale or conflicting receipts", async () => {
  const server = new McpServer({ name: "test", version: "1" });
  registerReceipt(server);
  const client = new Client({ name: "test", version: "1" });
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  const at = new Date();
  vi.stubEnv("ACTION_HANDOFF", JSON.stringify({
    name:"Demo", projects:["DEMO"], browse:"https://example.org/browse/", folders:{},
    excluded:[], days:14, minutes:30, since:at.toISOString(),
  }));
  const send = () => client.callTool({ name:"loomola_action_receipt", arguments:{
    mediaId:crypto.randomUUID(), itemId:crypto.randomUUID(), finalizedAt:at.toISOString(), ref:"DEMO-3",
  }});
  try {
    tx.for.mockResolvedValueOnce([{at:null}]);
    expect((await send()).isError).toBe(true);
    tx.for.mockResolvedValueOnce([{at}]).mockResolvedValueOnce([{externalRef:"DEMO-2"}]);
    expect((await send()).isError).toBe(true);
    expect(tx.set).not.toHaveBeenCalled();
    tx.for.mockResolvedValueOnce([{at}]).mockResolvedValueOnce([{externalRef:null}]);
    expect((await send()).isError).toBeFalsy();
    expect(tx.set).toHaveBeenCalledWith({externalRef:"DEMO-3", externalUrl:"https://example.org/browse/DEMO-3/"});
    tx.for.mockResolvedValueOnce([{at}]).mockResolvedValueOnce([{externalRef:"DEMO-3"}]);
    expect((await send()).isError).toBeFalsy();
    expect(tx.set).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllEnvs();
    await client.close();
    await server.close();
  }
});
