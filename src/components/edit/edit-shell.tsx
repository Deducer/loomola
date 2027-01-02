"use client";

import {
  useEffect,
  useState,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  SlidersHorizontal,
  Send,
  ChartNoAxesColumn,
  Download,
} from "lucide-react";
import { ClientDeliveries } from "./client-deliveries";

export function EditShell({
  copies,
  activity,
  preview,
  header,
  settings,
  versions = null,
  trim,
  clips,
  downloads,
  analytics,
  danger,
  stickyPreview = true,
}: {
  copies: Omit<ComponentProps<typeof ClientDeliveries>, "active"> | null;
  activity: ReactNode;
  preview: ReactNode;
  header: ReactNode;
  settings: ReactNode;
  versions?: ReactNode;
  trim: ReactNode;
  clips: ReactNode;
  downloads: ReactNode;
  analytics: ReactNode;
  danger: ReactNode;
  stickyPreview?: boolean;
}) {
  const [hash, select] = useState("");
  const original = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function change() {
      select(location.hash);
    }
    change();
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  const destinations = [
    { id: "#edit", label: "Edit", Icon: SlidersHorizontal },
    ...(copies ? [{ id: "#copies", label: "Client copies", Icon: Send }] : []),
    ...(activity
      ? [{ id: "#activity", label: "Viewer activity", Icon: ChartNoAxesColumn }]
      : []),
    ...(downloads ? [{ id: "#files", label: "Files", Icon: Download }] : []),
  ];
  const selected = destinations.find((t) => t.id === hash)?.id ?? "#edit";
  useEffect(() => {
    if (selected !== "#edit")
      original.current?.querySelectorAll("video").forEach((v) => v.pause());
  }, [selected]);

  return (
    <div className="edit-workspace" data-section={selected.slice(1)}>
      {header}
      <nav
        className="my-6 flex flex-wrap gap-x-5 border-b border-border sm:gap-x-8"
        aria-label="Recording tools"
      >
        {destinations.map(({ id, label, Icon }) => (
          <a
            key={id}
            href={id}
            aria-current={selected === id ? "page" : undefined}
            className="inline-flex items-center gap-2 border-b-2 border-transparent py-3 text-sm font-medium text-text-muted hover:text-text aria-[current=page]:border-accent aria-[current=page]:text-text"
          >
            <Icon size={16} />
            {label}
          </a>
        ))}
      </nav>
      <div ref={original} hidden={selected !== "#edit"}>
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div
            className={stickyPreview ? "min-w-0 lg:sticky lg:top-6" : "min-w-0"}
          >
            {preview}
          </div>
          <aside
            aria-label="Editing tools"
            className="min-w-0 space-y-7 border-border lg:border-l lg:pl-6"
          >
            {trim}
            {settings}
            {versions}
            {clips}
            {!activity && analytics}
            <details className="border-t border-border pt-4 text-sm">
              <summary className="mb-3 cursor-pointer text-text-muted">
                Manage recording
              </summary>
              {danger}
            </details>
          </aside>
        </div>
      </div>
      {copies && (
        <div hidden={selected !== "#copies"}>
          <ClientDeliveries
            key={JSON.stringify([
              copies.recordingId,
              copies.title,
              copies.brand,
              copies.locked,
              copies.start,
              copies.end,
            ])}
            {...copies}
            active={selected === "#copies"}
          />
        </div>
      )}
      {selected === "#activity" && (
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          {activity}
          {analytics}
        </div>
      )}
      {selected === "#files" && <div className="max-w-3xl">{downloads}</div>}
    </div>
  );
}
