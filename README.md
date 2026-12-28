# Secret letters

Write a letter, add photos, lock it with a PIN and send it as a link. People sign in with Google or email to save letters. Whoever gets a link only needs the PIN.

- `public/` is the website.
- `api/helper.js` is the letter helper's server side. It keeps your Claude key secret.
- `firestore.rules` decides who can read and write what in the database.

## Put it online

You need a free [Firebase](https://console.firebase.google.com) account (sign-in and database) and a free [Vercel](https://vercel.com) account (hosting). Menu names may differ slightly from what's written here.

### 1. Create the Firebase project

1. In Firebase, create a project. You can skip Google Analytics.
2. Open **Authentication**, press **Get started**, and turn on **Google** and **Email/Password**.
3. Open **Firestore Database** and create a database in **production mode**.
4. In Firestore's **Rules** tab, replace everything with the contents of `firestore.rules`, then press **Publish**. Don't skip this: the rules are what keep letters private.

### 2. Connect the website

1. In Firebase's **Project settings**, under **Your apps**, add a **Web app**.
2. Copy the `apiKey`, `authDomain`, `projectId` and `appId` it shows into `public/config.js`.

### 3. Set the admin passcode

In Firestore's **Data** tab, start a collection called `config` with a document called `admin` and two text (string) fields:

| Field | Value |
| --- | --- |
| `email` | the email you'll sign in with |
| `passcode` | your admin passcode |

Never put the passcode in the code. Admin mode needs both your account and the passcode, and turns off after an hour.

### 4. Put it on Vercel

1. Put this folder in a GitHub repository.
2. In Vercel, add a new project, pick that repository and press **Deploy**.
3. Back in Firebase, under **Authentication > Settings > Authorized domains**, add your new address, such as `my-letters.vercel.app`. Google sign-in fails without this.

### 5. Turn on the helper (optional, costs money)

1. Create an API key in the [Claude Console](https://platform.claude.com) and set a monthly spending limit there.
2. In Vercel, under **Settings > Environment Variables**, add `ANTHROPIC_API_KEY` with that key, then redeploy.

Without a key the helper stays hidden and everything else works. Each person gets 20 helper requests a day, and each picture counts as one. To change that, edit the limit in both `firestore.rules` and `api/helper.js`.

The helper uses Claude Opus 5.6, which needs 30-day data retention on your Claude account. If it declines a request, a second Claude model gets a try.

## How private is it?

- Letters are encrypted in the writer's browser. The PIN and the text are never stored.
- The key to each letter is stored so its writer, and you in admin mode, can open it without the PIN. The page tells writers this. Keep that note if you change the design.
- The names in "To" and the writer's name or email are stored unencrypted. Only the writer and the owner can read them.
- Someone who has a link can keep guessing the PIN, so a longer password is safer than four digits.
- What people type to the helper goes to Claude.

## Try it on your computer

You need Node 22 and Java 21 or newer.

```bash
npm install
```

```bash
npm run dev
```

`npm test` runs the checks. The browser checks also need Playwright, and are skipped without it.
