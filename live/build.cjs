'use strict';
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
process.chdir(__dirname);
execFileSync(process.execPath,['../console/build.cjs'],{stdio:'inherit'});
const read=f=>fs.readFileSync(f,'utf8');
const {navigation,home}=require('./modules.cjs');
const shared=read('industrial.css');
const version=read('Cargo.toml').match(/^version\s*=\s*"([^"]+)"/m)[1];
// The local market fetches its index on first use. Keep it out of both startup screens.
const marketIndex=require('./market-data.json');
require('./market-model.js').check(marketIndex);
fs.writeFileSync('../target/market-index.json.gz',require('node:zlib').gzipSync(JSON.stringify(marketIndex),{level:9}));
// PDF text extraction is loaded only by the protocol importer. The worker and
// API are pinned, local files. No CDN, remote fonts or JS actions from a PDF.
for(const part of ['pdf.min.mjs','pdf.worker.min.mjs']){
 const src=fs.readFileSync('pdfjs/'+part);
 fs.writeFileSync('../target/'+part+'.gz',require('node:zlib').gzipSync(src,{level:9}));
}
fs.writeFileSync('../target/OrangeBee-SignIn.html',read('signin.html').replace('/* SHARED */',()=>shared));
const html=read('../target/OrangeBee-Edge.html')
.replace("connect-src 'none'; img-src data:","connect-src 'self'; img-src data: 'self'")
.replace("script-src 'unsafe-inline'","script-src 'self' 'unsafe-inline'")
.replace('OrangeBee Edge · 工程工作空间','OrangeBee Industrial AI OS')
.replace('<body>','<body class="ob-workbench">')
.replace('<div>OrangeBee <b>Edge</b></div>','<div>橙蜂智能<small>Industrial AI OS</small></div>')
.replace('<span class="sectionName">',()=>'<div class="ob-primary"><a class="home11" href="/bot">'+home+'<span>工厂助手</span></a>'+navigation(false)+'</div><span class="sectionName">')
.replace('<button id="guide"',()=>'<button type="button" id="obGlobalSettings" data-view="settings" aria-label="系统设置" title="系统设置">'+require('./modules.cjs').gear+'<span>系统设置</span></button><button id="guide"')
.replace(/<small>工程<\/small><nav>[\s\S]*?<\/nav>/,'<div id="engine7" hidden><span id="badge">2</span></div>')
.replace('<main>',`<main><div id="obSubnav"><nav id="tabs7" role="tablist"></nav><div id="obQuick"><button type="button" id="obDeviceTools">配置工具</button><button type="button" class="primary" id="obNewDevice"><span aria-hidden="true">＋</span>添加设备</button></div></div><div id="panel7" role="tabpanel" tabindex="0">
<button type="button" id="return7" hidden><span aria-hidden="true">←</span><span id="returnLabel7"></span></button>
<section id="market" hidden aria-label="协议市场"></section>
<section id="engineering" hidden></section>
<section id="empty7" hidden><h1 id="emptyTitle7"></h1><div id="emptyCopy7"></div></section>`)
.replace('</main>','</div></main>')
.replace('采集监测</button>','模拟监测</button>')
.replace('<section id="studio">',()=>'<div id="plantLost" hidden>本机服务连接中断，实时读数已隐藏。请检查程序是否运行。</div>'+read('field.html')+read('editor.html')+read('suite.html').replace('<!-- STATION_ART -->',()=>require('./stations.cjs')())+read('library.html')+read('live.html')+'<section id="studio">')
.replace('<!-- production -->',()=>read('production.html'))
.replace('</style>',()=>read('library.css')+read('live.css')+read('suite.css')+read('editor.css')+read('navigation.css')+read('production.css')+'</style>')
.replace('const provider=null;', 'const provider={host:"仅本机回环",model:"Qwen3-0.6B"};')
.replace("'外接模型'","'本机 Qwen3'")
.replace('if(core)setupStudio();',()=> 'if(core)setupStudio();\n'+read('live.js').replace('/* navigation */',()=>read('navigation.js')).replace('/* library */',()=>read('drawings.js')+read('library.js')+read('assembly.js')+read('viewport.js')+read('editor.js')+read('suite.js').replace('/* EXAMPLE */',()=>read('example.json').trim())+read('production.js')+read('manual.js')+read('protocol-files.js').replace('null /* PROTOCOL_EXAMPLE */',()=>read('example.json').trim())+read('protocol-upload.js')+'\nconst obHydroExample='+JSON.stringify(read('examples/sl651-level.txt')).replace(/</g,'\\u003c')+';\n'+read('sl651-ui.js')+'\nconst obStandardExamples='+JSON.stringify(Object.fromEntries(['gb-level-rtu','gb-contact-rtu','gb-transmitter-rtu','gb-pump-tcp','gb-remote-count','gb-remote-station','gb-remote-bad','gb-meter-fixed','gb-meter-variable','sl651-m21f'].map(key=>[key,read('examples/'+key+'.txt')]))).replace(/</g,'\\u003c')+';\n'+read('national-ui.js')+read('market-model.js')+read('market.js')+read('series.js')+read('timeline.js')+read('field-ui.js')+'\n'+read('reading.js')+'\n'+read('daily.js')+'\n'+read('workspace.js').replace('@@WORKSPACE_VERSION@@',version)))
.replace('仅输入框任务可发送。','此页仅发送输入框任务。')
.replace('timeout(45000)','timeout(140000)')
.replace('工程工作空间使用指南','工作台使用指南')
.replace('<h3>从工程任务开始</h3>', '<div class="motion-settings"><label for="obMotion">页面切换</label><select id="obMotion"><option value="auto">跟随系统</option><option value="smooth">流畅切换</option><option value="off">立即切换</option></select></div><h3>从工程任务开始</h3>')
.replace('<h3>从工程任务开始</h3>','<h3>设备联调</h3><p>可在「设备接入 → 协议市场」按设备名称或标准号查找协议、核对支持范围和试用样例。在「设备管理」点「添加设备」，选择协议文件或设备模板，核对读取范围。设备联调可切换各独立通道。原模拟监测和点表草稿独立运行。离开页面不会停止采集。历史查询在「实时监控 → 趋势分析」，存储策略与配置备份统一在顶部的「系统设置」。</p><h3>从工程任务开始</h3>');
const workbench=html.replace('</style>',()=>read('workbench.css')+read('field.css')+'\n'+read('daily.css')+shared+read('industrial-workbench.css')+read('protocol-upload.css')+read('market.css')+read('workspace.css')+'</style>');
const logo=fs.readFileSync('../console/company.png').toString('base64');
const bot=read('bot.html').replace('<div id="obTools"></div>',()=>navigation(true)).replaceAll('@@LOGO@@',logo).replace('@@MODE@@','live').replace('@@FACTORY@@','')+'<template id="obArt">'+read('factory-mark.svg')+'</template>';
const assistant=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; img-src data: 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>橙蜂智能 · 工厂助手</title>
<style>*{box-sizing:border-box}body{margin:0;font:15px/1.6 "Microsoft YaHei UI",sans-serif}${read('bot.css')}${read('overview.css')}${shared}${read('industrial-assistant.css')}</style>
</head><body class="ob-assistant">${bot}<script>${read('openui/parser.min.js')}\n${read('openui/cards.js')}\n${read('reading.js')}\n${read('overview.js')}\n${read('rich-text.js')}\n${read('bot.js')}</script></body></html>`;
// Documentation uses the actual product controls, tokens, brand image and vector artwork.

const guide=read('components.html').replace('/* SHARED */',()=>shared)
  .replace('@@LOGO@@',logo).replace('@@VERSION@@',version)
  .replace('<!-- FACTORY -->',()=>read('factory-mark.svg'));
fs.writeFileSync('../target/OrangeBee-Components.html',guide);

// Both direct URLs work on their own. Reuse exactly the same precompiled screen
// for the first in-place switch, without shipping the other screen on startup.
const shell=read('app-shell.js').replace('@@SHELL_VERSION@@',version);
function buildScreen(name,key,source){
  const [,styles]=source.match(/<style>([\s\S]*?)<\/style>/);
  const [,markup]=source.match(/<body class="[^"]+">([\s\S]*?)<script>/);
  const scripts=read('motion.js')+'\n'+[...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n;\n');
  const literal=s=>'`'+s.replace(/\\/g,'\\\\').replace(/`/g,'\\`').replace(/\$\{/g,'\\$'+'{')+'`';
  const part='window.obShell7.install("'+key+'","'+version+'",\n'+literal(styles)+',\n'+literal(markup)+',\nfunction(){\n"use strict";\n'+scripts+'\n});';
  if(/<\/script/i.test(part)||part.includes('/* ORANGEBEE_SCREEN */'))throw Error('Unexpected script delimiter');
  new (require('node:vm').Script)(part,{filename:name+'.js'});
  const head=source.slice(0,source.indexOf('<style>'));
  const notice='<div id="obScreenNotice" role="alert" hidden style="padding:14px 20px;color:#8d3100;background:#fff3e8"></div>';
  const entry=head+'</head><body class="ob-'+key+'">'+notice+'<script>'+shell+'\n</script>\n<script>/* ORANGEBEE_SCREEN */\n'+part+'\n</script></body></html>';
  fs.writeFileSync('../target/OrangeBee-'+name+'.html',entry);
}
buildScreen('Live','workbench',workbench);
buildScreen('Bot','assistant',assistant);
