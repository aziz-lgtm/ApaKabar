import express, { Express, RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";
import { Pool } from "pg";

export default function media(app: Express, io: Server, db: Pool, auth: RequestHandler,
  isFriend: (a: number, b: number) => Promise<boolean>, friends: (id: number) => Promise<number[]>, cols: string) {
  const limit = rateLimit({ windowMs: 15 * 60_000, limit: 30 });
  const notify = async (me: number) => [me, ...(await friends(me))].forEach((id) => io.to(`u:${id}`).emit("stories"));
  const save = async (data: Buffer) => (await db.query("INSERT INTO files(data) VALUES($1) RETURNING id", [data])).rows[0].id;

  // ?to=ID sends a chat attachment, without it the upload becomes a story
  app.post("/upload", auth, limit, express.raw({ type: "application/octet-stream", limit: "2mb" }), async (req, res) => {
    const me: number = res.locals.id;
    const to = Number(req.query.to ?? 0);
    const name = String(req.query.name ?? "file").slice(0, 200);
    const mime = String(req.query.mime ?? "").slice(0, 100);
    if (!Buffer.isBuffer(req.body) || !req.body.length) { res.sendStatus(400); return; }
    if (to && !(await isFriend(me, to))) { res.sendStatus(404); return; }
    const file = await save(req.body);
    if (to) {
      const r = await db.query(
        `INSERT INTO messages(sender,receiver,body,file_id,mime) VALUES($1,$2,$3,$4,$5) RETURNING ${cols}`, [me, to, name, file, mime]);
      io.to([`u:${me}`, `u:${to}`]).emit("message", r.rows[0]);
    } else {
      await db.query("INSERT INTO stories(user_id,text,file_id,mime) VALUES($1,$2,$3,$4)", [me, name, file, mime]);
      await notify(me);
    }
    res.json({ ok: true });
  });

  app.get("/files/:id", auth, async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/.test(id)) { res.sendStatus(404); return; }
    const r = await db.query(
      `SELECT data FROM files f WHERE f.id=$1 AND (
         EXISTS(SELECT 1 FROM messages WHERE file_id=f.id AND (sender=$2 OR receiver=$2))
         OR EXISTS(SELECT 1 FROM stories s WHERE s.file_id=f.id AND s.created_at > now() - interval '24 hours'
           AND (s.user_id=$2 OR EXISTS(SELECT 1 FROM contacts c WHERE c.accepted
             AND ((c.requester=$2 AND c.target=s.user_id) OR (c.target=$2 AND c.requester=s.user_id))))))`,
      [id, res.locals.id]);
    if (!r.rows[0]) { res.sendStatus(404); return; }
    res.set("X-Content-Type-Options", "nosniff").type("application/octet-stream").send(r.rows[0].data);
  });

  app.post("/stories", auth, limit, async (req, res) => {
    const text = String(req.body?.text ?? "").trim().slice(0, 500);
    if (!text) { res.sendStatus(400); return; }
    await db.query("INSERT INTO stories(user_id,text) VALUES($1,$2)", [res.locals.id, text]);
    await notify(res.locals.id);
    res.json({ ok: true });
  });

  app.get("/stories", auth, async (_req, res) => {
    await db.query(`WITH old AS (DELETE FROM stories WHERE created_at < now() - interval '24 hours' RETURNING file_id)
      DELETE FROM files WHERE id IN (SELECT file_id FROM old)`);
    const ids = [res.locals.id, ...(await friends(res.locals.id))];
    res.json((await db.query(
      `SELECT s.id, s.user_id AS "userId", s.text, s.file_id AS "fileId", s.mime,
         COALESCE(NULLIF(n.name,''), NULLIF(u.name,''), u.username) AS name
       FROM stories s JOIN users u ON u.id=s.user_id
       LEFT JOIN nicknames n ON n.owner=$2 AND n.contact=s.user_id
       WHERE s.user_id = ANY($1::int[]) ORDER BY s.id DESC`, [ids, res.locals.id])).rows);
  });

  app.delete("/stories/:id", auth, async (req, res) => {
    await db.query(`WITH old AS (DELETE FROM stories WHERE id=$1 AND user_id=$2 RETURNING file_id)
      DELETE FROM files WHERE id IN (SELECT file_id FROM old)`, [Number(req.params.id), res.locals.id]);
    await notify(res.locals.id);
    res.json({ ok: true });
  });
}
