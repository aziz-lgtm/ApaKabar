# Chatter

Next.js + TypeScript + Tailwind frontend, Express + Socket.IO API, PostgreSQL.

## Run on your computer (Docker)
    cp .env.example .env      # then edit JWT_SECRET
    docker compose up --build
Open http://localhost:3000. Create two accounts (use a private window for the second).

## Put it online for free
Push this folder to a GitHub repository, then:

1. **Database, Neon** (neon.com): create a project and copy the connection string.
2. **API, Render** (render.com): New > Web Service > your repo.
   - Root Directory: `server`, Language: Docker, Instance type: Free
   - Environment: `DATABASE_URL` (from Neon), `JWT_SECRET` (long random text),
     `CLIENT_URL` (your Vercel URL, no trailing slash)
3. **Web, Vercel** (vercel.com): Import the repo.
   - Root Directory: `web`
   - Environment: `NEXT_PUBLIC_API_URL` = your Render URL, no trailing slash
4. Set `CLIENT_URL` in Render to the final Vercel URL and redeploy.

## Free plan limits (they can change, so check each site)
- Render sleeps after 15 idle minutes; the first request then takes about 1 minute.
- Neon gives 1 GB storage and limited monthly compute.
- Vercel Hobby is for personal, non-commercial use only.
- Don't use Render's free PostgreSQL: it expires after 30 days.
