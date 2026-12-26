# RabbitRun

An Even Hub app for Even G2 glasses with one function: while it is running, it shows on the lens the text of your
rabbit's replies from rabbit OS3. No microphone, no chat, no relay.

## How it works

1. The app opens one socket to `os3.rabbit.tech` with a gateway key you paste into its phone page.
2. It publishes one tool to rabbit OS3, named `RabbitRun`, which takes one field: `text`.
3. Your rabbit calls the tool with the text of each reply. The app draws it on the lens. The newest reply replaces the last.
4. Closing the app (double tap, then Even's exit menu) closes the socket. Nothing is shown when it is not running.

Source of the protocol: rabbit's own "rabbit OS3 user API" document, `https://os3.rabbit.tech/api/v1/openapi.yaml`
(GatewaySocket: init, init_ack, tools.publish, tools.call, tools.result, closing).

## Set up (once)

1. rabbit OS3, settings, developer: make a key with the **tools** permission only.
2. Open RabbitRun on the phone and paste the key.
3. rabbit OS3 asks you to approve the tool list: approve `RabbitRun`.
4. Tell your rabbit once: "Every time you reply to me, also call the RabbitRun tool with the full text of your reply."

## Limits

- It is your rabbit passing a copy of each reply, not a read of the r1 screen. rabbit's interface has no way to read
  the r1 conversation. A reply for which the rabbit skips the tool does not appear.
- Only the rabbit's replies appear, not your own words.
- One lens write takes about 2,000 characters; a longer reply is cut at 1,990 with "...".
- The app may reach `https://os3.rabbit.tech` only. If rabbit's route lookup places your account on another host
  (`os3-<id>.rabbit.tech`), the phone page names that host, and it has to be added to `app.json` and `vite.config.mjs`.
  Even's networking page does not say whether a `wss://` socket is covered by the `https://` entry for the same host.
- One socket per key: a second RabbitRun on the same key stops the first.

## Build

    cd app && npm install && npm test && npm run build
    npx evenhub pack app.json dist -o ../RabbitRun-0.1.0.ehpk --sdk-ver 0.0.16

## Files

- `app/src/os3.ts`: the socket, the one tool, reconnects.
- `app/src/main.ts`: the lens, the phone page, the exit.
- `app/index.html`, `app/app.json`, `app/vite.config.mjs`: phone page, Even Hub manifest, build.
- `test/os3.test.mjs`: tests of the socket logic with a fake socket (no network).

Apache-2.0, as Pull Tab. The lens and exit code follow Pull Tab 2.0.0.

## Support

- Setup guide and privacy notice: https://rabbitrun.sites.tab.bot
- Help: the Pull Tab Discord, https://discord.gg/j4kBHPkvC8
