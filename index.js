// Firebase entry point. `firebase deploy` reads this file and creates the
// Cloud Functions:
//
//   api        — the whole Express app (server.js). Firebase Hosting sends
//                /api/**, /lti/**, /privacy and /terms here; everything else is served
//                straight from public/.
//   transcribe — runs when the api writes a job to visor_jobs: downloads the
//                recording (or one segment of a class discussion), converts it
//                to a small MP3 (ffmpeg), has Gemini transcribe it, saves the
//                result. One recording per instance at a time (each needs
//                ~300 MB of memory).
//
// On your computer, `npm start` runs server.js directly and this file isn't used.

process.env.VISOR_PLATFORM = 'firebase';

const { setGlobalOptions } = require('firebase-functions/v2');
const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { defineSecret } = require('firebase-functions/params');

// Only used if GEMINI_VIA=apikey is set in .env. By default the server reaches
// Gemini through Vertex AI and needs no key (server.js, SECTION 1).
// Stored in Google Secret Manager: firebase functions:secrets:set GEMINI_API_KEY
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

// The password for the email account that sends password resets (lib/mail.js).
// Stored the same way: firebase functions:secrets:set MAIL_PASSWORD
// Until that secret exists these stay off, because a deploy fails on a missing
// one. Then: uncomment the next line, add MAIL_PASSWORD to api's secrets, deploy.
// const MAIL_PASSWORD = defineSecret('MAIL_PASSWORD');

// us-central1 matches the "nam5 (United States)" Firestore location and the
// free tier of Cloud Storage. maxInstances caps how far traffic can scale (and cost).
setGlobalOptions({ region: 'us-central1', maxInstances: 10 });

const app = require('./server');

exports.api = onRequest(
  { secrets: [GEMINI_API_KEY], memory: '1GiB', timeoutSeconds: 300, concurrency: 20, invoker: 'public' },
  app
);

exports.transcribe = onDocumentCreated(
  { document: 'visor_jobs/{jobId}', secrets: [GEMINI_API_KEY], memory: '1GiB', cpu: 1, timeoutSeconds: 540, concurrency: 1, retry: false },
  async event => {
    const job = event.data?.data();
    try {
      if (job?.kind === 'transcribe' && job.resourceId) await app.runTranscriptionJob(job.resourceId);
      // Visor Classroom: one 10-minute segment of a class discussion
      if (job?.kind === 'discussion' && job.discussionId) await app.runDiscussionJob(job.discussionId, Number(job.k));
    } finally {
      await event.data?.ref.delete().catch(() => {});
    }
  }
);

// ── Research retention (Visor Classroom) ──────────────────────────────────
// Once a day: delete research the extension recorded during writing sessions
// once it's older than its class's retention period (180 days by default).
//
// PAUSED since 2026-11-01. Google refuses this function's deploy and its runs
// (it needs Cloud Run Admin on the project), and it hasn't run since 2026-10-30.
// While it's paused nothing deletes old research, and the privacy policy says
// it's deleted, so resume it before anything comes due (April 2027 at the
// default 180 days, sooner for a class with a shorter period). To resume: put
// these lines back, then deploy functions:visor:sweep.
//
// const { onSchedule } = require('firebase-functions/v2/scheduler');
// exports.sweep = onSchedule({ schedule: 'every 24 hours', memory: '512MiB', timeoutSeconds: 540, maxInstances: 1 }, async () => {
//   await app.runRetentionSweep();
// });

// ── Spending cut-off ────────────────────────────────────────────────────
// A Google Cloud budget can post its running total to a Pub/Sub topic. When
// the total passes the budget amount, this takes the billing account off the
// project. That stops every charge, and it also stops the site: the server,
// database and storage all go offline until billing is linked again by hand
// (Google Cloud Console → Billing → Account management). Setup: README.md.
//
// Google's cost figures arrive hours late, so the final bill can end up a
// little over the budget amount. Keep the budget below what you can accept.
const { onMessagePublished } = require('firebase-functions/v2/pubsub');

exports.stopBilling = onMessagePublished(
  { topic: 'visor-budget', memory: '256MiB', timeoutSeconds: 60, maxInstances: 1, retry: false },
  async event => {
    let data = null;
    try { data = event.data.message.json; } catch {}
    const cost = Number(data?.costAmount), budget = Number(data?.budgetAmount);
    if (!Number.isFinite(cost) || !Number.isFinite(budget) || budget <= 0) { console.warn('stopBilling: unreadable budget message', data); return; }
    if (cost <= budget) { console.log(`stopBilling: $${cost} of $${budget} used; nothing to do`); return; }

    const { GoogleAuth } = require('google-auth-library');
    const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
    const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
    const url = `https://cloudbilling.googleapis.com/v1/projects/${project}/billingInfo`;
    const { data: info } = await client.request({ url });
    if (!info.billingEnabled) { console.log('stopBilling: billing is already off'); return; }
    await client.request({ url, method: 'PUT', data: { billingAccountName: '' } });
    console.error(`stopBilling: spending $${cost} passed the $${budget} budget. Billing was removed from ${project}; the site is offline until billing is linked again.`);
  }
);
