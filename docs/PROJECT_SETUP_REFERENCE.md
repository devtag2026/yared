# Project Setup Reference — Tally, Make.com, Supabase, AWS, Stripe

This document explains **in detail** how your provided setup (Tally forms, Make.com, Supabase tables, AWS EC2, Stripe, error messages) fits together and how to implement it.

**Security note:** Never commit real passwords or full API keys to git. Store them in `.env` (and keep `.env` in `.gitignore`). The snippets below use placeholders where secrets go.

---

## 1. Tally Forms

You have **two** Tally forms. Each must have its own redirect URL pointing to your proxy.

| Form name (in Tally) | Purpose | Redirect URL to use |
|---------------------|---------|---------------------|
| **Ready to Book? Get a Fast, Free Quote - final** | Customer/Leads: quote request, then payment | `http://13.53.37.57:3000/api/form/customer` (or your production domain) |
| **Cleaner Intake Form -final** | Cleaner sign-up; no payment | `http://13.53.37.57:3000/api/form/cleaner` (or your production domain) |

**How it works:**
- User fills the form on Tally (tally.so).
- On submit, Tally **redirects the browser** to the URL above and appends all answers as **query parameters**, e.g.  
  `?Name=John&Email=john@example.com&Phone+number=...&Cleaning+Type=...`
- Your proxy (EC2 on port 3000) receives that GET request, maps the query params to your Supabase table columns, inserts first, then (customer form only) redirects to Stripe.

**Tally + Make.com login:** You use Gmail to log into Tally and Make.com. When you need to change redirect URLs or inspect the Make.com scenario, you log in there; the proxy does not need your Tally/Make password. Never put Tally or Make.com passwords in code or .env.

---

## 2. Make.com

**Scenario name:** *"1. Form submission intake --> redirect"*

This is the **full end-to-end module** that currently handles form submission and redirect. In the new flow:

- **Customer/Leads form:** The proxy will **replace** “Tally → Make.com first” with “Tally → Proxy → Supabase first → Stripe”. After payment, the user hits your **payment-success** URL; you can keep **calling Make.com from the proxy** in that payment-success handler (e.g. to notify Make that payment is done, or to pass `session_id` and submission id). So Make.com stays in the loop **after** payment, not before.
- **Cleaner form:** No Make.com in the SOW; the proxy only writes to Supabase and shows success. If you later want Make.com to be notified when a cleaner signs up, the proxy can POST to a Make webhook **after** a successful insert.

**Summary:** Make.com’s “form submission intake --> redirect” scenario is what you have today. With the SOW, the **intake** (saving the submission) moves to the proxy + Supabase; redirect to Stripe is done by the proxy. Make.com can still be used after payment (and optionally after cleaner intake if you add it).

---

## 3. Supabase

