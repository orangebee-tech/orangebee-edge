'use strict';
const OrangeBee = (() => {
  const rules = Object.freeze({
    temperature: ['float', '°C'], cycle_time: ['float', 's'],
    part_count: ['int', 'pcs'], running: ['bool', '-']
  });
  const header = 'asset,property,address,type,unit';
  const good = [header,'ST02.GUN_A,temperature,PLC01.DB10.DBD0,float,°C',
    'ST02.GUN_B,temperature,PLC01.DB10.DBD4,float,°C',
    'ST02,cycle_time,PLC01.DB10.DBD8,float,s','ST02,part_count,PLC01.DB10.DBD12,int,pcs',
    'ST02,running,PLC01.DB10.DBX16.0,bool,-'].join('\n');
  const bad = good.replace('DBD4','DBD0').replace('float,s','float,ms');
  function check(csv) {
    const errors = [], rows = [], addresses = new Map(), targets = new Map();
    const issue = (line,message) => errors.push({line,message});
    if (typeof csv !== 'string' || csv.length > 500000) {
      issue(1,'仅接受 50 万字符以内的文本'); return {errors,rows};
    }
    const lines = csv.replace(/^\uFEFF/,'').split(/\r\n?|\n/);
    if (lines[0].trim() !== header) issue(1,'表头应为 '+header);
    if (lines.length > 5002) {issue(1,'请分批校验，每批最多 5000 行');return {errors,rows};}
    function register(map,key,n) {
      if (!map.has(key)) map.set(key,[]);
      map.get(key).push(n);
    }
    lines.slice(1).forEach((raw,i) => {
      const n=i+2;
      if (!raw.trim()) return;
      const fields=raw.split(',').map(s=>s.trim());
      if (fields.length!==5 || raw.includes('"') || fields.some(s=>!s)) {
        issue(n,'应有 5 个非空字段，暂不支持带引号的字段');return;
      }
      const [asset,property,address,type,unit]=fields;
      rows.push({asset,property,address,type,unit});
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(asset)) issue(n,'设备编号格式错误');
      if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,119}$/.test(address)) issue(n,'地址须含设备前缀且以字母开头');
      if (!Object.hasOwn(rules,property)) issue(n,'属性不在点表模板内');
      else {
        const [t,u]=rules[property];
        if (type!==t) issue(n,'类型应为 '+t);
        if (unit!==u) issue(n,'单位应为 '+u+'，请先确认源值及换算关系');
      }
      register(addresses,address.toUpperCase(),n);
      register(targets,asset.toUpperCase()+'/'+property,n);
    });
    for (const [map,label] of [[addresses,'源地址重复'],[targets,'设备属性重复']]) {
      for (const ids of map.values()) if (ids.length>1) {
        ids.forEach((line,i)=>issue(line,label+'，与第 '+ids[i===0?1:0]+' 行冲突'));
      }
    }
    if (!rows.length) issue(2,'至少需要一个点位');
    if (rows.length>5000) issue(5002,'点位上限为 5000');
    return {rows,errors:errors.sort((a,b)=>a.line-b.line)};
  }
  function manifest(csv,reviewed) {
    const {rows,errors}=check(csv);
    if (errors.length || reviewed!==true) throw new Error('请先通过校验并人工复核');
    return {version:'0.1.0',mode:'read-only',reviewed:true,exportedAt:new Date().toISOString(),points:rows};
  }
  return {good,bad,check,manifest};
})();
if (typeof module !== 'undefined') module.exports = OrangeBee;
