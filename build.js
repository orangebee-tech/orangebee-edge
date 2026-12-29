const fs=require('node:fs');
const read=name=>fs.readFileSync(__dirname+'/'+name,'utf8');
fs.writeFileSync(__dirname+'/standalone.html',read('index.html').replace('<script src="edge.js"></script>',()=>'<script>'+read('edge.js')+'</script>'));
