# Prayas Library

Library admission and seat-management website for Prayas Library, Patel Nagar Colony, Varanasi.

## Features
- Student registration and login; owner setup and login.
- Interactive 120-seat map: Block B (60) and Block C (60).
- Shift plans during registration:
  - Morning, 7:00 AM–12:00 PM: ₹300/month
  - Afternoon, 12:00 PM–5:00 PM: ₹400/month
  - Evening, 5:00 PM–10:00 PM: ₹300/month
  - Any two shifts: ₹550/month, free locker.
  - All three shifts: ₹800/month.
  - Optional one-time security money: ₹200; it can be selected with any shift plan and is not compulsory.
- Owner approval/rejection of admission requests. Approval sets an admission end date one calendar month later, shown to both student and owner.
- In-app monthly fee reminders for approved students and owner accounts. Reminders are created on the last calendar day of each month at 9:00 AM India time for the upcoming month and remain visible in the dashboards.
- Existing SQLite databases are upgraded automatically with the new shift and notification columns/tables.

## Requirements
- Node.js 18 or newer.

## Run locally
1. Open a terminal in the project root (the folder containing `package.json` and `server.js`).
2. Install packages: `npm install`
3. Copy `.env.example` to `.env` and set private values:

```env
PORT=3000
SESSION_SECRET=replace-this-with-a-long-random-secret
OWNER_SETUP_KEY=choose-your-own-private-owner-key
```

4. Start: `npm start`
5. Open `http://localhost:3000`.

For phone access on the same Wi-Fi, find the computer's IPv4 address with `ipconfig` and open `http://YOUR-IP:3000` on the phone. If necessary, allow Node.js through Windows Firewall on private networks.

## Monthly reminder behavior
The app creates persistent in-dashboard notifications for each approved student and each owner account on the last day of every month at/after 09:00 Asia/Kolkata. Both must log in to see the saved notification. This version does not send SMS, WhatsApp, or email messages; those require an external messaging provider and credentials.

## Important
- The `prayas-library.db` file is created automatically in the project root and stores accounts, applications, and notifications.
- Keep `.env` and `prayas-library.db` private. Do not upload `.env` to a public repository.
- The optional ₹200 security amount is stored only when selected; it is not part of the monthly recurring fee. The all-three-shifts plan costs ₹800/month.


Owner controls: the owner can remove a student from the dashboard. Removing a student permanently deletes that student's account, admission records, and notifications, and releases their seat.
