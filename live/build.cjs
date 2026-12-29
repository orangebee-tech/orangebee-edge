'use strict';
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
process.chdir(__dirname);
execFileSync(process.execPath,['../console/build.cjs'],{stdio:'inherit'});
const read=f=>fs.readFileSync(f,'utf8');
const html=read('../target/OrangeBee-Edge.html')
.replace("connect-src 'none'; img-src data:","connect-src 'self'; img-src data: 'self'")
.replace("script-src 'unsafe-inline'","script-src 'self' 'unsafe-inline'")
.replace('OrangeBee Edge · 工程工作空间','OrangeBee Industrial AI OS')
.replace('<b>Edge</b>','<b>Industrial AI OS</b>')
.replace('<aside class="rail">','<aside class="rail"><nav id="apps5"><button data-view="library"><b>01</b> 设备接入</button><button data-view="watch"><b>02</b> 实时监控</button><button data-view="alarms"><b>03</b> 报警管理</button><button data-view="twin"><b>04</b> 数字孪生</button></nav>')
.replace(/<small>工程<\/small><nav>[\s\S]*?<\/nav>/,'<div id="engine7" hidden><span id="badge">2</span></div>')
.replace('<main>','<main><nav id="tabs7" role="tablist"></nav>')
.replace('采集监测</button>','模拟监测</button>')
.replace('<section id="studio">',()=>'<div id="plantLost" hidden>本机服务连接中断，实时读数已隐藏。请检查程序是否运行。</div>'+read('editor.html')+read('suite.html')+read('library.html')+read('live.html')+'<section id="studio">')
.replace('</style>',()=>read('library.css')+read('live.css')+read('suite.css')+read('editor.css')+read('navigation.css')+'</style>')
.replace('const provider=null;', 'const provider={host:"仅本机回环",model:"Qwen3-0.6B"};')
.replace("'外接模型'","'本机 Qwen3'")
.replace('if(core)setupStudio();',()=> 'if(core)setupStudio();\n'+read('live.js').replace('/* navigation */',()=>read('navigation.js')).replace('/* library */',()=>read('drawings.js')+read('library.js')+read('assembly.js')+read('viewport.js')+read('editor.js')+read('suite.js').replace('/* EXAMPLE */',()=>read('example.json').trim())))
.replace('仅输入框任务可发送。','此页仅发送输入框任务。')
.replace('timeout(45000)','timeout(140000)')
.replace('<h3>从工程任务开始</h3>','<h3>设备联调</h3><p>在快速接入中选择模板，核对读取范围。设备联调可切换各独立通道。原模拟监测和点表草稿独立运行。离开页面不会停止采集，结束时点退出服务。</p><h3>从工程任务开始</h3>');
fs.writeFileSync('../target/OrangeBee-Live.html',html);
