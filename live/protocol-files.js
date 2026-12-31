
// Normalise a single table at a time. Keep row numbers for traceability, and
// never infer station, FC or address base just from a plausible register value.
const obProtocolFiles=(()=>{
 const extensions=['pdf','docx','xlsx','csv','tsv','txt','md','json','log'];
 const labels={id:'测点 ID',name:'名称',address:'寄存器',offset:'零基偏移',type:'类型',order:'字节序',unit:'单位',scale:'倍率',bias:'偏置',semantic:'用途',min:'下限',max:'上限',raw:'原始字节',expected:'参照值',tolerance:'允许偏差',ignore:'忽略此列'};
 const clean=s=>String(s??'').trim(),key=s=>clean(s).toLowerCase().replace(/[\s_.·\-()（）]/g,'');
 const one=(s,m)=>{const a=key(s);for(const [name,list] of Object.entries(m))if(list.includes(a))return name;return ''};
 const protocol=s=>one(s,{'modbus-tcp':['modbustcp','modbustcp/ip','modbustcpip','modbus/tcp'],'modbus-rtu':['modbusrtu','modbusrtu485','modbusrturs485','modbus/rtu'],'tcp-frame':['tcpframe','tcp定长帧','定长帧','定长报文','tcp定长报文','tcpfixedframe']});
 const fc=s=>{const m=clean(s).match(/^(?:FC\s*)?(?:0x)?0?([1-4])h?(?:\s+(?:读取?|read\b)[^0-9]*)?$/i);return m?m[1]:''};
 const base=s=>one(s,{offset:['零基','0基','0','从0开始','offset','zerobased','0based','0base','零基偏移','零基地址','从0起','地址0基'],one:['1','从1起','从1开始','one','onebased','1based','1base','一基','1基','地址1基'],reference:['reference','五位参考地址','五位参考','参考地址','五位地址','40001起']});
 const groupNames={name:['设备','设备名称','仪表名称','设备名','devicename','name'],protocol:['协议','协议类型','通信协议','通讯协议','protocol'],endpoint:['连接地址','设备地址ip','endpoint','ip:port'],station:['站号','从站地址','从站号','station','slaveid','unitid'],function:['功能码','读取功能码','只读功能码','function','fc','functioncode'],addressing:['地址基准','地址规则','地址起点','addressing','base'],period_ms:['周期ms','采集周期ms','periodms'],header:['header','帧头','帧头hex','固定帧头'],checksum:['checksum','校验类型','校验','校验方式','校验码'],baud:['波特率','baud'],parity:['奇偶校验','parity'],stop_bits:['停止位','stopbits']};
 function value(k,s){
    const v=clean(s);
    if(!v)return '';
    if(k==='protocol'){
      const name=protocol(v);
      if(!name&&!/^modbus$/i.test(v))throw Error('暂不支持自动生成「'+v.slice(0,46)+'」。请使用 Modbus 表或 TCP 定长帧，其他协议可从设备模板添加。');
      return name
    }
    if(k==='function'){if(!fc(v))throw Error('不支持功能码 '+v.slice(0,24)+'，请仅保留只读 FC01 至 FC04。');return fc(v)}
    if(k==='addressing'){if(!base(v))throw Error('地址基准“'+v.slice(0,24)+'”不明确，请改成零基偏移、从 1 起或五位参考地址。');return base(v)}
    if(k==='checksum'){
      const q=one(v,{auto:['auto','自动','自动识别'],xor8:['xor','xor8','异或','异或校验'],sum8:['sum8','求和','累加和','sum'],none:['无','none','无校验']});
      if(!q)throw Error('定长帧暂不支持该校验方式。可使用 XOR8、SUM8 或明确无校验的报文。');return q
    }
    if(k==='station'&&(!/^\d{1,3}$/.test(v)||+v<1||+v>255))throw Error('站号应为 1 至 255，无法使用广播地址。');
    if(k==='period_ms'&&!/^\d{1,5}$/.test(v))throw Error('请用整数毫秒填写采集周期。');
    if(k==='parity')return one(v,{none:['none','n','无','无校验'],odd:['odd','o','奇','奇校验'],even:['even','e','偶','偶校验']})||'';
    return v
 }
 function set(meta,k,v){
    if(!k||v==null||v==='')return;
    const s=value(k,v);if(!s)return;
    if(meta[k]&&meta[k]!==s)throw Error((groupNames[k]?.[0]||k)+'有多个不同的值，请分组或分表上传。');
    meta[k]=s
 }
 function split(line){
    if(line.includes('\t'))return line.split('\t').map(clean);
    const s=line.trim();
    if(s.includes('|'))return s.replace(/^\||\|$/g,'').split('|').map(clean);
    if(s.includes(',')||s.includes('，')||s.includes(';')){
        const sep=s.includes(',')?',':s.includes('，')?'，':';';
        const fields=[];let quoted=false,part='';
        for(let i=0;i<s.length;i++){
            const c=s[i];
            if(c==='"'&&quoted&&s[i+1]==='"'){part+='"';i++;continue}
            if(c==='"'){quoted=!quoted;continue}
            if(!quoted&&c===sep){fields.push(part.trim());part=''}else part+=c
        }
        if(quoted)throw Error('表格有未闭合的引号，请把每个测点和读数放在同一行。');
        fields.push(part.trim());return fields
    }
    return s.split(/\s+/)
 }
 function metadata(s,m){
   const raw=s.trim().replace(/^(?:[#>*]+\s*)/,'').replace(/\*\*/g,'');
   if(!raw)return false;
   // Handbooks often put the connection and addressing details in one line.
   // Parse only explicit labels. Do not derive FC, station or base from a number.
   if(/[：:=]/.test(raw)){
      const labels=[...raw.matchAll(/(?:^|[\s·|,;，；])([^\s:：=,;，；|]{1,18})\s*[:：=]\s*/g)]
            .filter(x=>one(x[1],groupNames));
      if(labels.length>1&&labels[0].index===0){
         for(let i=0;i<labels.length;i++){
           const label=labels[i],end=labels[i+1]?.index??raw.length;
           set(m,one(label[1],groupNames),raw.slice(label.index+label[0].length,end).trim().replace(/[;,，；。|·]+$/,''))
         }
         return true
      }
   }
   const hit=raw.match(/^([^:：=\t]{1,20})\s*[:：=\t]\s*(.+)$/);
   if(hit){
     const k=one(hit[1],groupNames);
     if(k&&!hit[2].includes('\t')){set(m,k,hit[2]);return true}
   }
   if(/[，,|;]/.test(raw)){
     const parts=split(raw);
     if(parts.length===2&&one(parts[0],groupNames)){set(m,one(parts[0],groupNames),parts[1]);return true}
   }
   const spaced=raw.match(/^(功能码|站号|地址基准|协议|protocol|fc|station)\s+(.+)$/i);
   if(spaced){set(m,one(spaced[1],groupNames),spaced[2]);return true}
   if(protocol(raw)){set(m,'protocol',raw);return true}
   if(/^FC0?[1-4]$/i.test(raw)){set(m,'function',raw);return true}
   return false
 }
 const addr=/^(?:register(?:no|address)?|reg(?:no|address)?|address|addr|offset|五位参考地址|参考地址|寄存器(?:编号|地址|偏移)?|地址(?:0基|1基|十进制|偏移)?|偏移(?:量|地址)?|零基(?:地址|偏移)|起始地址)$/i;
 const isAddress=k=>addr.test(k)||addr.test(k.replace(/(?:hex|十六进制)$/,''));
 const tableLabel=k=>isAddress(k)||/^(?:id|name|type|tagid|pointname|signal|format|unit|register|parameter|datatype|description|byteorder|order|scale|multiplier|数据类型|类型|参数|参数名|参数名称|单位|测点|名称|变量名|测点名称|字节序|倍率|字序|原始字节|用途|量纲|测点id|寄存器名称|信号|数据格式)$/.test(k);
 function isHeader(row){
    const keys=row.map(key);return keys.length>=2&&keys.filter(tableLabel).length>=2&&
       (keys.some(isAddress)||keys.filter(tableLabel).length>=3)
 }
 function table(meta,header,data,source,at){
    const m={...meta},head=header.slice();
    while(!head.at(-1)&&head.length)head.pop();
    if(!data.length)throw Error('第 '+at+' 行是表头，请补充至少一行寄存器数据。');
    if(data.length>125)throw Error('单个采集组最多 125 项，请按站号或读取区间拆表。');
    if(head.length>20||head.some(s=>!s.trim()))throw Error('第 '+at+' 行需 2 至 20 个非空列名。请去掉空列或拆分表格。');
    for(const [i,h] of head.entries()){
        const v=key(h);
        if(['offset','零基偏移','零基地址','地址0基'].includes(v.replace(/(?:hex|十六进制)$/,'')))set(m,'addressing','offset');
        if(['五位参考地址','参考地址','地址1基'].includes(v))set(m,'addressing',v);
        const k=one(h,groupNames);
        if(['function','station','protocol','addressing','period_ms','endpoint'].includes(k)||v==='设备名称'){
            for(const r of data)set(m,k,r.parts[i]);
        }
    }
    if(m.protocol==='tcp-frame')throw Error('检测到寄存器表和 TCP 定长帧两种定义，请拆成独立文件。');
    const body=data.map(({parts,line})=>{
        while(parts.length>head.length&&!parts.at(-1))parts.pop();
        if(parts.length!==head.length)throw Error('第 '+line+' 行有 '+parts.length+' 列，表头有 '+head.length+' 列。请检查空白单元格或修正提取原文。');
        return parts.join('\t')
    });
    return {kind:'modbus',meta:m,where:source,at,manual:[head.join('\t'),...body].join('\n'),lines:data.map(r=>r.line)}
 }
 // Retain every source row and never include gaps in a read. The collector
 // enforces 64 KiB of profile data and at most 32 explicit segments per group.
 // Reserve room for IDs, defaults, segment metadata and connection settings.
 function registerGroups(points){
    const encoder=new TextEncoder(),groups=[];
    let batch=[],bytes=0,segments=0,end=-1,width=0;
    for(const p of [...points].sort((a,b)=>a.offset-b.offset)){
       const length=['u32','i32','f32'].includes(p.type)?2:1;
       const cost=encoder.encode(JSON.stringify(p)).length+80;
       let gap=end!==p.offset||width+length>125;
       if(batch.length&&(bytes+cost>54*1024||gap&&segments>=32||batch.length>=125)){
          groups.push(batch);batch=[];bytes=0;segments=0;gap=true
       }
       if(gap){segments++;width=0}
       end=p.offset+length;width+=length;batch.push(p);bytes+=cost
    }
    if(batch.length)groups.push(batch);
    return groups
 }
 function frameShape(o,s){
    const meta={};for(const k of Object.keys(groupNames))set(meta,k,o[k]);
    if(meta.protocol&&meta.protocol!=='tcp-frame')throw Error('协议名称与定长帧样本不一致。');
    meta.protocol='tcp-frame';
    let defs=o.definitions??o.fields??o.points, samples=o.samples;
    const val=x=>{if(x!==null&&typeof x==='object'||/[\n\r,，|]/.test(String(x??'')))throw Error('定长帧的字段名称和单位中不能含逗号或换行。');return clean(x)};
    if(Array.isArray(defs)&&(defs.length>32||defs.some(f=>!f||typeof f!=='string'&&(typeof f!=='object'||Array.isArray(f)))))throw Error('请按示例提供定长字段定义。');
    if(Array.isArray(samples)&&(samples.length>40||samples.some(r=>!r||typeof r!=='string'&&(typeof r!=='object'||Array.isArray(r)||!Array.isArray(r.expected??r.values)))))throw Error('需要 3 至 40 帧原始字节与对应读数。');
    if(Array.isArray(defs))defs=defs.map(f=>typeof f==='string'?f:[f.name,f.type??f.kind,f.unit,f.offset,f.order,f.scale].map(val).join(',')).join('\n');
    if(Array.isArray(samples))samples=samples.map(r=>typeof r==='string'?r:[r.raw,Array.isArray(r.expected??r.values)?(r.expected??r.values).join(','):''].join(' | ')).join('\n');
    return {kind:'frame',meta,definitions:clean(defs),samples:clean(samples),where:s,at:1}
 }
 function jsonFile(s,source){
    let o;try{o=JSON.parse(s)}catch{throw Error('协议 JSON 格式有误，请检查括号、双引号和逗号。')}
    if(!o||typeof o!=='object')throw Error('协议 JSON 需要对象或寄存器数组。');
    if(o.schema==='orangebee.edge/v2')throw Error('这是完整工程，请用下方“我有橙蜂工程文件”核对版本差异。');
    if(Array.isArray(o))o={points:o};
    if(o.profile?.protocol==='tcp-frame')throw Error('这是调试记录，验收时需使用独立读数。请上传原协议或“导出协议文件”保存的 JSON。');
    if(protocol(o.protocol)==='tcp-frame'||o.definitions||o.fields||o.header||o.samples&&!o.points&&!o.registers)return [frameShape(o,source)];
    const rows=o.points||o.registers;
    if(!Array.isArray(rows)||!rows.length||rows.some(r=>!r||Array.isArray(r)||typeof r!=='object'))throw Error('JSON 缺少 points、registers 或定长帧字段表。');
    const meta={};for(const k of Object.keys(groupNames))set(meta,k,o[k]);
    if(rows.length>125)throw Error('单表上限 125 项，请拆成多个采集组。');
    const fields=[...new Set(rows.flatMap(r=>Object.keys(r)))];
    if(fields.some(k=>/[\t\r\n]/.test(k)))throw Error('JSON 列名必须为单行。');
    if(fields.includes('address')&&fields.includes('offset'))throw Error('地址和偏移同时出现，请仅保留一列并标明地址基准。');
    return [table(meta,fields,rows.map((r,i)=>({line:i+2,parts:fields.map(k=>{
        const x=r[k];if((x!=null&&typeof x==='object')||/[\r\n\t]/.test(String(x??'')))throw Error('寄存器第 '+(i+1)+' 项需要单行字段。');
        return clean(x)
    })})),source+' · 数据行',1)]
 }

 function inspect(body,source,format){
    const doc=body.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    if(doc.length>1048576)throw Error('提取原文超过 1 MiB，请截取协议章节。');
    if(!doc.trim())throw Error('没有提取到可读的表格。请改用文字版手册或 CSV。');
    if(format==='json'||/^\s*(?:\{|\[\s*\{)/.test(doc))return jsonFile(doc,source);
    const sections=[],alerts=[];let meta={},rows=[],header,at=0;
    const finish=where=>{
       if(header&&rows.length){
          try{sections.push(table(meta,header,rows,where,at))}
          catch(e){alerts.push(where+' · '+e.message)}
       }else if(header)alerts.push(where+' · 第 '+at+' 行缺少数据');
       rows=[];header=null;at=0
    };
    let group='',defs=[],frames=[];
    for(const [page,content]of doc.split('\f').entries()){
       const where=source+(format==='pdf'?' · 第 '+(page+1)+' 页':'');
       for(const [index,line] of content.split('\n').entries()){
           const n=index+1,s=line.trim();
           if(!s)continue;
           if(line.length>16384)throw Error('第 '+n+' 行过长，请检查表格分隔符。');
           if(/^(\|\s*)?:?[-]{2,}[:| \t-]*$/u.test(s))continue;
           const block=key(s.replace(/^[#【[\s]+|[:：\]】]+$/g,''));
           if(['字段','定义','字段定义','字段表','fields','definitions','样本','样本帧','样本报文','原始报文','报文样本','samples','frames'].includes(block)){
               finish(where);group=/^(?:字段|定义|fields|definitions)/.test(block)?'fields':'samples';continue
           }
           if(!group&&!header&&/[：:=]/.test(s)&&metadata(line,meta))continue;
           if(!group&&isHeader(split(line))){
               finish(where);header=split(line);at=n;continue
           }
           if(!header&&!group&&metadata(line,meta))continue;
           if(group==='fields'){
               const cells=split(line);
               if(!/^(?:名称|字段名|字段名称|name)$/i.test(cells[0]))defs.push(cells.join(','));
               continue
           }
           if(group==='samples'||/^(?:[0-9a-f]{2}\s*){2,}\|/i.test(s)){
               if(!/^(?:原始|报文|hex|raw)/i.test(s))frames.push(s.replace(/\t/,' | ').replace(/\t/g,','));
               continue
           }
           if(header){
               const parts=split(line);
               if(parts.length===1&&/^(?:0x[\da-f]+|\d+)$/i.test(s))throw Error(where+' · 第 '+n+' 行只读到数字，无法还原完整测点，请修正原文。');
               if(parts.length===1||(/^#{1,6}\s|^(?:注[意释]?|说明|备注|页码|来源|版本)[：:]/.test(s)&&parts.length!==header.length)){
                  finish(where);if(/[：:=]/.test(s))metadata(line,meta);continue
               }
               if(rows.length>=125)throw Error('单张表最多 125 项，请按站号或读取区间拆表。');
               if(parts.length<header.length&&format==='xlsx')while(parts.length<header.length)parts.push('');
               rows.push({parts,line:n})
           }
       }
       finish(where)
    }
    if(group||frames.length||defs.length||meta.protocol==='tcp-frame'||meta.header){
       if(sections.length)throw Error('定长报文和寄存器表混在一起，请仅保留其中一个协议再试。');
       return [frameShape({...meta,definitions:defs.join('\n'),samples:frames.join('\n')},source)]
    }
    if(!sections.length&&alerts.length)throw Error(alerts[0]);
    if(!sections.length)throw Error('未找到寄存器表或定长报文。可在提取原文里保留表头和数据，或按示例补充字段与样本。');
    if(sections.length>64)throw Error('检测到超过 64 张表，请按设备拆分手册。');
    for(const entry of sections)entry.alerts=alerts;
    return sections
 }
 // PDF.js emits text fragments, not rows. Merge adjacent pieces of a word,
 // but preserve physical cell boundaries and page numbers.
 function pdfRows(items){
    const parts=items.filter(t=>t.str&&t.str.trim()&&t.transform&&t.height>0).map(t=>({
       x:t.transform[4],y:t.transform[5],w:t.width,h:t.height,word:t.str.trim().replace(/[\t\n\r]/g,' ')
    })).sort((a,b)=>b.y-a.y||a.x-b.x);
    let row;const lines=[];
    for(const t of parts){
       if(!row||Math.abs(row.y-t.y)>Math.max(1.5,Math.min(row.h,t.h)*0.31)){row={y:t.y,h:t.h,parts:[]};lines.push(row)}
       row.parts.push(t)
    }
    return lines.map(l=>{
       let x=-Infinity,words=[];
       for(const t of l.parts.sort((a,b)=>a.x-b.x)){
          const gap=t.x-x;
          if(gap>t.h*0.68||!words.length)words.push(t.word);
          else words[words.length-1]+=(gap>t.h*0.17?' ':'')+t.word;
          x=Math.max(x,t.x+t.w)
       }
       return words.join('\t')
    }).join('\n')
 }
 async function pdf(file,signal,step){
    const js=await import('/pdf.min.mjs');
    if(signal.aborted)throw Error('已取消');
    js.GlobalWorkerOptions.workerSrc='/pdf.worker.min.mjs';
    const raw=await file.arrayBuffer();
    if(!new TextDecoder().decode(raw.slice(0,1024)).includes('%PDF-'))throw Error('文件头与 PDF 不符，请确认文件类型。');
    const task=js.getDocument({data:new Uint8Array(raw),isEvalSupported:false,useWorkerFetch:false,isOffscreenCanvasSupported:false,disableFontFace:true,useSystemFonts:false,useWasm:false,stopAtErrors:true,disableAutoFetch:true,enableXfa:false,maxImageSize:0,verbosity:0});
    let destroyed=false;
    const stop=()=>{if(!destroyed){destroyed=true;task.destroy().catch(()=>{})}};
    let timeout;
    const cancel=new Promise((_,reject)=>{
       const abort=()=>{reject(Error('已取消读取'));stop()};
       if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
       timeout=setTimeout(()=>{reject(Error('PDF 读取超时，请只上传包含协议表的页面。'));stop()},35000)
    });
    const run=async()=>{
       const book=await task.promise;
       if(book.numPages>120)throw Error('PDF 超过 120 页，请先截取协议章节。');
       const pages=[];let count=0;
       for(let i=1;i<=book.numPages;i++){
          if(destroyed||signal.aborted)throw Error('已取消读取');
          step('正在读取 PDF 第 '+i+' / '+book.numPages+' 页');
          const page=await book.getPage(i);
          const content=await page.getTextContent();
          if(content.items.length>30000)throw Error('第 '+i+' 页文本过多，请另存为表格。');
          const text=pdfRows(content.items);
          count+=text.length;page.cleanup();
          if(count>600000)throw Error('PDF 内容过多，请截取协议章节。');
          pages.push(text)
       }
       if(!pages.some(s=>s.trim()))throw Error('PDF 没有可提取的文字。扫描件请先转为可搜索的 PDF 或表格。');
       return {text:pages.join('\f'),sheets:[],encoding:'PDF · '+pages.length+' 页'}
    };
    try{return await Promise.race([run(),cancel])}
    catch(e){
       if(e.name==='PasswordException')throw Error('文件已加密，请使用获授权的未加密副本。');
       if(e.name!=='Error')throw Error('PDF 无法提取文字，请导出文字版、Word 表格或 CSV。');
       throw e
    }finally{clearTimeout(timeout);stop()}
 }
 const sampleTable=['设备名称：液压检测仪','协议：Modbus TCP','功能码：03','站号：1','地址基准：五位参考地址','ID,名称,寄存器地址,类型,字节序,单位,倍率,用途,原始字节,参照值,允许偏差','pressure,油压,40201,u16,AB,MPa,0.01,连续量,04D2,12.34,0.001','flow,流量,40204,f32,CDAB,L/min,1,连续量,00004130,11,0','total,累计计数,40206,u32,ABCD,件,1,累计计数器,00000000,0,0'].join('\n');
 const sampleFrame=null /* PROTOCOL_EXAMPLE */;
 return {inspect,labels,extensions,registerGroups,pdf,pdfRows,split,base,sampleTable,sampleFrame}
})();
