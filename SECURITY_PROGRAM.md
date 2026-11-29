# Visor written information security program

The amended COPPA Rule (16 CFR 312.8) requires anyone who collects personal information from children under 13 to keep a written information security program. This is Visor's. It covers what the Rule requires: a named coordinator, a yearly risk assessment, safeguards suited to the risks, regular testing and monitoring, oversight of service providers, and a yearly review.

| | |
|---|---|
| Adopted | November 29, 2026 |
| Next full review due | November 29, 2027 (or sooner, see section 9) |
| Applies to | The Visor website and server (this repository), its Firebase / Google Cloud project, the GitHub repository and deploy pipeline, and the Visor Chrome extension |

## 1. Program coordinator

The coordinator runs this program: they keep the risk assessment current, decide on fixes, handle incidents, and sign off the yearly review.

| Role | Name | Contact |
|---|---|---|
| Program coordinator | _[fill in]_ | _[fill in]_ |
| Backup | _[fill in]_ | _[fill in]_ |

If the coordinator changes, update this table the same day.

## 2. What data we protect

| Data | Where it lives | Sensitivity |
|---|---|---|
| Accounts: name, email or username, role, age group (13–17 / 18+), school, password hash, Google account ID, last sign-in | Firestore `visor/core` | High for children |
| Teacher-made (under 13) accounts: name, username, school, creating teacher, consent record, password hash, hashed setup code | Firestore `visor/core` | High (children) |
| Meeting recordings (children's voices) | Cloud Storage `audio/…`, `uploads/…` (in progress) | Highest |
| Transcripts and voice-to-name assignments | Firestore `visor_resources` | High |
| Document reports: editor names and emails, edit counts and timings, paste and delete events (no document text) | Firestore `visor_resources` (large ones in Cloud Storage `data/resources/`) | High |
| AI analysis reports | Firestore `visor_analyses` | High |
| Cookie-signing secret | Firestore `visor_meta/session` | Critical (anyone holding it can forge sign-ins) |
| Deploy credentials: service account key, `.env` contents | GitHub Actions secrets | Critical |

We do not collect birth dates, photos, location, contact lists, document text, or payment details.

## 3. People with access

Only people on this list may have access to production data or credentials. Remove access the same day someone leaves the team.

| Person | Access | Why | Granted |
|---|---|---|---|
| _[fill in]_ | Google Cloud project owner | Run the service | _[date]_ |
| _[fill in]_ | GitHub repository admin | Code and deploy secrets | _[date]_ |

Rules for everyone on the list:
- Turn on 2-step verification for your Google and GitHub accounts (security keys or an authenticator app, not SMS).
- Don't download production data to a personal computer. If you must (for example, to answer a parent's request), delete it when you're done.
- Don't put real student data in test or local copies of Visor.
- Read this document when you join, and again at each yearly review.

## 4. Risk assessment

Reviewed at least once a year, and whenever something significant changes (see section 9). Likelihood and impact are rated Low / Medium / High.

### Risks with safeguards in place

| Risk | Likelihood | Impact | Safeguards |
|---|---|---|---|
| Someone reads the database or recordings directly from a browser | Low | High | Firestore and Storage rules deny all browser access. Only the server, through the Admin SDK, reads or writes. |
| A signed-in user sees another project's data | Low | High | Every project and resource route checks project membership on the server (`projectFor`, `resourceFor`). Recordings are streamed only through the signed-in `/api` route. |
| Session cookie theft or forgery | Low | High | The cookie is HMAC-SHA256 signed, HttpOnly, SameSite=Lax, Secure in production, and expires after 14 days. The secret is random, created on the server, and readable only by the server. |
| Leaked passwords | Medium | Medium | Passwords are stored only as salted scrypt hashes. Google sign-in requires Google to have verified the email. When an email is proved through Google, any older password on that account is dropped. |
| A child under 13 creates an account without consent | Medium | High | Neutral age question with a day-long retry block. Under-13 accounts are made by teachers who have agreed to the school authorization. Older self-made accounts found to be under 13 are paused, then deleted (`lib/coppa.js`). |
| Data kept longer than needed | Medium | Medium | The daily `purgeExpired` function deletes data after `RETENTION_DAYS`. |
| Students see each other's contact details | Low | Medium | Students only see other members' names. Teacher-made accounts can only be found by teachers at the same school. |
| Google Drive access misused | Low | High | Only the `drive.file` scope (files the user picks). The access token is used for one request and never stored. Document text is discarded after counting. |
| Cost-runaway attack drains the account and takes the site down | Low | Medium | `maxInstances` limits on the functions, an optional budget cut-off (`stopBilling`), and budget alerts. |
| Data lost in transit or from Google's disks | Low | High | Google Cloud encrypts data in transit (HTTPS only) and at rest by default. |

### Open risks and planned fixes

These are known gaps. Each one gets an owner and a target date at the next coordinator review. Close it here when it's fixed.

