import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { createServer } from "http";
import { Server } from "socket.io";
import { Pool } from "pg";
import extras from "./extras";
import media from "./media";

const { DATABASE_URL, JWT_SECRET, CLIENT_URL = "http://localhost:3000", PORT = "4000" } = process.env;
if (!DATABASE_URL || !JWT_SECRET) throw new Error("DATABASE_URL and JWT_SECRET are required");

const db = new Pool({ connectionString: DATABASE_URL });
db.on("error", (e) => console.error(e)); // idle connections can drop on free databases
const app = express();
app.set("trust proxy", 1);
app.use(cors({ origin: CLIENT_URL }), express.json({ limit: "10kb" }));
const http = createServer(app);
const io = new Server(http, { cors: { origin: CLIENT_URL } });

const verify = (token: string) => (jwt.verify(token, JWT_SECRET) as { id: number }).id;
const auth = (req: Request, res: Response, next: NextFunction) => {
  try {
    res.locals.id = verify(req.headers.authorization?.split(" ")[1] ?? "");
    next();
  } catch {
    res.status(401).json({ error: "Please log in again" });
  }
};

// 0812-3456 and +62 812 3456 become the same number (leading 0 = Indonesia)
const phoneOf = (v: unknown) => String(v ?? "").replace(/[\s()+-]/g, "").replace(/^0/, "62");
const clean = (v: unknown) => String(v ?? "").trim().slice(0, 40);

app.get("/health", (_req, res) => { res.send("ok"); });

app.post("/auth/:mode", rateLimit({ windowMs: 15 * 60_000, limit: 30 }), async (req, res) => {
  const username = phoneOf(req.body?.phone); // the username column holds the phone number
  const password = String(req.body?.password ?? "");
  if (!/^[1-9]\d{7,14}$/.test(username) || password.length < 8 || password.length > 72) {
    res.status(400).json({ error: "Enter a valid phone number and a password of 8-72 characters." });
    return;
  }
  let user;
  if (req.params.mode === "register") {
    const r = await db.query(
      "INSERT INTO users(username,password) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING id,username",
      [username, await bcrypt.hash(password, 10)]
    );
    user = r.rows[0];
    if (!user) { res.status(409).json({ error: "That number is already registered" }); return; }
  } else {
    const r = await db.query("SELECT * FROM users WHERE username=$1", [username]);
    if (!r.rows[0] || !(await bcrypt.compare(password, r.rows[0].password))) {
      res.status(401).json({ error: "Wrong number or password" });
      return;
    }
    user = { id: r.rows[0].id, username };
  }
  res.json({ user, token: jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: "7d" }) });
});

const PAIR = "((requester=$1 AND target=$2) OR (requester=$2 AND target=$1))";
const isFriend = async (a: number, b: number) =>
  (await db.query(`SELECT 1 FROM contacts WHERE accepted AND ${PAIR}`, [a, b])).rows.length > 0;
const changed = (a: number, b: number) => {
  io.to([`u:${a}`, `u:${b}`]).emit("contacts");
  Promise.all([presence(a), presence(b)]).catch(console.error);
};

// Only accepted contacts, plus requests sent to me
app.get("/users", auth, async (_req, res) => {
  const r = await db.query(
    `SELECT u.id, u.username AS phone, COALESCE(NULLIF(n.name,''), NULLIF(u.name,''), u.username) AS name, NOT c.accepted AS pending, m.body AS last,
       (SELECT count(*)::int FROM messages WHERE sender=u.id AND receiver=$1 AND read_at IS NULL) AS unread
     FROM contacts c
     JOIN users u ON u.id = CASE WHEN c.requester=$1 THEN c.target ELSE c.requester END
     LEFT JOIN nicknames n ON n.owner=$1 AND n.contact=u.id
     LEFT JOIN LATERAL (
       SELECT body, created_at FROM messages
       WHERE (sender=u.id AND receiver=$1) OR (sender=$1 AND receiver=u.id)
       ORDER BY id DESC LIMIT 1) m ON true
     WHERE c.target=$1 OR (c.requester=$1 AND c.accepted)
     ORDER BY c.accepted, m.created_at DESC NULLS LAST, name`,
    [res.locals.id]
  );
  res.json(r.rows);
});

