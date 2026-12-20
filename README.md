# Daily spend

A small web app that turns your monthly net income into a daily spending limit.

- **One month at a time.** At the start of each month you enter your net income, and it is spread evenly over the days of the month.
- **Limits update as you go.** Every expense you log updates the limit for the rest of the month. Spend more today and every later day gets a little less. Spend less and they get more.
- **Money in.** Gifts, refunds or any other extra money are added to the budget and spread over the days left.
- **Lent.** Money you lend counts as spent now, and the app keeps track of who owes you.
- **Money returned.** Enter the amount you got back and tick which loans it pays off (the oldest are ticked for you). If it's more than they owe, the extra joins your budget.

The layout works on phones and on desktop.

## Running it

It is a static site with no build step and no dependencies.

- **Locally:** open `index.html` in a browser, or serve the folder:
  ```sh
  python3 -m http.server 8000
  ```
  then go to http://localhost:8000.
- **Online:** any static host works, for example GitHub Pages (Settings → Pages → deploy from the `main` branch). GitHub Pages on a private repository needs a paid GitHub plan.

## Your data

Everything is saved in the browser you use (`localStorage`). Nothing is sent anywhere.
That also means each browser and device has its own data. Use **Edit month → Export data** to save a backup file and **Import data** to load it somewhere else.

## Project layout

```
index.html            page structure
css/styles.css        styles (phone first, desktop from 900px wide)
js/budget.js          budget maths, no DOM, unit tested
js/store.js           saving to localStorage
js/app.js             the interface
tests/budget.test.js  tests for the maths
```

## How the limit is worked out

For a day that has passed (and for today):

```
limit = (income + money in up to that day − money out before that day) ÷ days left including that day
```

Every day after today gets the same limit: what is left after today's spending, divided by the remaining days.
Money out is expenses plus loans. Money in is extra income plus returned loans.

## Tests

```sh
node --test tests/budget.test.js
```
