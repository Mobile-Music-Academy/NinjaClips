import { normalizeAvatar, randomAvatar, avatarImage, avatarStudioView } from './avatar-studio.mjs';

const apiRoot = 'https://ninjaclips-api-luz6n6cshq-bq.a.run.app';
const root = document.querySelector('#view');
const nav = document.querySelector('#nav');
const message = document.querySelector('#message');
const explorerInstruments = ['Piano', 'Drums', 'Guitar', 'Bass', 'Ukulele', 'Marimba', 'Singing', 'Other'];
const accountTypes = ['student', 'teacher', 'parent'];
const reactions = ['Bravo', 'Great Job', 'Great Progress', 'Ninja Skills'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const titleCase = value => value[0].toUpperCase() + value.slice(1);

let firebase, user, account, draft, avatarStudentId;
let tab = 'feed', reviewTab = 'users', filter = '', rows = [];
let loading = true, busy = false, viewVersion = 0, loadError = '';

function status(text = '') {
  message.textContent = text;
  message.hidden = !text;
}

async function api(path, payload, uploadDetails) {
  const headers = new Headers();
  if (path.startsWith('/v1/')) {
    if (!user) throw new Error('Sign in to continue.');
    headers.set('Authorization', 'Bearer ' + await user.getIdToken());
  }
  const isVideo = payload instanceof File;
  if (payload !== undefined) headers.set('Content-Type', isVideo ? 'video/mp4' : 'application/json');
  if (isVideo) headers.set('X-NinjaClips-Upload', encodeURIComponent(JSON.stringify(uploadDetails)));
  const response = await fetch(apiRoot + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers,
    body: isVideo || payload === undefined ? payload : JSON.stringify(payload),
    cache: 'no-store',
    signal: AbortSignal.timeout(25000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'NinjaClips could not complete the request.');
  return data;
}

function profile() {
  return { name: account?.member?.name || 'Music Ninja', avatar: normalizeAvatar(account?.member?.avatar) };
}

function render() {
  const hasAccess = account?.admin || account?.member?.status === 'approved';
  nav.hidden = !hasAccess;
  for (const button of nav.querySelectorAll('button')) {
    button.hidden = button.dataset.tab === 'admin' && !account?.admin;
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    button.classList.toggle('active', button.dataset.tab === tab);
  }

  if (loading) {
    root.innerHTML = '<section class="card">Connecting to NinjaClips…</section>';
  } else if (loadError) {
    root.innerHTML = `<section class="card"><h1>NinjaClips</h1><p>${escape(loadError)}</p>
      <div class="row"><button id="retry">Try again</button>${user ? '<button id="sign-out" class="secondary">Sign out</button>' : ''}</div></section>`;
  } else if (!user) {
    root.innerHTML = '<section class="card"><h1>Sign in to NinjaClips</h1><p>For Mobile Music Academy students, teachers and parents.</p><button id="sign-in">Continue with Google</button></section>';
  } else if (!hasAccess) {
    const state = account?.member?.status;
    const stateMessage = {
      pending: 'Your request is awaiting review by Mobile Music Academy.',
      rejected: 'Your request was declined. Contact Mobile Music Academy if you think this was a mistake.',
      suspended: 'Your access is suspended. Contact Mobile Music Academy for help.',
    }[state] || 'Contact Mobile Music Academy to check your membership.';
    root.innerHTML = `<section class="card"><h1>MMA membership</h1>
      ${state ? `<p>${escape(stateMessage)}</p><button id="refresh">Refresh status</button>` : `<form id="membership">
        <label>Ninja display name<input name="name" maxlength="30" autocomplete="nickname" required></label>
        <label>I’m signing up as<select name="role" required><option value="">Choose a membership type</option>
          ${accountTypes.map(role => `<option value="${role}">${titleCase(role)}</option>`).join('')}</select></label>
        <button>Request approval</button></form>`}
      <p><button id="sign-out" class="secondary">Sign out</button></p></section>`;
  } else if (tab === 'avatar') {
    root.innerHTML = avatarStudioView(draft).replace('Your avatar is saved to your NinjaTrax profile.', 'Your avatar is saved to your NinjaClips profile.');
  } else if (tab === 'profile') {
    const { name, avatar } = profile();
    root.innerHTML = `<section class="card"><h1>Profile</h1>
      <img class="profile-avatar" src="${escape(avatarImage(avatar))}" alt="Ninja avatar">
      <p><button id="edit-avatar">Edit avatar</button></p>
      <form id="profile-form"><label>Display name<input name="name" maxlength="30" required value="${escape(name)}"></label><button>Save name</button></form>
      <p><button id="sign-out" class="secondary">Sign out</button></p></section>` + studentProfiles();
  } else if (tab === 'admin') {
    renderReview();
  } else {
    renderFeed();
  }
}

function studentProfiles() {
  const member = account?.member;
  if (member?.status !== 'approved' || member.requestedRole !== 'parent') return '';
  return `<section class="card"><h2>Student profiles</h2>${(member.students ?? []).map(student => `
    <form class="student-form" data-student="${escape(student.id)}">
      <img class="avatar" src="${escape(avatarImage(student.avatar))}" alt="">
      <label>Ninja display name<input name="name" maxlength="30" required value="${escape(student.name)}"></label>
      <div class="row"><button>Save name</button>
      <button type="button" class="secondary" data-student-avatar="${escape(student.id)}">Edit avatar</button>
      <button type="button" class="danger" data-remove-student="${escape(student.id)}">Remove</button></div>
    </form>`).join('')}
    ${(member.students?.length ?? 0) < 10 ? `<form class="student-form"><label>New student’s Ninja display name
      <input name="name" maxlength="30" required></label><button>Add student profile</button></form>` : ''}</section>`;
}

function clipCard(clip, review) {
  const id = escape(clip.id);
  return `<article class="clip"><div class="video-slot"><button data-play="${id}">Load video</button></div>
    <p><strong>${escape(clip.name)}</strong> · ${escape(clip.instrument)} · ${escape(clip.category)}</p>
    <p>${escape(clip.caption)}</p>${review ? `<div class="row">
    <button data-clip="${id}" data-decision="approved">Approve</button>
    <button class="danger" data-clip="${id}" data-decision="rejected">Reject</button></div>` :
    `<div class="row">${reactions.map(value => `<button data-reaction="${value}" data-reaction-clip="${id}"
      aria-pressed="${clip.reaction === value}">${value}${clip.reaction === value ? ' ✓' : ''}</button>`).join('')}</div>`}</article>`;
}

function renderFeed() {
  const explore = tab === 'explore';
  const visible = rows.filter(clip => !explore || !filter || clip.instrument === filter);
  root.innerHTML = (explore ? `<section class="card"><h1>Explore</h1><label>Instrument<select id="filter">
    <option value="">All instruments</option>${explorerInstruments.map(value => `<option>${value}</option>`).join('')}</select></label></section>` : '') +
    (visible.map(clip => clipCard(clip, false)).join('') || '<section class="card empty"><h1>No clips to show</h1><p>Student uploads are currently closed.</p></section>');
  if (explore) document.querySelector('#filter').value = filter;
}

function testUploadForm() {
  if (!account?.testUploadsEnabled) {
    return `<section class="card"><h2>Upload a test clip</h2>
      <p>Test uploads are unavailable until the API connects to private R2 storage. Use Refresh to check again.</p>
      <button type="button" disabled>Upload for review</button></section>`;
  }
  return `<section class="card"><h2>Upload a test clip</h2>
    <p>Use a test clip with no student footage or identifying details. MP4 (H.264), up to 60 seconds and 12 MB.</p>
    <form id="test-upload">
      <label>Title<input name="caption" maxlength="100" required></label>
      <label>Instrument<select name="instrument">${explorerInstruments.map(value => `<option>${value}</option>`).join('')}</select></label>
      <label>Video<input type="file" name="video" accept="video/mp4,.mp4" required></label>
      <div class="row">
        <label><input type="checkbox" required> This clip contains no student footage.</label>
        <button>Upload for review</button>
      </div>
    </form></section>`;
}

function renderReview() {
  const reviewingUsers = reviewTab === 'users';
  const heading = `<section class="card"><h1>Review</h1><div class="row">
    <button data-review="users" aria-pressed="${reviewingUsers}" class="${reviewingUsers ? 'primary' : 'secondary'}">User Review</button>
    <button data-review="clips" aria-pressed="${!reviewingUsers}" class="${!reviewingUsers ? 'primary' : 'secondary'}">Clip Review</button>
    <button id="refresh" class="secondary">Refresh</button></div></section>`;
  root.innerHTML = heading + (reviewingUsers
    ? rows.map(member => {
      const decisions = member.status === 'approved' ? ['suspended'] : member.status === 'pending'
        ? ['approved', 'rejected'] : ['approved'];
      return `<section class="card"><h2>${escape(member.name)}</h2><p>${escape(member.email)} ·
        ${escape(member.requestedRole || 'Membership')} · ${escape(member.status)}</p><div class="row">
        ${decisions.map(decision => `<button class="${decision === 'approved' ? 'primary' : 'danger'}"
          data-member="${escape(member.id)}" data-decision="${decision}">
          ${{ approved: 'Approve', rejected: 'Reject', suspended: 'Suspend' }[decision]}</button>`).join('')}</div></section>`;
    }).join('') || '<section class="card">No membership requests yet.</section>'
    : testUploadForm() + (rows.map(clip => clipCard(clip, true)).join('') ||
      '<section class="card">No test clips awaiting review.</section>'));
}

async function openTab(nextTab) {
  const version = ++viewVersion;
  tab = nextTab;
  rows = [];
  if (tab === 'avatar' || tab === 'profile') return render();
  root.innerHTML = '<section class="card" role="status">Loading…</section>';
  const path = tab === 'admin' ? (reviewTab === 'users' ? '/v1/admin/members' : '/v1/admin/clips') : '/v1/feed';
  try {
    const data = await api(path);
    if (version === viewVersion) rows = data;
  } catch (error) {
    if (version === viewVersion) status(error.message);
  }
  if (version === viewVersion) render();
}

async function refreshAccount(currentUser = user) {
  const version = ++viewVersion;
  account = undefined;
  loadError = '';
  status();
  loading = Boolean(currentUser);
  render();
  if (!currentUser) return;
  try {
    const result = await api('/v1/me');
    if (version !== viewVersion) return;
    account = result;
    loading = false;
    if (account.admin || account.member?.status === 'approved') {
      await openTab(tab === 'admin' && !account.admin ? 'feed' : tab);
    } else render();
  } catch (error) {
    if (version !== viewVersion) return;
    loading = false;
    loadError = error.message;
    render();
  }
}

async function connect() {
  loading = true;
  loadError = '';
  render();
  try {
    const config = await api('/auth/config');
    const [appSdk, authSdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/12.10.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/12.10.0/firebase-auth.js'),
    ]);
    const auth = authSdk.getAuth(appSdk.initializeApp(config));
    await authSdk.setPersistence(auth, authSdk.browserSessionPersistence);
    firebase = {
      login: () => authSdk.signInWithPopup(auth, new authSdk.GoogleAuthProvider()),
      logout: () => authSdk.signOut(auth),
    };
    authSdk.onAuthStateChanged(auth, currentUser => {
      user = currentUser;
      tab = 'feed';
      filter = '';
      rows = [];
      draft = undefined;
      avatarStudentId = undefined;
      void refreshAccount(currentUser);
    });
  } catch (error) {
    loading = false;
    loadError = error.message;
    render();
  }
}

async function run(button, action) {
  if (busy) return;
  busy = true;
  if (button) button.disabled = true;
  status();
  try {
    await action();
  } catch (error) {
    const authMessages = {
      'auth/unauthorized-domain': 'Google sign-in has not been authorised for this website.',
      'auth/operation-not-allowed': 'Google sign-in is awaiting configuration.',
      'auth/popup-blocked': 'Allow pop-ups for NinjaClips and try again.',
      'auth/popup-closed-by-user': 'Google sign-in was closed. You can try again.',
    };
    status(authMessages[error.code] || (error.code?.startsWith('auth/') ? 'Google sign-in could not finish. Try again.' : error.message));
  } finally {
    busy = false;
    if (button) button.disabled = false;
  }
}

async function saveProfile(updates) {
  const currentAccount = account;
  const updated = await api('/v1/profile', { ...profile(), ...updates });
  if (currentAccount !== account) return;
  account.member = { ...account.member, ...updated };
  tab = 'profile';
  render();
  status('Profile saved.');
}

async function saveStudent(payload) {
  const currentAccount = account;
  const { students } = await api('/v1/parent/students', payload);
  if (currentAccount !== account) return;
  account.member.students = students;
  tab = 'profile';
  render();
  status(payload.remove ? 'Student profile removed.' : 'Student profile saved.');
}

nav.addEventListener('click', event => {
  const button = event.target.closest('[data-tab]');
  if (!button || busy) return;
  filter = '';
  status();
  void openTab(button.dataset.tab);
  window.scrollTo(0, 0);
});
root.addEventListener('change', event => {
  if (event.target.id !== 'filter') return;
  filter = event.target.value;
  renderFeed();
});
root.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.type === 'submit' && button.form || busy) return;
  const { review, member, clip, decision, play, reaction, reactionClip,
    avatarKey, avatarValue, studentAvatar, removeStudent } = button.dataset;
  void run(button, async () => {
    if (button.id === 'sign-in') await firebase.login();
    else if (button.id === 'sign-out') await firebase.logout();
    else if (button.id === 'retry') await (user ? refreshAccount() : connect());
    else if (button.id === 'refresh') {
      if (tab === 'admin' && reviewTab === 'users') await openTab(tab);
      else await refreshAccount();
    }
    else if (button.id === 'edit-avatar') {
      avatarStudentId = undefined;
      draft = profile().avatar;
      await openTab('avatar');
    } else if (studentAvatar) {
      avatarStudentId = studentAvatar;
      draft = normalizeAvatar(account.member.students.find(student => student.id === studentAvatar)?.avatar);
      await openTab('avatar');
    } else if (removeStudent) {
      if (window.confirm('Remove this student profile?')) await saveStudent({ id: removeStudent, remove: true });
    } else if (button.id === 'avatar-back') await openTab('profile');
    else if (button.id === 'avatar-save') {
      if (avatarStudentId) {
        const student = account.member.students.find(student => student.id === avatarStudentId);
        await saveStudent({ ...student, avatar: draft });
      } else await saveProfile({ avatar: draft });
    }
    else if (button.id === 'avatar-random' || button.id === 'avatar-reset' || avatarKey) {
      if (button.id === 'avatar-random') draft = randomAvatar();
      else if (button.id === 'avatar-reset') draft = normalizeAvatar(null);
      else draft = normalizeAvatar({ ...draft, [avatarKey]: avatarValue });
      render();
    } else if (review) {
      reviewTab = review;
      await openTab('admin');
    } else if (member || clip) {
      await api(`/v1/admin/${member ? 'members' : 'clips'}/${encodeURIComponent(member || clip)}`, { status: decision });
      await openTab('admin');
    } else if (reactionClip) {
      const item = rows.find(row => row.id === reactionClip);
      const { value } = await api('/v1/clips/' + encodeURIComponent(reactionClip) + '/reaction', {
        value: item.reaction === reaction ? null : reaction,
      });
      item.reaction = value;
      for (const control of button.parentElement.querySelectorAll('[data-reaction]')) {
        const selected = control.dataset.reaction === value;
        control.setAttribute('aria-pressed', selected);
        control.textContent = control.dataset.reaction + (selected ? ' ✓' : '');
      }
    } else if (play) {
      const data = await api('/v1/clips/' + encodeURIComponent(play) + '/play');
      const video = document.createElement('video');
      video.controls = true;
      video.playsInline = true;
      video.src = data.url;
      video.addEventListener('error', () => {
        video.replaceWith(button);
        status('The video link could not load. Try loading the video again.');
      }, { once: true });
      button.replaceWith(video);
    }
  });
});
root.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const fields = new FormData(form);
  void run(form.querySelector('button'), async () => {
    if (form.id === 'membership') {
      await api('/v1/membership', { name: fields.get('name'), role: fields.get('role') });
      await refreshAccount();
    } else if (form.id === 'test-upload') {
      const video = fields.get('video');
      if (!video?.size || video.size > 12 * 1024 * 1024) throw new Error('Choose an MP4 up to 12 MB.');
      await api('/v1/admin/test-clips', video, {
        caption: fields.get('caption'), instrument: fields.get('instrument'), testOnly: true,
      });
      await openTab('admin');
      status('Test clip uploaded for review.');
    } else if (form.id === 'profile-form') await saveProfile({ name: fields.get('name') });
    else if (form.classList.contains('student-form')) {
      const student = account.member.students?.find(item => item.id === form.dataset.student);
      await saveStudent({ ...student, name: fields.get('name') });
    }
  });
});

void connect();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
