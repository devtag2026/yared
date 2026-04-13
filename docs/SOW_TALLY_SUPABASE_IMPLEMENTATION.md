# SOW: Two Tally Forms + Supabase-First + Stripe Gating — Implementation Guide

This document explains **in detail** how to achieve the project update described in the Statement of Work: two Tally forms, Supabase-first logic, and Stripe gating for the customer/leads form only.

---

## 1. Project Overview (Plain Language)

**Current state:** One Tally form submits to your backend, which forwards everything to Make.com. Stripe payment-success is a separate redirect that also goes to Make.

**Target state:**
- **Two distinct Tally forms**, each with its own flow.
- **Supabase is the source of truth:** every submission must be written to Supabase first. No payment and no “success” without a DB record.
- **Customer/Leads form:** Tally → Proxy → **Supabase (insert with `pending_payment`)** → **only then** send user to Stripe → after payment, existing flow continues.
- **Cleaner Intake form:** Tally → Proxy → **Supabase (insert)** → show success. No Stripe.

Your Node.js app (the “AWS proxy” when deployed on AWS) will:
1. Expose **two form routes** (or one route with a form-type parameter).
2. **Enforce** Supabase insert for both; **gate** Stripe so it only runs for the customer form and only after a successful insert.
3. Return **clean error/retry** responses when insert fails.

---

## 2. The Two Flows in Detail

### 2.1 Customer / Leads Form Flow

**Goal:** No payment can happen without a Supabase record. User sees error/retry if insert fails.

```
┌─────────────┐    ① User submits      ┌─────────────┐    ② Redirect GET      ┌──────────────────┐
│   User      │ ───────────────────►   │  Tally      │ ───────────────────►   │  AWS Proxy       │
│   (browser) │   (form on tally.so)   │  (form 1)   │  /api/form/customer?   │  (this backend)  │
└─────────────┘                        └─────────────┘  email=...&name=...   └────────┬─────────┘
                                                                                       │
                                                                                       │ ③ INSERT into Supabase
                                                                                       │    table: leads / customers
                                                                                       │    status: 'pending_payment'
                                                                                       │    (and all form fields)
                                                                                       ▼
                                                                              ┌──────────────────┐
                                    ┌─────────────────────────────────────────│   Supabase       │
                                    │ ④ If INSERT fails                       │   (PostgreSQL)   │
                                    │    → Return 4xx/5xx                     └──────────────────┘
                                    │    → Show error + retry page (no Stripe)
                                    │
                                    │ ⑤ If INSERT succeeds
                                    │    → Create Stripe Checkout Session
                                    │    (e.g. link session to Supabase record id)
                                    ▼
┌─────────────┐    ⑥ Redirect to       ┌─────────────┐    ⑦ User pays         ┌─────────────┐
│   User      │ ◄──────────────────   │  Stripe     │ ───────────────────►  │  Stripe     │
│   (browser) │   Stripe Checkout URL │  Checkout   │   Card, etc.           │  (payment)   │
└─────────────┘                        └─────────────┘                        └──────┬──────┘
        │                                                                             │
        │    ⑧ Stripe redirects to success URL (existing flow)                       │
        │       GET /api/payment-success?session_id=...                               │
        └────────────────────────────────────────────────────────────────────────────┘
                                                    │
                                                    ▼
                                         ┌──────────────────┐
                                         │  AWS Proxy       │  → Optional: update Supabase
                                         │  payment-success │    status to 'paid'; call Make
                                         └──────────────────┘
```

**Enforcement:**
- **Supabase first:** Step ③ must succeed before any Stripe session is created.
- **If insert fails:** Return a clear error (e.g. 503 or 400) and an HTML/JSON response that tells the user “Something went wrong, please try again” (and optionally a link back to the Tally form). **Do not redirect to Stripe.**
- **Stripe gating:** Stripe Checkout session is created **only** after a successful insert; the user is then redirected to Stripe. The existing `payment-success` endpoint can stay and optionally update the Supabase record or notify Make.

---

### 2.2 Cleaner Intake Form Flow

**Goal:** Submission goes to Supabase only. No payment, no Stripe.

