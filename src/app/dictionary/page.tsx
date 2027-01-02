import { importedDictionary } from "@/db/queries/vocabulary";
import { notFound } from "next/navigation";
import { listDictionaryTerms } from "@/db/queries/dictionary-terms";
import { DictionaryManager } from "@/components/dictionary/dictionary-manager";
import { TopNav } from "@/components/nav/top-nav";
import { enableGranola } from "@/lib/feature-flags";
import { requireAuth } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

export default async function DictionaryPage() {
  const user = await requireAuth();
  if (!enableGranola()) notFound();

  const [terms, imported] = await Promise.all([
    listDictionaryTerms(user.id),
    importedDictionary(user.id),
  ]);

  return (
    <>
      <TopNav
        userEmail={user.email ?? "unknown"}
        activePath="dictionary"
        granolaEnabled
      />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-text">
            Dictionary
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            Teach Loomola the names, companies, and phrases your meetings
            actually use.
          </p>
        </div>
        {imported && (
          <details className="mb-6 rounded-xl border border-border p-4 text-sm">
            <summary className="cursor-pointer font-medium">
              VoiceInk · {imported.words.length} words ·{" "}
              {imported.corrections.length} corrections
            </summary>
            <p className="my-3 text-text-muted">
              Edit these in VoiceInk. Your entries below take priority. Last
              changed {imported.updatedAt.toISOString().slice(0, 10)}.
            </p>
            <p className="break-words leading-6">
              {imported.words.join(" · ")}
            </p>
            <ul className="mt-3 space-y-1">
              {imported.corrections.map(([wrong, right]) => (
                <li key={wrong}>
                  {wrong} → {right}
                </li>
              ))}
            </ul>
          </details>
        )}
        <DictionaryManager initialTerms={terms} />
      </main>
    </>
  );
}
