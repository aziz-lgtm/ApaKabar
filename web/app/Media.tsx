"use client";
import { useCallback, useEffect, useState } from "react";
import { Socket } from "socket.io-client";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export async function upload(token: string, file: File, to?: number) {
  if (file.size > 2 * 1024 * 1024) return alert("The file must be 2 MB or smaller.");
  const query = new URLSearchParams({ name: file.name, mime: file.type, to: String(to ?? 0) });
  const res = await fetch(`${API}/upload?${query}`, {
    method: "POST", body: file,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
  }).catch(() => null);
  if (!res?.ok) alert("Upload failed. Try again.");
}

export function Attachment({ token, id, mime, name }: { token: string; id: string; mime: string; name: string }) {
  const [url, setUrl] = useState("");
  // only media gets its real type; anything else (HTML, SVG...) can only be downloaded
  const kind = /^(image\/(png|jpe?g|gif|webp)|video\/|audio\/)/.test(mime) ? mime.split("/")[0] : "file";

  useEffect(() => {
    let made = "";
    let gone = false;
    fetch(`${API}/files/${id}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(r.status)))
      .then((b) => {
        if (gone) return;
        made = URL.createObjectURL(new Blob([b], { type: kind === "file" ? "application/octet-stream" : mime }));
        setUrl(made);
      })
      .catch(console.error);
    return () => { gone = true; URL.revokeObjectURL(made); };
  }, [token, id, mime, kind]);

  if (!url) return <p>Loading {name}…</p>;
  if (kind === "image") return <img src={url} alt={name} className="max-h-72 rounded" />;
  if (kind === "video") return <video src={url} controls className="max-h-72 rounded" />;
  if (kind === "audio") return <audio src={url} controls />;
  return <a href={url} download={name} className="break-all underline">{name}</a>;
}

type Story = { id: number; userId: number; name: string; text: string; fileId: string | null; mime: string | null };

export function Stories({ token, me, socket, api }: {
  token: string; me: number; socket: Socket | null; api: (path: string, init?: RequestInit) => Promise<any>;
}) {
  const [stories, setStories] = useState<Story[]>([]);
  const [open, setOpen] = useState<Story | null>(null);
  const load = useCallback(() => api("/stories").then(setStories).catch(console.error), [api]);

  useEffect(() => {
    load();
    socket?.on("stories", load).on("contacts", load);
    return () => { socket?.off("stories", load).off("contacts", load); };
  }, [socket, load]);

  return (
    <div className="border-t border-slate-200 p-2">
      <div className="flex gap-3 text-sm font-medium text-indigo-700">
        <label className="cursor-pointer">Photo or video story
          <input type="file" accept="image/*,video/*" className="sr-only"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(token, f); e.target.value = ""; }} />
        </label>
        <button onClick={() => {
          const text = prompt("Your story");
          if (text) api("/stories", { method: "POST", body: JSON.stringify({ text }) }).catch(console.error);
        }}>Text story</button>
      </div>
      <div className="flex gap-2 overflow-x-auto pt-2">
        {stories.map((s) => (
          <button key={s.id} onClick={() => setOpen(s)} className="shrink-0 rounded-full border-2 border-emerald-600 px-3 py-1 text-sm">
            {s.userId === me ? "You" : s.name}
          </button>
        ))}
      </div>
      {open && (
        <div className="fixed inset-0 z-10 flex flex-col items-center justify-center gap-4 bg-slate-900 p-4 text-white">
          <strong>{open.name}</strong>
          {open.fileId ? <Attachment token={token} id={open.fileId} mime={open.mime ?? ""} name={open.text} />
            : <p className="whitespace-pre-wrap text-2xl">{open.text}</p>}
          <div className="flex gap-6">
            <button onClick={() => setOpen(null)}>Close</button>
            {open.userId === me && <button className="text-red-300" onClick={() => api(`/stories/${open.id}`, { method: "DELETE" }).then(() => setOpen(null)).catch(console.error)}>Delete</button>}
          </div>
        </div>
      )}
    </div>
  );
}