```
┌─────────────┐    ① User submits      ┌─────────────┐    ② Redirect GET      ┌──────────────────┐
│   User      │ ───────────────────►   │  Tally      │ ───────────────────►   │  AWS Proxy       │
│   (browser) │   (form on tally.so)   │  (form 2)   │  /api/form/cleaner?    │  (this backend)  │
└─────────────┘                        └─────────────┘  name=...&phone=...   └────────┬─────────┘
                                                                                       │
                                                                                       │ ③ INSERT into Supabase
                                                                                       │    table: cleaner_intake
                                                                                       │    (all form fields)
                                                                                       ▼
                                                                              ┌──────────────────┐
                                    ┌─────────────────────────────────────────│   Supabase       │
                                    │ ④ If INSERT fails → error + retry       │   (PostgreSQL)   │
                                    │ ⑤ If INSERT succeeds → success page      └──────────────────┘
                                    │    (no Stripe)
                                    ▼
┌─────────────┐    ⑥ 200 OK + success HTML
│   User      │ ◄────────────────────────────────────────────────────────────
│   (browser) │   "Thank you, we've received your details."
└─────────────┘
```

**Enforcement:**
- **Supabase first:** Insert is mandatory. On failure, same idea: clean error + retry, no success message.
- **No Stripe:** This route never creates a Stripe session or redirects to Stripe.

---

## 3. How to Achieve It — Technical Implementation

### 3.1 Route Design (Two Form Routes)

You need the proxy to **distinguish** the two forms. Two options:

**Option A — Two URLs (recommended)**  
- **Customer/Leads:** Tally redirects to `https://your-proxy.com/api/form/customer?...`  
- **Cleaner Intake:** Tally redirects to `https://your-proxy.com/api/form/cleaner?...`  

**Option B — One URL + form type in query**  
- Single URL: `https://your-proxy.com/api/tally-submit?form_type=customer|cleaner&...`  
- Backend reads `form_type` and branches.

**Recommendation:** Option A. Configure each Tally form with its own “Redirect after submit” URL. Clear separation and simpler logic.

| Form              | Tally “Redirect after submit” URL     | Backend route           |
|-------------------|----------------------------------------|-------------------------|
| Customer / Leads  | `https://your-domain/api/form/customer`| `GET /api/form/customer`|
| Cleaner Intake    | `https://your-domain/api/form/cleaner` | `GET /api/form/cleaner` |

---

### 3.2 Supabase Setup (Server-Side, Secure)

**Environment variables (add to `.env` and `.env.example`):**
```env
SUPABASE_URL=https://xxxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJhbG...   # server-side only, never expose to client
```

**Why service role:** So the proxy can insert into tables regardless of RLS. Keep this key only on the server (AWS proxy). Never send it to the browser or Tally.

**Tables (conceptual):**

1. **Leads / Customers (customer form)**  
   - `id` (uuid, default `gen_random_uuid()`)
   - `status` (`text`: `pending_payment` | `paid` | `failed` etc.)
   - `email`, `name`, and any other fields Tally sends (e.g. `phone`, `message`)
   - `created_at`, `updated_at`
   - Optional: `stripe_session_id` after you create the session (for reconciliation).

2. **Cleaner intake (cleaner form)**  
   - `id` (uuid)
   - Fields from Tally: `name`, `phone`, `email`, etc.
   - `created_at`

You can use Supabase Table Editor or SQL to create these. Map Tally’s query parameter names to your column names (e.g. Tally `email` → `email`).

---

### 3.3 Backend Implementation (Step-by-Step)

**New dependencies:**
```bash
npm install @supabase/supabase-js stripe
```

**New/updated files:**

