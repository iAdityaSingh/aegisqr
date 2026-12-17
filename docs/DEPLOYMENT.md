# Who can reach the ordering page? (the "same Wi-Fi" question)

The QR code opens a web address. Whether a guest's phone can open it depends on **where the server runs**.

| Setup | Who can scan | Use it for |
|---|---|---|
| `npm run demo` | Only this computer | Developing |
| `npm run demo:phone` | Phones on the **same Wi-Fi** as your computer | A quick test at home |
| `PUBLIC_URL` + a tunnel (below) | **Anyone, on mobile data too** | Showing it to a restaurant owner |
| Real hosting (below) | **Anyone, always** | A real restaurant |

A real restaurant never asks guests to join a special Wi-Fi: the server lives on the internet at a normal address
such as `https://order.myrestaurant.com`, and the QR codes point there. Guests can use mobile data or the cafe Wi-Fi.

## Option A: test from mobile data with a free tunnel (Windows)
A tunnel gives your laptop a temporary public `https://...` address. Nothing is installed on the phone.
1. Install the tunnel tool once: `winget install --id Cloudflare.cloudflared` (or download it from Cloudflare).
2. Terminal 1: `cloudflared tunnel --url http://localhost:3000`. It prints an address like `https://random-words.trycloudflare.com`.
3. Terminal 2: set a strong password and the address, then start the demo:
```powershell
$env:DASH_PASSWORD="choose-a-long-password"
$env:PUBLIC_URL="https://random-words.trycloudflare.com"
$env:DATABASE_URL="postgres://aegis_app:apppw@127.0.0.1:5432/aegis_test"
npm run demo
```
4. Open `<that address>/dash` on any device, sign in, open **QR codes**, scan with a phone on mobile data.

Notes: the address changes every time the tunnel restarts, and QR codes are signed per run, so reprint or
re-scan after restarting. To keep QR codes valid across restarts set `TABLE_TOKEN_SECRET` yourself (64+ random
characters). This exposes the dashboard to the internet while the tunnel runs: use a long password and close the
tunnel when you are done. The login is rate limited per visitor.

## Option B: real hosting (what you would sell)
1. Rent a small server (a VPS) and a domain; point the domain at it.
2. Run the stack in `docker-compose.yml` (n8n + Postgres + nginx) behind TLS (Caddy or Cloudflare in front).
3. Generate table QR codes with `npm run tokens -- --base https://order.myrestaurant.com --tables 1-12 --png out`.
4. Payments: create a Razorpay account, set the webhook to `https://order.myrestaurant.com/api/pay-hook`
   (event `payment_link.paid`) with the same secret as `PAYMENT_WEBHOOK_SECRET`.

# Online payment, like quick-commerce apps

```
Guest taps "Pay online" -> server creates a payment link for the amount stored in OUR database
 -> guest lands on the hosted payment page, which opens GPay / PhonePe / Paytm
 -> Razorpay sends a signed webhook -> workflow 3 marks the order paid
 -> the tracker page shows "Payment received" by itself
```
- **Without keys** the demo uses a clearly labelled **DEMO payment page** (no real money). It switches itself off
  the moment real keys are present, so nobody can "pay" for free.
- **With keys** set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `PAYMENT_WEBHOOK_SECRET`, and a public `PUBLIC_URL`
  (Razorpay must be able to reach `/api/pay-hook` and to send the guest back). Start with **test mode** keys.
- The payment-link code is covered by tests with a stubbed network. It has **not** been run against the real
  Razorpay servers (no account here), so do a test-mode payment before trusting it.
- Razorpay account activation (business KYC) is required for live payments; fees apply. Check their current pricing.

# "Where is my order?" notifications
The tracker page (`/t?o=...`) updates itself every few seconds: received, cooking, ready, served. When the food
is ready it shows a green banner, vibrates and beeps. A mobile browser may pause pages in the background, so
this works best while the page is open. True push notifications (phone buzzes with the screen off) need an
installed web app with HTTPS and a notification service, or a WhatsApp message. Both are planned for Phase 2.
