# Invigilator
# Invigilator Diary

The app can run locally in a browser or as a PC-hosted service with SQLite
storage and server-side login. For the Windows PC server and public HTTPS
Funnel setup, see [WINDOWS-SERVER-SETUP.md](WINDOWS-SERVER-SETUP.md).

The server requires Node.js 24 or newer and has no npm dependencies. Start it
with `node server.js`; use `start-server.ps1` on Windows. Server data is kept
outside Git in `%LOCALAPPDATA%\Invigilator\server-data`.
