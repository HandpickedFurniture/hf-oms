# HF OMS

Order cards for the Al Sharqi warehouse (and Handpicked staff). Static web app + Supabase (project
`jrevqijbzzwdcwxcnwfa`, schema `hf`). Installable on phones (Add to Home Screen).

- Demo with sample orders, no sign-in, nothing saved: `index.html?demo=1`
- Local preview: `python -m http.server 5181 --directory C:\dev\hf-oms` → http://localhost:5181/?demo=1

## Pipeline

New → Ready → Dispatched → Delivered, plus Out of stock, Damaged, Issue, Returned.
(Ready is stored as `accepted`; orders saved as `ready` by older versions show in the same stage.)
Marking Ready or Dispatched opens the in-app camera (`camera.js`); photos can be skipped or added later from the order card.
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

## Tracking dashboard (Handpicked staff only, `#tracking`)

Elite shipments and home trials against the delivery promise. The edge function `hf-elite-track` reads the Elite
portal every 20 minutes (07:00-22:59 Dubai), read only; the rules are in the database
(`hf-app/supabase/sql/20261201_hf_delivery_tracking.sql`).

Only Handpicked shipments are tracked (parcel contents matched to our product codes); the rest are on the
**Other shipments** page, where a wrong tag can be corrected. At each of the three checks (11 am, 7 pm, 9 pm)
one WhatsApp message lists everything still outstanding. A customer time slot (order card or shipment) replaces
the next-day promise, goes to the Elite group, and is chased an hour before it and when it is missed.

| Deviation | When (Dubai, working days) |
|---|---|
| Not collected | booked by 4 pm: not picked up by 7 pm that day; later bookings: next working day |
| Not out for delivery | delivery day (next working day after pickup day), 11 am |
| Not delivered | delivery day, 9 pm |
| Being returned | as soon as Elite shows it |
| No AWB / home trial late | to Handpicked only, never to the Elite group |

Handpicked staff can also edit a customer's name, phone and address on the order card; if the AWB already
exists the Elite group can be told (the printed AWB keeps the old details).

Times, `escalate_mode` (off / preview / live), `elite_group_id` and `elite_exclude_ref` are rows in
`hf.router_config`; days off other than Sunday go in `hf.holidays`. In preview mode nothing is posted unless
someone presses Send on a message.

The tiles at the top filter the page. Refresh asks for a new Elite reading (`fn_oms_delivery_refresh`: 07:00-22:59 Dubai,
at most once every 3 minutes). Colours: one per stage and per kind of deviation, always with a label.

Demo: `?demo=hf#tracking`.

## Access

- Supabase Auth, email + password, one account per person; no sign-up screen.
- `hf.app_users` (role `warehouse`, `hf_ops`, `hf_admin`) decides who gets in. All data goes through
  `fn_oms_*` functions (SECURITY DEFINER) that check the caller; anonymous calls are refused.
- Photos: private bucket `hf-oms`, readable only by HF OMS users (signed links, 1 hour).

Add a person: create the user in Supabase (Authentication → Users → Invite), then
`insert into hf.app_users (user_id, name, role, company) values ('<uuid>', 'Name', 'warehouse', 'Al Sharqi');`
