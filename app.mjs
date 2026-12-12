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
let tab = 'feed', reviewTab = 'users', filter = '', search = '', rows = [];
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

const backButton=document.querySelector('#app-back');
let routeEpoch=0,routeDepth=0;
const snapshot=()=>({tab,reviewTab,filter,search,avatarStudentId,draft:tab==='avatar'?draft:undefined});
function resetRoutes(){routeEpoch++;routeDepth=0;history.replaceState({nc:true,epoch:routeEpoch,depth:0,route:{tab:'feed',reviewTab:'users',filter:'',search:''}},'',location.href);}
function syncBack(){backButton.hidden=!(account?.admin||account?.member?.status==='approved')||(routeDepth===0&&tab==='feed');}
function navigate(next,nextReview=reviewTab){
 if(next===tab&&(next!=='admin'||nextReview===reviewTab))return;
 history.replaceState({nc:true,epoch:routeEpoch,depth:routeDepth,route:snapshot()},'',location.href);
 routeDepth++;
 history.pushState({nc:true,epoch:routeEpoch,depth:routeDepth,route:{tab:next,reviewTab:nextReview,filter:'',search:'',avatarStudentId:next==='avatar'?avatarStudentId:undefined,draft:next==='avatar'?draft:undefined}},'',location.href);
 reviewTab=nextReview;filter='';search='';status();void openTab(next);window.scrollTo(0,0);syncBack();
}
function goBack(){if(routeDepth>0)history.back();else if(tab!=='feed')void openTab('feed');}
backButton.addEventListener('click',goBack);
window.addEventListener('popstate',event=>{
 const state=event.state;if(!state?.nc||state.epoch!==routeEpoch||!(account?.admin||account?.member?.status==='approved'))return;
 const route=state.route;routeDepth=state.depth;reviewTab=route.reviewTab||'users';filter=route.filter||'';search=route.search||'';avatarStudentId=route.avatarStudentId;draft=route.draft;
 status();void openTab(route.tab==='admin'&&!account.admin?'feed':route.tab);window.scrollTo(0,0);syncBack();
});
function render() {
  stopFeed();
  const hasAccess = account?.admin || account?.member?.status === 'approved';
  nav.hidden = !hasAccess;
  syncBack();
  document.body.dataset.screen = !hasAccess ? 'auth' : tab;
  for (const button of nav.querySelectorAll('button')) {
    button.hidden = button.dataset.tab === 'admin' && !account?.admin;
    if (button.dataset.tab === (tab==='avatar'?'profile':tab)) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    button.classList.toggle('active', button.dataset.tab === (tab==='avatar'?'profile':tab));
  }

  if (loading) {
    root.innerHTML = '<section class="card">Connecting to NinjaClips…</section>';
  } else if (loadError) {
    root.innerHTML = `<section class="card"><h1>NinjaClips</h1><p>${escape(loadError)}</p>
      <div class="row"><button id="retry">Try again</button>${user ? '<button id="sign-out" class="secondary">Sign out</button>' : ''}</div></section>`;
  } else if (!user) {
    root.innerHTML = '<section class="card auth-card"><img class="auth-logo" src="mma.svg" alt="Mobile Music Academy"><div class="eyebrow">YOUR MUSIC COMMUNITY</div><h1>Welcome to NinjaClips</h1><p>Share your progress. Discover new music. Celebrate your fellow Ninjas.</p><button id="sign-in" class="google-signin"><span class="google-g" aria-hidden="true">G</span>Continue with Google</button><p class="privacy-note">Exclusive to MMA students, teachers and parents.</p></section>';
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
    root.innerHTML = `<section class="card profile-card"><div class="profile-cover"></div><div class="profile-identity"><button type="button" id="edit-avatar" class="avatar-trigger" aria-label="Edit your avatar" title="Edit your avatar"><img class="profile-avatar" src="${escape(avatarImage(avatar))}" alt="Ninja avatar"></button>
      <h1>${escape(name)}</h1><p class="muted">MMA ${escape(account?.member?.requestedRole || (account?.admin ? "administrator" : "member"))}</p></div>
      <form id="profile-form"><label>Display name<input name="name" maxlength="30" required value="${escape(name)}"></label><button>Save name</button></form>
      <div class="profile-app-actions"><button type="button" id="profile-install" class="secondary">Install NinjaClips</button><button id="sign-out" class="secondary">Sign out</button></div></section>` + studentProfiles();
  } else if (tab === 'upload') {
    root.innerHTML = '<section class="feed-heading"><div class="eyebrow">SHARE YOUR MUSIC</div><h1>Upload a clip</h1><p>Submit a performance for review.</p></section>' + (account?.admin ? testUploadForm() : account?.studentUploadsEnabled ? studentUploadForm() : '<section class="card empty feed-empty"><h2>Uploads are not open yet</h2><p>Ask MMA to record guardian consent and enable your student upload permission.</p></section>');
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
      <button type="button" class="avatar-trigger student-avatar-trigger" data-student-avatar="${escape(student.id)}" aria-label="Edit student avatar" title="Edit student avatar"><img class="avatar" src="${escape(avatarImage(student.avatar))}" alt="Student avatar"></button>
      <label>Ninja display name<input name="name" maxlength="30" required value="${escape(student.name)}"></label>
      <div class="row"><button>Save name</button>
      
      <button type="button" class="danger" data-remove-student="${escape(student.id)}">Remove</button></div>
    </form>`).join('')}
    ${(member.students?.length ?? 0) < 10 ? `<form class="student-form"><label>New student’s Ninja display name
      <input name="name" maxlength="30" required></label><button>Add student profile</button></form>` : ''}</section>`;
}

const reactionIcons = ['👏','★','↗','♫'];
const formatCount = n => new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(Number(n)||0);
const formatViews = n => n == null ? 'Views unavailable' : formatCount(n)+' '+(Number(n)===1?'view':'views');
function reactionSummary(counts) {
  if(!counts) return '<span>Reactions unavailable</span>';
  const values = reactions.filter(r=>Number(counts[r])>0);
  const total = values.reduce((n,r)=>n+Number(counts[r]),0);
  return '<span class="reaction-icons">'+values.map(r=>'<span title="'+r+': '+Number(counts[r])+'">'+reactionIcons[reactions.indexOf(r)]+'</span>').join('')+'</span><span>'+formatCount(total)+' '+(total===1?'reaction':'reactions')+'</span>';
}
function recordView(video, card, id) {
  let sent=false, pending=false;
  video.addEventListener('timeupdate',async()=>{
    if(sent||pending||video.currentTime<Math.min(3,Number.isFinite(video.duration)?video.duration*.8:3)||video.paused||document.hidden||!card.isConnected) return;
    pending=true;
    try {
      const result=await api('/v1/clips/'+encodeURIComponent(id)+'/view',{});
      if(result.viewCount==null)return;
      sent=true;
      const item=rows.find(r=>r.id===id);if(item)item.viewCount=result.viewCount;
      const label=card.querySelector('[data-view-count]');if(label)label.textContent=formatViews(result.viewCount);
    }catch{sent=true;}finally{pending=false;}
  });
}
function clipCard(clip, review) {
  const id = escape(clip.id);
  const symbols = ['👏','★','↗','♫'];
  const avatar = '<img src="'+escape(avatarImage(normalizeAvatar(clip.avatar)))+'" alt="Profile avatar">';
  return `<article class="clip ${review?'review-clip':'social-clip'}">
    <div class="video-slot"><button data-play="${id}" class="play-video" aria-label="Play clip"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg><span>Play video</span></button></div>
    <div class="clip-info"><div class="creator"><div class="creator-avatar">${avatar}</div><div><strong>${escape(clip.name)}</strong><div class="clip-tags"><span>${escape(clip.instrument)}</span><span>${escape(clip.category)}</span></div></div></div>
    <p class="clip-caption">${escape(clip.caption)}</p>${review ? `<div class="row review-actions"><button data-clip="${id}" data-decision="approved">Approve</button><button class="danger" data-clip="${id}" data-decision="rejected">Reject</button></div>` :
    `<div class="social-stats"><span class="reaction-summary">${reactionSummary(clip.reactionCounts)}</span><span data-view-count>${formatViews(clip.viewCount)}</span></div><div class="reaction-bar social-actions"><button type="button" data-reaction-picker aria-expanded="false" class="reaction-trigger"><span aria-hidden="true">${clip.reaction ? symbols[reactions.indexOf(clip.reaction)] : '♡'}</span><small>${escape(clip.reaction || 'React')}</small></button><div class="reaction-picker" hidden>${reactions.map((value,i)=>`<button data-reaction="${value}" data-reaction-clip="${id}" aria-pressed="${clip.reaction === value}" title="${value}"><span aria-hidden="true">${symbols[i]}</span><small>${value}</small></button>`).join('')}</div></div>`}</div></article>`;
}

function renderFeed() {
  stopFeed();
  const explore = tab === 'explore';
  const query = search.trim().toLowerCase();
  const visible = rows.filter(clip => !explore || ((!filter || clip.instrument === filter) && (!query || [clip.name,clip.caption,clip.instrument,clip.category].some(value=>String(value??'').toLowerCase().includes(query)))));
  root.innerHTML = (explore ? `<section class="feed-heading"><div class="eyebrow">DISCOVER MUSIC</div><h1>Explore</h1><label>Search clips<input id="clip-search" type="search" placeholder="Search by name, song or instrument" value="${escape(search)}" autocomplete="off"></label><label>Instrument<select id="filter"><option value="">All instruments</option>${explorerInstruments.map(value => `<option>${value}</option>`).join('')}</select></label></section>` : '<section class="feed-heading"><div class="eyebrow">MMA COMMUNITY</div><h1>Community feed</h1><p>Music, progress and performances.</p></section>') +
    (visible.length ? '<div class="feed-list">'+visible.map(clip => clipCard(clip, false)).join('')+'</div>' : '<section class="card empty feed-empty"><div class="empty-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="m10 8 6 4-6 4z"/></svg></div><h2>No clips to show</h2><p>Try a different search or instrument, or check back for new approved performances.</p></section>');
  if (explore) document.querySelector('#filter').value = filter;
  else if (visible.length) startFeed();
}

// Only the visible feed clip holds a playback URL or loads video data.
let feedObserver, feedSession = 0, activeCard, feedMuted = true, feedVideo;
function stopFeed() {
  feedSession++;
  feedObserver?.disconnect();
  feedObserver = undefined;
  if (feedVideo) { feedVideo.pause(); feedVideo.removeAttribute('src'); feedVideo.load(); feedVideo = undefined; }
  activeCard = undefined;
  document.body.classList.remove('immersive-feed');
}
function startFeed() {
  const list = root.querySelector('.feed-list');
  if (!list) return;
  document.body.classList.add('immersive-feed');
  const cards = [...list.querySelectorAll('.social-clip')];
  const ratios = new Map();
  for (const card of cards) {
    const button = card.querySelector('[data-play]');
    card.dataset.feedId = button.dataset.play;
    card.querySelector('.video-slot').innerHTML = '<div class="feed-placeholder">Swipe to explore</div>';
    card.insertAdjacentHTML('beforeend','<div class="feed-tools"><button type="button" data-feed-toggle aria-label="Pause video">Ⅱ</button><button type="button" data-feed-sound aria-label="Turn sound on">Sound off</button></div>');
  }
  async function activate(card) {
    if (!card || card === activeCard || tab !== 'feed' || document.hidden) return;
    const seq = ++feedSession;
    if (feedVideo) { feedVideo.pause(); feedVideo.removeAttribute('src'); feedVideo.load(); feedVideo.remove(); feedVideo = undefined; }
    if (activeCard) activeCard.querySelector('.video-slot').innerHTML = '<div class="feed-placeholder">Swipe to explore</div>';
    activeCard = card;
    const slot = card.querySelector('.video-slot');
    slot.textContent = 'Loading video…';
    try {
      const data = await api('/v1/clips/' + encodeURIComponent(card.dataset.feedId) + '/play');
      if (seq !== feedSession || !card.isConnected || tab !== 'feed') return;
      const video = document.createElement('video');
      video.playsInline = true; video.loop = true; video.muted = feedMuted; video.preload = 'auto';
      video.setAttribute('playsinline',''); video.src = data.url;
      feedVideo = video;
      slot.replaceChildren(video);
      recordView(video,card,card.dataset.feedId);
      const toggle = card.querySelector('[data-feed-toggle]');
      const sound = card.querySelector('[data-feed-sound]');
      const sync = () => { toggle.textContent = video.paused ? '▶' : 'Ⅱ'; toggle.setAttribute('aria-label',video.paused?'Play video':'Pause video'); sound.textContent = video.muted?'Sound off':'Sound on'; sound.setAttribute('aria-label',video.muted?'Turn sound on':'Mute sound'); };
      video.addEventListener('play',sync); video.addEventListener('pause',sync);
      video.addEventListener('error',() => { if(seq===feedSession){slot.textContent='Video unavailable. Tap to retry.'; activeCard=undefined;} });
      slot.onclick = () => { if (!feedVideo || activeCard !== card) { void activate(card); return; } if(video.paused) void video.play().catch(()=>{}); else video.pause(); };
      sync();
      if (!document.hidden) await video.play().catch(async()=>{ if(seq!==feedSession)return; video.muted=true; feedMuted=true; sync(); await video.play().catch(()=>{}); });
    } catch { if(seq===feedSession){slot.textContent='Video unavailable. Tap to retry.';activeCard=undefined;slot.onclick=()=>void activate(card);} }
  }
  feedObserver = new IntersectionObserver(entries => {
    for(const entry of entries) ratios.set(entry.target,entry.intersectionRatio);
    const best = cards.reduce((a,b)=>(ratios.get(b)||0)>(ratios.get(a)||0)?b:a,cards[0]);
    if((ratios.get(best)||0)>=0.55) void activate(best);
    else if(feedVideo) feedVideo.pause();
  },{root:list,threshold:[0,.25,.55,.75,1]});
  cards.forEach(card=>feedObserver.observe(card));
  list.scrollTop=0;
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) feedVideo?.pause();
  else if(tab==='feed' && activeCard && feedVideo) void feedVideo.play().catch(()=>{});
});

