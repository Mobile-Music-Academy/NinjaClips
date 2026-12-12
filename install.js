// Keep installation independent of Firebase sign-in and CDN loading.
(()=>{
 const button=document.getElementById('install');
 const dialog=document.getElementById('install-dialog');
 if(!button||!dialog)return;
 const action=document.getElementById('install-confirm');
 const message=document.getElementById('install-description');
 const ios=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
 const android=/Android/.test(navigator.userAgent);
 const standalone=()=>window.matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
 const read=key=>{try{return localStorage.getItem(key)}catch{return null}};
 const write=(key,value)=>{try{localStorage.setItem(key,value)}catch{}};
 let deferred=null,shown=false,installed=standalone(),timer=null;
 const dismissedKey='ninjaclips-install-dismissed-at';
 function update(){
  button.hidden=false;
  const label=button.querySelector('span');if(label)label.textContent=standalone()||installed?'Installed':'Install';
  message.textContent=standalone()||installed?'NinjaClips is already installed on this device.':deferred
   ?'Keep your music a tap away. Install NinjaClips on your home screen.'
   :ios?'In Safari, tap Share, then Add to Home Screen.'
   :android?'In Chrome, tap the three-dot menu (⋮), then Add to Home screen, then Install.':'Open your browser menu and look for Install NinjaClips or Install this site as an app.';
  action.textContent=deferred&&!standalone()&&!installed?'Install':'Got it';
 }
 function open(){
  update();
  if(!dialog.open){dialog.showModal();shown=true}
 }
 function offer(){
  clearTimeout(timer);
  if(installed||standalone()||shown||(!deferred&&!android&&!ios))return;
  const last=Number(read(dismissedKey)||0);
  if(read('ninjaclips-installed')==='yes'||Date.now()-last<7*24*60*60*1000)return;
  if(document.hidden||document.querySelector('dialog[open]')||
    document.activeElement?.matches('input,textarea,select,[contenteditable="true"]')){
   timer=setTimeout(offer,3000);return;
  }
  open();
 }
 function dismiss(){
  write(dismissedKey,String(Date.now()));
  dialog.close();
 }
 button.addEventListener('click',open);
 document.addEventListener('click',event=>{if(event.target.closest('#profile-install'))open();});
 document.getElementById('install-later').addEventListener('click',dismiss);
 dialog.addEventListener('cancel',()=>write(dismissedKey,String(Date.now())));
 action.addEventListener('click',async()=>{
  if(!deferred||standalone()||installed){dismiss();return}
  const prompt=deferred;deferred=null;dialog.close();
  try{
   await prompt.prompt();
   const result=await prompt.userChoice;
   if(result.outcome==='accepted'){
    installed=true;write('ninjaclips-installed','yes');
   }else write(dismissedKey,String(Date.now()));
  }catch{
   // The browser may withdraw a prompt. Keep manual installation available.
   shown=false;update();open();
  }
  update();
 });
 window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();deferred=event;
  write('ninjaclips-installed','no');
  update();timer=setTimeout(offer,2000);
 });
 window.addEventListener('appinstalled',()=>{
  installed=true;deferred=null;clearTimeout(timer);
  write('ninjaclips-installed','yes');
  if(dialog.open)dialog.close();
  update();
 });
 update();timer=setTimeout(offer,3000);
})();
