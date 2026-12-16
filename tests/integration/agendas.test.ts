import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { expect, it, vi } from "vitest";

const url = process.env.AGENDA_TEST_URL;
it.skipIf(!url)("isolates projects, moves occurrences, protects edits and keeps one private recording snapshot", async () => {
  const sql = postgres(url!, { max: 1 });
  const server = new McpServer({name:"test",version:"1"});
  const client = new Client({name:"test",version:"1"});
  const owner = randomUUID(), other = randomUUID(), media = randomUUID(), second = randomUUID();

  const schema = "agenda_test_" + randomUUID().replaceAll("-", "");
  try {
    await sql`create schema ${sql(schema)}`;
    await drizzle(sql).transaction(async tx => {
      await tx.execute(`set local search_path to "${schema}"`);
      await tx.execute("create table media_objects(id uuid primary key, owner_id uuid, type text, deleted_at timestamptz)");
      const migration = readFileSync("drizzle/0045_meeting_agendas.sql","utf8").replace('"public"."media_objects"', '"media_objects"');
      for (const stmt of migration.split("--> statement-breakpoint")) await tx.execute(stmt);
      await tx.execute(`insert into media_objects values ('${media}','${owner}','audio',null),('${second}','${owner}','audio',null)`);
      vi.doMock("@/db", () => ({ db: tx }));
      const { publishAgenda, saveAgenda, listAgendas, attachAgenda } = await import("@/db/queries/agendas");
      const startsAt = new Date(Date.now()+86400000).toISOString();
      const draft = {title:"Weekly", startsAt, eventKey:"series:1", project:"Team A", preparedBy:"Agent A", body:"Decide on budget"};
      vi.stubEnv("ENABLE_GRANOLA", "true");
      vi.doMock("@/app/api/mcp/tools/owner", () => ({getMcpOwnerId: () => owner}));
      const { registerAgenda } = await import("@/app/api/mcp/tools/agenda");
      registerAgenda(server);
      const [a,b] = InMemoryTransport.createLinkedPair();
      await server.connect(b);
      await client.connect(a);
      const result = await client.callTool({ name:"loomola_prepare_agenda", arguments:draft });
      expect(result.content).toEqual([{type:"text",text:'{"status":"created"}'}]);
      expect(await publishAgenda(owner,draft)).toBe("unchanged");
      expect(await publishAgenda(owner,{...draft,body:"New plan"})).toBe("updated");
      expect(await publishAgenda(owner,{...draft,project:"Team B"})).toBe("conflict");
      expect(await listAgendas(other)).toEqual([]);
      const [initial] = await listAgendas(owner);
      expect(await saveAgenda(other,initial)).toBeNull();
      const edit = await saveAgenda(owner,{...initial,body:"My private plan"});
      expect(edit?.ownerEdited).toBe(true);
      expect(await saveAgenda(owner,initial)).toBeNull();
      expect(await publishAgenda(owner,draft)).toBe("owner_edited");
      const moved = {...draft,startsAt:new Date(Date.now()+90000000).toISOString()};
      expect(await publishAgenda(owner,moved)).toBe("rescheduled");
      expect(await attachAgenda(owner,media,draft)).toBeNull();
      expect(await attachAgenda(other,media,moved)).toBeNull();
      expect((await attachAgenda(owner,media,moved))?.body).toBe("My private plan");
      expect((await attachAgenda(owner,media,moved))?.id).toBe(initial.id);
      expect(await attachAgenda(owner,second,moved)).toBeNull();
      expect(await listAgendas(owner)).toEqual([]);
      expect(await listAgendas(other,media)).toEqual([]);
      expect(await publishAgenda(owner,moved)).toBe("closed");
      const [snapshot] = await listAgendas(owner,media);
      expect(await saveAgenda(owner,snapshot)).toBeNull();
      expect(await saveAgenda(owner,{...draft,body:"Manual"})).toBeTruthy();
      expect(await saveAgenda(owner,draft)).toBeNull();
    });
  } finally {
    await sql.unsafe(`drop schema if exists "${schema}" cascade`);
    await sql.end();
    await client.close();
    await server.close();
    vi.unstubAllEnvs();
    vi.doUnmock("@/app/api/mcp/tools/owner");
    vi.doUnmock("@/db");
  }
}, 20000);
