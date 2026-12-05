# Telegram Mini App rollout

This feature is intentionally staged and must not be enabled on production until the public HTTPS origin is confirmed.

## Required environment

- `BOT_TOKEN`: existing Telegram bot token (never commit it).
- `BOT_NAME`: existing bot username, without `@`.
- `WEBAPP_URL`: `https://212-193-50-33.sslip.io/` (may be overridden in the service environment; never put credentials or tokens in the URL).
- `BOT_GROUP_ID`: optional existing Telegram group chat ID. The bot already has group-card/event delivery code; keep the bot in the group and grant it permission to send messages and edit its own cards.

## Account linking

Users must first link their private Telegram account from the authenticated warehouse profile. The linked `users.tg_chat_id` must match the Telegram Web App user ID. No automatic account creation is performed by Mini App login.

## Authentication

The server validates Telegram `initData` using the bot token, rejects duplicate keys, invalid signatures, and auth dates outside the five-minute window, then creates the same server-side session cookie used by password login. The raw initData must only be sent over HTTPS and must never be logged.

## Release checklist

1. The owner supplied `https://212-193-50-33.sslip.io/` as the warehouse URL. Automated external reachability/TLS verification was unavailable during this change, so confirm it opens with a valid certificate in a browser.
2. Configure `WEBAPP_URL=https://212-193-50-33.sslip.io/` in the service environment if you want an explicit override; the bot menu now has this URL as a safe code default. Do not put tokens in source control.
3. Configure the bot's Web App entry point in Telegram using the official bot configuration flow.
3. Add the official Telegram Web Apps client bridge to the self-contained frontend bundle and call `POST /api/telegram/login` with `initData` before normal app startup.
4. Verify on iOS, Android, desktop Telegram, and ordinary browser/PWA.
5. Verify linked and unlinked accounts, inactive accounts, expired/tampered initData, and role permissions.
6. Verify group notifications for shortage, work-start, and closed events; confirm no duplicate group cards.
7. Deploy only after backup and explicit production approval. Do not overwrite `/var/lib/jet-transfer/data.db`.

## Current status

Backend signature verification, session endpoint, frontend bridge, conditional bot launch button, and automated tests are implemented in this draft branch. GitHub Actions passed the server syntax checks and the assignment, authentication, and Mini App/PWA tests. Production URL/domain configuration and real-device Telegram tests remain incomplete; do not set `WEBAPP_URL` until the public HTTPS address is confirmed.
