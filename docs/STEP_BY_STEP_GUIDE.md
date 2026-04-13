# Step-by-Step Guide: Tally Forms → Supabase → Stripe

Follow these steps in order. Check off each as you complete it.

---

## Phase 1: Tally (Forms & Redirect URLs)

### Step 1.1 — Log into Tally
1. Go to **https://tally.so**
2. Sign in with your **Gmail** (the account you use for this project)
3. You should see your forms list

### Step 1.2 — Find / create the Customer/Leads form
1. In Tally, look for the form: **"Ready to Book? Get a Fast, Free Quote - final"**
2. If it doesn’t exist, create a new form and name it that (or use your existing quote/booking form)
3. **Open the form** (click it) so you can edit settings

### Step 1.3 — Set redirect URL for Customer/Leads form
1. In the form editor, go to **Settings** (or **Configure** / **Share**)
2. Find **“Redirect after submit”** or **“Thank you screen”** → **“Redirect to URL”**
3. Set the redirect URL to:
   ```text
   http://13.53.37.57:3000/api/form/customer
   ```
   (Use your production domain later if you have one, e.g. `https://yourdomain.com/api/form/customer`)
4. **Save** the form
5. Note the **form’s share link** (e.g. `https://tally.so/r/xxxxx`) — you’ll use it to test later

### Step 1.4 — Find / create the Cleaner Intake form
1. In Tally, look for: **"Cleaner Intake Form -final"**
2. If it doesn’t exist, create a new form and name it that
3. **Open the form** for editing

### Step 1.5 — Set redirect URL for Cleaner Intake form
1. In that form’s **Settings**, find **“Redirect after submit”** → **“Redirect to URL”**
2. Set the redirect URL to:
   ```text
   http://13.53.37.57:3000/api/form/cleaner
   ```
3. **Save** the form
4. Note the **share link** for testing

### Step 1.6 — Note the field names Tally sends
1. In each form, open the **Questions / Fields** list
2. Write down the **exact** field names (e.g. `Name`, `Email`, `Phone number`, `Cleaning Type`, etc.)
3. You’ll need these to map Tally query params to your Supabase columns in the proxy

**Phase 1 done when:** Both forms have redirect URLs set and you have both share links and a list of field names.

---

## Phase 2: Supabase (Tables & Keys)

### Step 2.1 — Log into Supabase
1. Go to **https://supabase.com** and sign in
2. Open your project (URL: `https://dfaitotxafgjtobpxhwe.supabase.co`)

### Step 2.2 — Confirm tables exist
1. In the left sidebar, go to **Table Editor**
2. Confirm these tables exist (create them if your team hasn’t already):
   - **Submission** (for Customer/Leads form)
   - **Cleaners intake** (for Cleaner form)
3. If you need to create them, use the SQL from `docs/PROJECT_SETUP_REFERENCE.md` (Section 3)

### Step 2.3 — Get your Supabase keys
1. In Supabase, go to **Project Settings** (gear icon) → **API**
2. Copy **Project URL** → you’ll put it in `.env` as `SUPABASE_URL`
3. Under **Project API keys**, copy the **service_role** key (not the anon key) → you’ll put it in `.env` as `SUPABASE_SERVICE_ROLE_KEY`
4. **Important:** Never share the service_role key or commit it to git; it bypasses Row Level Security

**Phase 2 done when:** Tables exist and you have Supabase URL and service_role key ready for `.env`.

---

## Phase 3: Proxy Code (Your Backend on EC2)

### Step 3.1 — Add environment variables
1. On your machine (or on EC2), open the project folder and edit **`.env`**
2. Add these lines (use your real values; do not commit `.env`):
   ```env
   SUPABASE_URL=https://dfaitotxafgjtobpxhwe.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=<paste-service-role-key-here>
   STRIPE_SECRET_KEY=<paste-Stripe-secret-key-here>
   BASE_URL=http://13.53.37.57:3000
   ```
3. Keep your existing vars: `PORT`, `MONGODB_URI`, `MAKE_WEBHOOK_URL`, `SHARED_SECRET`, etc.

### Step 3.2 — Install new dependencies
1. In the project root, run:
   ```bash
   npm install @supabase/supabase-js stripe
   ```

