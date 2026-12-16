import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const url = process.env.ACTION_PROGRESS_TEST_URL;
it.skipIf(!url)("syncs only matching owner links, allows reopening, and rejects older observations", async () => {
  const sql = postgres(url!, { max: 1 });
  const owner = randomUUID(), note = randomUUID(), item = randomUUID();
  const server = new McpServer({name:"test", version:"1"});
  const client = new Client({name:"test", version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  vi.doMock("@/db", () => ({ db: drizzle(sql) }));
  vi.doMock("@/app/api/mcp/tools/owner", () => ({ getMcpOwnerId: () => owner }));
  vi.stubEnv("ACTION_HANDOFF", JSON.stringify({ name:"Tracker", projects:["DEMO"], folders:{}, excluded:[],
    browse:"https://example.org/", days:14, minutes:30, since:"2026-01-01T00:00:00Z" }));
  try {
    await sql`create temp table media_objects(id uuid primary key, owner_id uuid, type text, deleted_at timestamptz)`;
    await sql`create temp table action_items(id uuid primary key, owner_id uuid, media_object_id uuid,
      state text, external_ref text, external_url text)`;
    for (const statement of readFileSync("drizzle/0044_action_progress.sql","utf8").split("--> statement-breakpoint"))
      await sql.unsafe(statement);
    await sql`insert into media_objects values (${note}, ${owner}, 'audio', null)`;
    await sql`insert into action_items values
      (${item}, ${owner}, ${note}, 'approved','DEMO-9','https://example.org/9'),
      (gen_random_uuid(), ${owner}, ${note}, 'approved','Note only',null),
      (gen_random_uuid(), gen_random_uuid(), ${note}, 'approved','DEMO-1','https://example.org/1'),
      (gen_random_uuid(), ${owner}, ${note}, 'rejected','DEMO-2','https://example.org/2')`;
    const { registerProgress } = await import("@/app/api/mcp/tools/action-progress");
    registerProgress(server);
    await server.connect(b);
    await client.connect(a);
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({name, arguments:args});
      const body = (result.content as {text:string}[])[0].text;
      expect(result.isError,body).toBeFalsy();
      return JSON.parse(body);
    }
    const { links } = await call("loomola_action_links", {});
    expect(links).toEqual([{itemId:item, ref:"DEMO-9"}]);
    async function write(status: string, day: number, ref = "DEMO-9") {
      const checkedAt = new Date(Date.now()-day*86400000).toISOString();
      const response = await call("loomola_action_progress", {checkedAt,updates:[{itemId:item,ref,status}]});
      return response.saved;
    }
    expect(await write("completed",5,"DEMO-3")).toBe(0);
    expect(await write("completed",4)).toBe(1);
    expect(await write("in_progress",3)).toBe(1);
    expect(await write("completed",6)).toBe(0);
    await sql`update media_objects set deleted_at = now()`;
    expect(await write("canceled",1)).toBe(0);
    expect((await call("loomola_action_links", {})).links).toEqual([]);
    expect((await sql`select state, external_status from action_items where id=${item}`)[0])
      .toEqual({state:"approved",external_status:"in_progress"});
  } finally {
    await client.close();
    await server.close();
    await sql.end();
    vi.unstubAllEnvs();
    vi.doUnmock("@/db");
    vi.doUnmock("@/app/api/mcp/tools/owner");
  }
}, 20000);
