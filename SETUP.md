# Connecting Revolut

This connects Daily spend to your Revolut account so payments come in by themselves.
It takes about 20 minutes, once. You need:

- a free **Cloudflare** account, which runs the small cloud function that talks to the bank
- a free **Enable Banking** account, the licensed service that reads your Revolut transactions (read-only, it can never move money)
- your phone with the Revolut app, to approve access

Do the parts in this order, because each one needs something from the one before.

## Keep it private

This repository is public. Your bank key, access code and spending data must never end up in it.

- **The `.pem` key file is the key to your bank data.** Don't save it in the `daily-spend` folder. After pasting it into Cloudflare (Part 3), delete the downloaded file and empty the Trash.
- **Secrets only go into Cloudflare's *Secrets*.** Never put them in code, in `wrangler.toml`, in a commit, an issue or a chat message.
- **Backup files are personal.** "Export data" saves every entry, including names of people and places. Keep backups outside the repository folder and don't share them.
- **Turn on two-factor login** for Cloudflare, Enable Banking and GitHub. Your Cloudflare account holds the key and your recent transactions.
- **Don't share screenshots** of Cloudflare's *Variables and Secrets* page, of the Enable Banking application page, or of the access code.
- **Use a new access code** made for this app only (Part 3), not a password you use anywhere else.

The repository's `.gitignore` already stops git from picking up `.pem` files, backup files and local secret files, as an extra safety net. Still check `git status` before committing.

If a secret ever leaks:
- **The access code:** make a new one in Cloudflare and enter it in the app on each device.
- **The `.pem` key:** delete the application in the Enable Banking Control Panel, register a new one, and update `EB_APP_ID` and `EB_PRIVATE_KEY`.

---

## Part 1 · Create the cloud function (Cloudflare)

1. Sign up at **https://dash.cloudflare.com/sign-up** and verify your email.
2. In the left menu open **Compute (Workers) → Workers & Pages** and click **Create**, then **Create Worker** (start from "Hello World").
3. Name it `daily-spend-revolut` and click **Deploy**.
4. Note its address. It looks like `https://daily-spend-revolut.<your-name>.workers.dev`. You need it in Parts 2 and 4.
5. Click **Edit code**. Delete everything in the editor, paste the full contents of [`worker/worker.js`](worker/worker.js) from this repository, and click **Deploy**.

### Storage

6. In the left menu open **Storage & Databases → KV** and click **Create** (or "Create namespace"). Name it `daily-spend`.
7. Go back to your worker → **Settings → Bindings → Add → KV namespace**.
   Variable name: `DATA`. Namespace: `daily-spend`. Save.

### Checking every 6 hours

8. In the worker → **Settings → Trigger events** (or "Triggers") → **Add → Cron trigger**.
   Use the schedule `0 */6 * * *` (every 6 hours). Save.

   Banks allow only about 4 background reads a day, so don't make it more frequent.
   The app also checks whenever you open it, and that doesn't count toward the limit.

---

## Part 2 · Register with Enable Banking

1. Sign up at **https://enablebanking.com** and open the **Control Panel**.
2. Go to **API applications** and register a new application:
   - **Environment:** Production
   - **Name:** Daily spend
   - **Allowed redirect URLs:** your worker address followed by `/callback`, for example
     `https://daily-spend-revolut.<your-name>.workers.dev/callback`
   - **Privacy policy / Terms of service URLs:** you can use the app's address,
     `https://el-ina.github.io/Daily-Spend-Tracker/` (they are not checked for personal use)
   - Let it **generate the private key in your browser**. A `.pem` file downloads. Keep it out of the repository folder (see *Keep it private* above).
3. Note the **application ID** shown for the new application.
4. The application starts as *Inactive*. Click **Activate by linking accounts**, choose **Revolut**, and approve in the Revolut app.
   This is Enable Banking's free personal mode: it can only read accounts you've linked here yourself.

---

## Part 3 · Give the cloud function its settings

In Cloudflare, open your worker → **Settings → Variables and Secrets** and add these.

| Name | Type | Value |
|---|---|---|
| `APP_URL` | Text | `https://el-ina.github.io/Daily-Spend-Tracker/` |
| `COUNTRY` | Text | `BG` (the country of your Revolut account) |
| `EB_APP_ID` | Secret | the application ID from Part 2 |
| `EB_PRIVATE_KEY` | Secret | open the `.pem` file in a text editor and paste **everything**, including the `-----BEGIN` and `-----END` lines. Then delete the file. |
| `ACCESS_CODE` | Secret | a long random code you make up (see below) |

To make a good access code, open **Terminal** on your Mac and run:

```sh
openssl rand -hex 24
```

Copy what it prints. The app will ask for it once on each device. It's what stops anyone else from reading your transactions through the cloud function.

Click **Deploy** (or Save) after adding them.

---

## Part 4 · Connect the app

1. Open Daily spend and tap **Connect Revolut** at the top.
2. Fill in:
   - **Cloud function address:** your worker address from Part 1
   - **Access code:** the code from Part 3
   - **Import payments from:** the first day to bring in, for example `1 December`
3. Tap **Connect Revolut**. You're taken to Revolut to approve access. Afterwards you come back to Daily spend.
4. A **"… new from Revolut"** card appears. Tap **Review**, check the suggestions and tap **Save**.

On your other devices, open the app, tap **Connect Revolut** and enter the same address and access code.
There's no need to approve in Revolut again: just tap **Sync now**.

---

## Renewing access

EU banking rules make access expire, usually after up to 180 days.
Two weeks before, the top of the app shows **Revolut · needs attention**. Open it and tap **Renew access**.

## If something goes wrong

| What you see | What to do |
|---|---|
| "Wrong or missing access code" | The code in the app must exactly match `ACCESS_CODE` in Cloudflare. |
| "Could not reach the cloud function" | Check the address. It starts with `https://` and ends in `.workers.dev`. |
| "Revolut was not found for country BG" | Change `COUNTRY` to the country Revolut lists for your account (for example `LT`). |
| "Enable Banking 401" or "403" | Check `EB_APP_ID` and `EB_PRIVATE_KEY`, and that the application is *Active*. |
| "Revolut access was refused" | Tap **Renew access**. Also check that Revolut is still linked in the Enable Banking Control Panel. |
| Nothing new appears | Tap **Sync now**. Card payments only appear once Revolut has completed them, usually within a day. |

## What the cloud function stores

The connection (an Enable Banking session ID) and your transactions from the last 120 days, in your own Cloudflare KV storage.
Nothing else, and nobody without your access code can read it.
**Disconnect Revolut** in the app ends access and deletes all of it.
