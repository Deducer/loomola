import { access, messages } from "@/lib/delivery/access";
import { presignGet } from "@/lib/r2/presigned-get";
import { BrandLogo } from "@/components/brand/brand-logo";
import { ArrowUpRight, Library } from "lucide-react";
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
    <main
      className={
        "client-film mx-auto px-4 pb-16 pt-5 sm:px-9 sm:pt-8 " +
        (copy.feedback ? "max-w-[1540px]" : "max-w-6xl")
      }
    >
      {(brand || button || (copy.libraryId && copy.state === "live")) && (
        <header className="mb-7 flex flex-wrap items-center gap-4 border-b border-border pb-5 sm:mb-9">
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
          <span className="grow" />
          {copy.libraryId && copy.state === "live" && (
            <a
              href={"/v/library/" + copy.libraryId}
              className="inline-flex items-center gap-2 text-sm text-text-muted hover:text-text"
            >
              <Library size={16} />
              Video library
            </a>
          )}
          {button && (
            <a
              data-video-next=""
              href={button.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-text px-5 py-2 text-sm font-semibold text-bg hover:opacity-90"
            >
              {button.label} <ArrowUpRight size={16} />
            </a>
          )}
        </header>
      )}
      <h1 className="max-w-4xl text-balance break-words text-[1.65rem] font-semibold leading-[1.12] tracking-[-0.035em] sm:text-[clamp(2rem,3.3vw,2.8rem)]">
        {settings.title}
      </h1>
      {settings.intro && (
        <p className="mt-3 max-w-2xl whitespace-pre-wrap break-words leading-relaxed text-text-muted">
          {settings.intro}
        </p>
      )}
      <Player
        id={key}
        duration={grant.copy.result.duration}
        accent={accent}
        feedback={copy.feedback}
        draft={copy.state === "draft"}
        isOwner={isOwner}
        initial={
          copy.feedback
            ? (await messages(key)).map((m) => ({
                ...m,
                createdAt: m.createdAt.toISOString(),
              }))
            : []
        }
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
