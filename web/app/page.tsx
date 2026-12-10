"use client";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { io, Socket } from "socket.io-client";
import Call, { Dial } from "./Call";
import Groups from "./Groups";
import { Attachment, Stories, upload } from "./Media";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
type Session = { token: string; user: { id: number; username: string } };
type User = { id: number; name: string; phone: string; last: string | null; unread: number; pending: boolean };
type Message = { id: number; sender: number; receiver: number; body: string; createdAt: string; readAt: string | null; fileId: string | null; mime: string | null };
const input = "rounded-lg border border-slate-300 bg-white px-3 py-2 outline-indigo-600";
const button = "rounded-lg bg-indigo-700 px-4 py-2 font-medium text-white disabled:opacity-50";

export default function Page() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const saved = localStorage.getItem("session");
    if (saved) setSession(JSON.parse(saved));
  }, []);
  const save = useCallback((s: Session | null) => {
    if (s) localStorage.setItem("session", JSON.stringify(s));
    else localStorage.removeItem("session");
    setSession(s);
  }, []);
  return session ? <Chat session={session} logout={() => save(null)} /> : <Auth done={save} />;
}

function Auth({ done }: { done: (s: Session) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`${API}/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      const data = await res.json();
      if (res.ok) done(data);
      else setError(data.error);
    } catch {
      setError("Can't reach the server. A free server can take a minute to wake, so try again.");
    }
    setBusy(false);
  }

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-3 rounded-2xl bg-white p-6">
        <h1 className="text-3xl font-bold text-indigo-800">Chatter</h1>
        <input name="phone" type="tel" placeholder="Phone number, e.g. 0812…" required className={input} />
        <input name="password" type="password" placeholder="Password (8+ characters)" required minLength={8} className={input} />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button disabled={busy} className={button}>{mode === "login" ? "Log in" : "Create account"}</button>
        <button type="button" className="text-sm text-indigo-700" onClick={() => setMode(mode === "login" ? "register" : "login")}>
          {mode === "login" ? "New here? Create an account" : "Have an account? Log in"}
        </button>
      </form>
    </main>
  );
}

function Chat({ session, logout }: { session: Session; logout: () => void }) {
  const me = session.user.id;
  const [users, setUsers] = useState<User[]>([]);
  const [peer, setPeer] = useState<User | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [online, setOnline] = useState<number[]>([]);
  const [typing, setTyping] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const [myName, setMyName] = useState("");
  const [editing, setEditing] = useState(false);
  const [sock, setSock] = useState<Socket | null>(null);
  const [dial, setDial] = useState<Dial | null>(null);
  const endDial = useCallback(() => setDial(null), []);
  const socket = useRef<Socket | null>(null);
  const active = useRef<number | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const get = useCallback(async (path: string, init: RequestInit = {}) => {
    const res = await fetch(API + path, { ...init, headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" } });
    if (res.status === 401) logout();
    if (!res.ok) throw new Error("Request failed");
    return res.json();
  }, [session.token]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadUsers = useCallback(() => get("/users").then((list: User[]) => {
    setUsers(list);
    if (active.current && !list.some((u) => u.id === active.current && !u.pending)) {
      active.current = null;
      setPeer(null);
    }
  }).catch(console.error), [get]);
  const loadMessages = useCallback(async (id: number) => {
    const list: Message[] = await get(`/messages/${id}`);
    if (active.current !== id) return;
    setMessages(list);
    socket.current?.emit("read", id);
  }, [get]);

  useEffect(() => { get("/me").then((m) => setMyName(m.name)).catch(console.error); }, [get]);

  useEffect(() => {
    const s = io(API, { auth: { token: session.token } });
    socket.current = s;
    setSock(s);
    s.on("connect", () => {
      loadUsers();
      if (active.current) loadMessages(active.current).catch(console.error);
    });
    s.on("presence", setOnline);
    s.on("seen", loadUsers);
    s.on("contacts", loadUsers);
    s.on("message", (m: Message) => {
      const other = m.sender === me ? m.receiver : m.sender;
      if (other === active.current) {
        setMessages((old) => (old.some((x) => x.id === m.id) ? old : [...old, m]));
        if (m.sender !== me) s.emit("read", other);
      }
      loadUsers();
    });
    s.on("read", (by: number) => {
      if (by === active.current) setMessages((old) => old.map((m) => ({ ...m, readAt: m.readAt ?? new Date().toISOString() })));
    });
    s.on("typing", (from: number) => {
      setTyping(from);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setTyping(null), 1500);
    });
    return () => { s.disconnect(); };
  }, [session.token, me, loadUsers, loadMessages]);

  useEffect(() => { bottom.current?.scrollIntoView(); }, [messages]);

  function open(u: User) {
    active.current = u.id;
    setPeer(u);
    setMessages([]);
    setText("");
    loadMessages(u.id).catch(console.error);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    try {
      await get("/contacts", { method: "POST", body: JSON.stringify({ phone: name }) });
      setName("");
      setNotice("If that account exists, they'll get your request.");
    } catch {
      setNotice("Couldn't send the request. Wait a few minutes and try again.");
    }
  }
  const respond = (id: number, accept: boolean) =>
    get(`/contacts/${id}${accept ? "/accept" : ""}`, { method: accept ? "POST" : "DELETE" }).catch(console.error);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    try {
      await get("/me", { method: "PUT", body: JSON.stringify({ name: myName }) });
      setEditing(false);
    } catch {
      alert("Couldn't save your name. Try again.");
    }
  }
  const current = users.find((u) => u.id === peer?.id) ?? peer;
  function rename() {
    const next = prompt("Save this contact as (leave empty to use their own name)", current?.name);
    if (next === null || !peer) return;
    get(`/contacts/${peer.id}/name`, { method: "PUT", body: JSON.stringify({ name: next }) }).catch(console.error);
  }

  function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!peer || !body || !socket.current?.connected) return;
    setText("");
    socket.current.emit("send", { to: peer.id, body }, (ok: boolean) => { if (!ok) setText(body); });
  }

  return (
    <main className="mx-auto flex h-dvh max-w-5xl bg-white">
      <aside className={`${peer ? "hidden md:flex" : "flex"} w-full flex-col border-r border-slate-200 md:w-80`}>
        <header className="flex items-center justify-between bg-indigo-800 p-4 text-white">
          <button onClick={() => setEditing(!editing)} className="text-left">
            <strong className="block">{myName || session.user.username}</strong>
            <span className="text-xs underline">Edit profile</span>
          </button>
          <button onClick={logout} className="text-sm underline">Log out</button>
        </header>
        {editing && (
          <form onSubmit={saveProfile} className="flex flex-wrap gap-2 bg-indigo-50 p-2">
            <span className="w-full text-sm">Your number: {session.user.username}</span>
            <input value={myName} maxLength={40} onChange={(e) => setMyName(e.target.value)} placeholder="Your name" className={`${input} min-w-0 flex-1`} />
            <button className={button}>Save</button>
          </form>
        )}
        <form onSubmit={add} className="flex gap-2 p-2">
          <input value={name} onChange={(e) => setName(e.target.value)} type="tel" placeholder="Their phone number" required className={`${input} min-w-0 flex-1`} />
          <button className={button}>Add</button>
        </form>
        {notice && <p role="status" className="px-3 text-sm text-slate-500">{notice}</p>}
        <Stories token={session.token} me={me} socket={sock} api={get} />
        <Groups api={get} socket={sock} me={me} contacts={users.filter((u) => !u.pending)} />
        <ul className="flex-1 overflow-y-auto">
          {users.map((u) => u.pending ? (
            <li key={u.id} className="flex items-center gap-3 bg-amber-50 p-3">
              <span className="min-w-0 flex-1"><b>{u.name}</b>{u.name !== u.phone && ` (${u.phone})`} wants to chat</span>
              <button onClick={() => respond(u.id, true)} className="font-medium text-indigo-700">Accept</button>
              <button onClick={() => respond(u.id, false)} className="text-slate-500">Decline</button>
            </li>
          ) : (
            <li key={u.id}>
              <button onClick={() => open(u)} className={`flex w-full items-center gap-3 p-3 text-left hover:bg-indigo-50 ${peer?.id === u.id ? "bg-indigo-100" : ""}`}>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{u.name} {online.includes(u.id) && <span className="text-xs text-emerald-700">online</span>}</span>
                  <span className="block truncate text-sm text-slate-500">{u.last ?? "Say hello"}</span>
                </span>
                {u.unread > 0 && <span className="rounded-full bg-indigo-700 px-2 text-xs text-white">{u.unread}</span>}
              </button>
            </li>
          ))}
          {users.length === 0 && <li className="p-4 text-sm text-slate-500">No contacts yet. Add someone by their phone number.</li>}
        </ul>
      </aside>

      {peer ? (
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center gap-3 border-b border-slate-200 p-4">
            <button className="md:hidden" onClick={() => { active.current = null; setPeer(null); }}>Back</button>
            <span><strong className="block">{current?.name}</strong><span className="text-xs text-slate-500">{current?.phone}</span></span>
            <span className="text-sm text-slate-500">{typing === peer.id ? "typing…" : online.includes(peer.id) ? "online" : "offline"}</span>
            <button className="ml-auto text-sm text-indigo-700" onClick={() => setDial({ id: peer.id, video: false })}>Call</button>
            <button className="text-sm text-indigo-700" onClick={() => setDial({ id: peer.id, video: true })}>Video</button>
            <button className="text-sm text-indigo-700" onClick={rename}>Rename</button>
            <button className="text-sm text-red-700" onClick={() => { if (confirm(`Remove ${current?.name}?`)) respond(peer.id, false); }}>Remove</button>
          </header>
          <div className="flex flex-1 flex-col gap-2 overflow-y-auto bg-slate-100 p-4">
            {messages.map((m) => (
              <div key={m.id} className={`max-w-[75%] rounded-2xl px-3 py-2 ${m.sender === me ? "self-end bg-indigo-700 text-white" : "self-start bg-white"}`}>
                {m.fileId ? <Attachment token={session.token} id={m.fileId} mime={m.mime ?? ""} name={m.body} />
                  : <p className="whitespace-pre-wrap break-words">{m.body}</p>}
                <small className="block text-right opacity-70">
                  {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  {m.sender === me && (m.readAt ? " ✓✓" : " ✓")}
                </small>
              </div>
            ))}
            <div ref={bottom} />
          </div>
          <form onSubmit={send} className="flex gap-2 p-3">
            <label className="cursor-pointer self-center text-sm font-medium text-indigo-700">Attach
              <input type="file" className="sr-only"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(session.token, f, peer.id); e.target.value = ""; }} />
            </label>
            <input value={text} maxLength={2000} placeholder="Message" className={`${input} min-w-0 flex-1`}
              onChange={(e) => { setText(e.target.value); socket.current?.emit("typing", peer.id); }} />
            <button className={button}>Send</button>
          </form>
        </section>
      ) : (
        <p className="m-auto hidden text-slate-500 md:block">Pick someone to start chatting.</p>
      )}
      <Call socket={sock} dial={dial} done={endDial} contacts={users} />
    </main>
  );
}
