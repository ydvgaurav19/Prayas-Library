require('dotenv').config();
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const helmet = require('helmet');
const path = require('path');

const app = express();
const db = new Database(path.join(__dirname, 'prayas-library.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('student','owner')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    block TEXT NOT NULL CHECK(block IN ('B','C')),
    seat_no INTEGER NOT NULL CHECK(seat_no BETWEEN 1 AND 60),
    fee_amount REAL NOT NULL CHECK(fee_amount >= 0),
    fee_note TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_at TEXT,
    shift_codes TEXT NOT NULL DEFAULT '[]',
    monthly_fee REAL NOT NULL DEFAULT 0,
    security_deposit REAL NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    application_id INTEGER NOT NULL REFERENCES applications(id),
    period TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at TEXT,
    UNIQUE(user_id, application_id, period, kind)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_request_per_seat
    ON applications(block, seat_no) WHERE status IN ('pending','approved');
`);

// Safe schema upgrades for databases created by earlier versions.
const applicationColumns = db.prepare('PRAGMA table_info(applications)').all().map(c => c.name);
if (!applicationColumns.includes('shift_codes')) db.exec("ALTER TABLE applications ADD COLUMN shift_codes TEXT NOT NULL DEFAULT '[]'");
if (!applicationColumns.includes('monthly_fee')) db.exec('ALTER TABLE applications ADD COLUMN monthly_fee REAL NOT NULL DEFAULT 0');
if (!applicationColumns.includes('security_deposit')) db.exec('ALTER TABLE applications ADD COLUMN security_deposit REAL NOT NULL DEFAULT 0');
if (!applicationColumns.includes('end_date')) db.exec('ALTER TABLE applications ADD COLUMN end_date TEXT');

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(session({
  name: 'prayas.sid',
  secret: process.env.SESSION_SECRET || 'development-only-change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

const safeUser = u => ({ id: u.id, name: u.name, phone: u.phone, role: u.role });
const requireLogin = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Please log in first.' });
const requireOwner = (req, res, next) => req.session.user?.role === 'owner' ? next() : res.status(403).json({ error: 'Owner access only.' });

app.get('/api/me', (req, res) => res.json({ user: req.session.user || null }));

app.post('/api/register-student', async (req, res) => {
  try {
    const { name, phone, password, block, seatNo, feeAmount, feeNote } = req.body;
    if (!name?.trim() || !/^\d{10}$/.test(phone || '') || !password || password.length < 8)
      return res.status(400).json({ error: 'Enter your name, a 10-digit phone number and a password of at least 8 characters.' });
    if (!['B','C'].includes(block) || !Number.isInteger(Number(seatNo)) || Number(seatNo) < 1 || Number(seatNo) > 60)
      return res.status(400).json({ error: 'Choose a valid seat in Block B or C.' });
    const validShifts = ['morning','afternoon','evening'];
    const shiftCodes = Array.isArray(req.body.shiftCodes) ? [...new Set(req.body.shiftCodes)] : [];
    if (shiftCodes.length < 1 || shiftCodes.length > 3 || shiftCodes.some(x => !validShifts.includes(x)))
      return res.status(400).json({ error: 'Select one, two, or all three shifts.' });
    const monthlyFee = shiftCodes.length === 3 ? 800 : shiftCodes.length === 2 ? 550 : ({ morning: 300, afternoon: 400, evening: 300 }[shiftCodes[0]]);
    const securityDeposit = req.body.securityDeposit === true ? 200 : 0;
    const expectedFirstPayment = monthlyFee + securityDeposit;
    const fee = Number(feeAmount);
    if (!Number.isFinite(fee) || fee !== expectedFirstPayment)
      return res.status(400).json({ error: `The first payment for your selected plan is ₹${expectedFirstPayment}.` });
    if (db.prepare('SELECT id FROM users WHERE phone=?').get(phone)) return res.status(409).json({ error: 'This phone number is already registered. Please use Student Login.' });
    const passwordHash = await bcrypt.hash(password, 12);
    const create = db.transaction(() => {
      const user = db.prepare('INSERT INTO users(name,phone,password_hash,role) VALUES(?,?,?,?)').run(name.trim(), phone, passwordHash, 'student');
      const application = db.prepare('INSERT INTO applications(user_id,block,seat_no,fee_amount,fee_note,shift_codes,monthly_fee,security_deposit) VALUES(?,?,?,?,?,?,?,?)')
        .run(user.lastInsertRowid, block, Number(seatNo), fee, String(feeNote || '').trim().slice(0,250), JSON.stringify(shiftCodes), monthlyFee, securityDeposit);
      return { userId: user.lastInsertRowid, applicationId: application.lastInsertRowid };
    });
    const result = create();
    req.session.user = { id: result.userId, name: name.trim(), phone, role: 'student' };
    res.status(201).json({ message: 'Registration submitted. Your admission is pending owner approval.', user: req.session.user });
  } catch (err) {
    if (String(err.message).includes('one_active_request_per_seat')) return res.status(409).json({ error: 'That seat is no longer available. Please select another seat.' });
    console.error(err); res.status(500).json({ error: 'Could not complete registration.' });
  }
});

app.post('/api/login', async (req, res) => {
  const { phone, password, role } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE phone=?').get(phone || '');
  if (!user || user.role !== role || !(await bcrypt.compare(password || '', user.password_hash)))
    return res.status(401).json({ error: 'Phone number, password or account type is incorrect.' });
  req.session.user = safeUser(user);
  res.json({ user: req.session.user });
});

app.post('/api/register-owner', async (req, res) => {
  const { name, phone, password, setupKey } = req.body;
  if (!process.env.OWNER_SETUP_KEY || setupKey !== process.env.OWNER_SETUP_KEY)
    return res.status(403).json({ error: 'Invalid owner setup key. Check your .env file.' });
  if (!name?.trim() || !/^\d{10}$/.test(phone || '') || !password || password.length < 8)
    return res.status(400).json({ error: 'Enter a name, valid 10-digit phone number and password (minimum 8 characters).' });
  if (db.prepare("SELECT id FROM users WHERE role='owner'").get()) return res.status(409).json({ error: 'An owner account already exists. Ask the existing owner to manage access.' });
  try {
    const hash = await bcrypt.hash(password, 12);
    const result = db.prepare('INSERT INTO users(name,phone,password_hash,role) VALUES(?,?,?,?)').run(name.trim(), phone, hash, 'owner');
    req.session.user = { id: result.lastInsertRowid, name: name.trim(), phone, role: 'owner' };
    res.status(201).json({ user: req.session.user });
  } catch { res.status(409).json({ error: 'This phone number is already registered.' }); }
});

app.get('/api/seats', (req, res) => {
  const rows = db.prepare("SELECT block, seat_no, status FROM applications WHERE status IN ('pending','approved')").all();
  const seats = { B: [], C: [] };
  for (const block of ['B','C']) for (let n=1;n<=60;n++) {
    const found = rows.find(r => r.block === block && r.seat_no === n);
    seats[block].push({ number:n, status: found ? found.status : 'available' });
  }
  res.json({ seats });
});

app.get('/api/my-application', requireLogin, (req, res) => {
  if (req.session.user.role !== 'student') return res.status(403).json({ error: 'Student account required.' });
  const rows = db.prepare(`SELECT id,block,seat_no,fee_amount,fee_note,status,created_at,reviewed_at,shift_codes,monthly_fee,security_deposit,end_date FROM applications WHERE user_id=? ORDER BY id DESC`).all(req.session.user.id).map(r => ({...r, shift_codes: JSON.parse(r.shift_codes || '[]')}));
  res.json({ applications: rows });
});

app.get('/api/owner/applications', requireLogin, requireOwner, (req, res) => {
  const rows = db.prepare(`SELECT a.*,u.name,u.phone FROM applications a JOIN users u ON u.id=a.user_id ORDER BY CASE a.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, a.id DESC`).all().map(r => ({...r, shift_codes: JSON.parse(r.shift_codes || '[]')}));
  res.json({ applications: rows });
});

app.post('/api/owner/application/:id/review', requireLogin, requireOwner, (req, res) => {
  const { decision } = req.body;
  if (!['approved','rejected'].includes(decision)) return res.status(400).json({ error: 'Invalid decision.' });
  const appRow = db.prepare('SELECT * FROM applications WHERE id=?').get(req.params.id);
  if (!appRow) return res.status(404).json({ error: 'Application not found.' });
  if (appRow.status !== 'pending') return res.status(409).json({ error: 'This application has already been reviewed.' });
  try {
    if (decision === 'approved') {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
      const y = Number(p.year), m = Number(p.month), d = Number(p.day);
      const targetFirst = new Date(Date.UTC(y, m, 1));
      const targetYear = targetFirst.getUTCFullYear(), targetMonth = targetFirst.getUTCMonth();
      const targetDay = Math.min(d, new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate());
      const endDate = `${targetYear}-${String(targetMonth + 1).padStart(2,'0')}-${String(targetDay).padStart(2,'0')}`;
      db.prepare('UPDATE applications SET status=?, reviewed_at=CURRENT_TIMESTAMP, end_date=? WHERE id=?').run(decision, endDate, req.params.id);
    } else {
      db.prepare('UPDATE applications SET status=?, reviewed_at=CURRENT_TIMESTAMP WHERE id=?').run(decision, req.params.id);
    }
    res.json({ message: decision === 'approved' ? 'Admission approved. End date has been set.' : 'Application rejected and seat released.' });
  } catch (err) { res.status(409).json({ error: 'Could not update this application.' }); }
});

app.delete('/api/owner/application/:id', requireLogin, requireOwner, (req, res) => {
  const application = db.prepare('SELECT id, user_id FROM applications WHERE id=?').get(req.params.id);
  if (!application) return res.status(404).json({ error: 'Student admission record not found.' });
  try {
    const removeStudent = db.transaction(() => {
      const applicationIds = db.prepare('SELECT id FROM applications WHERE user_id=?').all(application.user_id).map(x => x.id);
      const removeNotifications = db.prepare('DELETE FROM notifications WHERE application_id=?');
      for (const id of applicationIds) removeNotifications.run(id);
      db.prepare('DELETE FROM applications WHERE user_id=?').run(application.user_id);
      db.prepare("DELETE FROM users WHERE id=? AND role='student'").run(application.user_id);
    });
    removeStudent();
    res.json({ message: 'Student removed. Their account and admission history were deleted, and the seat is available again.' });
  } catch (err) {
    res.status(409).json({ error: 'Could not remove this student.' });
  }
});

app.get('/api/notifications', requireLogin, (req, res) => {
  const rows = db.prepare(`SELECT id,title,message,created_at,read_at FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30`).all(req.session.user.id);
  res.json({ notifications: rows, unread: rows.filter(n => !n.read_at).length });
});

app.post('/api/notifications/:id/read', requireLogin, (req, res) => {
  db.prepare('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?').run(req.params.id, req.session.user.id);
  res.json({ message: 'Notification marked as read.' });
});

// Create recurring fee reminders on the last day of each month at 09:00 Asia/Kolkata.
function getIndiaDateParts() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  return Object.fromEntries(parts.map(p => [p.type, p.value]));
}
function runMonthlyFeeReminders() {
  const p = getIndiaDateParts();
  const year = Number(p.year), month = Number(p.month), day = Number(p.day), hour = Number(p.hour);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day !== lastDay || hour < 9) return;
  const nextMonthDate = new Date(Date.UTC(year, month, 1));
  const nextPeriod = `${nextMonthDate.getUTCFullYear()}-${String(nextMonthDate.getUTCMonth()+1).padStart(2,'0')}`;
  const monthLabel = nextMonthDate.toLocaleString('en-IN', { month: 'long', timeZone: 'UTC' });
  const approved = db.prepare(`SELECT a.id,a.user_id,a.monthly_fee,a.shift_codes,a.block,a.seat_no,u.name FROM applications a JOIN users u ON u.id=a.user_id WHERE a.status='approved'`).all();
  const owners = db.prepare("SELECT id FROM users WHERE role='owner'").all();
  const add = db.prepare('INSERT OR IGNORE INTO notifications(user_id,application_id,period,kind,title,message) VALUES(?,?,?,?,?,?)');
  const tx = db.transaction(() => {
    for (const a of approved) {
      const studentMessage = `Your ${monthLabel} library fee of ₹${a.monthly_fee} is due. Plan: ${a.shift_codes}, Block ${a.block}, Seat ${a.seat_no}. Please pay the library owner.`;
      add.run(a.user_id, a.id, nextPeriod, 'student_fee_reminder', `${monthLabel} fee reminder`, studentMessage);
      for (const owner of owners) {
        const ownerMessage = `${a.name} (Block ${a.block}, Seat ${a.seat_no}) has a ${monthLabel} monthly fee of ₹${a.monthly_fee} due. Please follow up.`;
        add.run(owner.id, a.id, nextPeriod, 'owner_fee_reminder', `${monthLabel} fee due: ${a.name}`, ownerMessage);
      }
    }
  });
  tx();
}
runMonthlyFeeReminders();
setInterval(runMonthlyFeeReminders, 60 * 1000);

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ message: 'Logged out.' })));

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Prayas Library is running at http://localhost:${port}`));