extras(app, io, db, auth, isFriend);

app.post("/contacts", auth, rateLimit({ windowMs: 15 * 60_000, limit: 20 }), async (req, res) => {
  const me: number = res.locals.id;
  const phone = phoneOf(req.body?.phone);
  const other = (await db.query("SELECT id FROM users WHERE username=$1 AND id<>$2", [phone, me])).rows[0];
  if (other) {
    await db.query("UPDATE contacts SET accepted=true WHERE requester=$1 AND target=$2", [other.id, me]);
    await db.query("INSERT INTO contacts(requester,target) VALUES($1,$2) ON CONFLICT DO NOTHING", [me, other.id]);
    changed(me, other.id);
  }
  res.json({ ok: true }); // same answer either way
});

app.get("/me", auth, async (_req, res) => {
  res.json((await db.query("SELECT name FROM users WHERE id=$1", [res.locals.id])).rows[0]);
});

app.put("/me", auth, async (req, res) => {
  const me: number = res.locals.id;
  await db.query("UPDATE users SET name=$1 WHERE id=$2", [clean(req.body?.name), me]);
  (await friends(me)).forEach((id) => io.to(`u:${id}`).emit("contacts"));
  res.json({ ok: true });
});

// A nickname is visible only to the person who saved it
app.put("/contacts/:id/name", auth, async (req, res) => {
  const me: number = res.locals.id;
  const other = Number(req.params.id);
  if (!(await isFriend(me, other))) { res.sendStatus(404); return; }
  await db.query(
    "INSERT INTO nicknames VALUES($1,$2,$3) ON CONFLICT (owner,contact) DO UPDATE SET name=$3",
    [me, other, clean(req.body?.name)]);
  io.to(`u:${me}`).emit("contacts");
  res.json({ ok: true });
});

app.post("/contacts/:id/accept", auth, async (req, res) => {
  const other = Number(req.params.id);
  await db.query("UPDATE contacts SET accepted=true WHERE requester=$1 AND target=$2", [other, res.locals.id]);
  changed(res.locals.id, other);
  res.json({ ok: true });
});

app.delete("/contacts/:id", auth, async (req, res) => {
  const other = Number(req.params.id);
  await db.query(`DELETE FROM contacts WHERE ${PAIR}`, [res.locals.id, other]);
  changed(res.locals.id, other);
  res.json({ ok: true });
});

const COLS = `id, sender, receiver, body, created_at AS "createdAt", read_at AS "readAt", file_id AS "fileId", mime`;

app.get("/messages/:peer", auth, async (req, res) => {
  const peer = Number(req.params.peer);
  if (!Number.isInteger(peer)) { res.sendStatus(400); return; }
  const r = await db.query(
    `SELECT * FROM (SELECT ${COLS} FROM messages
      WHERE (sender=$1 AND receiver=$2) OR (sender=$2 AND receiver=$1)
      ORDER BY id DESC LIMIT 100) t ORDER BY id`,
    [res.locals.id, peer]
  );
  res.json(r.rows);
});

io.use((socket, next) => {
  try { socket.data.id = verify(socket.handshake.auth.token); next(); }
  catch { next(new Error("unauthorized")); }
});

const online = new Map<number, number>(); // user id -> open tabs
const friends = async (id: number): Promise<number[]> =>
  (await db.query(
    "SELECT CASE WHEN requester=$1 THEN target ELSE requester END AS id FROM contacts WHERE accepted AND (requester=$1 OR target=$1)",
    [id])).rows.map((r) => r.id);
