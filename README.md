# Secret letters

Write a letter, add photos, lock it with a PIN and give it to someone.

## Use it right now

Download `docs/index.html` and double-click it. It opens in Chrome and works without an account or any setup.

- **Download website** saves a fresh copy of the whole site as one HTML file, without your letters.
- The helper writes letters and makes pictures with [Pollinations](https://pollinations.ai), a free AI service that needs no account or key. Its limits when this was written: 100 texts a day and one picture every 45 seconds for each internet connection. When it's busy or gone, the helper uses its own simple letters and drawings. You can turn AI off in Settings.

The same file is also a website. Put it on any web host and it works the same way.

## Put it online for free with GitHub Pages

1. The repository has to be public on GitHub's free plan. In **Settings > General**, at the bottom under **Danger Zone**, change the visibility to public.
2. In **Settings > Pages**, under **Build and deployment**, choose **Deploy from a branch**, then the branch `main` and the folder `/docs`, and press **Save**.
3. After a minute or two the site's address appears at the top of that page. New pushes go online by themselves.

## Secret words or letter files

| | Before the Firebase setup | After it |
| --- | --- | --- |
| You give people | a link with the letter inside, or a locked letter file | a secret word or sentence you make up, or a link or file: your choice each time |
| They open it | by pressing the link or opening the file | from **Open letter** on any device, or by opening the file |
| Letters are saved | in your browser | online with a copy in your browser, or only in your browser for letter files |

Both need the PIN. Neither needs an account.

After locking a letter, **Share** opens your device's share menu (Messages, email and so on) and **Copy link** copies a link to paste anywhere. The link fills in the secret word and asks for the PIN. You can also let the link open the letter without the PIN; then anyone who gets that link can read it, until you delete the letter.

Without Firebase, links still work for letters with no photos, up to roughly 5,000 letters and spaces: the locked letter is inside the link itself. Those links can't be taken back. Letters with photos are sent as files.

You can leave a hint for the PIN. It isn't locked: anyone who has the link or the file can read it. With secret words, the hint is only shown to people who use the link.

Links made from a downloaded copy of the site use the `site` address in `src/config.js`.

## What's in here

- `src/` is the page, its styles, its code and its settings. `npm run build` puts them into `docs/index.html`.
- `docs/cloud.js` adds optional accounts and admin mode.
- `api/helper.js` is the letter helper's server side. It keeps your Claude key secret.
- `firestore.rules` decides who can read and write what in the database.

## Turn on secret words

Secret words need a small online database. [Firebase](https://console.firebase.google.com) has a free one. Menu names may differ slightly from what's written here.

1. In Firebase, create a project. You can skip Google Analytics.
2. Open **Firestore Database** and create a database in **production mode**.
3. In its **Rules** tab, replace everything with the contents of `firestore.rules`, then press **Publish**. Don't skip this: the rules are what keep letters private.
4. In **Project settings**, under **Your apps**, add a **Web app**. Copy the `apiKey`, `authDomain`, `projectId` and `appId` it shows into `src/config.js`.
5. Run `npm run build` and push.

## Add accounts and admin mode (optional)

1. In Firebase, open **Authentication** and turn on **Google**. Under **Settings > Authorized domains**, add your site's address without `https://` or anything after the first slash, such as `your-name.github.io`.
2. In `src/config.js`, set `signInWith: ["google"]`, then build and push.
3. In Firestore's **Data** tab, start a collection called `config` with a document called `admin` and two text (string) fields: `email`, the one you sign in with, and `passcode`, your admin passcode. Never put the passcode in the code.

Admin mode needs both your account and the passcode, and turns off after an hour.

## Use Claude for the helper instead (optional, costs money)

1. Create an API key in the [Claude Console](https://platform.claude.com) and set a monthly spending limit there.
2. GitHub Pages can't run the AI helper, so host the site on [Vercel](https://vercel.com) instead: import this repository and press **Deploy**. Then, under **Settings > Environment Variables**, add `ANTHROPIC_API_KEY` with that key, then redeploy.

Without a key the helper still works, using its simple built-in version. Each person gets 20 helper requests a day, and each picture counts as one. To change that, edit the limit in both `firestore.rules` and `api/helper.js`.

The helper uses Claude Opus 5.6, which needs 30-day data retention on your Claude account. If it declines a request, a second Claude model gets a try.

## How private is it?

- Letters are encrypted in the writer's browser. The PIN and the text are never stored.
- With secret words, the word and the PIN together decide where a letter is stored, so the word alone finds nothing. Someone who knows or guesses the word can still try PINs, so a longer password is safer than four digits.
- The key to each letter is stored where only its signed-in writer and the site's owner can read it. The page tells writers that the owner can open letters. Keep that note if you change the design.
- The secret word, the name in "To" and a signed-in writer's name or email are stored next to the key, unencrypted, for the same two people.
- With the free AI on, what people ask the helper goes to Pollinations, and so does the letter when they ask for changes. The page takes out the PIN, secret word and hint first. Nothing is sent unless someone uses the helper.
- Someone who has a letter file, or a link with the letter inside, can keep guessing its PIN, and you can't take it back.
- With an API key set, what people type to the helper goes to Claude. Without one, it stays on their device.

## Try it on your computer

`npm run dev` needs Node 22 and Java 21 or newer.

```bash
npm install
```

```bash
npm run dev
```

`npm test` runs the checks. The browser checks also need Playwright, and are skipped without it.
