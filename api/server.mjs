import express from 'express';
import cors from 'cors';
import { applicationDefault, cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { normalizeAvatar } from '../avatar-studio.mjs';

const projectId = 'ninjaclips';
const bucket = 'ninjaclips-videos';
const roles = ['student', 'teacher', 'parent'];
const probe = promisify(execFile);
const instruments = ['Piano', 'Drums', 'Guitar', 'Bass', 'Ukulele', 'Marimba', 'Singing', 'Other'];
const reactions = ['Bravo', 'Great Job', 'Great Progress', 'Ninja Skills'];
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const fail = (status, message) => Object.assign(new Error(message), { status });

async function testVideoDuration(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw fail(415, 'Choose an MP4 video.');
  }
  const directory = await mkdtemp(join(tmpdir(), 'ninjaclips-'));
  try {
    const videoPath = join(directory, 'clip.mp4');
    await writeFile(videoPath, bytes, { mode: 0o600 });
    let metadata;
    try {
      const { stdout } = await probe('ffprobe', [
        '-v', 'error', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0',
        '-f', 'mov', '-show_entries', 'format=duration:stream=codec_name,codec_type,duration,nb_frames',
        '-of', 'json', videoPath,
      ], { timeout: 6500, maxBuffer: 64 * 1024 });
      metadata = JSON.parse(stdout);
    } catch (error) {
      if (error.code === 'ENOENT') throw fail(503, 'Video validation is temporarily unavailable.');
      throw fail(422, 'This MP4 could not be read.');
    }
    const streams = metadata.streams ?? [];
    const video = streams.find(stream => stream.codec_type === 'video');
    if (video?.codec_name !== 'h264' || !(Number(video.nb_frames) > 1) ||
        streams.filter(stream => stream.codec_type === 'video').length !== 1 ||
        streams.some(stream => stream.codec_type !== 'video' && stream.codec_name !== 'aac')) {
      throw fail(422, 'Use an MP4 with one H.264 video track and optional AAC audio.');
    }
    const duration = Math.max(Number(metadata.format?.duration), Number(video.duration));
    if (!Number.isFinite(duration) || duration <= 0 || duration > 60) {
      throw fail(422, 'Test clips must be 60 seconds or shorter.');
    }
    return duration;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function firebaseServices(env) {
  let webConfig, auth, db;
  try {
    if (env.FIREBASE_WEB_CONFIG) {
      const { apiKey, appId, authDomain, projectId: webProject } = JSON.parse(env.FIREBASE_WEB_CONFIG);
      if (webProject !== projectId || authDomain !== 'ninjaclips.firebaseapp.com' ||
          !/^AIza[\w-]+$/.test(apiKey ?? '') || !/^1:\d+:web:[a-f\d]+$/.test(appId ?? '')) {
        throw new Error('Invalid Firebase web config');
      }
      webConfig = { apiKey, appId, authDomain, projectId };
    }
    let credential;
    if (env.FIREBASE_USE_ADC === 'true') {
      credential = applicationDefault();
    } else if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (account.project_id !== projectId) throw new Error('Incorrect Firebase project');
      credential = cert(account);
    }
    if (credential) {
      const firebase = initializeApp({ projectId, credential });
      auth = getAuth(firebase);
      db = getFirestore(firebase);
    }
  } catch {
    console.error('NinjaClips Firebase configuration is invalid.');
  }
  return { webConfig, auth, db };
}

function createStorage(env) {
  if (!env.R2_ENDPOINT || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return;
  if (!/^https:\/\/[a-f0-9]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com\/?$/i.test(env.R2_ENDPOINT) ||
      env.R2_BUCKET_NAME !== bucket) {
    console.error('NinjaClips R2 endpoint or bucket configuration is invalid.');
    return;
  }
  return new S3Client({
    region: 'auto',
    forcePathStyle: true,
    maxAttempts: 2,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    endpoint: env.R2_ENDPOINT,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  });
}

export function createApi({
  auth, db, webConfig, storage, adminIds = new Set(),
  frontendOrigin = 'https://ninjaclips.onrender.com', testMedia = false, studentMedia = false, probeFirebase = false,
}) {
  const app = express();
  let r2Status = storage ? 'checking' : 'unconfigured';

  if (storage) {
    storage.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'test/', MaxKeys: 1 }), { abortSignal: AbortSignal.timeout(15000) })
      .then(() => { r2Status = 'connected'; })
      .catch(error => {
        const status = error?.$metadata?.httpStatusCode;
        const code = error?.code || error?.cause?.code || error?.name;
        const knownFailures = {
          ENOTFOUND: 'dns-failure',
          EAI_AGAIN: 'dns-failure',
          ECONNREFUSED: 'connection-refused',
          ECONNRESET: 'connection-reset',
          ENETUNREACH: 'network-unreachable',
          ETIMEDOUT: 'timeout',
          TimeoutError: 'timeout',
          AbortError: 'timeout',
        };
        const s3Error = error?.Code ?? error?.name;
        const knownS3Errors = {
          InvalidAccessKeyId: 'invalid-access-key',
          InvalidArgument: 'invalid-request-argument',
          InvalidBucketName: 'invalid-bucket-name',
          InvalidRequest: 'invalid-request',
          AuthorizationHeaderMalformed: 'invalid-authorization-header',
          SignatureDoesNotMatch: 'signature-mismatch',
          NoSuchBucket: 'bucket-not-found',
          AccessDenied: 'access-denied',
        };
        if (s3Error === 'InvalidArgument' && /credential access key has length/i.test(error.message ?? '')) {
          r2Status = 'invalid-access-key';
        } else if (Object.hasOwn(knownS3Errors, s3Error)) r2Status = knownS3Errors[s3Error];
        else if (status === 401 || status === 403) r2Status = 'access-denied';
        else if (status === 404) r2Status = 'bucket-not-found';
        else if (status) r2Status = `http-${status}`;
        else r2Status = Object.hasOwn(knownFailures, code) ? knownFailures[code] : 'unreachable';
        console.error('NinjaClips R2 read-only bucket check failed:', r2Status);
      });
  }

  app.disable('x-powered-by');
  app.use(cors({ origin: frontendOrigin, methods: ['GET', 'POST', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type', 'X-NinjaClips-Upload'] }));
  app.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json({ limit: '16kb' }));

  const members = () => db.collection('ninjaclips_members_v1');
  const clips = () => db.collection('ninjaclips_clips_v1');
  const admin = (req, res, next) => req.admin ? next() : next(fail(403, 'Administrator required.'));
  const approved = (req, res, next) => req.admin || req.member?.status === 'approved'
    ? next() : next(fail(403, 'Membership approval required.'));
  const media = (req, res, next) => testMedia && r2Status === 'connected'
    ? next() : next(fail(503, 'Test media is unavailable.'));
  const studentUpload = (req,res,next) => studentMedia && r2Status === 'connected' && req.member?.status === 'approved' && req.member.requestedRole === 'student' && req.member.uploadConsent === true ? next() : next(fail(403, 'Student upload permission and recorded guardian consent required.'));
  const isParent = member => member?.status === 'approved' && member.requestedRole === 'parent';
  const readName = value => {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 30) throw fail(400, 'Enter a display name of 1 to 30 characters.');
    return name;
  };

  let firebaseStatus, firebaseCheckedAt = 0, firebaseCheck;
  async function checkFirebase() {
    const cacheTtl = firebaseStatus === 'connected' ? 60000 : 5000;
    if (Date.now() - firebaseCheckedAt < cacheTtl) return firebaseStatus;
    if (!firebaseCheck) {
      const adminId = adminIds.values().next().value;
      const access = Promise.all([auth.getUser(adminId), members().doc(adminId).get()])
        .then(([user]) => {
          const canSignIn = !user.disabled && user.emailVerified &&
            user.providerData.some(provider => provider.providerId === 'google.com');
          return canSignIn ? 'connected' : 'unavailable';
        })
        .catch(() => 'unavailable');
      firebaseCheck = Promise.race([access, delay(8000, 'unavailable', { ref: false })])
        .then(status => {
          firebaseStatus = status;
          firebaseCheckedAt = Date.now();
          firebaseCheck = undefined;
          return status;
        });
    }
    return firebaseCheck;
  }

  app.get('/health', async (_req, res) => {
    const configured = Boolean(auth && db && webConfig && adminIds.size);
    const firebase = probeFirebase ? (configured ? await checkFirebase() : 'unconfigured') : undefined;
    const ready = configured && (!probeFirebase || firebase === 'connected');
    res.status(ready ? 200 : 503).json({
      service: 'ninjaclips-api', configured, firebase, r2: r2Status,
      testMediaEnabled: ready && testMedia && r2Status === 'connected',
      testUploadsEnabled: (ready && testMedia && r2Status === 'connected') || undefined,
      uploadsEnabled: ready && studentMedia && r2Status === 'connected',
    });
  });

  app.get('/auth/config', (req, res, next) => {
    if (!webConfig) return next(fail(503, 'Google sign-in is awaiting configuration.'));
    res.json(webConfig);
  });

  app.use('/v1', async (req, res, next) => {
    if (!auth || !db || !adminIds.size) throw fail(503, 'Membership is awaiting configuration.');
    const token = /^Bearer ([^\s]+)$/.exec(req.get('authorization') || '')?.[1];
    if (!token) throw fail(401, 'Verified Google login required.');
    try {
      req.user = await auth.verifyIdToken(token, true);
    } catch {
      throw fail(401, 'Verified Google login required.');
    }
    if (!validId(req.user.uid) || !req.user.email_verified || !req.user.email ||
        req.user.firebase?.sign_in_provider !== 'google.com') {
      throw fail(401, 'Verified Google login required.');
    }
    req.admin = adminIds.has(req.user.uid);
    req.member = (await members().doc(req.user.uid).get()).data() ?? null;
    next();
  });

  app.get('/v1/me', (req, res) => {
    const member = req.member;
    const profile = member ? {
      name: member.name, avatar: member.avatar, status: member.status, requestedRole: member.requestedRole,
      students: isParent(member) ? member.students ?? [] : undefined,
    } : null;
    res.json({
      admin: req.admin, member: profile,
      testUploadsEnabled: req.admin && testMedia && r2Status === 'connected',
      studentUploadsEnabled: studentMedia && r2Status === 'connected' && member?.status === 'approved' && member.requestedRole === 'student' && member.uploadConsent === true,
    });
  });

  app.post('/v1/membership', async (req, res) => {
    const name = readName(req.body?.name);
    const role = req.body?.role;
    if (!roles.includes(role)) throw fail(400, 'Choose a membership type.');
    const ref = members().doc(req.user.uid);
    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).exists) throw fail(409, 'A membership request already exists.');
      transaction.create(ref, {
        name, requestedRole: role, status: 'pending', email: req.user.email,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    res.status(201).json({ status: 'pending' });
  });

  app.post('/v1/profile', approved, async (req, res) => {
    const name = readName(req.body?.name);
    const avatar = normalizeAvatar(req.body?.avatar);
    const fields = { name, avatar, updatedAt: FieldValue.serverTimestamp() };
    const ref = members().doc(req.user.uid);
    if (req.admin && !req.member) {
      await ref.set({ ...fields, email: req.user.email }, { merge: true });
    } else {
      await ref.update(fields);
    }
    res.json({ name, avatar });
  });

  app.post('/v1/parent/students', async (req, res) => {
    if (!isParent(req.member)) throw fail(403, 'Approved parent membership required.');
    const { id, remove } = req.body ?? {};
    if (id !== undefined && !validId(id)) throw fail(400, 'Invalid student profile.');
    if (remove === true && !id) throw fail(400, 'Choose a student profile to remove.');
    const ref = members().doc(req.user.uid);
    const students = await db.runTransaction(async transaction => {
      const member = (await transaction.get(ref)).data();
      if (!isParent(member)) throw fail(403, 'Approved parent membership required.');
      const profiles = member.students ?? [];
      const index = profiles.findIndex(student => student.id === id);
      if (id && index === -1) throw fail(404, 'Student profile not found.');
      if (!id && profiles.length >= 10) throw fail(409, 'You can manage up to 10 student profiles.');
      if (remove === true) profiles.splice(index, 1);
      else {
        const student = { id: id || randomUUID(), name: readName(req.body?.name), avatar: normalizeAvatar(req.body?.avatar) };
        if (id) profiles[index] = student;
        else profiles.push(student);
      }
      transaction.update(ref, { students: profiles });
      return profiles;
    });
    res.json({ students });
  });

  app.get('/v1/admin/members', admin, async (_req, res) => {
    const snap = await members().where('status', 'in', ['pending', 'approved', 'rejected', 'suspended']).get();
    res.json(snap.docs.map(doc => {
      const { name, email, status, requestedRole, uploadConsent } = doc.data();
      return { id: doc.id, name, email, status, requestedRole, uploadConsent: uploadConsent === true };
    }));
  });

  app.post('/v1/admin/members/:id', admin, async (req, res) => {
    const { id } = req.params;
    const status = req.body?.status;
    if (!validId(id) || adminIds.has(id) || !['approved', 'rejected', 'suspended'].includes(status)) {
      throw fail(400, 'Invalid membership decision.');
    }
    const ref = members().doc(id);
    await db.runTransaction(async transaction => {
      const doc = await transaction.get(ref);
      if (!doc.exists || !doc.data().status) throw fail(404, 'Membership request not found.');
      transaction.update(ref, { status, reviewedBy: req.user.uid, reviewedAt: FieldValue.serverTimestamp() });
    });
    res.json({ ok: true });
  });

  app.post('/v1/admin/members/:id/consent', admin, async (req,res) => {
    if (!validId(req.params.id) || typeof req.body?.granted !== 'boolean') throw fail(400,'Invalid consent decision.');
    const ref = members().doc(req.params.id);
    await db.runTransaction(async tx => {
      const member = (await tx.get(ref)).data();
      if (member?.status !== 'approved' || member.requestedRole !== 'student') throw fail(400,'Approved student required.');
      tx.update(ref,{uploadConsent:req.body.granted,consentRecordedBy:req.user.uid,consentRecordedAt:FieldValue.serverTimestamp()});
    });
    res.json({ok:true});
  });
  async function visibleStudentClip(clip) {
    if (!studentMedia || clip?.testOnly !== false || !/^student\/[a-f0-9-]{36}\.mp4$/i.test(clip.key ?? '') || !validId(clip.uploadedBy)) return false;
    const owner = (await members().doc(clip.uploadedBy).get()).data();
    return owner?.status === 'approved' && owner.uploadConsent === true;
  }
  const canSee = async (req,clip) => clip?.testOnly === true ? testMedia && (req.admin || clip.status === 'approved') : await visibleStudentClip(clip);

  // Resolve current public-facing avatar and display name from the uploader's profile.
  // Cache each lookup within a request, not across requests, so profile edits appear on refresh.
  function clipSummarizer() {
    const owners = new Map();
    return async doc => {
      const clip = doc.data();
      const summary = testClipSummary(doc);
      if (validId(clip.uploadedBy)) {
        if (!owners.has(clip.uploadedBy)) owners.set(clip.uploadedBy, members().doc(clip.uploadedBy).get().then(snap => snap.data()));
        const owner = await owners.get(clip.uploadedBy);
        if (typeof owner?.name === 'string' && owner.name.trim()) summary.name = owner.name;
        summary.avatar = normalizeAvatar(owner?.avatar ?? clip.avatar);
      } else summary.avatar = normalizeAvatar(clip.avatar);
      return summary;
    };
  }
  app.get('/v1/feed', approved, async (req, res) => {
    if (r2Status !== 'connected' || !(studentMedia || testMedia)) return res.json([]);
    const snap = await clips().where('status', '==', 'approved').limit(50).get();
    const summarize = clipSummarizer();
    const summaries = await Promise.all(snap.docs.map(async doc => {
      if (!await canSee(req,doc.data())) return null;
      const saved = await doc.ref.collection('reactions').doc(req.user.uid).get();
      return { ...await summarize(doc), ...await clipStats(doc.ref,doc.data()), reaction: saved.data()?.value ?? null };
    }));
    res.json(summaries.filter(Boolean));
  });

  app.post('/v1/admin/test-clips', admin, media,
    express.raw({ type: 'video/mp4', limit: '12mb', inflate: false }), async (req, res) => {
      let metadata;
      try {
        metadata = JSON.parse(decodeURIComponent(req.get('X-NinjaClips-Upload') || ''));
      } catch {
        throw fail(400, 'Test clip details are required.');
      }
      const caption = typeof metadata?.caption === 'string' ? metadata.caption.trim() : '';
      const instrument = metadata?.instrument;
      if (!caption || caption.length > 100 || !instruments.includes(instrument) || metadata?.testOnly !== true) {
        throw fail(400, 'Enter a title and instrument, and confirm this is a test clip.');
      }
      const duration = await testVideoDuration(req.body);
      const key = `test/${randomUUID()}.mp4`;
      const ref = clips().doc();
      await ref.create({
        key, name: req.member?.name || 'Music Ninja', avatar: normalizeAvatar(req.member?.avatar), caption, instrument, category: 'Test clip', status: 'uploading',
        testOnly: true, duration, uploadedBy: req.user.uid, createdAt: FieldValue.serverTimestamp(),
      });
      try {
        await storage.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: req.body, ContentType: 'video/mp4', CacheControl: 'private, no-store',
        }), { abortSignal: AbortSignal.timeout(12000) });
        await ref.update({ status: 'pending' });
      } catch (error) {
        // A write response can be lost after Firestore has committed the review entry.
        const state = await ref.get().then(doc => doc.data()?.status).catch(() => undefined);
        if (state === 'uploading') {
          try {
            await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
              abortSignal: AbortSignal.timeout(3500),
            });
            await ref.delete();
          } catch {
            console.error('NinjaClips could not clean up an incomplete test upload.');
          }
        }
        if (state !== 'pending') throw error;
      }
      res.status(201).json({ id: ref.id, status: 'pending' });
    });

  app.post('/v1/student/clips', studentUpload,
    express.raw({ type: 'video/mp4', limit: '12mb', inflate: false }), async (req, res) => {
      let metadata;
      try {
        metadata = JSON.parse(decodeURIComponent(req.get('X-NinjaClips-Upload') || ''));
      } catch {
        throw fail(400, 'Test clip details are required.');
      }
      const caption = typeof metadata?.caption === 'string' ? metadata.caption.trim() : '';
      const instrument = metadata?.instrument;
      if (!caption || caption.length > 100 || !instruments.includes(instrument) || metadata?.ownPerformance !== true) {
        throw fail(400, 'Enter a title and instrument and confirm this is your own performance with no other people.');
      }
      const duration = await testVideoDuration(req.body);
      const key = `student/${randomUUID()}.mp4`;
      const ref = clips().doc();
      await ref.create({
        key, name: req.member.name, avatar: normalizeAvatar(req.member.avatar), caption, instrument, category: 'Student performance', status: 'uploading',
        testOnly: false, duration, uploadedBy: req.user.uid, createdAt: FieldValue.serverTimestamp(),
      });
      try {
        await storage.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: req.body, ContentType: 'video/mp4', CacheControl: 'private, no-store',
        }), { abortSignal: AbortSignal.timeout(12000) });
        await ref.update({ status: 'pending' });
      } catch (error) {
        // A write response can be lost after Firestore has committed the review entry.
        const state = await ref.get().then(doc => doc.data()?.status).catch(() => undefined);
        if (state === 'uploading') {
          try {
            await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
              abortSignal: AbortSignal.timeout(3500),
            });
            await ref.delete();
          } catch {
            console.error('NinjaClips could not clean up an incomplete test upload.');
          }
        }
        if (state !== 'pending') throw error;
      }
      res.status(201).json({ id: ref.id, status: 'pending' });
    });

  app.get('/v1/admin/clips', admin, async (_req, res) => {
    if ((!testMedia && !studentMedia) || r2Status !== 'connected') return res.json([]);
    const snap = await clips().where('status', '==', 'pending').limit(100).get();
    const summarize = clipSummarizer();
    const visible = await Promise.all(snap.docs.map(async doc => await canSee(_req,doc.data()) ? await summarize(doc) : null));
    res.json(visible.filter(Boolean));
  });

  async function getClip(id) {
    if (!validId(id)) throw fail(400, 'Invalid clip ID.');
    const ref = clips().doc(id);
    const clip = (await ref.get()).data();
    if (!clip || !((clip.testOnly === true && /^test\/[a-f0-9-]{36}\.mp4$/i.test(clip.key ?? '')) || (clip.testOnly === false && /^student\/[a-f0-9-]{36}\.mp4$/i.test(clip.key ?? '')))) {
      throw fail(404, 'Test clip unavailable.');
    }
    return { ref, clip };
  }

  app.post('/v1/admin/clips/:id', admin, async (req, res) => {
    const status = req.body?.status;
    if (!['approved', 'rejected'].includes(status)) throw fail(400, 'Invalid clip decision.');
    const { ref, clip } = await getClip(req.params.id);
    if (r2Status !== 'connected' || !await canSee(req,clip)) throw fail(404,'Clip unavailable.');
    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).data()?.status !== 'pending') throw fail(409, 'Clip already reviewed.');
      transaction.update(ref, { status, reviewedBy: req.user.uid, reviewedAt: FieldValue.serverTimestamp() });
    });
    res.json({ ok: true });
  });

  async function clipStats(ref, data) {
    const counts = await Promise.all(reactions.map(value => ref.collection('reactions').where('value','==',value).count().get()));
    return { reactionCounts: Object.fromEntries(reactions.map((value,i)=>[value,counts[i].data().count])), viewCount: Number(data.viewCount)||0 };
  }
  app.post('/v1/clips/:id/view', approved, async (req,res) => {
    const {ref,clip} = await getClip(req.params.id);
    if (r2Status !== 'connected' || !await canSee(req,clip) || clip.status !== 'approved') throw fail(404,'Clip unavailable.');
    const viewer = ref.collection('views').doc(req.user.uid);
    const viewCount = await db.runTransaction(async tx => {
      const [current,seen] = await Promise.all([tx.get(ref),tx.get(viewer)]);
      if (current.data()?.status !== 'approved') throw fail(404,'Clip unavailable.');
      const total = Number(current.data().viewCount)||0;
      if (seen.exists) return total;
      tx.create(viewer,{createdAt:FieldValue.serverTimestamp()});
      tx.update(ref,{viewCount:total+1});
      return total+1;
    });
    res.json({viewCount});
  });
  app.post('/v1/clips/:id/reaction', approved, async (req, res) => {
    const value = req.body?.value;
    if (value !== null && !reactions.includes(value)) throw fail(400, 'Invalid musical reaction.');
    const { ref, clip } = await getClip(req.params.id);
    if (r2Status !== 'connected' || !await canSee(req,clip)) throw fail(403,'Clip unavailable.');
    const reaction = ref.collection('reactions').doc(req.user.uid);
    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).data()?.status !== 'approved') throw fail(404, 'Test clip unavailable.');
      if (value === null) transaction.delete(reaction);
      else transaction.set(reaction, { value });
    });
    res.json({ value, ...await clipStats(ref,(await ref.get()).data()) });
  });

  app.get('/v1/clips/:id/play', approved, async (req, res) => {
    const { clip } = await getClip(req.params.id);
    if (r2Status !== 'connected' || !await canSee(req,clip)) throw fail(403,'Clip unavailable.');
    if (!(clip.status === 'approved' || (req.admin && clip.status === 'pending'))) throw fail(404, 'Test clip unavailable.');
    const url = await getSignedUrl(storage, new GetObjectCommand({
      Bucket: bucket, Key: clip.key, ResponseCacheControl: 'private, no-store',
    }), { expiresIn: 60 });
    res.json({ url, expiresIn: 60 });
  });

  app.delete('/v1/admin/clips/:id', admin, async (req, res) => {
    const { ref, clip } = await getClip(req.params.id);
    if (r2Status !== 'connected') throw fail(503,'Storage unavailable.');
    await ref.update({ status: 'deleting' });
    await storage.send(new DeleteObjectCommand({ Bucket: bucket, Key: clip.key }));
    await db.recursiveDelete(ref);
    res.json({ ok: true });
  });

  app.use((_req, _res, next) => next(fail(404, 'Route unavailable.')));
  app.use((error, _req, res, _next) => {
    const status = error.status >= 400 && error.status < 500 || error.status === 503 ? error.status : 500;
    if (status === 500) console.error('NinjaClips API request failed.');
    res.status(status).json({ error: status === 500 ? 'NinjaClips could not complete the request.' : error.message });
  });
  return app;
}

function testClipSummary(doc) {
  const { name, caption, instrument, category, status, avatar } = doc.data();
  return { id: doc.id, name, caption, instrument, category, status, avatar };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (env.FIREBASE_AUTH_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Emulator connections are disabled for the deployed NinjaClips server.');
  }
  createApi({
    ...firebaseServices(env),
    storage: createStorage(env),
    adminIds: new Set((env.NINJACLIPS_ADMIN_UIDS || '').split(',').map(uid => uid.trim()).filter(validId)),
    frontendOrigin: env.FRONTEND_ORIGIN,
    testMedia: env.ENABLE_TEST_MEDIA === 'true',
    studentMedia: env.ENABLE_STUDENT_MEDIA === 'true',
    probeFirebase: env.FIREBASE_USE_ADC === 'true' && Boolean(env.K_SERVICE),
  }).listen(Number(env.PORT) || 10000, '0.0.0.0');
}