// each person only learns which of their own contacts are online
async function presence(id: number) {
  io.to(`u:${id}`).emit("presence", (await friends(id)).filter((x) => online.has(x)));
}
const announce = async (id: number) => {
  try { await Promise.all([id, ...(await friends(id))].map(presence)); }
  catch (e) { console.error(e); }
};

io.on("connection", (socket) => {
  const me: number = socket.data.id;
  socket.join(`u:${me}`);
  online.set(me, (online.get(me) ?? 0) + 1);
  announce(me);

  socket.on("send", async (data, ack) => {
    try {
      const to = Number(data?.to);
      const body = String(data?.body ?? "").trim().slice(0, 2000);
      if (!body || !Number.isInteger(to) || to === me || !(await isFriend(me, to))) return ack?.(false);
      const r = await db.query(
        `INSERT INTO messages(sender,receiver,body) VALUES($1,$2,$3) RETURNING ${COLS}`, [me, to, body]);
      io.to([`u:${me}`, `u:${to}`]).emit("message", r.rows[0]);
      ack?.(true);
    } catch (e) { console.error(e); ack?.(false); }
  });
  socket.on("typing", async (to) => {
    try { if (await isFriend(me, Number(to))) io.to(`u:${Number(to)}`).emit("typing", me); }
    catch (e) { console.error(e); }
  });
  socket.on("read", async (peer) => {
    try {
      if (!(await isFriend(me, Number(peer)))) return;
      await db.query("UPDATE messages SET read_at=now() WHERE sender=$1 AND receiver=$2 AND read_at IS NULL", [Number(peer), me]);
      io.to(`u:${Number(peer)}`).emit("read", me);
      io.to(`u:${me}`).emit("seen");
    } catch (e) { console.error(e); }
  });
  socket.on("disconnect", () => {
    const n = (online.get(me) ?? 1) - 1;
    if (n) online.set(me, n); else online.delete(me);
    announce(me);
  });
});

media(app, io, db, auth, isFriend, friends, COLS);

db.query(`
  CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages(
    id SERIAL PRIMARY KEY, sender INT NOT NULL REFERENCES users(id), receiver INT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ);
  ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
  CREATE TABLE IF NOT EXISTS nicknames(
    owner INT NOT NULL REFERENCES users(id), contact INT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, PRIMARY KEY(owner, contact));
  CREATE TABLE IF NOT EXISTS contacts(
    requester INT NOT NULL REFERENCES users(id), target INT NOT NULL REFERENCES users(id),
    accepted BOOLEAN NOT NULL DEFAULT false);
  CREATE UNIQUE INDEX IF NOT EXISTS contacts_pair ON contacts(LEAST(requester,target), GREATEST(requester,target));
  CREATE TABLE IF NOT EXISTS chat_groups(id SERIAL PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS group_members(
    group_id INT NOT NULL REFERENCES chat_groups(id), user_id INT NOT NULL REFERENCES users(id), PRIMARY KEY(group_id, user_id));
  CREATE TABLE IF NOT EXISTS group_messages(
    id SERIAL PRIMARY KEY, group_id INT NOT NULL REFERENCES chat_groups(id), sender INT NOT NULL REFERENCES users(id), body TEXT NOT NULL);
  ALTER TABLE messages ADD COLUMN IF NOT EXISTS file_id UUID, ADD COLUMN IF NOT EXISTS mime TEXT;
  CREATE TABLE IF NOT EXISTS files(id UUID PRIMARY KEY DEFAULT gen_random_uuid(), data BYTEA NOT NULL);
  CREATE TABLE IF NOT EXISTS stories(
    id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id), text TEXT NOT NULL,
    file_id UUID, mime TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  CREATE INDEX IF NOT EXISTS messages_pair ON messages(sender, receiver, id);
`).then(() => http.listen(Number(PORT), () => console.log(`API on ${PORT}`)))
  .catch((e) => { console.error(e); process.exit(1); });
