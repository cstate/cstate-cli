// Offline example: emits a draft for a human/CI review, without running a model or command.
import {parseArgs} from 'node:util';
const {values}=parseArgs({options:{type:{type:'string',default:'agent-run'},title:{type:'string',default:'Nightly documentation review'}}});
const kinds=['incident','experiment','release-note','changelog','roadmap','eval-report','agent-run','decision','research-note'];if(!kinds.includes(values.type))throw Error('Choose a supported v7 record kind.');
console.log(JSON.stringify({recordType:values.type,title:values.title,date:new Date().toISOString(),body:'Draft prepared locally for review. Replace this with checked public findings.',affected:[],...(values.type==='incident'?{severity:'notice'}:{state:['experiment','roadmap'].includes(values.type)?'active':'completed',severity:'none'}),pin:false},null,2));