| File / area            | Purpose |
|------------------------|--------|
| `config/index.js`      | Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` (or product id), `FRONTEND_SUCCESS_URL`, `FRONTEND_CANCEL_URL` (or use your proxy URLs). |
| `lib/supabase.js`      | Create Supabase client using service role key (server-side only). |
| `routes/formCustomer.js` | **GET** `/api/form/customer`. ① Parse `req.query` (Tally sends GET). ② Insert into Supabase (leads table, `status: 'pending_payment'`). ③ If insert fails → return 4xx/5xx + error/retry HTML. ④ If success → create Stripe Checkout Session (with `client_reference_id` = Supabase row id if you want), redirect user to `session.url`. |
| `routes/formCleaner.js`  | **GET** `/api/form/cleaner`. ① Parse `req.query`. ② Insert into Supabase (cleaner_intake table). ③ If fail → error/retry. ④ If success → return 200 + success HTML. |
| `routes/stripe.js`     | Keep `GET /api/payment-success`. Optionally: load Stripe session, get `client_reference_id`, update Supabase lead to `paid`, then call Make or your existing logic. |
| `server.js`            | Register `app.use('/api/form', formCustomerRoutes)` and `app.use('/api/form', formCleanerRoutes)` (or mount under `/api/form/customer` and `/api/form/cleaner` as needed). |

**Stripe Checkout (customer form only):**
- In `formCustomer.js`, after successful insert:
  - `stripe.checkout.sessions.create({ mode: 'payment', line_items: [...], success_url: BASE_URL + '/api/payment-success?session_id={CHECKOUT_SESSION_ID}', cancel_url: CANCEL_URL, client_reference_id: supabaseRowId })`
  - Respond with `res.redirect(302, session.url)` so the user goes to Stripe.
- No Stripe call in `formCleaner.js`.

**Clean failure handling:**
- On Supabase insert failure (network, constraint, etc.): catch error, log it, return e.g. `503` or `400` with an HTML body that says “We couldn’t save your submission. Please try again.” and a link back to the Tally form. Do **not** redirect to Stripe (customer form) and do **not** show success (cleaner form).

---

### 3.4 Conditional Logic Summary

| Step                    | Customer form                     | Cleaner form        |
|-------------------------|-----------------------------------|---------------------|
| Receive Tally redirect  | GET /api/form/customer            | GET /api/form/cleaner |
| Insert Supabase         | Yes (table: leads, status: pending_payment) | Yes (table: cleaner_intake) |
| On insert failure       | Error + retry HTML, no Stripe     | Error + retry HTML  |
| On insert success       | Create Stripe session → redirect  | Return success HTML |
| Stripe                  | Yes (gated after insert)          | No                  |

---

### 3.5 Secure Supabase Integration

- Use **only** the service role key on the server. Never expose it to the client or in Tally.
- Validate/sanitize Tally query params (e.g. required fields, max length, type) before inserting to avoid bad data and injection.
- Prefer parameterized inserts (Supabase client uses parameterized queries by default).

---

### 3.6 Full Testing (Success + Failure)

**Customer form**
- **Success:** Submit Tally form → redirect to proxy → Supabase insert succeeds → redirect to Stripe → pay → hit payment-success. Check Supabase row exists with `pending_payment` then (optionally) `paid`.
- **Failure:** Simulate Supabase down or invalid data → expect no redirect to Stripe, expect error/retry response.

**Cleaner form**
- **Success:** Submit Tally form → redirect to proxy → Supabase insert succeeds → user sees success page. No Stripe.
- **Failure:** Simulate Supabase failure → expect error/retry, no success message.

**Ways to simulate failure:** Temporarily wrong `SUPABASE_URL`, invalid required field, or a failing Supabase trigger/constraint.

---

### 3.7 Production Deployment (AWS)

- **AWS proxy** = this Node app deployed on AWS (e.g. EC2, ECS, or Lambda + API Gateway).
- Set all env vars in the deployment (SUPABASE_*, STRIPE_*, BASE_URL for success/cancel URLs).
- Point Tally “Redirect after submit” URLs to your production proxy:
  - `https://your-api-domain/api/form/customer`
  - `https://your-api-domain/api/form/cleaner`
- Stripe success URL: `https://your-api-domain/api/payment-success?session_id={CHECKOUT_SESSION_ID}` (or your existing Make flow URL if you keep it).

---

## 4. Checklist Against SOW

| SOW requirement                               | How it’s achieved |
|----------------------------------------------|-------------------|
| Two form routes                              | `/api/form/customer` and `/api/form/cleaner` (or one route with `form_type`). |
| Conditional logic to distinguish form types  | Two separate routes (or branch on `form_type`). |
| Mandatory Supabase insert for both forms     | Insert first; on failure return error, do not proceed to Stripe (customer) or success (cleaner). |
| `pending_payment` for customer form          | Insert lead with `status: 'pending_payment'`; optionally update to `paid` in payment-success. |
| Stripe gating (customer form only)           | Create Stripe session only after successful Supabase insert; no Stripe in cleaner route. |
| Secure Supabase server-side                  | Service role key only in backend env; no client exposure. |
| Clean failure handling                       | Catch insert errors; return 4xx/5xx + error/retry HTML; no payment without record. |
| Full testing (success + failure, both flows)  | Test both forms with Supabase up/down and invalid data. |
| Production deployment update                 | Deploy proxy to AWS; set env vars; point Tally and Stripe URLs to production. |

---

## 5. Summary

- **Customer/Leads:** Tally → Proxy → **Supabase insert (pending_payment)** → on success only → **Stripe** → existing payment-success flow. If insert fails → error/retry, no Stripe.
- **Cleaner Intake:** Tally → Proxy → **Supabase insert** → success page. No Stripe.
- **Implementation:** Two routes, Supabase client (service role), Stripe Checkout only after insert for customer form, and consistent error/retry responses for both forms.

This gives you a detailed path to achieve the SOW: two Tally forms, Supabase-first logic, and Stripe gating only for the customer form, with clean failure handling and production-ready deployment.
