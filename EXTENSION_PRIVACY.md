# Visor Chrome extension: privacy disclosures

Answers for the **Privacy practices** tab of the Chrome Web Store developer dashboard, and a short notice for the store listing. They match what the website's privacy policy (`/privacy`) says the extension does. If the extension starts sending anything new, update this file, `/privacy` and `/parents` in the same change.

> **Check against the extension's code before submitting.** This file was written from the website's side: what the server accepts at `/api/extension/ingest` and what `/privacy` promises. The extension's code lives in a separate repository, so confirm each statement below matches it, and fill in the permission justifications from its `manifest.json`.

## Single purpose

> Visor measures how a Google Doc or Google Slides file was written: who added and removed how much, when, and how (typed or pasted). It shows this in a side panel, and lets a student or teacher send the counted figures to their class project on the Visor website.

## Permission justifications

Fill in one line for each permission in `manifest.json`. Suggested wording for the usual ones:

| Permission | Justification |
|---|---|
| `sidePanel` | Shows the writing report next to the document. |
| `activeTab` / `tabs` | Finds out which Google Doc or Slides file is open so its history can be measured. |
| `storage` | Remembers the user's settings and the last project code they entered, on their own device. |
| Host permission `https://docs.google.com/*` | Reads the open document's revision history to count who added and removed what. Only on Google Docs and Slides pages. |
| Host permission for the Visor website (`https://visor-ed.com/*`, matching `VISOR_WEB_URL` in the extension) | Sends the counted figures to the project the user chooses, when they click **Send to Website**. |
| `identity` (if used) | _[fill in, or remove]_ |
| _[any other]_ | _[fill in]_ |

Remote code: **No, I am not using remote code.** (Check that the extension bundles all of its scripts.)

## Data usage

Tick these categories in the dashboard:

| Category | Collected? | What and why |
|---|---|---|
| Personally identifiable information | **Yes** | Names and email addresses of the document's editors, as shown in its history, so each change can be credited to the right person in the class project. |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | No | The extension sends no passwords or sign-in tokens. |
| Personal communications | No | |
| Location | No | |
| Web history | No | Only the title and link of the one document the user chooses to send. |
| User activity | **Yes** | Counted measurements of how the document was edited: characters typed, pasted and deleted, typing speed, active time, writing sessions, and when each paste or deletion happened. |
| Website content | **Yes** | The document's text is read **on the user's device** to count changes. Only the document's title, link and counted figures are sent; the text, pasted text and deleted text are never sent or stored. |

Tick all three certifications. Each is true as long as the website keeps to its privacy policy:

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases.
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes.

Data sent to Visor is processed by Google Cloud (Firebase and Gemini through Vertex AI) as Visor's service provider. That counts as an approved use: it is needed to provide the extension's single purpose.

Privacy policy URL: `https://visor-ed.com/privacy`

## Store listing notice

Add this to the end of the listing description:

> **Privacy.** Visor reads the open document's history on your computer and counts who added, pasted and deleted how much. Nothing leaves your computer unless you click **Send to Website** and enter a class project code. Then only the counted figures, the document's title and link, and the editors' names and emails are sent to that project. The document's text never is. Visor is used by schools: for students under 13, the school agrees to its use in place of parents. No ads, no tracking, nothing sold. Full policy: https://visor-ed.com/privacy · Notice for parents: https://visor-ed.com/parents

## Students under 13

The extension is often installed on school Chromebooks used by children under 13. What it sends lands in a teacher's project and is covered by the same school authorization as the rest of Visor (see `COPPA.md`). Two things keep that true:

- Nothing is sent without someone entering a project code, which only the project's teacher can see.
- Schools that install it for students can push it through the Google Admin console, which lets them review and approve it as part of their own vetting.
