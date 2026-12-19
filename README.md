# 24/7 AFK Minecraft Bot (with web control panel)

- Joins any Java Edition server (Aternos included), auto-detects the version
- Reconnects forever with backoff, so it also waits while an Aternos server is offline or starting
- Anti-AFK: random look, jump, swing, sneak and tiny steps
- Auto-respawns when it dies
- Web panel: live first-person view, WASD/hold-button control, chat console, goto/follow, hotbar, inventory, reconnect

## Setup

1. Install Node.js 18+ from nodejs.org
2. In this folder run: `npm install`
3. Edit `config.json`:
   - `host` / `port`: e.g. `myserver.aternos.me` and `25565` (use the port shown in Aternos if it differs)
   - `username`: the bot's name
   - `auth`: `offline` for cracked/offline-mode servers (Aternos default), or `microsoft` for online-mode servers
   - `panelToken`: **change this**, it is the panel password
   - `authmePassword`: only if the server uses AuthMe (/register, /login)
4. Run: `npm start`
5. Open `http://localhost:3000`, enter the panel password

## Aternos notes

- The bot cannot start an Aternos server. Start it from the Aternos site; the bot will join automatically when it is online.
- Aternos stops a server when nobody is online, and a bot counts as a player, so the bot keeps it alive while it is connected.
- If the server is online-mode ("premium"), set `auth` to `microsoft` and use a real Microsoft account.
- Aternos may restrict or remove idle/bot accounts at its discretion. Also check the rules of any server you join.
- On Aternos you may need a whitelist entry or op for the bot's name.

## Real 24/7

Your computer must stay on. Options: leave a PC or Raspberry Pi running, or rent a small VPS. On a VPS use `pm2` to keep it alive:

    npm i -g pm2
    pm2 start bot.js --name afkbot
    pm2 save && pm2 startup

To open the panel remotely, allow TCP ports 3000 (panel) and 3007 (live view) in your firewall, then browse to `http://YOUR_IP:3000`. Use a strong `panelToken`. Do not expose the ports without one.

## Environment overrides

`MC_HOST, MC_PORT, MC_USERNAME, MC_PASSWORD, MC_AUTH, MC_VERSION, PANEL_PORT (or PORT), VIEWER_PORT, PANEL_TOKEN, AUTHME_PASSWORD`
