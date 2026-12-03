const https=require('https');
function get(u){return new Promise(r=>{const t=Date.now();https.get(u,{headers:{'User-Agent':'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'}},res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>r({s:res.statusCode,h:res.headers,b:d,ms:Date.now()-t}));}).on('error',e=>r({s:0,b:'',err:e.message,ms:0}));});}
function vis(h){h=h.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<head[\s\S]*?<\/head>/i,' ');return h.replace(/<[^>]+>/g,' ').replace(/&[a-z#0-9]+;/gi,' ').replace(/\s+/g,' ').trim();}
(async()=>{
  const sm=await get('https://guideon.om/sitemap.xml');
  const urls=[...sm.b.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]);
  const bad=[];const thin=[];const slow=[];const noindex=[];const nocanon=[];
  let i=0;
  for(const u of urls){
    const r=await get(u); i++;
    if(r.s!==200){bad.push(`${r.s} ${u}`);continue;}
    const t=vis(r.b);
    if(/noindex/i.test(r.b.match(/<meta[^>]*robots[^>]*>/i)||'')) noindex.push(u);
    if(!/rel="canonical"/i.test(r.b)) nocanon.push(u);
    if(t.length<900) thin.push(`${t.length} ${u}`);
    if(r.ms>2500) slow.push(`${r.ms}ms ${u}`);
    if(/Loading|جارٍ تحميل|not found|تعذّر العثور/i.test(t.slice(0,160))) thin.push(`SKEL ${u}`);
  }
  console.log('checked',i);
  console.log('\n--- non-200 ---'); bad.slice(0,25).forEach(x=>console.log(x)); console.log('count',bad.length);
  console.log('\n--- thin/skeleton ---'); thin.slice(0,30).forEach(x=>console.log(x)); console.log('count',thin.length);
  console.log('\n--- slow >2.5s ---'); slow.slice(0,15).forEach(x=>console.log(x)); console.log('count',slow.length);
  console.log('\n--- noindex in sitemap (should be 0) ---', noindex.length); noindex.slice(0,10).forEach(x=>console.log(x));
  console.log('\n--- missing canonical ---', nocanon.length); nocanon.slice(0,10).forEach(x=>console.log(x));
})();
