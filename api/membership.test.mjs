import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createApi } from './server.mjs';

const { FIREBASE_AUTH_EMULATOR_HOST: authHost, FIRESTORE_EMULATOR_HOST: dbHost } = process.env;
const projectId = 'demo-ninjaclips';
const headers = token => ({ 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) });

test('unconfigured Firebase fails closed while R2 is checked independently', async t => {
  const calls = [];
  const storage = { async send(command) { calls.push(command.input); } };
  const server = createApi({ storage, testMedia: true }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const health = await fetch(base + '/health');
  assert.equal(health.status, 503);
  assert.deepEqual(await health.json(), {
    service: 'ninjaclips-api', configured: false, r2: 'connected', testMediaEnabled: false, uploadsEnabled: false,
  });
  assert.deepEqual(calls, [{ Bucket: 'ninjaclips-videos', Prefix: 'test/', MaxKeys: 1 }]);
  assert.equal((await fetch(base + '/auth/config')).status, 503);
  assert.equal((await fetch(base + '/v1/feed')).status, 503);
});

test('Google-only membership approval, profile permissions, suspension and client rules', {
  skip: !authHost || !dbHost ? 'Run through the Firebase Auth and Firestore emulators.' : false,
}, async t => {
  const firebase = initializeApp({ projectId });
  const auth = getAuth(firebase);
  const db = getFirestore(firebase);
  async function identity(path, body) {
    const response = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:' + path + '?key=fake-key', {
      method: 'POST', headers: headers(), body: JSON.stringify({ ...body, returnSecureToken: true }),
    });
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    return response.json();
  }
  const google = name => identity('signInWithIdp', {
    requestUri: 'http://localhost',
    postBody: new URLSearchParams({
      providerId: 'google.com',
      id_token: JSON.stringify({ sub: name, email: name + '@example.com', email_verified: true }),
    }).toString(),
  });
  const admin = await google('ninjaclips-test-admin');
  const member = await google('ninjaclips-test-member');
  const other = await identity('signUp', { email: 'non-google@example.com', password: 'emulator-password' });
  const server = createApi({
    db, auth, webConfig: { projectId }, adminIds: new Set([admin.localId]), probeFirebase: true,
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const request = (path, token, body) => fetch('http://127.0.0.1:' + server.address().port + '/v1' + path, {
    headers: headers(token), method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  });
  const health = await fetch('http://127.0.0.1:' + server.address().port + '/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).firebase, 'connected');
  const adminToken = admin.idToken;
  const memberToken = member.idToken;

  assert.equal((await request('/me')).status, 401);
  assert.equal((await request('/me', 'invalid')).status, 401);
  assert.equal((await request('/me', other.idToken)).status, 401);
  assert.equal((await request('/me', memberToken)).status, 200);
  assert.equal((await request('/feed', memberToken)).status, 403);
  assert.equal((await request('/membership', memberToken, { name: 'Test', role: 'admin' })).status, 400);

  const form = { name: 'Test Ninja', role: 'parent', status: 'approved', admin: true };
  const submissions = await Promise.all([request('/membership', memberToken, form), request('/membership', memberToken, form)]);
  assert.deepEqual(submissions.map(response => response.status).sort(), [201, 409]);
  const me = await (await request('/me', memberToken)).json();
  assert.equal(me.member.status, 'pending');
  assert.equal(me.admin, false);
  assert.equal((await request('/profile', memberToken, { name: 'Renamed' })).status, 403);
  assert.equal((await request('/parent/students', memberToken, { name: 'Student Ninja' })).status, 403);
  assert.equal((await request('/admin/members', memberToken)).status, 403);
  const reviewPath = '/admin/members/' + member.localId;
  assert.equal((await request(reviewPath, memberToken, { status: 'approved' })).status, 403);
  assert.equal((await request('/admin/clips', memberToken)).status, 403);
  const review = await (await request('/admin/members', adminToken)).json();
  assert.equal(review.find(row => row.id === member.localId).requestedRole, 'parent');
  assert.equal((await request(reviewPath, adminToken, { status: 'approved' })).status, 200);
  assert.deepEqual(await (await request('/feed', memberToken)).json(), []);
  const rename = await request('/profile', memberToken, { name: 'Renamed', status: 'suspended', avatar: { hairstyle: 'Curly' } });
  assert.equal(rename.status, 200);
  const updated = await (await request('/me', memberToken)).json();
  assert.equal(updated.member.name, 'Renamed');
  assert.equal(updated.member.avatar.hairstyle, 'Curly');
  assert.equal(updated.member.status, 'approved');
  const create = await request('/parent/students', memberToken, { name: 'Student Ninja' });
  assert.equal(create.status, 200);
  const { students: [student] } = await create.json();
  assert.equal(student.name, 'Student Ninja');
  assert.equal((await request('/parent/students', adminToken, { id: student.id, name: 'Other nickname' })).status, 403);
  const edit = await request('/parent/students', memberToken, { id: student.id, name: 'Updated Ninja' });
  assert.equal((await edit.json()).students[0].name, 'Updated Ninja');
  assert.deepEqual(await (await request('/parent/students', memberToken, { id: student.id, remove: true })).json(), { students: [] });

  const direct = 'http://' + dbHost + '/v1/projects/' + projectId + '/databases/(default)/documents/ninjaclips_members_v1/' + member.localId;
  const memberHeaders = headers(memberToken);
  assert.equal((await fetch(direct, { headers: memberHeaders })).status, 403);
  assert.equal((await fetch(direct, { method: 'PATCH', headers: memberHeaders, body: JSON.stringify({ fields: { status: { stringValue: 'approved' } } }) })).status, 403);
  assert.equal((await request('/test-clips', adminToken, {})).status, 404);
  assert.equal((await request('/clips/example/play', memberToken)).status, 403);
  assert.equal((await request(reviewPath, adminToken, { status: 'suspended' })).status, 200);
  assert.equal((await request('/feed', memberToken)).status, 403);
  assert.equal((await request('/parent/students', memberToken, { name: 'Student Ninja' })).status, 403);
  await auth.updateUser(member.localId, { disabled: true });
  assert.equal((await request('/me', memberToken)).status, 401);
});
