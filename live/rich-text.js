// Small text-only subset. No HTML, images, external links or executable instructions.
function obFormat(text){
 const fragment=document.createDocumentFragment();
 const lines=text.replace(/\r\n?/g,'\n').split('\n');
 const create=tag=>document.createElement(tag);
 function inline(host,value){
  let start=0;
  for(const m of value.matchAll(/(\*\*[^*\n]{1,512}\*\*|\x60[^\x60\n]{1,512}\x60)/g)){
   const offset=m[0][0]==='*'?2:1;
   const word=create(offset===2?'strong':'code');
   word.textContent=m[0].slice(offset,-offset);host.append(value.slice(start,m.index),word);start=m.index+m[0].length
  }
  host.append(value.slice(start))
 }
 const cells=line=>line.trim().replace(/^\||\|$/g,'').split('|').slice(0,20).map(c=>c.trim());
 let list=null;
 for(let i=0;i<lines.length;i++){
  const line=lines[i].trim();
  if(!line){list=null;continue}
  if(/^[-*]{3,}$/.test(line)){list=null;fragment.append(create('hr'));continue}
  const match=line.match(/^([-*+]|\d{1,3}[.)、])\s+(.+)$/);
  if(match){
   const tag=/^\d/.test(match[1])?'ol':'ul';
   if(list?.localName!==tag){list=create(tag);if(tag==='ol')list.start=parseInt(match[1]);fragment.append(list)}
   const item=create('li');inline(item,match[2]);list.append(item);continue
  }
  list=null;
  if(line.startsWith('\x60\x60\x60')){
   const code=create('pre'),body=[];
   while(++i<lines.length&&!lines[i].trim().startsWith('\x60\x60\x60'))body.push(lines[i]);
   code.textContent=body.join('\n');fragment.append(code);continue
  }
  if(line.includes('|')&&lines[i+1]?.includes('|')&&cells(lines[i+1]).every(c=>/^:?-{2,}:?$/.test(c))){
   const wrap=create('div'),table=create('table');wrap.className='obTable';
   const row=(s,tag)=>{const tr=create('tr');for(const c of cells(s)){const td=create(tag);inline(td,c);tr.append(td)}table.append(tr)};
   row(line,'th');i++;
   while(i+1<lines.length&&lines[i+1].includes('|'))row(lines[++i],'td');
   wrap.append(table);fragment.append(wrap);continue
  }
  const p=create(/^#{1,6} /.test(line)?'h3':/^> /.test(line)?'blockquote':'p');
  inline(p,line.replace(/^(?:#{1,6}|>) /,''));fragment.append(p)
 }
 return fragment
}
