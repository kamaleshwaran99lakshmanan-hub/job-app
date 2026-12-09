# Local job application agent

Runs only on your computer. It reads each company's careers page, finds roles that match your target roles,
opens the application form, fills it from your profile, and keeps a list of everything it did.
The model that answers free-text questions also runs on your computer (Ollama), so nothing about you is sent to a cloud AI.
Only the company's own site sees your application, as it would if you had applied by hand.

## One-time setup (Mac, Apple silicon, 16 GB is enough)

1. Install Google Chrome (the agent drives it) and Ollama (<https://ollama.com/download>), then open the Ollama app.
2. Download the model, about 5 GB:
   ```bash
   ollama pull qwen3:8b
   ```
3. In the project folder:
   ```bash
   pnpm install
   pnpm agent init
   ```
   This creates `apps/agent/agent.config.json`. Open it and fill in your details, resume path, target roles and companies
   (company name + its careers page address).
4. Check that everything is ready:
   ```bash
   pnpm agent check
   ```

## Using it

| Command | What it does |
| --- | --- |
| `pnpm agent run --dry-run` | Opens each matching job and fills the first page of the form. **Nothing is submitted.** Start here. |
| `pnpm agent run` | Review mode (default): fills the form, you check it in the browser and submit it yourself, then type `y`. |
| `pnpm agent run --auto` | Submits by itself, only when every required field is filled and there is no CAPTCHA or login. |
| `pnpm agent list` | Everything it applied to, what is waiting for you, and why. `--csv` prints a spreadsheet. |

Options: `--company "Name"`, `--max 5`, `--headless` (auto mode only).

Your data lives in `~/.job-agent/` (`applications.json` and a screenshot of every form before and after submitting).

## What it will not do

* It stops, and marks the job **NEEDS YOU**, when the page has a CAPTCHA, a login or account creation, a one-time code,
  a required question your profile cannot answer, or a required consent box (unless `allowConsentCheckboxes` is true).
* It never makes up facts. The model may only use what is in `profile.about` and `profile.savedAnswers`; if the answer
  is not there it says so and the job is left for you.
* It does not hide that it is automated and does not try to get around bot protection.
* It stops at `dailyCap` applications a day (default 10) and never applies to the same job twice.

## Limits to expect

Every company builds its application page differently. It handles standard forms and the common hosted systems
(Greenhouse, Lever, Ashby and similar) best; custom multi-page flows may end as **NEEDS YOU**. Sites such as Workday ask you
to create an account, which the agent will not do. The screenshots show what it saw, so you can tell what went wrong.
