// Privacy policy and terms, served at /privacy and /terms.
// Kept in code (not public/) so they're always part of the deployed server.
// If you change what Visor collects, update the privacy page in the same change.

const { RETENTION_DAYS, LOCKED_GRACE_DAYS, SCHOOL_AUTH_TEXT } = require('./coppa');

const UPDATED = 'November 29, 2026';
const escHtml = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const contact = () => process.env.CONTACT_EMAIL
  ? `<a href="mailto:${escHtml(process.env.CONTACT_EMAIL)}">${escHtml(process.env.CONTACT_EMAIL)}</a>`
  : 'the support email shown on Visor’s Google sign-in screen';
// Who runs this copy of Visor. COPPA's notice must name the operator with a
// postal address, phone number and email (set them in .env).
function operator() {
  const e = k => (process.env[k] ? escHtml(process.env[k]) : '');
  const lines = [e('OPERATOR_NAME') || 'The people who run this copy of Visor', e('OPERATOR_ADDRESS'), e('OPERATOR_PHONE'), contact()].filter(Boolean);
  return `<p>${lines.join('<br>')}</p>`;
}
const retention = () => `Recordings, document reports and analysis reports are deleted automatically ${RETENTION_DAYS} days after they were added or run. Student accounts made by a teacher are deleted after ${RETENTION_DAYS} days without a sign-in. Anything can be deleted sooner (see below).`;

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} · Visor</title>
<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/app.css">
<style>
  .legal { max-width: 760px; margin: 0 auto; padding: 40px 20px 60px; }
  .legal header { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; }
  .legal header img { height: 34px; }
  .legal h1 { font-size: 28px; margin: 0 0 4px; }
  .legal h2 { font-size: 17px; margin: 26px 0 8px; }
  .legal p, .legal li { font-size: 15px; line-height: 1.65; }
  .legal ul { padding-left: 20px; }
</style>
</head><body>
<main class="legal">
  <header><a href="/"><img src="/logo.png" alt="Visor"></a></header>
  <div class="card card-pad">${body}</div>
  <p class="small muted" style="margin-top:16px;"><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/parents">For parents</a> · <a href="/">Back to Visor</a></p>
</main>
</body></html>`;
}

function privacy() {
  return page('Privacy Policy', `
<h1>Privacy Policy</h1>
<p class="muted small">Last updated ${UPDATED}</p>

<p>Visor helps teachers see how a student group project was done, using meeting recordings and the edit history of the group's Google Docs or Slides. This page says exactly what Visor stores, why, and who else handles it.</p>

<h2>What Visor stores</h2>
<ul>
  <li><b>Your account:</b> first and last name, email address, whether you are a student or teacher, your age group (13–17 or 18 and over, worked out from the birth month and year you enter; the birth date itself is not stored), the school you chose (if any; picking one is optional), an optional icon color, the date you last signed in, and either a salted hash of your password (never the password itself) or, if you used <i>Sign in with Google</i>, no password at all.</li>
  <li><b>Student accounts made by a teacher</b> (for students under 13): first and last name, a username Visor makes, the school, which teacher made the account, and a password hash. No email address.</li>
  <li><b>Projects:</b> each project's name, its teacher and students, and its project code.</li>
  <li><b>Recordings</b> that a project member uploads or records, their transcripts, and the names members assign to each voice.</li>
  <li><b>Document reports:</b> for a Google Doc or Slides file added to a project, the file's title and link and, for each person who edited it, their name and email as shown in the file's history and counted figures: characters added and deleted, edit counts, typing and pasting measurements, writing sessions and edits per hour, and for each paste or deletion who made it, when, and how many characters (and whether a paste came from inside or outside the document). Visor does not store the text of the document, or the text that was pasted or deleted.</li>
  <li><b>Analysis reports</b> a teacher runs for a project.</li>
</ul>

