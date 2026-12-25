# Host Invigilator on a Windows PC

This runs the app and its SQLite database on one Windows PC. Other users open
the PC's HTTPS Tailscale Funnel URL in a browser; they do not need to install
Tailscale. The PC must remain powered on and connected to the internet.

## Before setup

- In an Administrator PowerShell window, install Node.js 24 LTS and Tailscale:

  ```powershell
  winget install --id OpenJS.NodeJS.LTS --exact
  winget install --id Tailscale.Tailscale --exact
  ```

  Reopen PowerShell after installation. Sign in to Tailscale and enable HTTPS certificates
  and Funnel for the tailnet in the Tailscale admin console.
- Keep the GitHub Pages address as a temporary migration source. The hosted
  server is a separate address and separate browser storage.

## Start the PC server

1. Download the repository ZIP from GitHub and extract it to a stable folder,
   for example `C:\Invigilator`.
2. Open PowerShell in that folder and run:

   ```powershell
   .\start-server.ps1
   ```

3. On first startup, the server prints a one-time randomly generated
   `MohanRaj` administrator password. Save it securely; it is not displayed
   again. Keep the window open.
4. In a second PowerShell window, run:

   ```powershell
   .\start-tunnel.ps1
   ```

5. Open the HTTPS `*.ts.net` address printed by Tailscale and sign in as
   `MohanRaj` with the first-run password. Use **Users** to set a memorable
   administrator password and add the other accounts. Do not use the old
   GitHub Pages address for ongoing data entry.

No router port-forwarding is needed. The service binds to the PC's loopback
interface; Tailscale Funnel provides the public HTTPS endpoint.

## Move data from existing browsers

Browser storage is isolated by device and website address. Export a separate
backup for every account/device containing data that must be kept:

1. On the old GitHub Pages app, sign in as that account and click **⬇ Backup**.
2. Keep the downloaded JSON file private; it may contain student information.
3. On the PC-hosted address, create the matching account in **Users** if it is
   not already listed, then set its new password.
4. As `MohanRaj`, open **Users → Import Browser Backup** and select that
   account's backup. The imported account's existing server data is replaced.
5. Import the `MohanRaj` backup last if it contains shared branding, student
   database, or access-key data. Verify the exams and folders before retiring
   the old address.

Backups do not contain passwords. Set new passwords on the PC-hosted server.

## Storage and availability

The database is stored under
`%LOCALAPPDATA%\Invigilator\server-data\invigilator.sqlite`. Automatic SQLite
snapshots are kept in the `backups` subfolder (up to 30 copies). Include this
folder in a separate, encrypted Windows backup; the PC is the primary storage
and must not be the only copy of important records.

The server and Funnel need to run for the public URL to work. For automatic
startup, first test both scripts manually and save the initial administrator
password. Then use Windows Task Scheduler to start `start-server.ps1` and
`start-tunnel.ps1` at system startup, under the same Windows account that
installed Tailscale. Test a reboot and access the URL from a device outside
your home network.

## Security notes

- Use unique, strong passwords for every account. The server stores
  PBKDF2-SHA-256 password hashes, not plaintext passwords.
- The HTTPS Funnel is reachable from the public internet. Usernames and
  passwords are still required; share the URL only with intended users.
- Enable BitLocker or Windows Device Encryption on the PC, and encrypt any
  separate backup drive.
- Do not commit the `server-data` folder or backup files to GitHub.
- The old GitHub Pages app remains browser-local and is not protected by the
  PC server's authentication. Stop using it for real student data after
  migration.
