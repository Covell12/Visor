# How Visor's LTI works

For developers and for reviewing its security. For setting it up, see [SCHOOLOGY.md](SCHOOLOGY.md).

Visor is an LTI 1.3 tool with LTI Advantage: Deep Linking 2.0, Assignment and Grade Services 2.0 and Names and Roles 2.0. It has no dependencies (Node's `crypto` signs and checks RS256).

| File | What it does |
|---|---|
| `lib/lti.js` | The protocol: keys, JWTs, launch checks, deep linking answers, the services. No Visor in it. |
| `lib/lti-service.js` | Visor's side: accounts, classes, assignments, scores, class lists, connecting a school. |
| `lib/lti-routes.js` | The HTTP routes. |
| `lib/lti-pages.js`, `public/lti.js`, `public/lti.css` | The pages inside the LMS's frame. |
| `lib/lti-http.js` | Requests to a platform. SSRF-safe. |
| `public/school-lms.js` | Your School → LMS, the connect page, the notes on classes and assignments. |
| `scripts/lti-demo.js` | A pretend Schoology to try it with. |

## Try it without Schoology

```bash
npm run lti-demo
```

Open `http://127.0.0.1:4174`. The pretend Schoology is at a different site from Visor, so frames and cookies behave as they do in a real one.

The tests run the whole thing against a simulated LMS (`npm test`), and again on a stand-in for Firestore with `LTI_TEST_FIRESTORE=1 node --test test/lti-routes.test.js`.

## The flow

1. **Registration.** A school's facilitator starts a connection and gets its own login address, its own key address and a redirect address. They put these in an app in their LMS, then give Visor the client ID (and, for an LMS other than Schoology, its addresses).
2. **Login** (`/lti/login/<connection>`): the platform says who to expect. Visor checks the issuer and client ID against that connection, makes a nonce and a signed state (HMAC, 10 minutes), and sends the browser to the platform.
3. **Launch** (`/lti/launch/<connection>`): the platform posts back a signed token. Visor checks the state, the signature (the platform's published key, RS256, 2048 bits or more), issuer, audience, expiry, issue time, nonce (used once), version, message type and deployment.
4. **Admission:** the installation (deployment) must be linked to a school, and neither it nor the person taken out. The person gets an account, their course becomes a class (made by a teacher, never an assistant), and they're enrolled.
5. **A page in the frame** carries a token (HMAC, one hour) instead of a cookie. Its requests send it in a header. Every request checks the platform, installation, school, account and class again.
6. **Open** (`/lti/open`): a form post from that page starts Visor in a tab, where the cookie is first-party.

## Who is trusted with what

- **A platform is registered by a school's facilitator**, and works for that school alone. Anyone can create a school, so registering proves nothing about the platform. What it can do is limited to that school: make accounts and classes in it.
- **Each connection has its own signing key and its own addresses**, its redirect address included. This is what makes registering someone else's client ID and token address useless: Visor signs with that connection's key, which the victim's LMS doesn't publish, and a launch sent through it comes back to an address the victim's LMS was never given. (With one key and one redirect address for everyone, a connection naming a stranger's client ID and token address could have borrowed that school's access to its gradebook and class lists.) Once a launch through a connection has been verified, its client ID and addresses can't change: its key, the secret its accounts are made with, and its linked installations were made for them.
- **An installation that moves to another school starts again**: account and class ids are made with the school in them, so nothing of one school's is left in the other's.
- **An installation is linked only by a code** that the LMS shows to a teacher or administrator there, and that a facilitator of the school confirms. Knowing a client ID isn't enough. Another installation is linked by itself only when the platform says it's in the same organization (`tool_platform.guid`) as one already linked, and never on an app shared by every school, or for one a facilitator forgot. On a shared app the code is shown only to an administrator of the platform. Every code for an installation is deleted once one is used.
- **Accounts belong to the platform and the person's id there**, never to an email address. Their ids are made with a secret only the server has, so they can't be worked out. They have no sign-in email, no password and no Google. An email the platform sends is shown to the class's teachers (and the school's people list) and used for nothing else. This is what stops a school's platform from claiming someone else's address: an account made by a launch can't be reached by signing in with that address, can't claim an invite waiting for it, and isn't joined to the account of whoever owns it. (Pre-hijacking.)
- **Teacher and student accounts are separate** for someone who's both.
- **A page token** names one person, one class and at most one assignment, and is checked against the class at every use.
- **Removal sticks.** Someone a facilitator takes out of Visor, or a teacher takes out of a class, isn't put back by launching or by the class list. A class list takes out only people it put there, students and teachers, when it's complete; someone added by hand stays. Someone taken out of Visor is out as a teacher and as a student. Turning a connection off, or forgetting an installation, signs its people out and disconnects their extension, at once.

## What stops what

| Threat | What stops it |
|---|---|
| A forged or altered launch | Signature, issuer, audience, RS256 only |
| A replayed launch | The nonce is used once, in a transaction |
| A launch for another app or school | Audience; its own login address; deployment must be linked to this school |
| One school's connection using another's LMS | Separate signing keys and redirect addresses; known LMSs' addresses can't be entered as another's; and an LMS's sign-in, token and key addresses must be on one host, so keys from one place can't be paired with tokens from another. (An LMS that keeps them on different hosts can't be connected. Schoology's are Visor's own, and are on one) |
| A launch from another assignment's course | The assignment must be in the launching course's class. An item naming another class's assignment shows nothing about it |
| Someone signing in as you through a page (login CSRF) | `/lti/open` needs our own page's Origin, the frame page shows your name, and a browser signed in as someone else is asked before switching |
| A stolen frame page | The token is an hour old at most, can't be used as a cookie, and stops when the connection is turned off, the installation is forgotten, or you leave the class or school |
| Server-side request forgery through registered addresses | https only, port 443, no redirects, private addresses refused at connect time (`lib/cite-lookup.js`), and answers are limited in size |
| A bad class list emptying or flooding a class | Nobody is taken out if the list is empty, cut short, or drops more than half the class at once (its teachers, until a second answer an hour later agrees). 400 students a class are read |
| Account list filling up | Whatever a launch or a class list would change (accounts, names, addresses, classes) is measured as it's kept (compressed), and refused if it would take the shared account document past 85% of what it can hold. Someone already in the class still gets in. One connection can have 4,000 people at most |
| A platform down when a score is due | Scores wait in `ltiscore`, worked out from the essay again each time, one column at a time, and are tried again from the teacher's page. A new column is sent what's already been returned |
| A gradebook told something old | Each student's work is sent by one call at a time, worked out from the work at that moment and dated then, so what arrives last is what's true. A call that was held up and lost its turn makes whoever took it send again |
| A column wrongly given up on | No column ever is. One that answers "not found" for three students, and has taken nothing since, is reported to the teacher as missing, and is still tried. Not if it's only students it never took, when it has taken others. Students who've left the class are skipped |
| Grades going to a school that shouldn't have them | Scores only go through an installation that's linked, now, to the school the class is in, on a connection that's on. One that was forgotten or moved to another school is told nothing. What it missed while it was off shows as waiting, and goes when the teacher's page is next opened |

