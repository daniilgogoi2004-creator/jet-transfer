# Telegram Mini App rollout

## Configuration

- `BOT_TOKEN`: existing Telegram bot token. Keep it only in the service environment; never commit it.
- `BOT_NAME`: existing bot username, without `@`.
- `WEBAPP_URL`: `https://212-193-50-33.sslip.io/` (the owner-provided warehouse URL; may be overridden in the service environment).
- `BOT_GROUP_ID`: optional configured work-group chat ID. The bot must be a member and have permission to send/edit its own messages.

## Account linking and authentication

1. A user signs in to the warehouse in a normal browser.
2. The user links Telegram from the authenticated profile. The bot stores the private chat ID in `users.tg_chat_id`.
3. Inside Telegram, the Mini App SDK supplies signed `initData`.
4. The frontend posts `initData` to `POST /api/telegram/login` before requesting `/api/me`.
5. The server verifies the HMAC signature and a five-minute freshness window, then creates the existing server-side session only for an active account whose linked Telegram ID matches.
6. No account is created automatically. Unlinked and inactive users are rejected.

The raw `initData` must only be sent over HTTPS and must never be logged. The session cookie is HTTP-only, secure, and same-site lax.

## Bot behavior

- Private reply keyboard: one primary action, `Открыть склад`.
- Persistent Telegram menu button: configured with `setChatMenuButton` when the bot starts.
- Work group: existing request cards and lifecycle notifications include a link back to Jet Transfer.
- Existing notification delivery and group actions remain in place. Legacy private command handlers are retained in code for compatibility, but are no longer shown in the main reply keyboard.

## Release checklist

1. Confirm `https://212-193-50-33.sslip.io/` opens with a valid certificate on the target devices. The owner reports that the page opens normally; this has not been independently tested from the GitHub environment.
2. Set `WEBAPP_URL=https://212-193-50-33.sslip.io/` in the bot service environment if an explicit override is desired.
3. Configure the bot's Web App domain/entry point in Telegram's bot configuration.
4. Deploy the reviewed code and restart the bot service so `setChatMenuButton` takes effect.
5. Test on Telegram iOS, Android, and desktop; also test ordinary Safari/PWA separately.
6. Verify linked, unlinked, and inactive accounts; role permissions; logout; and password login.
7. Verify work-group cards, shortage notifications, work-start notifications, close notifications, and personal notifications in the real configured chats.
8. Back up the database before deployment. Never overwrite `/var/lib/jet-transfer/data.db` with an empty or development database.
9. Only simplify/remove legacy command handlers after end-to-end checks confirm that no required workflow depends on them.

## Current implementation status

Implemented in the draft branch:
- Telegram `initData` signature verification and freshness checks.
- Session creation for active linked accounts.
- Frontend SDK integration before normal account loading.
- Private Mini App launch button and persistent menu-button configuration.
- Links from work-group request cards and lifecycle notifications.
- Automated signature, tampering, expiry, malformed-payload, frontend order, PWA manifest, bot URL, group-link, persistent-menu, and simplified-keyboard tests.

GitHub Actions has passed through commit `d112f66`. The final menu-only assertion commit `d27bb67` also passed CI. Real Telegram device tests and production deployment have not yet been performed. No production service or database has been changed by this branch.
