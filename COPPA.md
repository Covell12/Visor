# Children's privacy (COPPA)

Visor is for schools, so some students will be under 13, and Visor stores their names, their voices (meeting recordings) and their writing habits. That puts Visor under the U.S. Children's Online Privacy Protection Act (COPPA) and the FTC's COPPA Rule. The amended Rule has been fully in force since **April 22, 2026**.

This is a summary for the team, not legal advice. Have a lawyer review it before relying on it.

## The risks of getting it wrong

- **FTC civil penalties:** up to about **$53,000 per violation** (adjusted for inflation each year). Each child's account can count as a separate violation, so one class can mean millions in theory. EdTech cases have settled for six to seven figures, with years of compliance orders on top.
- **State attorneys general** can also sue under COPPA, and many states have their own student-privacy laws on top of it (California SOPIPA, New York Ed Law 2-d, Illinois SOPPA and others). Several of those laws let parents sue directly, which COPPA itself doesn't.
- **Voice recordings matter most.** The Rule counts a child's voice recording, and biometric identifiers such as voiceprints, as personal information. Recording children and sending the audio to an AI model is what regulators look at hardest.
- **Schools will drop Visor** without a data processing agreement and a COPPA-ready privacy policy. Many districts require one before any tool is used.
- **Recording consent:** separately from COPPA, about a dozen states require everyone's consent before a conversation is recorded.

## What was wrong before this change

1. No age question at all, so children under 13 could make accounts and upload recordings with no parent or school consent. That is the core COPPA violation.
2. No notice for parents, no way for parents to review or delete a child's data, and account deletion only "by email".
3. Data was kept forever (the amended Rule requires a written retention policy and keeping data only as long as needed).
4. Every student could see every other group member's email address.
5. Any teacher anywhere could find any student by typing their email.

## What Visor does now

| Requirement | How Visor meets it |
|---|---|
| Know when a user is under 13 | Sign-up asks everyone for a birth month and year. The question doesn't say what age is needed, and only "13–17" or "18+" is stored, never the date. Under 13: no account is created and the browser stays blocked for a day, so going back and picking another year doesn't work. Teachers must be 18 or older. |
| Consent before collecting from children | **School authorization** (FTC guidance): before a teacher creates a project or a student account, they confirm their school authorized Visor for classroom use and will give parents the notice. The agreement is recorded with a version (`lib/coppa.js`), and teachers are asked again when the wording changes. |
| Collect no more than needed | Accounts for students under 13 are made by the teacher: first name, last name, a generated username. No email address, no birth date. The student chooses a password with a one-time setup code (stored only as a hash, expires in 14 days). |
| Notice to parents | `/parents` is a plain-language notice teachers send home. `/privacy` has a "Children under 13" section. Both name the operator, what's collected, who processes it, parents' rights and how long data is kept. |
| Parents can review, delete, or stop collection | Teachers can **download** or **delete** a school-managed student's data from the Members tab. Anyone can download or delete their own account in Profile settings. Deleting removes the account, everything the person uploaded, and their name in transcripts. |
| Retention policy | The `purgeExpired` function runs every day. It deletes recordings, reports and analyses after `RETENTION_DAYS` (365 by default), and school-managed accounts unused for that long. |
| Existing accounts | Accounts made before the age question answer it on their next visit. An under-13 answer **pauses** the account. The teacher can turn it back on as school-managed, otherwise it's deleted after 14 days. |
| Disclosure to other companies | Only Google Cloud (Firebase, plus Gemini through Vertex AI), acting as Visor's service provider. No ads, no analytics trackers, nothing sold. |
| Data minimization between students | Students no longer see other students' emails or usernames. School-managed accounts can only be found by teachers at the same school. |

## What the operator still has to do

These can't be done in code:

1. **Fill in `CONTACT_EMAIL`, `OPERATOR_NAME`, `OPERATOR_ADDRESS` and `OPERATOR_PHONE`** in `.env`. COPPA's notice must give the operator's name, postal address, phone number and email.
2. **Written information security program:** see [SECURITY_PROGRAM.md](SECURITY_PROGRAM.md). Fill in the coordinator and access tables, then assign owners and dates to the open risks R1–R8.
3. **Google Cloud terms.** Accept the Cloud Data Processing Addendum in the Google Cloud console, and don't turn on any Vertex AI feature that keeps prompts for other purposes.
4. **School agreements.** Districts will usually ask you to sign their data privacy agreement (often the Student Data Privacy Consortium's National DPA). Signing one is the strongest form of school authorization.
5. **The Chrome extension** sends editor names and emails from document history. Its Web Store disclosures are drafted in [EXTENSION_PRIVACY.md](EXTENSION_PRIVACY.md); check them against the extension's code and submit them.
6. **Lawyer review** of `/privacy`, `/terms` and `/parents` before schools under 13 are onboarded.
7. If the FTC or the Department of Education changes the edtech rules (the FTC chose not to write school authorization into the 2025 amendments and still relies on its earlier guidance), check this again.