### Step 3.3 — Create Supabase client (server-side)
1. Create file **`lib/supabase.js`**
2. In it: require `@supabase/supabase-js`, read `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from `config` or `process.env`, create and export a Supabase client (using the service role key)
3. Use this client only in server code (routes), never in front-end

### Step 3.4 — Add config for Supabase and Stripe
1. Open **`config/index.js`**
2. Add: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, and ensure `BASE_URL` is read from env (for payment-success URL)

### Step 3.5 — Create Customer form route
1. Create **`routes/formCustomer.js`**
2. Implement **GET** `/api/form/customer`:
   - Read all query params from `req.query` (Tally sends these)
   - Map them to your **Submission** table columns (exact names: `Submission id`, `Name`, `Email`, etc. — see PROJECT_SETUP_REFERENCE.md)
   - Set `Card Capture Status` = `'pending_payment'`
   - Generate a unique `Submission id` (e.g. UUID)
   - Insert into Supabase table **Submission**
   - **If insert fails:** return status 503 (or 500) and HTML with the exact error message:  
     *"Something went wrong while submitting your booking. Your details were not saved, and you have not been charged. Please try again in a few minutes."*
   - **If insert succeeds:** create a Stripe Checkout Session (use your Stripe price/product id), set `success_url` to  
     `http://13.53.37.57:3000/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=<the Submission id you just saved>`  
     then `res.redirect(302, session.url)` so the user goes to Stripe

### Step 3.6 — Create Cleaner form route
1. Create **`routes/formCleaner.js`**
2. Implement **GET** `/api/form/cleaner`:
   - Read query params from `req.query`
   - Map them to **Cleaners intake** columns (Name, Email, Phone Number, etc.)
   - Set `Registration Date` to current date/time (e.g. ISO string)
   - Insert into Supabase table **Cleaners intake**
   - **If insert fails:** return 503 and HTML with:  
     *"Something went wrong while submitting your form. Your application may not have been received. Please try again in a few minutes."*
   - **If insert succeeds:** return 200 with a simple HTML thank-you page (e.g. “Thank you, we’ve received your application.”)

### Step 3.7 — Register routes in server.js
1. Open **`server.js`**
2. Require the new routes: `formCustomer.js` and `formCleaner.js`
3. Mount them:
   - `app.use('/api/form', formCustomerRoutes)` — and ensure the route inside formCustomer is `/customer` so full path is `/api/form/customer`
   - Same for cleaner: path should be `/api/form/cleaner`
   (Adjust depending on how you define the router: e.g. in formCustomer you might have `router.get('/customer', ...)` and then `app.use('/api/form', formCustomerRoutes)`.)

### Step 3.8 — (Optional) Update payment-success
1. Open **`routes/stripe.js`** (payment-success)
2. It already forwards to Make.com; optionally read `submission` from `req.query` and send it in the payload to Make.com so they can link payment to the Submission row
3. Optionally update the **Submission** row in Supabase: set `Card Capture Status` = `'paid'` and store Stripe session or payment id if you have a column for it

**Phase 3 done when:** You can start the server, hit `/api/form/customer` and `/api/form/cleaner` with test query params and see either Supabase insert + redirect (customer) or Supabase insert + success page (cleaner), and errors when Supabase is unreachable or data is invalid.

---

## Phase 4: Stripe (Customer Form Only)

### Step 4.1 — Get Stripe keys and product/price
1. Log into **https://dashboard.stripe.com**
2. Use **Test mode** (toggle in dashboard) while developing
3. Go to **Developers** → **API keys**: copy **Secret key** → already in `.env` as `STRIPE_SECRET_KEY`
4. Go to **Products** and find the product/price you use for the quote/booking (the one from your Checkout screenshot)
5. Copy the **Price ID** (e.g. `price_xxxx`) — you’ll use it in `stripe.checkout.sessions.create` in the customer form route

### Step 4.2 — Use success URL with submission id
1. In your **formCustomer.js** code, when creating the Checkout Session, set:
   - `success_url`: `http://13.53.37.57:3000/api/payment-success?session_id={CHECKOUT_SESSION_ID}&submission=${submissionId}`
   - `cancel_url`: a URL where users go if they cancel (e.g. back to your site or the Tally form link)
2. Stripe will replace `{CHECKOUT_SESSION_ID}` with the real session id when redirecting

