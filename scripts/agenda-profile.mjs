// On demand, use one explicit calendar occurrence. A supplied profile list
// must match exactly. Never fall back to a different project on a mismatch.
export function prepareAgenda(profiles, event, body, now = Date.now(), author = {}) {
  if (typeof event?.id !== "string" || !event.id.trim() ||
      typeof event.summary !== "string" || !event.summary.trim() ||
      event.status !== "confirmed" || event.my_response_status === "declined" ||
      !/T.*(Z|[+-]\d\d:\d\d)$/.test(event.start) ||
      !Number.isFinite(Date.parse(event.start)) || Date.parse(event.start) <= now) {
    throw new Error("Expected a confirmed, upcoming calendar occurrence with a timezone");
  }
  let { project = "", preparedBy } = author;
  if (profiles !== null) {
    const matches = profiles.filter(p => p.series && p.series === event.recurring_event_id && p.title === event.summary);
    if (matches.length !== 1 || !matches[0].project?.trim()) throw new Error("Expected one matching meeting profile");
    ({ project, preparedBy } = matches[0]);
  }
  if (typeof project !== "string" || project.trim().length > 100 ||
      typeof preparedBy !== "string" || !preparedBy.trim() || preparedBy.trim().length > 80 ||
      typeof body !== "string" || !body.trim() || body.trim().length > 20000)
    throw new Error("Invalid project, author or agenda body");
  return {
    title: event.summary.trim(), startsAt: event.start, eventKey: "google:" + event.id,
    project: project.trim(), preparedBy: preparedBy.trim(), body: body.trim(),
  };
}
