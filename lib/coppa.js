// Children's privacy (COPPA) rules in one place.
//
// How Visor handles children under 13:
//   • Anyone signing up gives their birth month and year. The birth date itself
//     is never stored, only the result ("13-17" or "18+"). Under 13 → no account
//     is created and the browser can't simply go back and try a different year.
//   • Children under 13 only get "school-managed" accounts, which a teacher
//     creates after agreeing to the school authorization below (the school
//     consents in place of parents, for classroom use only, as the FTC's COPPA
//     guidance allows). These accounts have no email address: the student signs
//     in with a username and a password they choose using a one-time setup code.
//   • Data is kept only as long as RETENTION_DAYS (see runRetention in server.js).

const crypto = require('crypto');

// Raise this when the wording of the school authorization changes; teachers
// are then asked to agree again before they create projects or student accounts.
const SCHOOL_AUTH_VERSION = '2026-11';
const SCHOOL_AUTH_TEXT = [
  'I am a teacher or staff member using Visor for my school’s educational purposes.',
  'My school has authorized me to agree, in place of parents, to Visor collecting the information described in the Privacy Policy from students under 13, only for use in my class.',
  'My school will give parents the Visor notice for parents (/parents), and will pass on any parent’s request to review or delete their child’s information.',
  'I will only add students and recordings for school work, and the people in a recording will know they are being recorded.'
];

// How long project data is kept before it is deleted automatically.
const RETENTION_DAYS = Math.max(30, Number(process.env.RETENTION_DAYS) || 365);
// An existing self-made account found to be under 13 is locked; if no teacher
// confirms school authorization within this many days, it is deleted.
const LOCKED_GRACE_DAYS = 14;
// One-time setup codes for school-managed accounts expire after this.
const SETUP_CODE_DAYS = 14;
// After an under-13 answer, sign-up stays blocked in that browser this long.
const AGE_BLOCK_MS = 24 * 60 * 60 * 1000;

const DAY = 24 * 60 * 60 * 1000;

// Age from birth month and year, counting the youngest the person could be
// (born on the last day of that month). Returns null if the input is unusable.
function ageFrom(birthYear, birthMonth, today = new Date()) {
  const y = Number(birthYear), m = Number(birthMonth);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return null;
  if (y < 1900 || y > today.getUTCFullYear()) return null;
  const born = new Date(Date.UTC(y, m, 0)); // last day of month m
  if (born > today) return null;
  let age = today.getUTCFullYear() - born.getUTCFullYear();
  const beforeBirthday = today.getUTCMonth() < born.getUTCMonth() ||
    (today.getUTCMonth() === born.getUTCMonth() && today.getUTCDate() < born.getUTCDate());
  if (beforeBirthday) age--;
  return age;
}
const ageBand = age => (age >= 18 ? '18+' : '13-17');

// Setup codes look like K7QM2-XR4PB. Only a hash is stored.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newSetupCode() {
  const raw = Array.from(crypto.randomBytes(10)).map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${raw.slice(0, 5)}-${raw.slice(5)}`;
}
const normalizeCode = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashCode = c => crypto.createHash('sha256').update(normalizeCode(c)).digest('hex');

const hasSchoolAuth = u => u?.schoolAuth?.version === SCHOOL_AUTH_VERSION;

module.exports = {
  SCHOOL_AUTH_VERSION, SCHOOL_AUTH_TEXT, RETENTION_DAYS, LOCKED_GRACE_DAYS, SETUP_CODE_DAYS, AGE_BLOCK_MS, DAY,
  ageFrom, ageBand, newSetupCode, normalizeCode, hashCode, hasSchoolAuth
};
