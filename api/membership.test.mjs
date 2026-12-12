import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { S3Client } from '@aws-sdk/client-s3';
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

test('Firebase membership, profile permissions, private test uploads and moderation', {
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
  const storage = new S3Client({
    endpoint: 'https://ninjaclips-media-test.r2.cloudflarestorage.com', region: 'auto', forcePathStyle: true,
    credentials: { accessKeyId: 'test-key', secretAccessKey: 'test-secret' },
  });
  const objects = new Map();
  storage.send = async command => {
    if (command.constructor.name === 'PutObjectCommand') objects.set(command.input.Key, command.input);
  };
  t.after(() => storage.destroy());
  const server = createApi({
    db, auth, webConfig: { projectId }, adminIds: new Set([admin.localId]), probeFirebase: true,
    storage, testMedia: true,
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

  const directory = mkdtempSync(join(tmpdir(), 'ninjaclips-fixtures-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  function fixture(seconds) {
    const file = join(directory, seconds + '.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=2',
      '-t', String(seconds), '-c:v', 'libx264', '-y', file,
    ]);
    return readFileSync(file);
  }
  const clipDetails = { caption: 'Synthetic test', instrument: 'Piano', testOnly: true };
  const upload = (token, bytes, metadata = clipDetails) => fetch(
    'http://127.0.0.1:' + server.address().port + '/v1/admin/test-clips', {
      method: 'POST', body: bytes,
      headers: {
        ...headers(token), 'Content-Type': 'video/mp4',
        'X-NinjaClips-Upload': encodeURIComponent(JSON.stringify(metadata)),
      },
    },
  );
  const shortClip = fixture(1);
  assert.equal((await upload(undefined, shortClip)).status, 401);
  assert.equal((await upload(memberToken, shortClip)).status, 403);
  assert.equal((await upload(adminToken, shortClip, { ...clipDetails, testOnly: false })).status, 400);
  assert.equal((await upload(adminToken, Buffer.from('fake mp4'))).status, 415);
  assert.equal((await upload(adminToken, fixture(61))).status, 422);
  assert.equal(objects.size, 0);
  assert.equal((await request('/profile',adminToken,{name:'MMA Ninja',avatar:{hairstyle:'Curly'}})).status,200);
  const submitted = await upload(adminToken, shortClip);
  assert.equal(submitted.status, 201, submitted.ok ? undefined : await submitted.clone().text());
  const { id } = await submitted.json();
  assert.equal(objects.size, 1);
  assert.equal([...objects.values()][0].CacheControl, 'private, no-store');
  const [pending] = await (await request('/admin/clips', adminToken)).json();
  assert.equal(pending.id, id);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.name,'MMA Ninja');
  assert.equal(pending.avatar.hairstyle,'Curly');
  assert.equal(pending.key, undefined);
  assert.deepEqual(await (await request('/feed', adminToken)).json(), []);
  assert.equal((await request('/clips/' + id + '/play', memberToken)).status, 403);
  const playback = await request('/clips/' + id + '/play', adminToken);
  assert.equal(playback.status, 200);
  const link = new URL((await playback.json()).url);
  assert.equal(link.searchParams.get('X-Amz-Expires'), '60');
  assert.equal((await request('/admin/clips/' + id, adminToken, { status: 'approved' })).status, 200);
  assert.equal((await (await request('/feed', adminToken)).json())[0].id, id);
  assert.equal((await (await request('/feed', memberToken)).json())[0].id,id);
  assert.equal((await request('/profile',adminToken,{name:'Updated MMA Ninja',avatar:{hairstyle:'Curly'}})).status,200);
  const sharedClip=(await (await request('/feed',memberToken)).json())[0];
  assert.equal(sharedClip.name,'Updated MMA Ninja');
  assert.equal(sharedClip.avatar.hairstyle,'Curly');
  assert.equal((await request('/clips/'+id+'/play',memberToken)).status,200);
  assert.equal((await (await request('/clips/'+id+'/view',memberToken,{})).json()).viewCount,1);
  assert.equal((await (await request('/clips/'+id+'/view',memberToken,{})).json()).viewCount,1);
  assert.equal((await (await request('/clips/'+id+'/reaction',memberToken,{value:'Bravo'})).json()).reactionCounts.Bravo,1);

  const direct = 'http://' + dbHost + '/v1/projects/' + projectId + '/databases/(default)/documents/ninjaclips_members_v1/' + member.localId;
  const memberHeaders = headers(memberToken);
  assert.equal((await fetch(direct, { headers: memberHeaders })).status, 403);
  assert.equal((await fetch(direct, { method: 'PATCH', headers: memberHeaders, body: JSON.stringify({ fields: { status: { stringValue: 'approved' } } }) })).status, 403);
  assert.equal((await request('/test-clips', adminToken, {})).status, 404);
  assert.equal((await request('/clips/example/play', memberToken)).status, 404);
  assert.equal((await request(reviewPath, adminToken, { status: 'suspended' })).status, 200);
  assert.equal((await request('/feed', memberToken)).status, 403);
  assert.equal((await request('/parent/students', memberToken, { name: 'Student Ninja' })).status, 403);
  await auth.updateUser(member.localId, { disabled: true });
  assert.equal((await request('/me', memberToken)).status, 401);
});
