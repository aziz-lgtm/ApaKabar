"use client";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { Socket } from "socket.io-client";

type Api = (path: string, init?: RequestInit) => Promise<any>;
type Group = { id: number; name: string };
type Msg = { id: number; sender: number; body: string; name: string };

export default function Groups({ api, socket, me, contacts }: {
  api: Api; socket: Socket | null; me: number; contacts: { id: number; name: string }[];
}) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [open, setOpen] = useState<Group | null>(null);
  const [creating, setCreating] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState("");

  const load = useCallback(() => api("/groups").then(setGroups).catch(console.error), [api]);
  const loadMessages = useCallback((id: number) => api(`/groups/${id}/messages`).then(setMessages).catch(console.error), [api]);

  useEffect(() => {
    load();
    const onMessage = (g: number) => { if (g === open?.id) loadMessages(g); };
    const onConnect = () => { load(); if (open) loadMessages(open.id); };
    socket?.on("groups", load).on("gmessage", onMessage).on("connect", onConnect);
    return () => { socket?.off("groups", load).off("gmessage", onMessage).off("connect", onConnect); };
  }, [socket, open, load, loadMessages]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api("/groups", { method: "POST", body: JSON.stringify({ name: f.get("name"), members: f.getAll("member").map(Number) }) });
      setCreating(false);
    } catch { alert("Give the group a name and pick at least one contact."); }
  }

  function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!open || !body || !socket?.connected) return;
    setText("");
    socket.emit("gsend", { group: open.id, body }, (ok: boolean) => { if (!ok) setText(body); });
  }

  return (
    <div className="max-h-60 overflow-y-auto border-y border-slate-200 p-2">
      <button onClick={() => setCreating(!creating)} className="text-sm font-medium text-indigo-700">New group</button>
      {creating && (
        <form onSubmit={create} className="flex flex-col gap-1 py-2">
          <input name="name" placeholder="Group name" required maxLength={40} className="rounded border border-slate-300 p-2" />
          {contacts.map((c) => <label key={c.id}><input type="checkbox" name="member" value={c.id} /> {c.name}</label>)}
          <button className="rounded bg-indigo-700 p-2 text-white">Create group</button>
        </form>
      )}
      {groups.map((g) => (
        <button key={g.id} onClick={() => { setMessages([]); setText(""); setOpen(g); }} className="block w-full p-2 text-left font-medium hover:bg-indigo-50">{g.name}</button>
      ))}
      {open && (
        <div className="fixed inset-0 z-10 mx-auto flex max-w-2xl flex-col bg-slate-100">
          <header className="flex gap-3 bg-white p-4">
            <button onClick={() => setOpen(null)}>Back</button>
            <strong className="flex-1">{open.name}</strong>
            <button className="text-sm text-red-700" onClick={() => {
              if (confirm("Leave this group?")) api(`/groups/${open.id}/me`, { method: "DELETE" }).then(() => setOpen(null)).catch(console.error);
            }}>Leave</button>
          </header>
          {/* column-reverse keeps the view at the newest message */}
          <div className="flex flex-1 flex-col-reverse gap-2 overflow-y-auto p-4">
            {[...messages].reverse().map((m) => (
              <div key={m.id} className={`max-w-[75%] rounded-2xl px-3 py-2 ${m.sender === me ? "self-end bg-indigo-700 text-white" : "self-start bg-white"}`}>
                {m.sender !== me && <small className="block font-medium text-indigo-700">{m.name}</small>}
                <p className="whitespace-pre-wrap break-words">{m.body}</p>
              </div>
            ))}
          </div>
          <form onSubmit={send} className="flex gap-2 p-3">
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder="Message" className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white p-2" />
            <button className="rounded-lg bg-indigo-700 px-4 text-white">Send</button>
          </form>
        </div>
      )}
    </div>
  );
}
