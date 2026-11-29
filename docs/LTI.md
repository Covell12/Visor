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
node scripts/lti-demo.js
```

Open `http://127.0.0.1:4174`. The pretend Schoology is at a different site from Visor, so frames and cookies behave as they do in a real one.

## The flow

1. **Login** (`/lti/login`): the platform says who to expect. Visor checks the platform is registered, makes a nonce and a signed state (HMAC, 10 minutes), and sends the browser to the platform.
2. **Launch** (`/lti/launch`): the platform posts back a signed token. Visor checks the state, the signature (the platform's published key, RS256, 2048 bits or more), issuer, audience, expiry, issue time, nonce (used once), version, message type and deployment.
3. **Admission:** the installation (deployment) must be linked to a school. The person gets an account, their course becomes a class, and they're enrolled.
4. **A page in the frame** carries a token (HMAC, one hour) instead of a cookie. Its requests send it in a header.
5. **Open** (`/lti/open`): a form post from that page starts Visor in a tab, where the cookie is first-party.

## Who is trusted with what

- **A platform is registered by a school's facilitator**, and works for that school alone. Anyone can create a school, so registering proves nothing about the platform. What it can do is limited to that school: make accounts and classes in it.
- **An installation is linked only by a code** that the LMS shows to a teacher or administrator there, and that a facilitator of the school confirms. Knowing a client ID isn't enough. Another installation is linked by itself only when the platform says it's in the same organization (`tool_platform.guid`) as one already linked.
- **Accounts belong to the platform and the person's id there**, never to an email address. They have no sign-in email, no password and no Google. An email the platform sends is shown to the class's teachers and used for nothing else. This is what stops a school's platform from claiming someone else's address: an account made by a launch can't be reached by signing in with that address, can't claim an invite waiting for it, and isn't joined to the account of whoever owns it. (Pre-hijacking.)
- **Teacher and student accounts are separate** for someone who's both.
- **A page token** names one person, one class and at most one assignment, and is checked against the class at every use.

## What stops what

| Threat | What stops it |
|---|---|
| A forged or altered launch | Signature, issuer, audience, RS256 only |
| A replayed launch | The nonce is used once, in a transaction |
| A launch for another app or school | Audience; deployment must be linked to this school |
| Another school registering your client ID | Registering links nothing. A clash is refused. The school whose launches arrive is the one that confirmed a code |
| A launch from another assignment's course | The assignment must be in the launching course's class |
| Someone signing in as you through a page (login CSRF) | `/lti/open` needs our own page's Origin, the frame page shows your name, and a browser signed in as someone else is asked before switching |
| A stolen frame page | The token is an hour old at most, can't be used as a cookie, and stops when the connection is turned off or you leave the class |
| Server-side request forgery through registered addresses | https only, port 443, no redirects, private addresses refused at connect time (`lib/cite-lookup.js`) |
| A bad class list emptying a class | Nobody is taken out if the list is empty, cut short, or drops more than half the class at once |
| A platform down when a score is due | Scores wait in `ltiscore`, and are tried again from the teacher's page |

## What isn't done

- The state isn't tied to the browser with a cookie (Firebase Hosting only passes `__session`, and browsers block third-party cookies). It's signed, single use and 10 minutes old at most. The protections above cover what's left.
- The LTI Platform Storage handshake, LTI Submission Review and dynamic registration aren't supported.
- There's no public-app listing yet. `LTI_SCHOOLOGY_CLIENT_ID` sets a shared client ID for one; a facilitator then links each installation as above.
- Accounts live in one Firestore document, as the rest of Visor's do (1 MB compressed in all).

## Records

`ltikey` (the signing key, private half only here and in Firestore, which only the server reads), `ltiplatform`, `ltideployment`, `lticontext`, `ltilink`, `ltiscore`, and the short-lived `ltideep`, `lticode`, `ltinonce`. Deleting a class or assignment clears its links and scores.