| # | Risk | Likelihood | Impact | Planned fix | Owner | Target |
|---|---|---|---|---|---|---|
| R1 | **No rate limit on sign-in, setup codes or the extension endpoints.** Passwords can be guessed without limit, and the minimum length is only 6 characters. | Medium | High | Limit attempts per IP and per account (for example, 10 per 15 minutes) and raise the minimum password length to 8. | | |
| R2 | **The extension endpoints use only a 6-character project code, with no sign-in.** Anyone who has or guesses a code can add a report to that project, and `/api/extension/group/:code` reveals the project name and member count. | Medium | Medium | Rate-limit both endpoints, lengthen codes, and let teachers regenerate a code. Longer term, have the extension sign in. | | |
| R3 | **No security headers** (Content-Security-Policy, X-Frame-Options / frame-ancestors, Referrer-Policy, HSTS). | Low | Medium | Add the headers in `firebase.json` and on the Express app. | | |
| R4 | **The deploy service account has the Editor role and a long-lived JSON key** stored in GitHub. | Low | Critical | Switch to Workload Identity Federation (no key) with only the roles a deploy needs. Until then, rotate the key every 90 days. | | |
| R5 | **No audit trail** of who exported or deleted a student's data. | Medium | Low | Write a log entry (actor, action, target, time, no student content) for exports, deletions, school-authorization agreements and setup-code resets. | | |
| R6 | **Dependencies aren't checked automatically for known vulnerabilities.** | Medium | Medium | Turn on GitHub Dependabot alerts and security updates, and run `npm audit` before each release. | | |
| R7 | **No backups.** A mistaken deletion or a billing cut-off (`stopBilling`) could lose data permanently. | Low | High | Turn on Firestore point-in-time recovery (7 days), which keeps the retention promise. Note that `stopBilling` puts data at risk. | | |
| R8 | **Abandoned upload pieces** in `uploads/` are never deleted unless someone sets up a lifecycle rule. | Medium | Low | Add a Cloud Storage lifecycle rule that deletes `uploads/` objects after 1 day. | | |

## 5. Safeguards

### Access and accounts
- Production access is limited to the people in section 3, all with 2-step verification.
- Google Cloud IAM: grant individual roles rather than broad ones where possible. Check the IAM page at every review and remove anything unused.
- App roles are enforced on the server: only a project's teacher can change it, add or remove students, run the analysis, or manage student accounts. Teachers can only manage teacher-made accounts they created, at their own school, or in their own projects.

### Data handling
- Collect only what section 2 lists. Any new data field needs the coordinator's approval and an update to `/privacy`, `/parents` and section 2.
- Retention: data is deleted automatically after `RETENTION_DAYS`, paused under-13 accounts after 14 days, setup codes expire after 14 days.
- Parent requests (review or delete) are answered within 30 days. Usually the teacher handles them straight away from the Members tab.
- Never put student data in commits, issues, logs, screenshots, or messages to AI tools outside the Google Cloud project.

### Application
- All browser traffic is HTTPS (Firebase Hosting).
- Inputs are length-limited and checked on the server. Object lookups use own-property checks.
- Secrets are never committed. `.env` holds only non-secret settings. The Gemini API key, when used, lives in Secret Manager.
- Setup codes and passwords are stored only as hashes.

### Deployment
- Production deploys only from the `web-app` branch through GitHub Actions.
- Changes that touch sign-in, permission checks, data collection or retention get a second person's review before merging.

## 6. Service providers

We only use providers who can keep the data secure, and we check their terms at every review.

| Provider | What they do | Data | Safeguards to confirm |
|---|---|---|---|
| Google Cloud / Firebase (Hosting, Cloud Functions, Firestore, Cloud Storage, Secret Manager, Cloud Logging) | Hosting, compute, storage | Everything in section 2 | Cloud Data Processing Addendum accepted; US locations (nam5, us-central1) |
| Google Vertex AI (Gemini) | Transcription and analysis | Recordings, transcripts, document figures | Covered by Google Cloud terms; customer data not used to train models; no optional features that keep prompts |
| Google Identity / Drive APIs | Sign-in, Drive file reading | Name, email, picked file revisions | Google API Services User Data Policy (Limited Use) |
| GitHub | Code and deploy pipeline | No student data; holds deploy secrets | 2-step verification, secrets in Actions secrets only |

Before adding any new provider that would touch student data, the coordinator checks its security terms, records it here, and updates `/privacy` and `/parents`.

## 7. Testing and monitoring

| What | How often | Who |
|---|---|---|
| Errors and unusual traffic in `firebase functions:log` / Cloud Logging | Weekly during the school year | Coordinator |
| Retention job ran (look for `retention: deleted …` in the `purgeExpired` logs) | Monthly | Coordinator |
| IAM members, GitHub collaborators and secrets match section 3 | Every 3 months | Coordinator |
| Dependency vulnerabilities (`npm audit` / Dependabot) | Before each release, and monthly | Whoever releases |
| Permission checks: try to open another project, another student's export, and a resource from another project as a different user | After any change to the access rules, and yearly | Developer |
| Rotate the deploy service account key (until R4 is fixed) | Every 90 days | Coordinator |

## 8. Incident response

An incident is any actual or suspected unauthorized access to, loss of, or disclosure of the data in section 2, including a lost laptop or a leaked credential.

1. **Contain (as soon as possible):** revoke or rotate the exposed credential (service account key, GitHub token, or the session secret by deleting `visor_meta/session`, which signs everyone out). Disable the affected function or route if needed.
2. **Assess (within 24 hours):** what data, whose, how many people, children involved, how it happened. Keep notes with times.
3. **Notify:**
   - The schools whose students were affected, quickly. They are the ones who notify parents in most cases.
   - Parents directly where the school asks, or where a state law requires it.
   - State regulators where breach-notification laws require it (deadlines vary by state, often 30–60 days).
   - Get a lawyer's advice on notification duties before sending notices.
4. **Fix and learn:** fix the cause, add it to the risk table in section 4, and write a short summary in section 10.

## 9. Reviewing this program

The coordinator reviews the whole program at least once a year, and also when:
- Visor starts collecting a new kind of data, or using it in a new way
- a new service provider is added
- there is an incident
- the COPPA Rule, FERPA rules, or a relevant state law changes

At each review: redo the risk assessment in section 4, check sections 3 and 6, close or reschedule open risks, and record the review in section 10.

## 10. Review and incident log

| Date | Type | Summary | By |
|---|---|---|---|
| 2026-11-29 | Program adopted | First version. Eight open risks recorded (R1–R8). | _[coordinator]_ |
