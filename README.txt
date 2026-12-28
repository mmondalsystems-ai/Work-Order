WO APPROVAL TRACKER - Python (FastAPI) + Supabase + Vercel, synced with the Google Sheet
=========================================================================================
Same idea as Purchase IMS:  web app (Vercel)  ->  Supabase  ->  Google Sheet   (instant, automatic)
                            Google Sheet masters / backend edits  ->  Supabase   (trigger + menu)

The page (Index.html) is unchanged. static/shim.js turns every google.script.run call into
POST /api/<function>, and logic.py has the SAME function names as Code.gs (woAppSubmitRequest,
woAppActOnStages, woAppAddLabour ...).  gas_source/ keeps a copy of Code.gs, Setup.gs, Index.html.

FILES
  app.py, logic.py, config.py, db.py     the server (logic.py = Python port of Code.gs)
  schema.sql                             tables (wo_*), RLS, wo_sync_masters()
  schema_sync.sql                        updated_at triggers + sync functions (pull / push / import)
  webhook_triggers.sql                   instant Supabase -> Sheet ping (Database Webhook)
  apps_script/WoSupabaseSync.gs          goes into the SAME Apps Script project as Code.gs
  templates/, static/shim.js             page + login
  tests/                                 smoke_test.py, http_test.py, sync_test.js (+ rpc_bridge.py)

SET-UP, IN THIS ORDER
 1) SUPABASE (SQL Editor)
      - New project, or the same project as Purchase IMS (all tables here start with wo_, no clash).
      - Run schema.sql, then schema_sync.sql. Both are safe to run again.
      - Project Settings > Database > Connection string > "Transaction pooler" (port 6543, tick
        "Use IPv4 connection" if your network has no IPv6) -> this is DATABASE_URL.
      - Project Settings > API: copy the Project URL and the service_role key (for step 2 only).

 2) APPS SCRIPT (the WO sheet's project, where Code.gs / Setup.gs already are)
      - Project Settings: Time zone = (GMT+05:30) India Standard Time.
      - New file WoSupabaseSync.gs  <- paste apps_script/WoSupabaseSync.gs
      - Project Settings > Script properties:  SUPABASE_URL   = https://xxxx.supabase.co
                                                SUPABASE_SERVICE_KEY = <service_role key>
      - Run  WoSync_setup()  once (allow the permissions). It checks the connection, installs the triggers,
        pushes People / masters / Stage Config / Access Control to Supabase and pulls everything back.
      - In the log it prints the webhook token. Menu "WO Sync" is now in the sheet.

 3) INSTANT SUPABASE -> SHEET (Database Webhook)
      - Apps Script: Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
        Copy the /exec URL and add   ?token=<the token from step 2>
      - Paste that URL into webhook_triggers.sql (PASTE_APPS_SCRIPT_EXEC_URL_WITH_TOKEN_HERE), run it
        in the Supabase SQL Editor.  (Without it the 1-minute trigger still keeps the sheet in sync.)
      - The web-app deployment is only for the webhook. The old GAS page (doGet) must NOT be used any
        more once the hosted app is live, or the two would write different numbers.

 4) WOs ALREADY IN THE SHEET (only if you have test data you want to keep)
      - Menu WO Sync > "Import existing WOs from this sheet (one time)". It never overwrites a WO that
        is already in Supabase, and keeps the old WO ID / Labour ID / SR numbers; new ones continue after.
      - Starting fresh? Skip this.

 5) GITHUB  (the repo is public: NEVER commit .env, DATABASE_URL, service_role key or SECRET_KEY)
      - New repo under the mmondal account (for example "WO-IMS") and push this folder.
      - If you rather keep it private, make the repo private (Vercel can still import it).

 6) GOOGLE SIGN-IN
      - console.cloud.google.com > APIs & Services > Credentials > the OAuth Web client you use for
        Purchase IMS (or a new one) > Authorized JavaScript origins: add the Vercel URL
        (and http://localhost:8000 for local tests).  GOOGLE_CLIENT_ID = that client's ID.

 7) VERCEL
      - Import the GitHub repo. Framework: Other / FastAPI (vercel.json is included).
      - Environment variables:
          DATABASE_URL     transaction pooler string from step 1
          SECRET_KEY       python -c "import secrets; print(secrets.token_urlsafe(48))"
          GOOGLE_CLIENT_ID from step 6
          ALLOWED_DOMAINS  oswalgroup.net
          ADMIN_EMAILS     bnaskar.systems@oswalgroup.net,mmondal.systems@oswalgroup.net
          APP_ENV          prod
          APP_TIMEZONE     Asia/Kolkata
          DB_POOL_MAX      1
      - Deploy. Check  <url>/health  then sign in.