**Project URL:** `https://dfaitotxafgjtobpxhwe.supabase.co`  
**Keys:** Store in `.env` as `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Use the **service role** key for server-side inserts (not the anon key) so the proxy can write to tables regardless of RLS. Never expose the service role key to the browser or Tally.

### 3.1 Table: `Submission` (Customer/Leads form)

Used for the **Customer/Leads** Tally form. One row per quote request. Insert **before** sending the user to Stripe.

| Column | Type | Notes |
|--------|------|--------|
| Submission id | text, NOT NULL | Generate a unique id (e.g. UUID) in the proxy; required. |
| Name | text | From Tally |
| Email | text | From Tally |
| Customers | text | From Tally |
| Phone number | text | From Tally |
| Postal code | text | From Tally |
| Cleaning Type | text | From Tally |
| No of Bedrooms | text | From Tally |
| No of Bathrooms | bigint | From Tally; parse number. |
| Extras | text | From Tally |
| Preferred Date | text | From Tally |
| Time preference | text | From Tally |
| Quote | text | From Tally |
| Areas convered | text | From Tally (note typo in schema) |
| Do You Bring Your Own Equipment? | text | From Tally |
| Attachment Summary | text | From Tally |
| Card Capture Status | text | Set e.g. `pending_payment` on insert; later update to `paid` after payment-success. |
| Pasted field 2 | text | From Tally if present |
| Pasted field 3 | text | From Tally if present |
| Jobs | text | Optional / from Tally |

**Flow:** Tally redirects to `/api/form/customer?...`. Proxy parses query params → maps to these columns → sets `Card Capture Status` = `pending_payment` and generates `Submission id` → INSERT into `Submission`. If insert fails, return error page (no Stripe). If success, create Stripe Checkout and redirect; in success_url include the submission id (see Stripe section).

---

### 3.2 Table: `Cleaners intake` (Cleaner form)

Used for the **Cleaner Intake** Tally form. One row per application. No Stripe.

| Column | Type | Notes |
|--------|------|--------|
| Name | text, NOT NULL | From Tally |
| Email | text | From Tally |
| Phone Number | text | From Tally |
| Registration Date | text | Set on server, e.g. `new Date().toISOString()`. |
| Areas Covered | text | From Tally |
| Service Area | text | From Tally |
| Availability | text | From Tally |
| Job Types Preferred | text | From Tally |
| Years of Experience | text | From Tally |
| Photo id | text | From Tally |
| DBS Consent | text | From Tally |
| Insurance Certificate | text | From Tally |
| Equipment Ownership | text | From Tally |
| Notes | text | From Tally |
| Active Status | text | e.g. `pending` or leave null |
| Acceptance Counter | text | Optional |
| Decline Counter | text | Optional |
| Last modified | text | Optional |
| Assigned Jobs | text | Optional |
| Experience score | bigint | Optional |
| Jobs | text | Optional |
| Jobs 2 | text | Optional |

**Flow:** Tally redirects to `/api/form/cleaner?...`. Proxy maps query params to these columns → INSERT into `Cleaners intake`. If fail → error page. If success → success HTML. No Stripe.

---

### 3.3 Table: `Customers`

You have a `Customers` table (Name, Email, Payment id, customer id, Submission, Jobs). You can:

- Insert a row here **after** a successful insert into `Submission` (linking via `Submission` = submission id), with a placeholder `Payment id` or status, then after payment-success update `Payment id` and link to Stripe; or
- Keep the SOW minimal and only use `Submission` for “pending_payment” and update `Card Capture Status` there; use `Customers` only when you’re ready to sync from Make.com or from payment-success.

Implementation can start with `Submission` only and add `Customers` when your Make.com or business flow requires it.

---

### 3.4 Table: `Jobs`

Used for job lifecycle (e.g. from Make.com or after payment). The proxy does not have to insert into `Jobs` for the two Tally forms unless you want to create a job at submission or payment time. You can leave that to Make.com or a later step.

---

## 4. AWS (EC2 Proxy)

- **Type:** EC2 (not Lambda/API Gateway).
- **Proxy:** Your Node.js app is the proxy; it is already running on EC2 **port 3000**.
- **Base URL:** `http://13.53.37.57:3000` (or your production domain if you add one).

So:
- Customer form redirect: `http://13.53.37.57:3000/api/form/customer`
- Cleaner form redirect: `http://13.53.37.57:3000/api/form/cleaner`
- Payment success (Stripe): `http://13.53.37.57:3000/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=<SUBMISSION_ID>`

IAM credentials (e.g. for AWS CLI or deployment) should be stored securely (e.g. in a secrets manager or local profile), not in the app’s .env.

---

## 5. Stripe (Customer Form Only)

**Success URL you provided:**  
`http://13.53.37.57:3000/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission={{1.id}}`

- `{CHECKOUT_SESSION_ID}` is Stripe’s placeholder; Stripe replaces it with the real session id.
- `submission={{1.id}}` is likely a Make.com-style placeholder. In the **Supabase-first** flow, the submission id comes from **your proxy**: after inserting into `Submission`, you get the row’s id (or the `Submission id` you generated). When creating the Checkout Session in the proxy, set the **success_url** to include that id, e.g.  
  `http://13.53.37.57:3000/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=<THE_SUBMISSION_ID_YOU_SAVED`

