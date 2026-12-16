import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { agentDraft, publishAgenda } from "@/db/queries/agendas";
import { enableGranola } from "@/lib/feature-flags";
import { getMcpOwnerId } from "./owner";
import { errorContent, jsonContent } from "./shared";

export function registerAgenda(server: McpServer) {
  server.registerTool("loomola_prepare_agenda", {
    title: "Prepare a private meeting agenda",
    description: "On user request, put a private agenda in Loomola Coming up for one upcoming meeting. Verify the confirmed calendar event first. Use eventKey google:<instance-id> (never the series ID), exact title, startsAt with timezone, preparedBy and freeform plain text body. Project optional. Adapt to the project. Skip time allocations unless requested. Stop on owner_edited, closed or conflict.",
    inputSchema: agentDraft,
  }, async draft => {
    if (!enableGranola()) return errorContent("disabled", "Meeting notes are disabled.");
    return jsonContent({ status: await publishAgenda(await getMcpOwnerId(), draft) });
  });
}