HOW THE SYNC BEHAVES
  Web action (raise WO, approve, labour, cancel, entry done, add master) -> Supabase -> webhook -> the sheet
  row is updated within a few seconds (WO Request Entry by WO ID, Labour Entry by SR No., new names on
  "Master Additions"). The 1-minute trigger is only a safety net.
  - Only the app's own columns are written. Your extra columns and any cell with a formula are never touched.
  - Masters (People, Contractor / Task / Labour Master, Stage Config, Access Control) are pushed to Supabase
    about a minute after you edit them, and every hour (for IMPORTRANGE tabs). Names are only ever ADDED
    to the master lists, never deleted. Stage Config / Access Control are replaced as a whole (an empty read
    never wipes them). A new project column in Stage Config flows through automatically, but a NEW PROJECT
    also needs adding to PROJECTS in config.py (and Code.gs).
  - Backend edits of a WO row (e.g. weekly planned-date changes): edit the cells, then menu
    WO Sync > "Push edited rows". Only the cells you changed since the last sync are sent, so an old sheet
    value can never overwrite newer data from the web app. Editable: Project, Material Type, Variety,
    Contractor, Point of Usage, Lead Time, Task Name, Payment Terms, Valid Till, TDS, Remarks, cancel / entry-done
    columns and every stage's Approver / Planned / Actual / Delay / Status / Approved By (+ WO No., Link).
    Not editable from the sheet (the app owns them): IDs, Type, Advance %, Amount, Status. A refused cell is
    reported and put back by the next pull. Status is recalculated from the stages.
  - Newtown - HO has exactly the same approvers / permissions as HO (config.py PROJECT_LIKE, and its own
    Stage Config column when present).

RULE CHANGES LATER
  - Stages, gaps, projects, types, UOMs:   config.py   (and the same constants in Code.gs).
  - Logic:  logic.py  (same function names as Code.gs).
  - When Index.html changes:  python make_index.py path/to/Index.html   then push templates/index.html.
  - Keep gas_source/ updated with the latest Code.gs / Index.html so you can diff what changed.

RUN LOCALLY
  pip install -r requirements.txt
  copy .env.example to .env and fill it (APP_ENV=dev lets you open /auth/dev?email=you@oswalgroup.net)
  uvicorn app:app --reload        -> http://localhost:8000

TESTS  (NEVER on the live database: they wipe the wo_* master tables)
  createdb wotest && psql wotest -f schema.sql -f schema_sync.sql
  export DATABASE_URL=postgresql://postgres@localhost/wotest
  python tests/smoke_test.py                              (logic + sync SQL, 80+ checks)
  python tests/http_test.py                               (HTTP layer)
  python tests/rpc_bridge.py 8799 &  &&  TZ=Asia/Kolkata node tests/sync_test.js   (the real Apps Script sync)
  (run smoke_test.py again before every sync_test.js run: it resets the test data)

DELIBERATE DIFFERENCES vs the Apps Script version
  - Everything is one database transaction; a bulk approval isolates each WO (one failure never undoes the others).
  - WO ID / Sr No / SR No. / Labour ID come from database sequences (never reused, no gaps from errors).
  - Approvers, people and access are read from Supabase (the sheet is still where you edit them).
