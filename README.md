# DailyMark 5 · Web service

Open START-HERE.html in a browser on your computer. This offline guide generates the complete SQL and callbacks using your three public URLs. Never commit credentials.

- Render Node 24, Root Directory empty, build **npm install && npm test**, start **npm start**, health **/health**.
- Required server environment variables are **SITE_URL**, **SUPABASE_URL**, **SUPABASE_PUBLISHABLE_KEY**, **SUPABASE_SECRET_KEY** and **PUSH_SEED**. The last two stay secret. Keep the seed stable or you must re-enroll all devices.
- Run setup.sql in Supabase after replacing the one API origin at the bottom. The helper does this automatically. Supabase hosts email/password and Google authentication. Passwords and Google secrets never pass through the calendar API.
- Tables live in a private schema. dm_api is limited to service_role. Tokens are verified with Supabase Auth. Revisions protect cloud saves against stale writes. Cached copies and backups are unencrypted on the device. Sign out on shared devices.
- The database checks for due reminders once per minute. Only due work triggers /dispatch. Dispatch tickets are single use and expire in four minutes. Deliveries use per-device receipts, a retry window, a maximum of five attempts and a one-day catch-up window. Push can be delayed or duplicated during outages. Device subscriptions are limited to ten per account. Calendar saves are limited to 6 MB including reminder payloads, 10,000 scheduled alerts and the browser storage quota. Task dates follow the device local timezone at sync.
- The client supplies its own calendar and alert times. Coins are for display, never an authoritative ledger for real-world purchases. Add server-side rewards logic, quotas, abuse controls, monitoring, backups, deletion handling and a privacy policy before a public commercial launch.
- To troubleshoot use GET /health and /config. Check Auth redirect URLs, allowed origin, the server logs and Cron history in Supabase. Never post account tokens, subscription endpoints or secrets in an issue.
- Run node test.mjs for mock tests. Run a real two-account push test through the guide after configuration.
