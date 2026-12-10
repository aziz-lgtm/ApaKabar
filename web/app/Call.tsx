"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Socket } from "socket.io-client";

export type Dial = { id: number; video: boolean };
type State = Dial & { status: "incoming" | "calling" | "connected" };

export default function Call({ socket, dial, done, contacts }: {
  socket: Socket | null; dial: Dial | null; done: () => void; contacts: { id: number; name: string }[];
}) {
  const [call, setCall] = useState<State | null>(null);
  const now = useRef<State | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const offer = useRef<RTCSessionDescriptionInit | null>(null);
  const ice = useRef<RTCIceCandidateInit[]>([]);
  const local = useRef<HTMLVideoElement>(null);
  const remote = useRef<HTMLVideoElement>(null);

  const update = (c: State | null) => { now.current = c; setCall(c); };
  const signal = useCallback((to: number, data: object) => { socket?.emit("call", { to, data }); }, [socket]);
  const reset = useCallback(() => {
    pc.current?.close();
    stream.current?.getTracks().forEach((t) => t.stop());
    pc.current = null; stream.current = null; offer.current = null; ice.current = [];
    update(null);
    done();
  }, [done]);
  const hangUp = useCallback(() => {
    if (now.current) signal(now.current.id, { type: "end" });
    reset();
  }, [signal, reset]);

  async function connect(c: State) {
    const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: c.video });
    if (now.current !== c) { media.getTracks().forEach((t) => t.stop()); return null; } // cancelled meanwhile
    stream.current = media;
    if (local.current) local.current.srcObject = media;
    const p = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] });
    media.getTracks().forEach((t) => p.addTrack(t, media));
    p.onicecandidate = (e) => { if (e.candidate) signal(c.id, { type: "ice", candidate: e.candidate }); };
    p.ontrack = (e) => { if (remote.current) remote.current.srcObject = e.streams[0]; };
    p.onconnectionstatechange = () => { if (p.connectionState === "failed") hangUp(); };
    pc.current = p;
    return p;
  }

  async function flush() {
    for (const c of ice.current.splice(0)) await pc.current?.addIceCandidate(c);
  }

  const fail = (e: unknown) => {
    console.error(e);
    hangUp();
    alert("Call failed. Allow the microphone and camera, and use localhost or HTTPS.");
  };

  async function start(d: Dial) {
    const c: State = { ...d, status: "calling" };
    update(c);
    try {
      const p = await connect(c);
      if (!p) return;
      await p.setLocalDescription(await p.createOffer());
      signal(c.id, { type: "offer", sdp: p.localDescription, video: c.video });
    } catch (e) { fail(e); }
  }

  async function answer() {
    if (!now.current || !offer.current) return;
    const c: State = { ...now.current, status: "connected" };
    update(c);
    try {
      const p = await connect(c);
      if (!p) return;
      await p.setRemoteDescription(offer.current);
      await flush();
      await p.setLocalDescription(await p.createAnswer());
      signal(c.id, { type: "answer", sdp: p.localDescription });
    } catch (e) { fail(e); }
  }

  useEffect(() => { if (dial && !now.current) start(dial); }, [dial]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onCall = async ({ from, data }: { from: number; data: any }) => {
      const c = now.current;
      if (data.type === "offer") {
        if (c) return signal(from, { type: "end" }); // busy
        offer.current = data.sdp;
        update({ id: from, video: !!data.video, status: "incoming" });
      } else if (c?.id !== from) {
        return;
      } else if (data.type === "ice") {
        ice.current.push(data.candidate);
        if (pc.current?.remoteDescription) await flush();
      } else if (data.type === "answer" && pc.current) {
        update({ ...c, status: "connected" });
        await pc.current.setRemoteDescription(data.sdp);
        await flush();
      } else if (data.type === "end") reset();
    };
    socket?.on("call", onCall);
    return () => { socket?.off("call", onCall); };
  }, [socket, signal, reset]);

  if (!call) return null;
  return (
    <div className="fixed inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-slate-900 p-4 text-white">
      <p>{call.video ? "Video" : "Voice"} call: {contacts.find((u) => u.id === call.id)?.name} ({call.status})</p>
      <video ref={remote} autoPlay playsInline className={call.video ? "max-h-[60vh] w-full" : "h-0 w-0"} />
      <video ref={local} autoPlay playsInline muted className={call.video ? "w-32 rounded" : "hidden"} />
      <div className="flex gap-4">
        {call.status === "incoming" && <button onClick={answer} className="rounded-full bg-emerald-600 px-6 py-3">Answer</button>}
        <button onClick={hangUp} className="rounded-full bg-red-600 px-6 py-3">{call.status === "incoming" ? "Decline" : "Hang up"}</button>
      </div>
    </div>
  );
}
