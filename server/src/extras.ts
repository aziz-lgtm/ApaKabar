import { Express, RequestHandler } from "express";
import { Server } from "socket.io";
import { Pool } from "pg";

export default function extras(app: Express, io: Server, db: Pool, auth: RequestHandler,
  isFriend: (a: number, b: number) => Promise<boolean>) {
  const members = async (g: number): Promise<number[]> =>
    (await db.query("SELECT user_id FROM group_members WHERE group_id=$1", [g])).rows.map((r) => r.user_id);
  const notify = (ids: number[], event: string, data?: unknown) =>
    ids.forEach((id) => io.to(`u:${id}`).emit(event, data));

  app.get("/groups", auth, async (_req, res) => {
    res.json((await db.query(
      "SELECT g.id, g.name FROM chat_groups g JOIN group_members m ON m.group_id=g.id WHERE m.user_id=$1 ORDER BY g.id DESC",
      [res.locals.id])).rows);
  });

  app.post("/groups", auth, async (req, res) => {
    const me: number = res.locals.id;
    const name = String(req.body?.name ?? "").trim().slice(0, 40);
    const picked: number[] = Array.isArray(req.body?.members) ? req.body.members.slice(0, 50).map(Number) : [];
    const ids = [me];
    for (const id of new Set(picked)) if (Number.isInteger(id) && (await isFriend(me, id))) ids.push(id);
    if (!name || ids.length < 2) { res.sendStatus(400); return; }
    const g = (await db.query("INSERT INTO chat_groups(name) VALUES($1) RETURNING id", [name])).rows[0].id;
    await db.query("INSERT INTO group_members SELECT $1, unnest($2::int[])", [g, ids]);
    notify(ids, "groups");
    res.json({ id: g });
  });

  app.get("/groups/:id/messages", auth, async (req, res) => {
    const g = Number(req.params.id);
    if (!(await members(g)).includes(res.locals.id)) { res.sendStatus(404); return; }
    res.json((await db.query(
      `SELECT * FROM (SELECT x.id, x.sender, x.body,
         COALESCE(NULLIF(n.name,''), NULLIF(u.name,''), '…' || right(u.username,4)) AS name
       FROM group_messages x JOIN users u ON u.id=x.sender
       LEFT JOIN nicknames n ON n.owner=$2 AND n.contact=x.sender
       WHERE x.group_id=$1 ORDER BY x.id DESC LIMIT 100) t ORDER BY id`, [g, res.locals.id])).rows);
  });

  app.delete("/groups/:id/me", auth, async (req, res) => {
    await db.query("DELETE FROM group_members WHERE group_id=$1 AND user_id=$2", [Number(req.params.id), res.locals.id]);
    notify([res.locals.id], "groups");
    res.json({ ok: true });
  });

  io.on("connection", (socket) => {
    const me: number = socket.data.id;
    socket.on("gsend", async (d, ack) => {
      try {
        const g = Number(d?.group);
        const body = String(d?.body ?? "").trim().slice(0, 2000);
        const ids = await members(g);
        if (!body || !ids.includes(me)) return ack?.(false);
        await db.query("INSERT INTO group_messages(group_id,sender,body) VALUES($1,$2,$3)", [g, me, body]);
        notify(ids, "gmessage", g);
        ack?.(true);
      } catch (e) { console.error(e); ack?.(false); }
    });
    // WebRTC signaling: audio and video go between the two browsers, not through this server
    socket.on("call", async (d) => {
      try {
        const to = Number(d?.to);
        if (!(await isFriend(me, to))) return;
        io.to(`u:${to}`).emit("call", { from: me, data: d.data });
        // answered or declined here: stop ringing in my other tabs
        if (["answer", "end"].includes(d.data?.type)) socket.to(`u:${me}`).emit("call", { from: to, data: { type: "end" } });
      } catch (e) { console.error(e); }
    });
  });
}
