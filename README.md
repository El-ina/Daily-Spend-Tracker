# Daily spend

A small web app that turns your monthly net income into a daily spending limit.

- **One month at a time.** At the start of each month you enter your net income, and it is spread evenly over the days of the month.
- **Limits update as you go.** Every expense you log updates the limit for the rest of the month. Spend more today and every later day gets a little less. Spend less and they get more.
- **Money in.** Gifts, refunds or any other extra money are added to the budget and spread over the days left.
- **Lent.** Money you lend counts as spent now, and the app keeps track of who owes you.
- **Money returned.** Enter the amount you got back and tick which loans it pays off (the oldest are ticked for you). If it's more than they owe, the extra joins your budget.
- **Revolut sync (optional).** Your Revolut payments come in by themselves and wait in a review list. The app suggests what each one is and remembers your choices:
  - it skips top-ups from your own card and moves to savings;
  - it links payments you already logged by hand instead of adding them twice;
  - it recognises when someone who owes you pays you back.

  See **[SETUP.md](SETUP.md)** to connect it.
- **Month change.** When a month ends you see how it went and choose what to do with what's left, or how to cover an overspend. You can look back at earlier months.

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

Entries are saved in the browser you use (`localStorage`). Each browser and device keeps its own copy.
Use **Edit month → Export data / Import data** to move it between them.

With Revolut connected, every device pulls the same Revolut payments, so those stay in step automatically.
Only entries typed by hand are per device.

The Revolut access code is stored on its own and never goes into a backup file.

Before connecting Revolut, read **[Keep it private](SETUP.md#keep-it-private)** in SETUP.md. This repository is public, so the bank key, access code and backup files must never be committed.

## Project layout

```
index.html              page structure
css/styles.css          styles (phone first, desktop from 900px wide)
js/budget.js            budget maths, no DOM
js/revolut.js           turning Revolut payments into entries, no DOM
js/store.js             saving to localStorage
js/app.js               the interface
worker/worker.js        cloud function for the Revolut connection (Cloudflare Worker)
worker/wrangler.toml    optional config for deploying it from the command line
tests/                  tests for the maths, the Revolut matching and the cloud function
SETUP.md                step-by-step Revolut setup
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
node --test tests/budget.test.js tests/revolut.test.js tests/worker.test.mjs
```
