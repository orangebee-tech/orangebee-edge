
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


 // A log or an extracted table with the SL/T 651 HEX envelope. The first
 // message fixes the schema. Explicitly labelled references are never training data.

 // Tab-separated first columns emitted by the built-in PDF/Word extractor.
 // A specification is never a captured observation, even if it has a valid CRC.
 function hydroTables(doc,source){
   if(!/(?:^|\n)\s*7e[ \t]*7e\t\s*(?:帧头|报头)/i.test(doc) ||
      !/F1[ \t]*F1/i.test(doc)||!/F0[ \t]*F0/i.test(doc))return null;
   const complete=[];
   let unfinished=0;
   for(const [p,page] of doc.split('\f').entries()){
     let table=null;
     for(const [j,line]of page.split('\n').entries()){
       const cols=line.trim().split('\t');
       if(cols.length<2)continue;
       const data=cols[0].replace(/\s/g,'').toUpperCase(),name=cols[1].trim();
       if(!/^(?:[A-F0-9]{2})+$/.test(data))continue;
       if(data==='7E7E'&&/^(帧头|报头)/.test(name)){
            if(table)unfinished++;
            table={line:j+1,raw:''}
       }
       if(!table)continue;
       table.raw+=data;
       if(table.raw.length>8224)throw Error('说明表的字节列超出范围，请截取单张完整表格。');
       if(/^CRC(?:16)?|^校验码/i.test(name)){
         if(/^(?:30|32|33)$/.test(table.raw.slice(20,22))&&table.raw.slice(22,23)==='0'){
           complete.push({kind:'sl651',where:source+(doc.includes('\f')?' · 第 '+(p+1)+' 页':''),at:table.line,
             frames:[],extensions:[],layout:table,ignored:0});
         }else unfinished++;
         table=null
       }
     }
     if(table)unfinished++
   }
   if(!complete.length)throw Error('已识别水文说明表，请选择从 7E 7E 帧头到 CRC 校验码的完整上行表格。');
   for(const item of complete)item.unfinished=unfinished;
   return complete
 }
 function hydroFile(doc,where){
   doc=doc.replace(/[\u00a0\u202f\u2007\u3000]/g,' ');
   const family=/SL\s*(?:\/\s*T\s*)?651(?!\d)/i;
   const hasName=family.test(doc);
   const envelope=/(?:^|\n)\s*(?:(?:验收报文|上行报文|原始报文|报文|接收数据|RX|HEX|样本)\s*[:：=]\s*)?7e[ \t]*7e(?:[ \t]*[a-f0-9]){22}/i;
   const declared=doc.match(/^\s*(?:通信协议|协议类型|协议|protocol)[ \t]*[:：=][ \t]*([^\n]+)/im)?.[1]?.trim();
   if(declared&&!family.test(declared))return null;
   if(!hasName&&(!envelope.test(doc)||/^(?:帧头|字段定义|寄存器表|header)\s*[:：=]/im.test(doc)))return null;
   if(/SL\s*(?:\/\s*T\s*)?651\s*[-—–－]\s*(?!2014\b)\d{4}/i.test(doc))throw Error('本次仅验证 SL/T 651-2014。请先核对协议年份。');
   const names=new Map(Object.entries({'水位':'39','实时水位':'39','河道水位':'39','瞬时河道水位':'39','电压':'38','供电电压':'38','电源电压':'38','当前降水量':'20',"1小时降水量":"1A","2小时降水量":"1B","3小时降水量":"1C","6小时降水量":"1D","12小时降水量":"1E","1分钟雨量":"21","5分钟雨量":"22","10分钟雨量":"23","30分钟雨量":"24","暴雨量":"25","取排水口流量 2":"29","取排水口流量 3":"2A","取排水口流量 4":"2B","取排水口流量 5":"2C","取排水口流量 6":"2D","取排水口流量 7":"2E","取排水口流量 8":"2F","总出库流量":"30","输水流量":"31","当前瞬时流速":"37","当前雨量":"20","日雨量":"1F","五分钟雨量":"22","5分钟时段累计降水量":"22","5分钟时段降水量":"22","5分钟降水量":"22","降水量累计值":"26","取排水口流量 1":"28","过闸总流量":"30","过闸流量":"31",'累计雨量':'26','累计降水量':'26','日降水量':'1F','瞬时流量':'27','断面平均流速':'36','上水位':'3B','下水位':'3A','遥测站状态字':'45'}));
   const frames=[],extensions=[];
   let ignored=0,active=null,part=null,hold=false;
   const push=(raw,line,holdout)=>{
      if(frames.length>=40)throw Error('一次最多 40 帧，请拆分日志。');
      if(hold&&!holdout)throw Error('验收报文应放在样本之后。');
      if(holdout)hold=true;
      if(!/^[a-f0-9\s]+$/i.test(raw))throw Error('第 '+line+' 行报文含非十六进制字符，请保留完整字节。');
      active={raw:raw.replace(/\s/g,'').toUpperCase(),line,holdout,refs:[]};
      frames.push(active)
   };
   const close=()=>{if(part){push(part.raw,part.line,part.holdout);part=null}};
   for(const [idx,s]of doc.split('\n').entries()){
     const line=idx+1;
     const x=s.trim().replace(/^\|\s*|\s*\|$/g,'');
     if(!x)continue;
     if(x.length>16384)throw Error('第 '+line+' 行过长，请拆分样本。');
     const fail=msg=>{throw Error('第 '+line+' 行，'+msg)};
     if(/^(?:发送确认报文|下行应答)\s*[:：]/.test(x)){
        close();ignored++;active=null;continue
     }
     if(/^扩展定义\s*[:：]/.test(x)){
        const v=split(x.replace(/^扩展定义\s*[:：]\s*/,''));
        if(v.length!==5||!/^[\da-f]{2}$/i.test(v[0])||!/^[\da-f]{2}$/i.test(v[1])||v[4].toUpperCase()!=='BCD')fail('扩展定义应为标识、定义字节、名称、单位、BCD，用逗号分隔。');
        extensions.push({code:v[0].toUpperCase(),def:v[1].toUpperCase(),name:v[2],unit:v[3],encoding:'BCD'});
        continue
     }
     const row=x.match(/^(?:(验收报文|上行报文|原始报文|报文|接收数据|RX|HEX|样本)\s*[:：=]\s*)?([a-f0-9][a-f0-9 \t]*)$/i);
     if(row&&(row[1]||/^7e\s*7e/i.test(row[2])||part)){
        const raw=row[2].replace(/\s/g,'');
        if(!row[1]&&part&&part.raw.length>=26&&part.raw.length<part.expected){
            part.raw+=raw;
            if(part.raw.length>=part.expected)close();
        }else{
            close();
            push(raw,line,row[1]==='验收报文');
        }
        continue
     }
     // Supplier column layouts, e.g. "7E 7E //帧头". The byte sequence is
     // reconstructed only from the leading column. Never concatenate prose.
     const cell=x.match(/^((?:[A-Fa-f0-9]{2}[ \t]*)+)(?:\/\/|\||\t|[ \t]+(?=[\u4E00-\u9FA5]))/);
     if(cell){
        const raw=cell[1].replace(/\s/g,'');
        if(!part&&raw.toUpperCase()==='7E7E'){part={raw,line,holdout:false,expected:Infinity};continue}
        if(part){
            part.raw+=raw;
            if(part.raw.length>=26)part.expected=2*(17+(parseInt(part.raw.slice(22,26),16)&4095));
            if(part.raw.length>=part.expected)close();
            continue
        }
        if(raw.length>26&&/^7E7E/i.test(raw)){push(raw,line,false);continue}
     }
     if(/^(?:验收报文|上行报文|原始报文|报文|接收数据|RX|HEX|样本)\s*[:：=]\s*\S|^7e\s*7e/i.test(x))fail('请把每帧完整报文放在一行，请勿省略字节。');
     // Labelled supplier examples can put both the element bytes and a
     // written reference on one line. The reference never sets the scale.
     const inline=x.match(/^(当前雨量|五分钟雨量|5分钟雨量|水位|电压)\s+([A-F\d]{2})(?:\s+[A-F\d]{2}){3,6}\s+\1为\s*(-?\d+(?:\.\d+)?)\s*(mm|m|V)[。.]?$/i);
     if(inline&&active){
        const code=names.get(inline[1]);
        if(inline[2].toUpperCase()!==code)fail('注释中的要素标识与名称不一致。');
        active.refs.push({code,value:inline[3],unit:inline[4]});continue
     }
     const ref=x.match(/^(?:参照\s*)?([^:=：]{1,24})\s*[:：=]\s*(.+)$/);
     if(ref){
         const label=ref[1].trim();
         const code=names.get(label)||names.get(label.replace(/\s+(?=分钟|小时)/g,''))||extensions.find(e=>e.name===label)?.code||(/^(?:0x)?[A-F0-9]{2}$/i.test(label)?label.slice(-2).toUpperCase():'');
         if(!code){if(x.startsWith('参照'))fail('参照测点未知，请使用两位要素标识。');continue}
         if(!active||part)fail('参照读数应放在对应的完整报文之后。');
         const m=ref[2].trim().match(code==='45'?/^([a-fA-F0-9]{8})\s+(HEX)$/:/^(-?\d+(?:\.\d+)?)\s*([^\d\s.+-]\S*)$/);
         if(!m)fail('参照读数应包含数值与单位，例如 水位：1.234 m。');
         const unit=({'米':'m','伏':'V','伏特':'V','毫米':'mm','m3/s':'m³/s'})[m[2]]||m[2];
         active.refs.push({code,value:m[1],unit});
     }
   }
   close();
   if(!frames.length)throw Error('已识别 SL/T 651-2014。还需要一条完整的 7E 7E 上行 HEX 报文及已知读数。仅凭协议名称不能核对设备。');
   if(frames.reduce((bytes,f)=>bytes+f.raw.length,0)>180000)throw Error('本批水文报文过多，请拆分文件。');
   return {kind:'sl651',where,frames,extensions,ignored}
 }
 // Logs/single request-response samples, distinct from an address table.
 // Propose the shape here, validate the complete frames independently in Rust.
 function nationalFile(sourceText,where){
    const doc=sourceText.replace(/[\u00a0\u202f\u2007\u3000]/g,' ');
    const mb=/\bmodbus(?:\b|rtu|tcp)|GB\s*\/\s*T\s*19582(?:\.[1-3])?(?!\d)/i;
    const water=/\bM[ -]?bus\b|GB\s*\/\s*T\s*36243(?!\d)|有线水表/i;
    const ft=/FT\s*1\.2|远动\s*101|IEC\s*60870[-– ]5[-– ]101|DL\s*\/\s*T\s*634\.5101|GB\s*\/\s*T\s*18657\.1(?!\d)/i;
    const lines=doc.split('\n');
    const key=/^(?:(?:通信)?(?:协议|规约)(?:类型)?|protocol)\s*[:：=]\s*(.+)$/i;
    const frame=/^(验收)?(?:上行帧|上行报文|报文|上行|原始报文|数据帧|FT1\.2)\s*[:：=]\s*(.*)$/i;
    const query=/^(验收)?(?:主机(?:发送)?|发送(?:数据|指令|码)?|TX|读请求|请求(?:报文)?|只读请求|Request|Command)\s*[:：=]\s*(.*)$/i;
    const answer=/^(?:从机(?:响应|应答|返回)?|接收(?:数据)?|返回(?:数据|报文|码)?|响应(?:报文)?|应答|RX|Response)\s*[:：=]\s*(.*)$/i;
    const rawLine=s=>/^(?:[a-f0-9]{2}[ \t]*)+$/i.test(s);
    const ftHeader=s=>/^68[a-f0-9]{4}68[a-f0-9]{4}/i.test(s);
    const envelope=s=>/^[a-f0-9]{2}0[1-4][a-f0-9]{12}$/i.test(s)||/^[a-f0-9]{4}00000006[a-f0-9]{2}0[1-4][a-f0-9]{8}$/i.test(s);
    const cleanHex=s=>s.replace(/[ \t]/g,'').toUpperCase();
    const waterHeader=h=>/^68[a-f0-9]{4}68[02]8[a-f0-9]{2}7[23][0-9]{8}/i.test(h);
    let stated='',isMb=false,isFt=false,marker=false,naked=false,rawFT=false,rawMeter=false;
    for(const src of lines){
       const l=src.trim();if(!l)continue;
       if(l.length>16384)throw Error('单行原文过长，限 16384 字符，请截取报文或表格。');
       const k=l.match(key);
       if(k){
          if(!mb.test(k[1])&&!ft.test(k[1])&&!water.test(k[1]))return null;
          if(stated&&stated!==k[1])throw Error('发现多份协议声明，请分开上传。');
          stated=k[1]
       }
       const q=l.match(query);
       if(q&&q[2]&&/^[0-9a-f]{2}/i.test(q[2]))marker=true;
       const f=l.match(frame);
       if(f&&ftHeader(cleanHex(f[2]))){rawFT=true;if(waterHeader(cleanHex(f[2])))rawMeter=true}
       const r=l.match(answer);if(r&&waterHeader(cleanHex(r[1]))){rawMeter=true;rawFT=true}
       if(l.length<=2048&&rawLine(l)){
          const h=cleanHex(l);if(ftHeader(h))rawFT=true;if(waterHeader(h))rawMeter=true;if(envelope(h))naked=true
       }
    }
    const meter=water.test(stated)||(!stated&&!ft.test(doc)&&(rawMeter||water.test(doc)));
    if(meter&&(mb.test(stated)||ft.test(stated)||marker))throw Error('水表、远动与 Modbus 报文请分开上传。');
    if(meter&&/(?:wireless\s+|w-?|无线\s*)m[- ]?bus|无线水表/i.test(stated||doc.slice(0,256)))throw Error('仅支持有线 M-Bus 明文响应。');
    if(meter&&/GB\s*\/\s*T\s*36243\s*[-—–－]\s*(?!2018\b)\d{4}/i.test(doc))throw Error('请核对水表标准年份。仅验证 GB/T 36243-2018 中的有线 M-Bus 子集。');
    isFt=meter||ft.test(stated)||(!stated&&(rawFT||ft.test(doc)));
    isMb=mb.test(stated)||(!stated&&(naked||marker||mb.test(doc)));
    if(!isFt&&(!isMb||(!marker&&!naked)))return null;
    if(isFt&&(marker||mb.test(stated)))throw Error('远动数据和 Modbus 请求请分开上传。');
    if(/GB\s*\/\s*T\s*(?:19582(?:\.[123])?\s*[-—–－]\s*(?!2008\b)\d{4}|18657\.1\s*[-—–－]\s*(?!2002\b)\d{4})/i.test(doc))throw Error('请核对国标年份。仅验证 GB/T 19582 的 2008 版、GB/T 18657.1 的 2002 版。');
    if(isFt&&/DL\s*\/\s*T\s*634\.5101\s*[-—–－]\s*(?!2022\b)\d{4}/i.test(doc))throw Error('请核对远动协议版本，本次仅按 101 无时标子集核对。');
    const hint=stated||doc.slice(0,256);
    if(!isFt&&/modbus[\s-]*ascii/i.test(hint))throw Error('本次仅验证 Modbus RTU 与 TCP 二进制报文。');
    const rtu=/(?:\bRTU\b|19582\.2\b)/i.test(hint);
    const tcp=/(?:\bTCP\b|19582\.3\b)/i.test(hint);
    if(!isFt&&tcp&&rtu)throw Error('请一次选择一种传输方式，RTU 和 TCP 分开核对。');
    let widths=null;
    const english=doc.match(/Link address\s*=\s*([12])\s*octets?.{0,60}?COT\s*=\s*([12])\s*octets?.{0,70}?ASDU address\s*=\s*([12])\s*octets?.{0,60}?IOA address\s*=\s*([123])\s*octets?/i);
    if(isFt&&!meter&&english)widths=english.slice(1).map(Number);
    const frames=[],table=new Map();
    let pending=null,active=null,hold=false;
    const push=row=>{
       if(frames.length>=40)throw Error('一次最多 40 组样本。');
       if(row.holdout)hold=true;
       if(!row.holdout&&hold)throw Error('验收报文必须放在所有样本后面。');
       active={...row,refs:[],fields:[]};
       frames.push(active)
    };
    for(const [i,src] of lines.entries()){
       const line=i+1;
       const fail=m=>{throw Error('第 '+line+' 行，'+m)};
       const l=src.trim();if(!l||/^(?:\/\/|#|来源\s*[:：])/.test(l)||key.test(l))continue;
       const bytes=value=>{
          const s=value.trim();
          if(!rawLine(s)||s.length>2048)fail('报文需为完整的十六进制字节对。');
          return cleanHex(s)
       };
       const wh=l.match(/^(?:地址宽度|101宽度|widths)\s*[:：=]\s*(.+)$/i);
       if(wh){
          const a=wh[1].split(/[,，、\s]+/);
          if(meter||!isFt||a.length!==4||!a.every((x,i)=>/^[12]$/.test(x)||(i===3&&x==='3')))fail('101 宽度按照链路、传送原因、公共地址、信息对象顺序给出，例如 2,1,2,2。');
          if(widths&&a.join()!=widths.join())fail('101 宽度定义冲突。');
          widths=a.map(Number);continue
       }
       // Some sensor manuals supply this regular, explicit 16-bit table and
       // standalone decimal reference statements. Never infer a scale by fitting.
       const entry=l.match(/^只读[\s|]+0x((?:[ \t]*[0-9a-f]){4})[\s|]+([^|,\s，]{1,24})[\s|]+(无符号|有符号)整型[，,\s]*16位.*?单位[：:]\s*(0\.0{0,5}1)?(mm|℃|cm|m|V|kPa|MPa)(?=$|[\s，,。|])/i);
       if(!isFt&&entry){
          const address=parseInt(cleanHex(entry[1]),16);
          if(table.has(address))fail('手册同一寄存器重复定义，请选定一个型号。');
          table.set(address,{address,name:entry[2],kind:entry[3]==='有符号'?'i16':'u16',decimals:entry[4]?entry[4].length-2:0,unit:entry[5]});
          continue
       }
       const applyResponse=raw=>{
          if(!pending)fail('缺少对应的主机请求，单独响应无法识别寄存器地址。');
          push({...pending,raw,responseLine:line});pending=null;
          const h=active.request,o=h.length===24?12:0;
          const address=parseInt(h.slice(o+4,o+8),16);
          if(!active.holdout&&/^0[34]$/.test(h.slice(o+2,o+4))&&h.slice(o+8,o+12)==='0001'&&table.has(address))active.fields.push({...table.get(address)})
       };
       const qq=l.match(query),rr=l.match(answer),ff=l.match(frame);
       if(qq){
          if(isFt||pending)fail('上一条请求缺少响应，或混入其他协议。');
          pending={line,request:bytes(qq[2]),holdout:!!qq[1]};
          active=null;continue
       }
       if(rr&&!isFt){applyResponse(bytes(rr[1]));continue}
       if(isFt&&(ff||rr)){
          push({line,raw:bytes(ff?ff[2]:rr[1]),holdout:!!ff?.[1]});continue
       }
       if(rawLine(l)){
          const h=bytes(l);
          if(isFt)push({line,raw:h,holdout:false});
          else if(pending)applyResponse(h);
          else {pending={request:h,line,holdout:false};active=null}
          continue
       }
       const d=l.match(/^(?:测点定义|测点|字段定义|字段)\s*[:：=]\s*(.*)$/);
       if(d){
          if(!active||pending)fail('请把测点定义放在对应响应或上行帧之后。');
          if(meter)fail('水表记录本身已指定读数类型和单位，不能手动覆盖。');
          const z=d[1].split(/[,，]/).map(s=>s.trim());
          if(z.length!==5||! /^(?:\d{1,8}|0x[0-9a-f]{1,6})$/i.test(z[0])||!z[1]||!z[2]||!/^[0-6]$/.test(z[3])||!z[4])fail('测点应填写地址、名称、类型、小数位、单位，例如 256,处理距离,u16,0,mm。');
          active.fields.push({address:Number(z[0]),name:z[1],kind:z[2].toLowerCase(),decimals:+z[3],unit:z[4]});continue
       }
       const bounds=l.match(/^(?:原码范围|有效原码)\s*[:：=]\s*(.+)$/);
       if(bounds){
          const x=bounds[1].split(/[,，]/).map(v=>v.trim());
          if(!active||pending||active.holdout||isFt||x.length!==3||!/^(?:\d{1,5}|0x[a-f0-9]{1,4})$/i.test(x[0])||!x.slice(1).every(s=>/^-?\d{1,5}$/.test(s)))fail('在样本测点定义后填入原码范围，依次给出地址、下限、上限。');
          const field=active.fields.find(f=>f.address===Number(x[0]));
          if(!field||!['u16','i16'].includes(field.kind)||field.rawMin!=null)fail('原码范围只接受已有的 16 位整数测点，每项限一次。');
          const lo=Number(x[1]),hi=Number(x[2]);
          if(lo>=hi||lo<(field.kind==='u16'?0:-32768)||hi>(field.kind==='u16'?65535:32767))fail('原码范围超出数据类型或上下限错误。');
          field.rawMin=lo;field.rawMax=hi;continue
       }
       const ref=l.match(/^(?:参照读数|参照值|参照|对照|期望值|expected)\s*[:：=]\s*(.*)$/i);
       const manual=l.match(/^说明[：:].{0,96}转换成十进制为\s*(-?\d+(?:\.\d+)?\s*(?:mm|℃|cm|m|V|kPa|MPa))\s*[。.]?$/);
       if(ref||manual){
          if(!active||pending)fail('请把参照放在对应的完整报文之后。');
          if(active.refs.length)fail('同一帧不能重复给出参照，请用逗号分隔多个读数。');
          const refs=(ref||manual)[1].split(/[,，]/);
          if(refs.length>128)fail('每组最多 128 项参照。');
          active.refs=refs.map(n=>{
             const z=n.trim().match(/^(-?\d+(?:\.\d+)?)(?:\s*([\p{L}μ%℃°][\p{L}\d℃°μ%²³/._-]*))?$/u);
             if(!z)fail('参照值应为普通十进制数字，可带单位。');
             return {value:z[1],...(z[2]?{unit:z[2]}:{})}
          });
          continue
       }
       if(/^(?:[0-9a-f][ \t]*){3,}$/i.test(l)||/^(?:验收|参照|原码范围|有效原码|地址宽度|0x[a-f0-9]{2}|[a-f0-9]{2}\s+[a-f0-9]{2}\s+[a-f0-9]{2}|(?:\d{2}|68)[0-9a-f]{10})/i.test(l)||ff)fail('疑似不完整的报文或定义，请逐行核对，不能忽略损坏帧。');
    }
    if(pending)throw Error('第 '+pending.line+' 行只发现请求，请补充对应响应。');
    if(!frames.length)throw Error(meter?'请粘贴有线水表的 72H 或 73H 上行响应。':isFt?'请粘贴完整的 68 开头、16 结尾的 101 从站数据帧。':'请提供成对的 Modbus 请求和响应。');
    return {kind:'national',protocol:meter?'gb-mbus':isFt?'gb-ft12':'gb-modbus',transport:meter?'mbus':isFt?'ft12':rtu?'rtu':tcp?'tcp':'auto',frames,widths,where}
 }
 function inspect(body,source,format){
    const doc=body.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    if(doc.length>1048576)throw Error('提取原文超过 1 MiB，请截取协议章节。');
    if(!doc.trim())throw Error('没有提取到可读的表格。请改用文字版手册或 CSV。');
    if(format==='json'||/^\s*(?:\{|\[\s*\{)/.test(doc))return jsonFile(doc,source);
    const layouts=hydroTables(doc,source);if(layouts)return layouts;
    const hydro=hydroFile(doc,source);if(hydro)return [hydro];
    const national=nationalFile(doc,source);if(national)return [national];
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
 async function pdf(file,signal,step,onePage=0){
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
       if(book.numPages>120&&!onePage)return {totalPages:book.numPages,needsPage:true,encoding:'PDF · '+book.numPages+' 页',sheets:[]};
       if(!Number.isInteger(onePage)||onePage<0||onePage>book.numPages)throw Error('选择的 PDF 页码超出范围。');
       const pages=[];let count=0;
       for(let i=onePage||1;i<=(onePage||book.numPages);i++){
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
       return {text:pages.join('\f'),sheets:[],totalPages:book.numPages,encoding:onePage?'PDF · 第 '+onePage+' / '+book.numPages+' 页':'PDF · '+pages.length+' 页'}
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
