// A browser accepting an install prompt is not proof that installation completed.
(()=>{
 const button=document.getElementById('install'), dialog=document.getElementById('install-dialog');
 const action=document.getElementById('install-confirm'), message=document.getElementById('install-description');
 if(!button||!dialog||!action||!message)return;
 const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 const android=/Android/.test(navigator.userAgent);
 let deferred=null;
 const instructions=()=>ios?'In Safari, tap Share, then Add to Home Screen.':android?'In Chrome, tap the three-dot menu (⋮), choose Add to Home screen or Install app, then confirm. Check your app drawer or home screen afterwards.':'Open your browser menu and choose Install NinjaClips or Install this site as an app.';
 function update(){
  button.hidden=false;
  button.querySelector('span').textContent='Install';
  message.textContent=deferred?'Install NinjaClips on your home screen.':instructions();
  action.textContent=deferred?'Install':'Got it';
 }
 function open(){update();if(!dialog.open)dialog.showModal();}
 button.addEventListener('click',open);
 document.addEventListener('click',e=>{if(e.target.closest('#profile-install'))open();});
 document.getElementById('install-later').addEventListener('click',()=>dialog.close());
 action.addEventListener('click',async()=>{
  if(!deferred){dialog.close();return;}
  const prompt=deferred;deferred=null;dialog.close();
  try{await prompt.prompt();await prompt.userChoice;}catch{open();}
  update();
 });
 window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;update();});
 window.addEventListener('appinstalled',()=>{deferred=null;if(dialog.open)dialog.close();update();});
 update();
})();
