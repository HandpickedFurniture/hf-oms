# HF OMS

Order cards for the Al Sharqi warehouse (and Handpicked staff). Static web app + Supabase (project
`jrevqijbzzwdcwxcnwfa`, schema `hf`). Installable on phones (Add to Home Screen).

- Demo with sample orders, no sign-in, nothing saved: `index.html?demo=1`
- Local preview: `python -m http.server 5181 --directory C:\dev\hf-oms` → http://localhost:5181/?demo=1

## Pipeline

New → Accepted → Ready → Dispatched → Delivered, plus Out of stock, Damaged, Issue, Returned.
Card colour = status. Border = order type: solid **Delivery**, dashed **Home trial**.
Out of stock / Damaged / Issue / Returned need a note (photo optional) and alert Handpicked.
Only Handpicked can move an order back to New.

## Timing

- The router (`hf-order-router`, every 5 min) takes in orders; `fn_hf_oms_release()` pushes routed orders to the
  warehouse **every hour** (cron `hf-oms-release`). Al Sharqi emails go out only after the push.
- Due time: pushed by 4 pm (Dubai, `hf_cutoff_hour`) → dispatch by 6 pm the same day (`wh_cutoff_hour`);
  later → 6 pm the next working day. Sunday is skipped.
- 6 pm summary (`fn_hf_oms_daily_summary`, cron `hf-oms-daily-summary` 14:00 UTC) to Al Sharqi + info@:
  orders per status (delivery / home trial), missed cut-off, out of stock / damaged / issue.

## Access

- Supabase Auth, email + password, one account per person; no sign-up screen.
- `hf.app_users` (role `warehouse`, `hf_ops`, `hf_admin`) decides who gets in. All data goes through
  `fn_oms_*` functions (SECURITY DEFINER) that check the caller; anonymous calls are refused.
- Photos: private bucket `hf-oms`, readable only by HF OMS users (signed links, 1 hour).

Add a person: create the user in Supabase (Authentication → Users → Invite), then
`insert into hf.app_users (user_id, name, role, company) values ('<uuid>', 'Name', 'warehouse', 'Al Sharqi');`