function studentUploadForm() {
  return '<section class="card"><h2>Share your performance</h2><p>MP4 (H.264), up to 60 seconds and 12 MB. Every clip requires MMA review before publication.</p><form id="student-upload"><label>Caption<input name="caption" maxlength="100" required></label><label>Instrument<select name="instrument">'+explorerInstruments.map(value=>'<option>'+value+'</option>').join('')+'</select></label><label>Video<input type="file" name="video" accept="video/mp4,.mp4" required></label><label><input type="checkbox" required> This is my own performance and contains no other people or personal contact details.</label><button>Submit for review</button></form></section>';
}
function testUploadForm() {
  if (!account?.testUploadsEnabled) {
    return `<section class="card"><h2>Upload a test clip</h2>
      <p>Test uploads are unavailable until the API connects to private R2 storage. Use Refresh to check again.</p>
      <div class="row"><button type="button" disabled>Upload for review</button><button type="button" id="refresh" class="secondary">Refresh</button></div></section>`;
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
          ${{ approved: 'Approve', rejected: 'Reject', suspended: 'Suspend' }[decision]}</button>`).join('')}</div>${member.status === 'approved' && member.requestedRole === 'student' ? `<p>Upload consent: ${member.uploadConsent ? 'Recorded' : 'Not recorded'}</p><button data-consent="${escape(member.id)}" data-granted="${!member.uploadConsent}" class="secondary">${member.uploadConsent ? 'Withdraw upload consent' : 'Record verified guardian consent'}</button>` : ''}</section>`;
    }).join('') || '<section class="card">No membership requests yet.</section>'
    : (rows.map(clip => clipCard(clip, true)).join('') ||
      '<section class="card">No test clips awaiting review.</section>'));
}

