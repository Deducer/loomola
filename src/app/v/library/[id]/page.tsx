import Link from "next/link";
import { Play } from "lucide-react";
import { BrandLogo } from "@/components/brand/brand-logo";
import { presignGet } from "@/lib/r2/presigned-get";
import { library } from "@/lib/delivery/library";
import { time } from "@/lib/delivery/model";
import { Verify } from "../../d/[key]/viewer";

export const metadata = {
  title: "Private video library",
  description: "Verify your email to open this collection.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";
export default async function Library({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const data = await library((await params).id);
  if (!data)
    return (
      <main className="mx-auto mt-32 max-w-md px-5">
        <h1 className="text-2xl font-semibold">This library is unavailable</h1>
        <p className="mt-3">Ask the sender for a current link.</p>
      </main>
    );
  if (data.verify) return <Verify id={data.verify} library />;
  const { items, brand } = data;
  const light = brand?.logoKey ? await presignGet(brand.logoKey) : brand?.logo;
  const dark = brand?.darkKey ? await presignGet(brand.darkKey) : null;
  return (
    <main className="mx-auto max-w-4xl px-5 py-10 sm:px-10">
      {light || dark ? (
        <BrandLogo
          light={light ?? null}
          dark={dark}
          alt={brand?.name ?? ""}
          className="mb-8 max-h-10 max-w-48 object-contain"
        />
      ) : (
        <strong>{brand?.name}</strong>
      )}
      <h1 className="mb-6 mt-3 text-3xl font-semibold tracking-tight">
        Your video library
      </h1>
      <ul className="divide-y divide-border">
        {items?.map((item) => (
          <li key={item.id}>
            <Link
              href={"/v/d/" + item.id}
              prefetch={false}
              className="group flex items-center gap-4 py-5"
            >
              <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-lg bg-bg-subtle sm:w-48">
                {/* Protected posters must go directly to the authenticated media route. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  loading="lazy"
                  src={"/api/v/d/" + item.id + "/poster"}
                  alt=""
                  className="size-full object-contain"
                />
              </div>
              <div className="min-w-0 grow">
                <h2 className="break-words font-semibold group-hover:underline sm:text-lg">
                  {item.title}
                </h2>
                <p className="mt-1 text-sm text-text-muted">
                  {time(item.duration)} · Available until{" "}
                  {item.expires.toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    timeZone: "UTC",
                  })}{" "}
                  UTC
                </p>
              </div>
              <Play
                aria-hidden
                size={20}
                className="shrink-0"
                style={{ color: brand?.accent }}
              />
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