## What isn't done

- The state isn't tied to the browser with a cookie (Firebase Hosting only passes `__session`, and browsers block third-party cookies). It's signed, single use and 10 minutes old at most. The protections above cover what's left.
- The LTI Platform Storage handshake, LTI Submission Review and dynamic registration aren't supported.
- There's no public-app listing yet. `LTI_SCHOOLOGY_CLIENT_ID` sets a shared client ID for one (at `/lti/login` and `/lti/jwks`); a facilitator then links each installation as above, and can forget it.
- Accounts live in one Firestore document, as the rest of Visor's do (1 MB compressed in all). Launches stop making accounts before it fills up, but a very large district would fill it. Moving accounts out of that document is the fix.
- **`ltikey` has no backup of its own.** Losing a connection's record makes a new key (the LMS picks it up by itself) and a new secret, so its people and courses would come back as new accounts and classes. Include it in whatever backs up Firestore.
- Limits on launches count by address (`req.ip`, generous enough for a whole school). Behind Firebase Hosting that depends on the `X-Forwarded-For` it sends, which hasn't been checked in production.
- An insider with an LMS administrator's help can still misuse that LMS: whoever installs an app there decides what it may read.

## Tested with Moodle

Moodle 5.3.1 on 2026-11-29, as "another LMS", in Chrome with third-party cookies blocked: connecting, adding an assignment through its picker (title, points and gradebook column), a student writing and submitting, scores (changed, decimal, and out of other points) reaching its gradebook, a class list of 120, students leaving, an imported course, 30 students opening, submitting and being graded at once, and an item deleted and added again (all 31 scores came back). No fault in Visor's side of the protocol was found.

Moodle's own ways: a non-editing teacher is an Instructor when they open an item but a Learner in its class list, so they're also listed as a student in Visor. Its curl security settings block local addresses, which matters only for a test like this one.

## Records

`ltikey` (each connection's signing key and the secret its account ids are made with, only in Firestore, which only the server reads), `ltiplatform`, `ltideployment`, `lticontext`, `ltilink`, `ltiscore`, and the short-lived `ltideep`, `lticode`, `ltinonce`, `ltidiag` (what a platform sent, without what was in it). Deleting a class or assignment clears its links and scores.
