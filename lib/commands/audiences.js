import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import yaml from 'js-yaml';import {parse} from 'csv-parse/sync';import {stringify} from 'csv-stringify/sync';import {runHugoCommand} from '../hugo.js';
const inside=(parent,child)=>child===parent||child.startsWith(parent+path.sep);
export async function audienceBuild(options){
 const site=fs.realpathSync(options.site || process.cwd()),destination=path.resolve(options.output),spec=yaml.load(fs.readFileSync(options.config,'utf8'));
 if(!spec?.audiences||typeof spec.audiences!=='object'||Array.isArray(spec.audiences))throw new Error('Configure named audiences.');
 if(inside(site,destination))throw new Error('Audience output must be outside the source site.');
 if(fs.existsSync(destination)&&fs.readdirSync(destination).length)throw new Error('Audience output must be empty. Existing builds are never overwritten.');
 const sourceConfig=['hugo.yaml','hugo.yml','config.yaml','config.yml','hugo.json','config.json'].find(f=>fs.existsSync(path.join(site,f)));
 if(!sourceConfig||fs.existsSync(path.join(site,'config')))throw new Error('Audience builds require one YAML/JSON site config; merge Hugo config directories first.');
 const names=Object.keys(spec.audiences);if(!names.length||names.some(n=>!(/^[a-z][a-z0-9-]{0,39}$/).test(n)))throw new Error('Audience names must be lowercase slugs.');
 const includes=(value,name)=>{if(value===undefined)return true;if(!Array.isArray(value)||value.some(v=>!names.includes(v)))throw new Error('audiences must be an array of configured names.');return value.includes(name);};
 fs.mkdirSync(destination,{recursive:true});const report=[];
 for(const name of names){const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cstate-audience-'));try{
  fs.cpSync(site,temp,{recursive:true,verbatimSymlinks:true,filter:p=>{const relative=path.relative(site,p),parts=relative.split(path.sep);return !parts.some(n=>['.git','node_modules','.monitorbot','.env'].includes(n)||n.startsWith('.env.'))&&!(parts.length===1&&['public','resources'].includes(parts[0]));}});
  const config=yaml.load(fs.readFileSync(path.join(temp,sourceConfig),'utf8'));const allSystems=config.params?.systems || [];const hidden=new Set(allSystems.filter(s=>!includes(s.audiences,name)).map(s=>s.name));
  for(const ext of ['json','yaml','yml']){const f=path.join(temp,'data/monitorbot/components.'+ext);if(fs.existsSync(f)){const data=yaml.load(fs.readFileSync(f,'utf8'));for(const s of data?.systems || [])if(!includes(s.audiences,name))hidden.add(s.name);}}
  const filter=value=>{if(value instanceof Date)return value.toISOString();if(Array.isArray(value))return value.filter(v=>!v||typeof v!=='object'||includes(v.audiences,name)&&!(Array.isArray(v.affected)&&v.affected.some(a=>hidden.has(a)))).map(filter);if(value&&typeof value==='object'){const out={};for(const [k,v]of Object.entries(value))if(k!=='audiences')out[k]=filter(v);return out;}return value;};
  const walk=(dir,action)=>{if(!fs.existsSync(dir))return;for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,entry.name);if(entry.isSymbolicLink())throw new Error('Audience content/data/assets must not contain symlinks: '+f);if(!fs.existsSync(f))continue;if(entry.isDirectory())walk(f,action);else action(f);}};
  let removed=0;
  walk(path.join(temp,'content'),f=>{if(!/\.(md|markdown|html)$/i.test(f))return;const raw=fs.readFileSync(f,'utf8'),m=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);if(!m)throw new Error('Audience content requires YAML/JSON frontmatter: '+f);const front=yaml.load(m[1]);if(!includes(front?.audiences,name)||front?.affected?.some(a=>hidden.has(a))){if(['index.md','_index.md','index.html','_index.html'].includes(path.basename(f)))fs.rmSync(path.dirname(f),{recursive:true,force:true});else fs.unlinkSync(f);removed++;}else fs.writeFileSync(f,'---\n'+yaml.dump(filter(front))+'---\n'+raw.slice(m[0].length));});
  for(const folder of ['data'])walk(path.join(temp,folder),f=>{if(/\.(json|ya?ml)$/.test(f)){const data=filter(yaml.load(fs.readFileSync(f,'utf8')));fs.writeFileSync(f,f.endsWith('.json')?JSON.stringify(data,null,2):yaml.dump(data));}else throw new Error('Convert audience data files to JSON/YAML before building: '+f);});
  const csv=path.join(temp,'assets/metrics.csv');if(fs.existsSync(csv)){const rows=parse(fs.readFileSync(csv,'utf8'),{columns:true,skip_empty_lines:true});const selected=rows.filter(r=>includes(r.audiences?r.audiences.split('|'):undefined,name));for(const r of selected)delete r.audiences;fs.writeFileSync(csv,selected.length?stringify(selected,{header:true}):'id,title,unit,public,at,value\n');}
  for(const item of spec.assets || []){const target=path.resolve(temp,item.path);if(!inside(temp,target)||target===temp||!['static','assets'].includes(item.path.split('/')[0]))throw new Error('Asset rules must target a relative static/ or assets/ path.');if(!includes(item.audiences,name))fs.rmSync(target,{recursive:true,force:true});}
  const selected=filter(config);for(const [key,value] of Object.entries(spec.audiences[name] || {})){if(!['baseURL','title'].includes(key))throw new Error('Audience overrides support baseURL and title only.');selected[key]=value;}fs.writeFileSync(path.join(temp,sourceConfig),yaml.dump(selected));
  const args=['--source',temp,'--destination',path.join(destination,name),'--config',path.join(temp,sourceConfig)];
  if(options.themeRoot){const theme=fs.realpathSync(options.themeRoot);args.push('--themesDir',path.dirname(theme),'--theme',path.basename(theme));}
  await runHugoCommand(null,args,{env:{...process.env,HUGO_ENVIRONMENT:'production'}});report.push({audience:name,output:path.join(destination,name),removedRecords:removed});
 }finally{fs.rmSync(temp,{recursive:true,force:true});}}
 console.log(JSON.stringify({builds:report},null,2));return report;
}