<h2>Where document data comes from</h2>
<ul>
  <li><b>The Visor Chrome extension.</b> When someone clicks <i>Send to Website</i> and enters a project code, the extension sends the counted figures above to that project. It does not send the document's text, pasted text, or deleted text.</li>
  <li><b>Google Drive.</b> If you choose <i>Connect Google Drive</i>, Google asks you to allow Visor the <code>drive.file</code> permission, and you pick one file in Google's own file picker. Visor can only access files you pick this way, never the rest of your Drive. Visor then reads that file's saved revisions, compares their text to count who added and removed how much, and stores only the counts. The text is discarded as soon as the comparison is done. The Google access token is used for that one request and is not stored.</li>
</ul>

<h2>Google user data</h2>
<p>Visor's use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements. Google Drive data is used only to show revision history inside the project you added it to. It is never sold, never used for advertising, and never used to train AI models.</p>

<h2>Who else handles the data</h2>
<ul>
  <li><b>Google Firebase</b> (Google Cloud) hosts the website and runs Visor's server. Accounts, projects and reports are kept in Cloud Firestore, and recordings in private Cloud Storage, in the United States.</li>
  <li><b>Google's Gemini models, through Vertex AI in Google Cloud,</b> transcribe recordings and write the analysis report. Recordings, transcripts, and the counted figures in document reports are sent to it for that purpose only. Under Google Cloud's terms, this data is not used to train Google's models.</li>
</ul>
<p>Visor does not sell data and does not use advertising or analytics trackers.</p>

<h2>Who can see what</h2>
<p>A project's recordings, transcripts, and document reports are visible to its teacher and students. The analysis report is visible to the teacher, and to students only if the teacher turns that on. Recordings can only be played by signed-in project members.</p>

<h2>Signing in with Google</h2>
<p>If you use <i>Sign in with Google</i>, Google confirms your identity and shares your name and email address with Visor so we can create or find your account. Visor does not receive or ask for your Google password, and this is separate from the <code>drive.file</code> access described above — signing in this way does not give Visor access to your Drive.</p>

<h2>Cookies</h2>
<p>Visor sets one cookie to keep you signed in. It contains no tracking information.</p>

<h2>Keeping and deleting data</h2>
<p>Data stays until it is deleted. The person who added a resource, or the project's teacher, can delete it at any time; deleting a recording deletes the audio file. Deleting a project deletes all of its recordings, reports, and analysis. You can download everything Visor keeps about you, or delete your account, in <b>Profile settings</b>. Teachers can do the same for student accounts they made. Or contact ${contact()}.</p>

<h2>How long data is kept</h2>
<p>${retention()}</p>

<h2>Children under 13</h2>
<p>Visor is for schools. Children under 13 cannot create an account themselves: sign-up asks for a birth month and year, and if the answer is under 13 no account is made. Instead, a teacher makes the account, after confirming that their school has authorized it to agree in place of parents, for classroom use only. This is the school authorization the U.S. Federal Trade Commission describes in its guidance on the Children’s Online Privacy Protection Act (COPPA).</p>
<ul>
  <li><b>What is collected from a child:</b> the account details above (name, username, school, password hash), recordings of group meetings the child takes part in or uploads (which contain the child’s voice), transcripts of them, and counted figures about the child’s edits to the group’s Google Docs or Slides (never the text).</li>
  <li><b>How it is used:</b> only to show the child’s teacher and group how a school project was done. It is not used for advertising, not sold, not used to build profiles for anything outside the project, and not used to train AI models.</li>
  <li><b>Who it goes to:</b> Google Cloud (Firebase, and Gemini through Vertex AI), which stores and processes it for Visor under Google Cloud’s terms. Nobody else.</li>
  <li><b>Parents’ rights:</b> a parent can ask to see their child’s information, have it deleted, or have Visor stop collecting it. Ask your child’s teacher or school, who can download or delete the account from Visor, or contact the operator below. Deleting the account also deletes the recordings and reports the child added, and removes their name from the group’s transcripts.</li>
  <li><b>If Visor learns a child under 13 made their own account</b> (for example, an account created before Visor asked for age), the account is paused at once. If no teacher confirms the school’s authorization within ${LOCKED_GRACE_DAYS} days, it is deleted.</li>
</ul>
<p>A plain-language notice for parents is at <a href="/parents">/parents</a>.</p>