So in code: after inserting into `Submission`, do something like:
- `success_url: \`${BASE_URL}/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=${submissionId}\``  
and optionally store the same id in `client_reference_id` for the session so you can look it up in payment-success.

**Keys:** Store in `.env`:
- `STRIPE_SECRET_KEY` (starts with `sk_test_...` or `sk_live_...`)
- `STRIPE_PUBLISHABLE_KEY` (for any future client-side use; the proxy mainly needs the secret key for creating Checkout sessions)

**Checkout:** You have a Stripe Checkout page (screenshot). The proxy will create a **Checkout Session** (with the same price/product as in your screenshot) and redirect the user to `session.url`. No need to change the Stripe product/price if it’s already set; just use the same `price_id` or `price` in `stripe.checkout.sessions.create`.

---

## 6. Error Handling (Exact Messages)

If Supabase insert **fails** (for either form), the proxy must **not** redirect to Stripe (customer form) and must show a clear error page with the text below.

### 6.1 Customer/Leads form

**Exact message to show:**
> Something went wrong while submitting your booking.  
> Your details were not saved, and you have not been charged.  
> Please try again in a few minutes.

Return this as HTML (e.g. 503 or 500) with no redirect to Stripe.

### 6.2 Cleaner Intake form

**Exact message to show:**
> Something went wrong while submitting your form.  
> Your application may not have been received.  
> Please try again in a few minutes.

Return this as HTML (e.g. 503 or 500).

---

## 7. End-to-End Flow Summary

**Customer/Leads (“Ready to Book? Get a Fast, Free Quote - final”):**
1. User submits form on Tally.
2. Tally redirects to `http://13.53.37.57:3000/api/form/customer?Name=...&Email=...&...`
3. Proxy maps params to table `Submission`, sets `Card Capture Status` = `pending_payment`, generates `Submission id`, INSERT.
4. If insert fails → respond with the **Customer/Leads error message** (no Stripe).
5. If insert succeeds → create Stripe Checkout Session with `success_url` including `submission=<Submission id>` → redirect user to Stripe.
6. User pays → Stripe redirects to `payment-success?session_id=...&submission=...` → existing payment-success handler runs (can update Supabase and/or call Make.com).

**Cleaner Intake (“Cleaner Intake Form -final”):**
1. User submits form on Tally.
2. Tally redirects to `http://13.53.37.57:3000/api/form/cleaner?Name=...&Email=...&...`
3. Proxy maps params to table `Cleaners intake`, sets `Registration Date`, INSERT.
4. If insert fails → respond with the **Cleaner Intake error message**.
5. If insert succeeds → respond with a success HTML page. No Stripe.

---

## 8. What to Put in `.env`

Add (with your real values; never commit .env):

```env
# Supabase
SUPABASE_URL=https://dfaitotxafgjtobpxhwe.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>

# Stripe (customer form)
STRIPE_SECRET_KEY=sk_test_...
BASE_URL=http://13.53.37.57:3000

# Existing
PORT=3000
MONGODB_URI=...
MAKE_WEBHOOK_URL=...
SHARED_SECRET=...
```

Use the **Service Role Key** from Supabase (Project Settings → API), not the anon key, for server-side inserts.

---

## 9. Tally Query Params → Supabase Columns

Tally sends whatever field names you gave in the form. You must **map** them to your Supabase column names (including spaces and exact casing, e.g. `"Submission id"`, `"Phone number"`, `"Cleaners intake"`). Supabase client accepts column names in double quotes for case-sensitive names. Example mapping (adjust to your actual Tally field names):

- Tally `Name` → `Name`
- Tally `Email` → `Email`
- Tally `Phone number` or `Phone number` → `Phone number` / `Phone Number`
- etc.

You may need to inspect one real redirect from Tally (e.g. open form, submit with test data, look at the redirect URL) to see the exact query parameter names Tally sends.

---

This document is the single reference for how your Tally forms, Make.com, Supabase tables, AWS EC2 proxy, Stripe, and error messages fit together. Use it alongside the implementation guide (`SOW_TALLY_SUPABASE_IMPLEMENTATION.md`) when building the two form routes and payment-success flow.
