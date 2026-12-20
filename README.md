# Daily spend

A small web app that turns your net salary into a daily spending limit.

- **Payday to payday.** You pick the day your salary usually arrives (and what happens when it falls on a weekend). Each salary is spread evenly over the days until the next one, even when that crosses into the next month.
- **Limits update as you go.** Every expense you log updates the limit for the rest of the period. Spend more today and every later day gets a little less. Spend less and they get more.
- **Money in.** Gifts, refunds or any other extra money are added to the budget and spread over the days left.
- **Lent.** Money you lend counts as spent now, and the app keeps track of who owes you.
- **Money returned.** Enter the amount you got back and tick which loans it pays off (the oldest are ticked for you). If it's more than they owe, the extra joins your budget.
- **Revolut sync (optional).** Your Revolut payments come in by themselves and wait in a review list. The app suggests what each one is and remembers your choices:
  - it skips top-ups from your own card and moves to savings;
  - it links payments you already logged by hand instead of adding them twice;
  - it recognises when someone who owes you pays you back.
- **Sync between your devices (optional).** Turn it on with a passphrase and every device shows the same data. Everything is encrypted on the device before it is uploaded, so the server only ever stores unreadable data.
- **Salary arrived.** Tap it the day your salary lands, early or late. You see how the period went and choose what to do with what's left, or how to cover an overspend. If it's late, the period stretches 2 days at a time until it arrives. You can look back at earlier periods.

The layout works on phones and on desktop.

## Running it

It is a static site with no build step and no dependencies.

- **Locally:** open `index.html` in a browser, or serve the folder:
  ```sh
  python3 -m http.server 8000
  ```
  then go to http://localhost:8000.
- **Online:** GitHub Pages (Settings → Pages → deploy from the `main` branch, root folder).

## Your data

Entries are saved in the browser you use (`localStorage`), so the app also works offline.

With device sync on, each device encrypts its copy with your passphrase (PBKDF2 + AES-GCM) and uploads it to its own slot.
On every sync a device downloads all slots, decrypts them and merges them: newer changes win and deletions carry over.
The passphrase never leaves your devices.

Without sync, use **Sync & Revolut → Export data / Import data** to move data between devices.

The access code and sync passphrase are stored only on each device and never go into a backup file.

## Releasing a change

`index.html` loads the stylesheet and scripts with a version tag (`?v=…`).
Bump it in every link whenever `css/` or `js/` changes, so browsers load the new files together with the new page instead of mixing in old cached ones.

## Project layout

```
index.html              page structure
css/styles.css          styles (phone first, desktop from 900px wide)
js/budget.js            budget maths, no DOM
js/revolut.js           turning Revolut payments into entries, no DOM
js/sync.js              encrypting, merging and syncing between devices
js/store.js             saving to localStorage
js/app.js               the interface
worker/worker.js        cloud function for the Revolut connection (Cloudflare Worker)
worker/wrangler.toml    optional config for deploying it from the command line
tests/                  tests for the maths, Revolut matching, sync and the cloud function
```

## How the limit is worked out

For a day that has passed (and for today):

```
limit = (income + carried over + money in up to that day − money out before that day) ÷ days left including that day
```

Every day after today gets the same limit: what is left after today's spending, divided by the remaining days.
Money out is expenses plus loans. Money in is extra income plus returned loans.

## Tests

```sh
node --test tests/budget.test.js tests/revolut.test.js tests/sync.test.js tests/worker.test.mjs
```
