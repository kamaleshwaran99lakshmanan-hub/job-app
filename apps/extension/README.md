# Job Application Assistant: Chrome extension (Manifest V3)

Prefills Greenhouse and Lever application forms from your profile. It never submits anything:
you review every field and click Submit yourself.

## Build and load (unpacked)

```bash
pnpm install
pnpm --filter @job-assistant/extension build   # writes apps/extension/dist/
```

1. Open `chrome://extensions`, switch on **Developer mode**.
2. Click **Load unpacked** and choose `apps/extension/dist`.
3. Start the API (`pnpm --filter @job-assistant/api dev`) and sign in to the web app.
4. Create an extension token: `POST /auth/extension-token` while signed in (the web app will get a button in Sprint 4).
   With dev login on: `curl -s -X POST localhost:3001/auth/dev-login` then `curl -s -X POST localhost:3001/auth/extension-token -H "Authorization: Bearer <token>"`.
5. Click the extension icon, paste the API URL (default `http://localhost:3001`; for the deployed app use `https://job-app-poef.onrender.com`, the Render URL, not the Vercel one) and the token, press **Save & check**.
6. Open a Greenhouse or Lever application page and press **Prefill Current Application**.

## Safety

* Never clicks a submit button, never calls `form.submit()`, never types passwords/one-time codes and never touches CAPTCHAs (enforced by tests, including a scan of the source).
* The token lives in `chrome.storage.local` (trusted contexts only) and is used only by the background worker; web pages never see it.
* The resume is downloaded by the background worker through a 60-second signed link.
