# FIPL Dashboard

Permit to Work, plant status and safety for FIPL's Afam I, Omoku and Trans Amadi plants. Prototype built by Unitrtech.

A standalone web app for Permit to Work across FIPL's three Rivers State plants: plant tabs, per-unit
status, live permit register, isolation (LOTO) register, sign-off chain, gas test log, unit status,
QR worksite tags, PDF permits, photos, timeline, analytics and optional AI safety tools. It runs in
any browser and can be installed on phones and PCs like an app.

It has three parts:

| Part | What it does | Where it lives | Cost |
|---|---|---|---|
| The website (this folder) | Everything people see | Netlify (or any static host) | Free tier is enough |
| The database | Accounts, permits, locks, gas tests, photos | Supabase | Free tier is enough to start |
| AI (optional) | JSA, safety review, briefings, Ask the board | Supabase Edge Function calling the Claude API | Pay per use on your Anthropic account |

Setup takes about 30 minutes. You don't need to write code.

---

## 1. Create the Supabase project

1. Go to https://supabase.com and sign up (use a work email).
2. Click **New project**. Name it `afam-ptw`, set a strong database password (save it somewhere safe),
   and pick the region closest to Nigeria (for example **West EU (Ireland)** or **Central EU (Frankfurt)**).
3. Wait about two minutes for the project to start.

## 2. Create the database

1. In your project, open **SQL Editor** (left menu) and click **New query**.
2. Open `supabase/schema.sql` from this folder, copy everything, paste it in, and click **Run**.
3. You should see "Success. No rows returned". Running it again later is safe.

This creates the tables, the security rules for each role, live updates and a private photo bucket.

## 3. Set up sign-in

1. Open **Authentication > Sign In / Providers > Email** and make sure **Email** is enabled.
2. Decide on email confirmation:
   - Simplest: turn **Confirm email** off. New accounts still can't see anything until an administrator
     approves them, so the board stays protected.
   - If you keep it on, Supabase's built-in email only sends a few messages per hour. For a whole team,
     add your company mail server under **Authentication > Emails > SMTP Settings**.
3. You'll finish **Authentication > URL Configuration** in step 6, once the site has its address.

## 4. Connect the website to the database

1. In Supabase open **Project Settings > API** (or **Data API**).
2. Copy the **Project URL** and the **anon public** key.
3. Open `js/config.js` in this folder with Notepad or any text editor and paste them in:

```js
SUPABASE_URL: "https://abcdefghijkl.supabase.co",
SUPABASE_ANON_KEY: "eyJhbGciOi...",
```

Both values are safe to publish. The database security rules decide what each person can do.
Never put the **service_role** key in this file.

## 5. Turn on AI (optional)

Skip this step if you don't want the AI features. Everything else works without it.

1. Get a Claude API key: go to https://console.anthropic.com, sign up, add billing, then **API keys > Create key**.
2. In Supabase open **Edge Functions > Secrets** and add:
   - `ANTHROPIC_API_KEY` = your key (required)
   - `AI_DAILY_LIMIT` = `100` (optional, AI calls per person per day)
3. Open **Edge Functions > Deploy a new function > Via Editor**. Name the function exactly `ai`.
4. Delete the sample code, paste in everything from `supabase/functions/ai/index.ts`, and click **Deploy function**.
5. In `js/config.js` change `AI_ENABLED: false` to `AI_ENABLED: true`.

The API key stays on Supabase's server. Only signed-in, approved users can use the AI, and each person
is limited to the daily number you set.

## 6. Publish the website

1. Go to https://app.netlify.com/drop and sign up or log in.
2. Drag this whole folder (the one with `index.html` in it) onto the page.
3. Netlify gives you an address like `https://something-random.netlify.app`. In Netlify you can rename it
   under **Project configuration > Change project name**, for example `afam-ptw.netlify.app`,
   or connect a company domain.
4. Back in Supabase open **Authentication > URL Configuration**:
   - **Site URL**: your Netlify address, for example `https://afam-ptw.netlify.app`
   - **Redirect URLs**: add the same address followed by `/**`

To update the site later, open your project in Netlify, go to **Deploys**, and drag the updated folder
onto the deploy area.

## 7. First sign-in and adding the team

1. Open your site and click **Create an account**. **The first account becomes the administrator**, so do this yourself first.
2. Share the site address with the team. Everyone creates their own account.
3. New accounts wait as **Pending** and see nothing. At the bottom of the board, click **Team & roles**
   (it shows how many people are waiting) and give each person a role:

| Role | Who | Can do |
|---|---|---|
| Administrator | Issuing authority, permit office, shift charge engineer | Raise, edit, issue, close and cancel permits; revalidate; set unit status; edit gas limits; manage the team |
| Team lead | Permit holders, supervisors | Accept, suspend, resume and hand back permits; apply and verify locks; record gas tests; add photos; post remarks |
| Viewer | Control room screens, management | Read only |

The board always keeps at least one administrator.

4. Before real use, the administrator should:
   - set the gas test limits to match the Afam I procedure (open any permit > **Gas tests** > **Edit limits**)
   - set each unit's status (click a unit chip in the plant cards at the top of the board)
   - fill in each plant's output, gas supply and consumption, grid export, shift charge engineer and last LTI date (**Plants overview** tab > **Update plant status**)
   - enter each unit's fired hours, starts and next inspection (click the unit chip) so inspection countdowns work
   - team leads and administrators report near misses and other safety events from the plant cards; days since last LTI updates from these reports
   - check the unit names (GT1, GT2...) match each site's own designations; they are set in `index.html` under `const PLANTS`
   - try the **Load 8 sample permits** button to train people, then **Remove sample permits**

## Installing it like an app

- **Android (Chrome)**: open the site, tap the menu, then **Install app** or **Add to Home screen**.
- **iPhone (Safari)**: tap **Share**, then **Add to Home Screen**.
- **Windows/Mac (Chrome or Edge)**: click the install icon at the right of the address bar.
- **Control room TV**: open the site, sign in with a Viewer account, pick the plant tab, and click
  **Control room view**. Each plant's control room can show only its own permits.

## Good to know

- **Free-tier pausing**: Supabase pauses free projects after about a week without any activity. Daily use
  keeps it awake. For production, the Supabase Pro plan removes this and adds daily backups.
- **Backups**: use **Export CSV** on the board for a quick copy, or Supabase **Database > Backups** on a paid plan.
- **Photos** are stored privately. Only signed-in, approved users can see them, through links that expire after 12 hours.
- **Security**: the rules in `schema.sql` are enforced by the database itself, not just by the screens. A team
  lead cannot create or edit permit records, change the unit status or change roles, even with technical skill.
- **Company approval**: get sign-off from HSE and IT before this replaces the official permit register.

## Folder contents

```
index.html                      the app
js/config.js                    your Supabase settings (edit this)
js/ptw-supabase.js              sign-in, database, photos, downloads and AI connection
manifest.webmanifest, sw.js     makes the site installable and quick to open
icons/                          app icons
supabase/schema.sql             database setup (run once in the SQL Editor)
supabase/functions/ai/index.ts  AI proxy (optional, deploy as the "ai" Edge Function)
```
