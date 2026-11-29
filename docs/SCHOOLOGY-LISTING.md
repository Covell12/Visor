# Getting Visor into Schoology

Checked against Schoology's pages on 2026-11-29. Links are to what each step rests on. Some of it can only be seen once signed in to a developer account, and is marked.

There are two ways in, and the first doesn't need the second.

## A. One school or district (no review)

The school's own Schoology administrator makes the app in their Schoology. Schoology says an app [only used in one district needs no approval](https://developers.schoology.com/app-platform/lti-apps).

1. Visor: a facilitator opens **Your School**, **LMS**, and gets the three addresses.
2. Schoology: the administrator follows steps 2 to 4 of [SCHOOLOGY.md](SCHOOLOGY.md). **Available for** has to be *Only people in my school*.
3. Visor: paste the Client ID. Open Visor from a course and confirm the link.

The app has to be made in that school's Schoology. Since June 2025 an unapproved app made somewhere else [can't read another school's people](https://developers.schoology.com/api-documentation/important-api-authentication-update/).

## B. The public App Center (reviewed)

### 1. Before applying
- [x] An email address at visor-ed.com that receives mail (forwarding set up 2026-11-29; it can't send). Personal and shared addresses (Gmail, info@) are refused.
- [ ] Read the [developer agreement](https://developers.schoology.com/terms/). **Applying is what accepts it**: there's no box to tick. Whoever can sign for Visor should read it first. Three parts matter here:
  - Data may not be stored **or processed** outside the US without written permission. Visor's accounts, essays and files are in the US. **Its AI runs on Vertex AI's `global` address, which may use other countries.** Google lists `gemini-3.1-flash-lite` with US-only processing at `us` (host `aiplatform.us.rep.googleapis.com`, which the code doesn't build yet). Switch before any real school's data comes through Schoology, or ask them.
  - Section 3.4: no promoting the app except through PowerSchool's programs, and no contacting anyone who uses Schoology to promote it without written approval. Section 2 keeps section 3 in force after the agreement ends. Ask a school's administrator (route A) **before** applying, or ask PowerSchool for approval.
  - They're to be told about changes that affect Schoology.

### 2. Ask for a developer account
[The form](https://app.schoology.com/apps/developer/request): company, website, name, work email, password, and what the app does. It's for "edtech companies serving multiple districts", and can be refused. Up to 30 days. One per company.

You get your own Schoology, where you can [make courses, teachers and students](https://developers.schoology.com/app-platform/testing-your-app).

### 3. Add the app
**App Center**, **My Developer Apps**, **Add App**:

| Field | Put |
|---|---|
| Name | Visor |
| Description | See below |
| Category | Language Arts |
| Level | Grades 6 to 12, and higher education |
| Recommended for | Instructors, Students |
| Available for | All Schoology users |
| This app uses cookies | Off (the frame doesn't need them) |
| App Logo (150x150) | `schoology-listing/logo-150.png` |
| Feature Graphic (469x271) | `schoology-listing/feature-469x271.png` |
| Screenshots (469x271) | `schoology-listing/screenshot-1` to `3` |
| Type | LTI 1.3. Leave *Launch app in Schoology* on |
| Can be installed for | Courses: **Course Materials** and **External Tool** |
| Configuration type | Manual |
| Privacy | Names and email |
| Extensions | Deep Linking, Assignment and Grade Services, Names and Roles |
| JWKS, OIDC Login, Redirect | For a public app: `https://visor-ed.com/lti/jwks`, `/lti/login` and `/lti/launch` |
| Domain | `visor-ed.com` |
| Custom parameters | Empty |

Then copy the Client ID from **Options**, **API Info**, and put it in Visor's settings as `LTI_SCHOOLOGY_CLIENT_ID` (one app that every school shares). Each school's facilitator still confirms theirs once.

**Description (draft):**

> Visor is a writing tool for class. Teachers set an essay, and students write it in Visor's editor, at home or in a locked session that fills the screen. Teachers can watch the class write, replay how an essay was written, and see where pasted text came from. Scores go to the Schoology gradebook when essays are returned, and class lists come from Schoology. Locked sessions need Google Chrome and the Visor extension.

### 4. Test it there
Work through [What to check first](SCHOOLOGY.md#what-to-check-first) in your own Schoology.

### 5. Submit
**Options**, **Submit** on the app. Since [June 2026](https://uc.powerschool-docs.com/en/schoology/latest/schoology-learning-release-notes-june-2026) the form is inside Schoology, and its questions can only be seen there. The [older form](https://forms.office.com/r/DyHUdv8qZu), which is still linked, asks for:

| Asked | Answer |
|---|---|
| Company, contact, phone | Yours |
| Uses Schoology's API? | No (LTI 1.3 only) |
| A test account for their reviewer | Not needed: people sign in through Schoology. The reviewer does need to make a school at visor-ed.com to confirm the link, so say so |
| End-user documentation | Link to SCHOOLOGY.md and TEACHER-QUICKSTART.md on GitHub |
| Privacy policy | https://visor-ed.com/privacy |
| Support instructions | The contact address on that page |
| Offered in Canada? | No, unless you decide otherwise |

They install it and check that it does what the documentation says. Up to a month.

### 6. After approval
Administrators find Visor in the App Center, **Install**, **Add to Organization**, then **Organization Apps**, **Install/Remove** to pick courses. How changes to a listed app are reviewed isn't published: ask before changing its placements or addresses.

### Not found anywhere
A listing fee, a required LTI certificate (encouraged in 2023, not required), a security questionnaire, an accessibility report, or a student data agreement for the listing itself. PowerSchool's separate partner program has fees; whether a plain listing needs it is unknown. Districts often ask for a data agreement of their own.
