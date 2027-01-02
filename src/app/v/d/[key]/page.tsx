import { access, messages } from "@/lib/delivery/access";
import { presignGet } from "@/lib/r2/presigned-get";
import { BrandLogo } from "@/components/brand/brand-logo";
import { Player, Verify } from "./viewer";

export const metadata = {
  title: "Shared video",
  description: "Open the video to watch.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

export default async function Delivery({
  params,
}: {
  params: Promise<{ key: string }>;
}) {
  const { key } = await params;
  const grant = await access(key);
  if (!grant || !grant.copy.result)
    return (
      <main className="mx-auto mt-32 max-w-md px-6">
        <h1 className="text-2xl font-semibold">This link is unavailable</h1>
        <p className="mt-3 text-text-muted">
          Ask the person who shared it for a current link.
        </p>
      </main>
    );
  if (!grant.allowed) return <Verify id={key} />;
  const { copy, isOwner } = grant;
  const { settings } = copy;
  const { brand, button } = settings;
  const { summary, transcript, checks } = grant.copy.result;
  const logo = brand?.logoKey ? await presignGet(brand.logoKey) : brand?.logo;
  const dark = brand?.darkKey ? await presignGet(brand.darkKey) : null;
  const accent = brand?.accent ?? "var(--accent)";
  return (
    <main className="mx-auto max-w-5xl px-4 pb-20 pt-5 sm:px-10 sm:pt-9">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        {brand &&
          (logo || dark ? (
            <BrandLogo
              light={logo ?? null}
              dark={dark}
              alt={brand.name}
              className="max-h-10 max-w-44 object-contain"
            />
          ) : (
            <strong className="text-xl tracking-tight">{brand.name}</strong>
          ))}
        {button && (
          <a
            data-video-next=""
            href={button.url}
            target="_blank"
            rel="noreferrer"
            className="rounded-full border border-border-strong bg-bg-elevated px-4 py-2 text-sm font-medium hover:underline"
          >
            {button.label} ↗
          </a>
        )}
      </header>
      {copy.libraryId && copy.state === "live" && (
        <a
          href={"/v/library/" + copy.libraryId}
          className="mb-4 inline-block text-sm text-text-muted underline"
        >
          Video library
        </a>
      )}
      <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight sm:text-4xl">
        {settings.title}
      </h1>
      {settings.intro && (
        <p className="mt-3 max-w-2xl whitespace-pre-wrap break-words leading-relaxed text-text-muted">
          {settings.intro}
        </p>
      )}
      <Player
        id={key}
        accent={accent}
        feedback={copy.feedback}
        draft={copy.state === "draft"}
        isOwner={isOwner}
        initial={copy.feedback ? await messages(key) : []}
        admin={
          isOwner
            ? {
                recording: copy.recordingId,
                recipient: copy.recipient,
                library: !!copy.libraryId,
                expires: copy.expiresAt.toISOString(),
                checks,
                privacy: grant.copy.result.privacy,
              }
            : null
        }
      />
      {summary && (
        <section className="mt-7">
          <h2 className="font-semibold">Summary</h2>
          <p className="mt-2 max-w-3xl whitespace-pre-wrap break-words leading-relaxed text-text-muted">
            {summary}
          </p>
        </section>
      )}
      {transcript && (
        <details className="mt-6 border-t border-border py-4">
          <summary className="cursor-pointer font-medium">Transcript</summary>
          <p className="mt-3 max-w-3xl whitespace-pre-wrap break-words leading-relaxed">
            {transcript}
          </p>
        </details>
      )}
    </main>
  );
}
