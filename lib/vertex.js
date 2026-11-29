// Where Gemini runs on Vertex AI. Visor uses the US multi-region, which keeps the
// processing in the United States. The "global" address may use any country, so
// nothing here falls back to it.
// https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency
'use strict';

// Tried in order when a name isn't available (404). Each is on Google's list of
// models processed in the US.
const US_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash'];

const locationOf = env => String(env.VERTEX_LOCATION || 'us').trim().toLowerCase();
function hostOf(location) {
  if (location === 'global') return 'https://aiplatform.googleapis.com/v1';
  if (location === 'us' || location === 'eu') return `https://aiplatform.${location}.rep.googleapis.com/v1`;
  return `https://${location}-aiplatform.googleapis.com/v1`;
}
// -> { location, base, models }, from the environment
function settings(env = process.env) {
  const location = locationOf(env);
  return { location, base: env.VERTEX_BASE_URL || hostOf(location), models: [...new Set([env.VERTEX_MODEL, ...US_MODELS].filter(Boolean))] };
}
const urlFor = (base, project, location, model) => `${base}/projects/${encodeURIComponent(project)}/locations/${location}/publishers/google/models/${model}:generateContent`;

module.exports = { settings, hostOf, urlFor, US_MODELS };