**Phase 4 done when:** After a successful customer form submit, the user is sent to Stripe Checkout and, after payment, to payment-success with both `session_id` and `submission` in the URL.

---

## Phase 5: Deploy & Run on EC2

### Step 5.1 — Deploy code to EC2
1. Push your code to git (ensure `.env` is not committed)
2. On EC2, pull the latest code (or use your usual deploy process)
3. On EC2, create or update **`.env`** with the same variables (SUPABASE_*, STRIPE_*, BASE_URL, etc.)
4. Run `npm install` on EC2 (so `@supabase/supabase-js` and `stripe` are installed)

### Step 5.2 — Start the proxy
1. Restart your Node app on EC2 (e.g. `pm2 restart all` or `npm run dev` / `npm start`)
2. Ensure the app is listening on **port 3000**
3. From your laptop, open: `http://13.53.37.57:3000/health` — you should get a healthy response

**Phase 5 done when:** The proxy is running on EC2 port 3000 and `/health` works.

---

## Phase 6: Test End-to-End

### Step 6.1 — Test Customer/Leads form (happy path)
1. Open the **Tally share link** for “Ready to Book? Get a Fast, Free Quote - final”
2. Fill the form with test data and submit
3. You should be redirected to `http://13.53.37.57:3000/api/form/customer?...`
4. Then either:
   - **Redirect to Stripe** → complete a test payment → land on payment-success with `session_id` and `submission` in the URL, or
   - See an error page if something failed
5. In **Supabase** → **Table Editor** → **Submission**: confirm a new row with `Card Capture Status` = `pending_payment` (and later `paid` if you update it in payment-success)

### Step 6.2 — Test Customer/Leads form (failure)
1. Temporarily break the Supabase insert (e.g. wrong table name or invalid required field) or turn off network
2. Submit the Tally form again
3. You should see the **error message** (“Something went wrong while submitting your booking…”) and **no** redirect to Stripe

### Step 6.3 — Test Cleaner Intake form (happy path)
1. Open the **Tally share link** for “Cleaner Intake Form -final”
2. Fill and submit
3. You should be redirected to `http://13.53.37.57:3000/api/form/cleaner?...`
4. Then see the **thank-you** page (no Stripe)
5. In **Supabase** → **Cleaners intake**: confirm a new row

### Step 6.4 — Test Cleaner Intake form (failure)
1. Temporarily break the insert (e.g. invalid data or wrong table)
2. Submit again → you should see: “Something went wrong while submitting your form. Your application may not have been received. Please try again in a few minutes.”

**Phase 6 done when:** Both forms work on submit (Supabase + Stripe for customer, Supabase only for cleaner) and both show the correct error messages when insert fails.

---

## Phase 7: Make.com (Optional Check)

### Step 7.1 — Confirm payment-success still notifies Make.com
1. After a successful test payment, check your Make.com scenario **“1. Form submission intake --> redirect”**
2. Confirm it receives the payment-success call from your proxy (with `session_id` and optionally `submission` id) if you kept that integration in `routes/stripe.js`

### Step 7.2 — (Optional) Notify Make.com on Cleaner submit
1. If you want Make.com to run when a cleaner signs up, add a POST to a Make.com webhook **after** a successful insert in **formCleaner.js**
2. Send event type and form data (e.g. name, email, phone) so Make.com can automate the next steps

---

## Quick Checklist

- [ ] **Tally:** Both forms exist; redirect URLs set to `/api/form/customer` and `/api/form/cleaner`
- [ ] **Supabase:** Tables **Submission** and **Cleaners intake** exist; service_role key in `.env`
- [ ] **Proxy:** `.env` has SUPABASE_*, STRIPE_*, BASE_URL; routes `/api/form/customer` and `/api/form/cleaner` implemented; errors show exact messages
- [ ] **Stripe:** Secret key in `.env`; Checkout Session created only after successful Submission insert; success_url includes `submission=<id>`
- [ ] **EC2:** Code deployed; app running on port 3000; `/health` works
- [ ] **Test:** Customer form → Supabase → Stripe → payment-success; Cleaner form → Supabase → thank-you; both show correct error message on insert failure

Use this guide in order; each phase builds on the previous one. If a step is unclear, refer to `docs/PROJECT_SETUP_REFERENCE.md` and `docs/SOW_TALLY_SUPABASE_IMPLEMENTATION.md` for details.