<h2>Security</h2>
<p>Data is encrypted in transit and at rest by Google Cloud. The database and recordings cannot be reached from a browser; only Visor’s server can read them, and only for signed-in members of a project. Passwords are stored as salted hashes.</p>

<h2>Who runs Visor</h2>
${operator()}

<h2>Recordings</h2>
<p>Everyone who is recorded should know they are being recorded. Some states require everyone’s agreement before a conversation is recorded.</p>

<h2>Changes and contact</h2>
<p>If this policy changes, the date at the top changes too. Questions: ${contact()}.</p>
`);
}

function terms() {
  return page('Terms of Service', `
<h1>Terms of Service</h1>
<p class="muted small">Last updated ${UPDATED}</p>
<p>Visor is provided free of charge and as-is, without any guarantee of availability or accuracy.</p>
<ul>
  <li>Only add documents you have permission to access, and only upload recordings when the people in them have agreed to be recorded.</li>
  <li>You must be 13 or older to make your own account, and 18 or older to make a teacher account. Students under 13 use an account their teacher makes.</li>
  <li>Teachers who make accounts for students under 13, or create projects, confirm that: ${SCHOOL_AUTH_TEXT.map(t => t.charAt(0).toLowerCase() + t.slice(1).replace(/\.$/, '')).join('; ')}.</li>
  <li>Revision counts, transcripts, and AI-written reports can be wrong or incomplete. Google Drive keeps periodic snapshots rather than every edit, so Drive-based reports are approximate. Treat every report as evidence to discuss, never as a final judgment of a person.</li>
  <li>Don't use Visor to harass, surveil, or discriminate against anyone.</li>
  <li>Visor may change or stop at any time. Download or copy anything you need to keep.</li>
</ul>
<p>See the <a href="/privacy">Privacy Policy</a> for what Visor stores.</p>
`);
}

// A notice teachers can send home. COPPA's direct notice to parents covers:
// who the operator is, what is collected and why, who it is shared with,
// parents' rights, and the retention policy.
function parents() {
  return page('For parents', `
<h1>Visor: a note for parents and guardians</h1>
<p class="muted small">Last updated ${UPDATED}</p>

<p>Your child’s teacher uses <b>Visor</b> for group projects. Visor helps the teacher see how a group project was done, so each student gets fair credit for their own work. It looks at two things: recordings of the group’s meetings, and the edit history of the group’s Google Docs or Slides.</p>

<h2>Why you are getting this</h2>
<p>For students under 13, the school agrees to Visor in place of parents, for classroom use only, as the U.S. Federal Trade Commission allows under the Children’s Online Privacy Protection Act (COPPA). The school gives you this notice so you know what is collected and what you can do about it.</p>

<h2>What Visor collects about your child</h2>
<ul>
  <li>First and last name, school, and a username and password made with the teacher’s help (password stored only as a one-way hash). No email address, no birth date, no photo, no location.</li>
  <li>Recordings of group meetings your child takes part in, which include their voice, and written transcripts of them.</li>
  <li>Counts of your child’s edits to the group’s documents: how much they typed, pasted and deleted, and when. Not the text itself.</li>
</ul>

<h2>How it is used and who sees it</h2>
<ul>
  <li>Only for the school project: the teacher and the other students in the group can see the recordings and reports. The teacher decides whether students see the final analysis.</li>
  <li>Google Cloud stores the data, and Google’s Gemini AI (through Google Cloud) transcribes recordings and drafts the teacher’s report. Under Google Cloud’s terms this data is not used to train Google’s models.</li>
  <li>No advertising, no selling of data, no tracking cookies.</li>
</ul>

<h2>How long it is kept</h2>
<p>${retention()}</p>

<h2>Your choices</h2>
<p>You can ask to see your child’s information, have it deleted, or say that Visor should stop collecting it. The quickest way is to ask your child’s teacher: they can download a copy of your child’s information or delete the account straight away. You can also contact the operator below. If you don’t agree to Visor, tell the teacher and your child will not be added or recorded.</p>

<h2>Who runs Visor</h2>
${operator()}
<p>Full details are in the <a href="/privacy">Privacy Policy</a>.</p>
`);
}

module.exports = { privacy, terms, parents };
