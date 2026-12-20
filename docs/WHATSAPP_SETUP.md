# WhatsApp Webhook Setup Runbook (Meta Cloud API & Twilio)

This runbook walks operators through connecting **Tella Stellar (`S_tella_R`)** to WhatsApp via either **Meta WhatsApp Cloud API** (recommended for production) or **Twilio WhatsApp** (fast sandbox testing).

---

## 1. Endpoint Overview

| Provider | Webhook Route | Verification Method | Recommended For |
| :--- | :--- | :--- | :--- |
| **Meta WhatsApp Cloud API** | `POST /api/whatsapp/meta` (+ `GET` challenge) | `X-Hub-Signature-256` (HMAC-SHA256 with `META_WHATSAPP_APP_SECRET`) + `hub.verify_token` | Production deployments |
| **Twilio WhatsApp** | `POST /api/whatsapp` | `X-Twilio-Signature` (HMAC-SHA1 with `TWILIO_AUTH_TOKEN`) | Sandbox / staging |

Both routes acknowledge `200 OK` immediately and process inbound messages asynchronously inside Next.js `after()` to prevent webhook retries.

---

## 2. Meta WhatsApp Cloud API Setup (`/api/whatsapp/meta`)

### Step 1 — Create a Meta Business App
1. Go to [developers.facebook.com](https://developers.facebook.com) and create a **Business** app.
2. Add the **WhatsApp** product to the app.
3. Under **WhatsApp → API Setup**, note your **Phone Number ID** and **WhatsApp Business Account ID**.
4. In **Business Settings → System Users**, create an admin System User and generate a **permanent access token** with `whatsapp_business_messaging` and `whatsapp_business_management` permissions.
5. Under **App Settings → Basic**, copy the **App Secret** (used to verify `X-Hub-Signature-256`).

### Step 2 — Configure Vercel Environment Variables
Add the following variables in Vercel (**Settings → Environment Variables**) for Production/Preview:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `META_WHATSAPP_ACCESS_TOKEN` | Yes | Permanent System User Graph API token |
| `META_WHATSAPP_PHONE_NUMBER_ID` | Yes | Numeric Phone Number ID from Meta API Setup |
| `META_WHATSAPP_APP_SECRET` | Yes | Meta App Secret for `X-Hub-Signature-256` verification (fails closed if unset) |
| `META_WHATSAPP_VERIFY_TOKEN` | Yes | Random secret string (e.g. `openssl rand -hex 24`) matched during `GET` challenge |
| `APP_BASE_URL` | Yes | Public HTTPS origin (e.g. `https://s-tella-r.vercel.app`) |

Redeploy after saving environment variables.

### Step 3 — Register the Webhook in Meta
1. Open **WhatsApp → Configuration → Webhook → Edit**.
2. **Callback URL**: `https://<your-domain>/api/whatsapp/meta`
3. **Verify Token**: exact value of `META_WHATSAPP_VERIFY_TOKEN`.
4. Click **Verify and Save**, then subscribe to the **`messages`** webhook field.

---

## 3. Twilio WhatsApp Setup (`/api/whatsapp`)

### Step 1 — Configure Vercel Environment Variables

| Variable | Required | Description |
| :--- | :--- | :--- |
| `TWILIO_ACCOUNT_SID` | Yes | Twilio Account SID (`AC...`) |
| `TWILIO_AUTH_TOKEN` | Yes | Twilio Auth Token (used to verify `X-Twilio-Signature`) |
| `TWILIO_WHATSAPP_NUMBER` | Yes | Sender number in `whatsapp:+14155238886` format |
| `APP_BASE_URL` | Yes | Public HTTPS origin used in signature validation |

### Step 2 — Configure Twilio Webhook URL
1. In the Twilio Console, open **Messaging → Try it out → Send a WhatsApp message → Sandbox Settings** (or your approved WhatsApp Sender).
2. Set **When a message comes in** to:
   `https://<your-domain>/api/whatsapp` (`HTTP POST`).
3. Save changes.

---

## 4. Webhook Verification (`curl` Checks)

### Meta `GET` Challenge Verification
Replace `<YOUR_DOMAIN>` and `<META_WHATSAPP_VERIFY_TOKEN>`:

```bash
curl -i "https://<YOUR_DOMAIN>/api/whatsapp/meta?hub.mode=subscribe&hub.verify_token=<META_WHATSAPP_VERIFY_TOKEN>&hub.challenge=123456789"
```

Expected response:
```text
HTTP/2 200
123456789
```

### Meta Invalid Signature Rejection Check (Fail-Closed)
```bash
curl -i -X POST "https://<YOUR_DOMAIN>/api/whatsapp/meta" \
  -H "Content-Type: application/json" \
  -H "X-Hub-Signature-256: sha256=0000000000000000000000000000000000000000000000000000000000000000" \
  -d '{"object":"whatsapp_business_account","entry":[]}'
```

Expected response: `HTTP/2 401` (or `403`).

### Twilio Invalid Signature Rejection Check (Fail-Closed)
```bash
curl -i -X POST "https://<YOUR_DOMAIN>/api/whatsapp" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -H "X-Twilio-Signature: invalid" \
  -d "From=whatsapp%3A%2B15551234567&Body=balance"
```

Expected response: `HTTP/2 401` (or `403`).

---

## 5. End-to-End Smoke Test

1. Send `Hi` to your WhatsApp Business / Sandbox number → bot replies with onboarding prompt.
2. Complete name setup → bot provisions your Stellar wallet and sends your `G...` address + 4-digit PIN setup link.
3. Send `balance` → bot returns formatted USDC balance.
4. Send `address` → bot returns your `G...` Stellar address in a copyable bubble.
5. Send `freeze` → bot prompts to confirm panic-freeze.

---

## 6. Troubleshooting

| Symptom | Likely Cause | Fix |
| :--- | :--- | :--- |
| Meta `Verify and Save` fails with `403` | `META_WHATSAPP_VERIFY_TOKEN` mismatch or not deployed | Confirm env var in Vercel matches Meta UI exactly and redeploy |
| Inbound Meta messages return `401` | Wrong `META_WHATSAPP_APP_SECRET` or body altered by proxy | Copy App Secret from Meta **App Settings → Basic** (not access token) |
| Inbound Twilio messages return `401` | `APP_BASE_URL` trailing slash or protocol mismatch | Set `APP_BASE_URL` to exact `https://<domain>` without trailing `/` |
| Bot receives webhook (`200`) but never replies | Expired temporary Meta token or unverified recipient in test mode | Switch to a permanent System User token and add test number in Meta API Setup |
| Outbound notifications fail after 24h | Outside Meta's 24-hour customer service window | Use an approved utility template or have the user send a message first |
| Duplicate replies on slow RPC | Provider retried before webhook returned | Ensure `maxDuration = 60` and async `after()` execution are intact |
