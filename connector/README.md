# Letter connector for Proton Mail Bridge

Proton's **free plan can't connect** to Letter or any other mail app: it has no IMAP and no forwarding. This connector
needs a paid plan that includes Bridge (Mail Plus or higher). Bridge only listens on the computer it runs on, so this
small program runs there and keeps Letter up to date. While the computer is asleep or off, Letter shows "Bridge offline".

## Set up on a Mac

1. Install [Proton Mail Bridge](https://proton.me/mail/bridge), sign in, and leave it running.
2. In Letter: Settings, Accounts, Add an account, Proton, "Set up Bridge". Copy the pairing code.
3. In Terminal (installs Deno once, then runs the connector):

       brew install deno
       deno run --allow-net --allow-env --allow-read --allow-write --unsafely-ignore-certificate-errors=127.0.0.1 https://raw.githubusercontent.com/joeynatale28-source/letter-app/main/connector/bridge.ts

4. Paste the pairing code, then the username, password and ports from Bridge's "Mailbox details".

Leave the Terminal window open. Run the same command again after a restart; it remembers the setup.

The certificate option applies only to `127.0.0.1`, because Bridge signs its own certificate. The Bridge password is
stored in `~/.letter-bridge.json`, readable only by you, and never leaves the computer. `--forget` (add it at the end of
the command) removes it. If Bridge isn't running, the connector waits and tries again, up to every 5 minutes.

What works: reading, read/unread, star, archive, trash, spam, moving between existing folders, sending, attachments,
Letter search over the last 60 days. Not available on a Bridge account: search of older mail, creating or renaming
folders, delete forever. Do those in a Proton app.