async function openTab(nextTab) {
  stopFeed();
  const version = ++viewVersion;
  tab = nextTab;
  rows = [];
  if (tab === 'avatar' || tab === 'profile' || tab === 'upload') return render();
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
      resetRoutes();
      filter = ''; search = '';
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
  if(tab==='avatar')goBack();else{tab='profile';render();}
  status('Profile saved.');
}

async function saveStudent(payload) {
  const currentAccount = account;
  const { students } = await api('/v1/parent/students', payload);
  if (currentAccount !== account) return;
  account.member.students = students;
  if(tab==='avatar')goBack();else{tab='profile';render();}
  status(payload.remove ? 'Student profile removed.' : 'Student profile saved.');
}

nav.addEventListener('click', event => {
  const button = event.target.closest('[data-tab]');
  if (!button || busy) return;
  navigate(button.dataset.tab);
});
root.addEventListener('input', event => {
  if(event.target.id !== 'clip-search') return;
  search=event.target.value;
  const position=event.target.selectionStart;
  renderFeed();
  const input=document.querySelector('#clip-search'); input?.focus();
  try{input.setSelectionRange(position,position);}catch{}
});
root.addEventListener('change', event => {
  if (event.target.id !== 'filter') return;
  filter = event.target.value;
  renderFeed();
});
root.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.type === 'submit' && button.form || busy) return;
  if (button.id === 'profile-install') return;
  if (button.hasAttribute('data-reaction-picker')) { const picker=button.nextElementSibling; const opening=picker.hidden; root.querySelectorAll('.reaction-picker').forEach(p=>{p.hidden=true;p.previousElementSibling.setAttribute('aria-expanded','false');}); picker.hidden=!opening;button.setAttribute('aria-expanded',String(opening));return; }
  if (button.dataset.consent) { void run(button,async()=>{const granted=button.dataset.granted==='true'; if(granted && !window.confirm('Confirm that MMA has independently verified and recorded the guardian’s permission for this student to upload and share videos within MMA.')) return; await api('/v1/admin/members/'+encodeURIComponent(button.dataset.consent)+'/consent',{granted}); await openTab('admin');}); return; }
  if (button.hasAttribute('data-feed-toggle')) { if(feedVideo && button.closest('.clip')===activeCard) { if(feedVideo.paused) void feedVideo.play().catch(()=>{}); else feedVideo.pause(); } return; }
  if (button.hasAttribute('data-feed-sound')) { if(feedVideo && button.closest('.clip')===activeCard) { feedMuted=!feedVideo.muted; feedVideo.muted=feedMuted; button.textContent=feedMuted?'Sound off':'Sound on'; button.setAttribute('aria-label',feedMuted?'Turn sound on':'Mute sound'); if(feedVideo.paused) void feedVideo.play().catch(()=>{}); } return; }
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
      navigate('avatar');
    } else if (studentAvatar) {
      avatarStudentId = studentAvatar;
      draft = normalizeAvatar(account.member.students.find(student => student.id === studentAvatar)?.avatar);
      navigate('avatar');
    } else if (removeStudent) {
      if (window.confirm('Remove this student profile?')) await saveStudent({ id: removeStudent, remove: true });
    } else if (button.id === 'avatar-back') goBack();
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
      navigate('admin',review);
    } else if (member || clip) {
      await api(`/v1/admin/${member ? 'members' : 'clips'}/${encodeURIComponent(member || clip)}`, { status: decision });
      await openTab('admin');
    } else if (reactionClip) {
      const item = rows.find(row => row.id === reactionClip);
      const { value, reactionCounts, viewCount } = await api('/v1/clips/' + encodeURIComponent(reactionClip) + '/reaction', {
        value: item.reaction === reaction ? null : reaction,
      });
      item.reaction = value;
      item.reactionCounts = reactionCounts || item.reactionCounts;
      const card = button.closest('.clip');
      card.querySelector('.reaction-summary').innerHTML = reactionSummary(item.reactionCounts);
      if(viewCount !== undefined) { item.viewCount=viewCount; card.querySelector('[data-view-count]').textContent=formatViews(viewCount); }
      const picker=button.closest('.reaction-picker');
      const trigger=picker.previousElementSibling;
      trigger.querySelector('span').textContent=value?reactionIcons[reactions.indexOf(value)]:'♡';
      trigger.querySelector('small').textContent=value||'React';
      picker.hidden=true;trigger.setAttribute('aria-expanded','false');
      for (const control of button.parentElement.querySelectorAll('[data-reaction]')) {
        const selected = control.dataset.reaction === value;
        control.setAttribute('aria-pressed', selected);
        const label = control.querySelector('small');
        if (label) label.textContent = control.dataset.reaction;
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
      const card=button.closest('.social-clip');
      button.replaceWith(video);
      if(card) recordView(video,card,play);
      for (const other of root.querySelectorAll('video')) if (other !== video) other.pause();
      video.addEventListener('play', () => { for (const other of root.querySelectorAll('video')) if (other !== video) other.pause(); });
      void video.play().catch(() => {});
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
    } else if (form.id === 'student-upload') {
      const video=fields.get('video');
      if(!video?.size || video.size>12*1024*1024) throw new Error('Choose an MP4 up to 12 MB.');
      await api('/v1/student/clips',video,{caption:fields.get('caption'),instrument:fields.get('instrument'),ownPerformance:true});
      form.reset(); status('Clip submitted for MMA review.');
    } else if (form.id === 'test-upload') {
      const video = fields.get('video');
      if (!video?.size || video.size > 12 * 1024 * 1024) throw new Error('Choose an MP4 up to 12 MB.');
      await api('/v1/admin/test-clips', video, {
        caption: fields.get('caption'), instrument: fields.get('instrument'), testOnly: true,
      });
      reviewTab = 'clips';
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
