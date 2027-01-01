"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

export function FolderBrandSettings({ folderId, folderName, defaultId, brands }: {
  folderId: string;
  folderName: string;
  defaultId: string | null;
  brands: { id: string; name: string }[];
}) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(defaultId ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const current = brands.find((brand) => brand.id === defaultId);

  async function save() {
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/folders/${folderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultBrandProfileId: value || null }),
      });
      if (!response.ok) {
        setError("Couldn’t save. Refresh to check that the folder and brand still exist.");
        return;
      }
      router.refresh();
      dialog.current?.close();
    } catch {
      setError("Couldn’t connect. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-3 mt-1 max-w-full"
        aria-haspopup="dialog"
        onClick={() => {
          setValue(defaultId ?? "");
          setError("");
          dialog.current?.showModal();
        }}
      >
        <Settings2 className="size-4 shrink-0" />
        Folder settings
        {current && <span className="truncate text-text">· {current.name}</span>}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby="folder-settings-title"
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl border border-border bg-bg p-6 text-text shadow-xl backdrop:bg-black/50"
        onCancel={(event) => { if (saving) event.preventDefault(); }}
      >
        <h2 id="folder-settings-title" className="break-words text-lg font-semibold">{folderName}</h2>
        <label htmlFor="folder-brand" className="mb-2 mt-5 block text-sm font-medium">Default brand</label>
        <Select id="folder-brand" value={value} disabled={saving} onChange={(event) => setValue(event.target.value)}>
          <option value="">No default</option>
          {brands.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </Select>
        <p className="mt-2 text-sm text-text-muted">
          Only unbranded videos added from now on get this brand. Removing a video keeps its brand.
          Sharing settings stay the same.
        </p>
        {!brands.length && <Link className="mt-2 inline-block text-sm underline" href="/brands">Create a brand</Link>}
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-6 flex justify-end gap-2">
          <Button disabled={saving} variant="ghost" onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button disabled={saving || value === (defaultId ?? "")} onClick={save}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </dialog>
    </>
  );
}
