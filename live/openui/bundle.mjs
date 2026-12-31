// Precompute the component schema. No framework, external requests or action interpreter.
import {createLibrary,defineComponent} from '@openuidev/lang-core';
import {z} from 'zod';
import {build} from 'esbuild';
import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const components = ['Delivery','Progress','Incidents','Fleet','Replay','Review'];
const lib=createLibrary({root:'Reply',components:[
  defineComponent({name:'Reply',description:'Ordered evidence blocks',props:z.object({items:z.array(z.any())})}),
  ...components.map(name=>defineComponent({name,description:name+' from a trusted local snapshot',props:z.object({ref:z.string()})}))
]});
const license=['@openuidev/lang-core','zod'].map(name=>name+'\n'+readFileSync('node_modules/'+name+'/LICENSE','utf8')).join('\n');
writeFileSync('OPENUI-LICENSE.txt',license);
const result=await build({
  stdin:{contents:"import {createStreamingParser} from '@openuidev/lang-core';export const create=()=>createStreamingParser("+JSON.stringify(lib.toJSONSchema())+",'Reply')",resolveDir:process.cwd()},
  write:false,platform:'browser',format:'iife',globalName:'OrangeBeeOpenUI',bundle:true,
  minify:true,target:'es2020',legalComments:'inline',metafile:true,
  banner:{js:'/*! @openuidev/lang-core 1.4.3 · https://github.com/thesysdev/openui\n'+license+'*/'}
});
const sources=Object.entries(Object.values(result.metafile.outputs)[0].inputs).filter(([,n])=>n.bytesInOutput>0);
if(sources.some(([key])=>key!=='<stdin>'&&!key.includes('lang-core/')&&!key.includes('/zod/')))throw Error('Unexpected runtime dependency: '+JSON.stringify(sources));
writeFileSync('parser.min.js',result.outputFiles[0].text.replace(/<\/script/gi,'<\\/script'));
console.log('OpenUI runtime bytes',result.outputFiles[0].contents.length);
