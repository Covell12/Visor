'use strict';
// Where Gemini runs: in the United States, with nothing that falls back elsewhere.
const { test } = require('node:test');
const assert = require('node:assert');
const vertex = require('../lib/vertex');

test('Gemini runs in the US unless told otherwise', () => {
  const s = vertex.settings({});
  assert.deepStrictEqual([s.location, s.base], ['us', 'https://aiplatform.us.rep.googleapis.com/v1']);
  assert.strictEqual(vertex.urlFor(s.base, 'p', s.location, s.models[0]), 'https://aiplatform.us.rep.googleapis.com/v1/projects/p/locations/us/publishers/google/models/gemini-3.1-flash-lite:generateContent');
  // Preview models and ones Google doesn't process in the US aren't tried
  assert.ok(s.models.length > 1 && !s.models.some(m => /preview/.test(m)));
});
test('each kind of location has its own host', () => {
  assert.strictEqual(vertex.hostOf('eu'), 'https://aiplatform.eu.rep.googleapis.com/v1');
  assert.strictEqual(vertex.hostOf('us-central1'), 'https://us-central1-aiplatform.googleapis.com/v1');
  assert.strictEqual(vertex.hostOf('global'), 'https://aiplatform.googleapis.com/v1');
});
test('settings come from the environment: location, model first, and a stand-in for tests', () => {
  assert.strictEqual(vertex.settings({ VERTEX_LOCATION: ' US ' }).location, 'us');
  const s = vertex.settings({ VERTEX_LOCATION: 'us-east1', VERTEX_MODEL: 'gemini-3.5-flash' });
  assert.deepStrictEqual([s.location, s.models[0], s.models.filter(m => m === 'gemini-3.5-flash').length], ['us-east1', 'gemini-3.5-flash', 1]);
  assert.strictEqual(vertex.settings({ VERTEX_BASE_URL: 'http://127.0.0.1:9' }).base, 'http://127.0.0.1:9');
});
