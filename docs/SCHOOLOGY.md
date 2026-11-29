# Visor in Schoology

Visor can run inside Schoology as an LTI 1.3 app. Teachers add Visor writing assignments from a course's **Add Materials** menu, students open them already signed in, and scores go to Schoology's gradebook. Locked sessions still need the Visor Chrome extension, and Visor still opens in its own browser tab (Schoology shows apps in a small frame, where full screen and the extension don't work).

This page is for whoever sets it up. Teachers and students don't need it.

**Not tested against a real Schoology yet.** Everything here was built to Schoology's published LTI 1.3 documentation, and tested against a real Moodle 5.3.1 (the same standard) and a simulated Schoology, in Chrome with third-party cookies blocked. Expect small surprises the first time. See [What to check first](#what-to-check-first).

## Before you start

- **You, the Visor side:** you're a facilitator of your school in Visor (Your School). If nobody is yet, use **Take it over** there.
- **Someone, the Schoology side:** a system administrator, or someone with the *Develop apps* permission, in your Schoology. They create the app. Nobody on the Visor side needs that permission. (No such person? See [SCHOOLOGY-LISTING.md](SCHOOLOGY-LISTING.md) for a test site of your own.)
- **Your school's agreement:** Visor receives students' names, emails if you allow it, and courses from Schoology. Check that your district's student data rules allow it.

## 1. Get Visor's addresses

In Visor, go to **Your School**, then **LMS**. Choose **Schoology**, then **Get Visor's addresses**. Three addresses are listed with **Copy** buttons. They're yours alone: each connection has its own addresses and its own signing key, so use the ones shown, not another school's.

| Schoology calls it | Looks like |
|---|---|
| OIDC Login Init URL | `https://visor-ed.com/lti/login/<your connection>` |
| Redirect URLs | `https://visor-ed.com/lti/launch/<your connection>` |
| JWKS URL | `https://visor-ed.com/lti/jwks/<your connection>` |

## 2. Create the app in Schoology

1. Go to **App Center**, then **My Developer Apps**, then **Add App**.
2. Fill in the basics: **Name** Visor, **Category** Language Arts, **Recommended for** Instructors and Students, **Available for** *Only people in my school*.
3. **Type of App:** LTI 1.3. Leave *Launch app in Schoology* on.
4. **Can be installed for:** Courses. Turn on **Course Materials** and **External Tool**.
5. **Configuration:** paste the OIDC Login Init URL and the Redirect URL. Choose **JWKS URL** and paste it. Set **Domain** to `visor-ed.com`.
6. **LTI Advantage Extensions:** turn on **Assignment and Grade Services**, **Deep Linking** and **Names and Roles**.
7. **Custom Parameters:** leave empty. (Visor adds its own.)
8. **Privacy:** allow names and email addresses. Without them students show up as "Student #1a2b". Schoology says this is hard to change later.
9. Accept the terms, then **Submit**. An app used only by your own district doesn't need Schoology's review. A public listing takes up to a month.
10. Open **Options**, then **API Info**, and copy the **Client ID** from the LTI 1.3 section.

Field names move around between Schoology versions. The three addresses and the three extensions are what matter.

## 3. Save the connection in Visor

Back in Visor (**Your School**, **LMS**), paste the **Client ID** and choose **Save connection**.

## 4. Install the app

In Schoology, go to **App Center**, then **Organization Apps**, then **Install/Remove** for Visor. Choose all courses or only some.

## 5. Link it to your school (once)

1. As a teacher in any course, choose **Add Materials**, then **Visor**. Visor says it isn't connected yet and shows a link.
2. Open that link signed in to Visor as the facilitator, and choose **Connect**. It's good for 7 days and works once.
3. Go back to the course and open Visor again.

Other courses, schools and buildings in the same Schoology organization are linked by themselves. If one isn't, Visor shows a link again.

## What teachers and students do

- **Add an assignment:** in a course, **Add Materials**, then **Visor**. Make a new one or pick one already in that class. It becomes a Schoology item with a gradebook column, worth the points you gave it.
- **Change it:** open the item, then **Open in Visor**. Everything Visor can do is there.
- **Write:** students open the item, then **Start writing**, which opens Visor in a new tab.
- **Grade:** return a score in Visor and it goes to the gradebook. It isn't sent while you're still writing feedback. A comment you write in Visor stays in Visor.
- **Class list:** students who open Visor join the class. **Update class list** (on the item, or in the class's People tab) adds the rest of the course and takes out those who left. Their work stays.

## For the network and browsers

- Allow `visor-ed.com` through the content filter, and let Schoology open pop-ups (it opens Visor in a new tab).
- Visor doesn't need third-party cookies: the frame uses a short-lived token, and Visor's own tab uses its own cookie.
- Locked sessions need Chrome with the Visor extension, as before.

## What to check first

In your first course, please check these. They depend on Schoology, and a simulator can't tell.

| Check | Expect |
|---|---|
| Add Materials shows Visor | If not: the app isn't installed for that course, or its placement isn't Course Materials |
| The frame opens, and **Start writing** opens a tab | If the frame is blank, look at the browser's console for a "frame-ancestors" message. If no tab opens, allow pop-ups for Schoology |
| A submitted essay shows in the gradebook | "Submitted, not graded", or nothing until you grade it (Schoology may only show scores) |
| A returned score arrives, out of the right points | `45 / 50` |
| The new item has a gradebook column | If not: the item's gear, **Edit**, **Enable Grading**. Some apps' guides say it has to be turned on there |
| **Tool Provider** in the item's **Edit** says Visor | If not, choose it. Schoology has been known to set another |
| Schoology's due date appears in Visor after you open the item | If not, set it in Visor |
| **Update class list** brings everyone | If not: Names and Roles isn't on, or names aren't shared |
| In Your School, then LMS: **What it sends Visor** | Check marks for names, the gradebook and class lists after a teacher and a student have opened it |
| The Schoology app on a phone | Unknown. Locked sessions can't work on phones in any case |

## If something goes wrong

- **"Visor isn't connected here yet":** the Client ID isn't saved under Your School, or a different app's Client ID was pasted. The page shows the Client ID Schoology sent and the one saved, so you can compare.
- **"That launch ... a key this platform doesn't publish" / signature errors:** the JWKS address in Schoology is wrong (it has to be this connection's), or the app was copied from another.
- **"Visor couldn't tell your role":** open it from inside a course, not from your dashboard.
- **Scores aren't going:** open the assignment in Visor. The box on the right says how many were sent, and has **Send again**. If it says Schoology can't find the item's column, the item was probably deleted there: add the assignment to your course again (**Add Materials**, **Visor**, **Already in this class**). What's already been returned goes to the new column by itself.
- **The item opens an assignment from another course:** if you teach that course too, Visor offers a copy. Either way you can point the item at a different assignment.
- **Someone should lose access:** remove a student from the course in Schoology, then **Update class list** in Visor (or they're taken out the next time a teacher opens the item). To take someone out of Visor completely: **Your School**, the gear by their name, **Take out of Visor**. They're signed out at once. **Your School**, **LMS** lists who's been taken out.
- **Turn it off:** **Your School**, **LMS**, **Turn off**. Nobody can launch, everyone from it is signed out, and no scores are sent. Classes and essays stay. Once it's off it can also be **removed**.
- **The Client ID changed:** a connection that's been used keeps its Client ID and addresses. Add a new connection.

## Limits worth knowing

- Each person gets a Visor account for Schoology, separate from any account they made with an email. A teacher who already has classes in Visor can add their Schoology account as a co-teacher, or the other way round (People, Add a teacher).
- Parents and observers see a message instead of the assignment.
- An item added by importing a course (Common Cartridge) has no gradebook column, so its scores stay in Visor. Add it through Add Materials.
- Copied courses: the first time a teacher opens a copied item, Visor offers to make a copy of the assignment for that class.
- Signing in with a password or Google doesn't work for these accounts. They sign in by opening Visor from Schoology.
