// Vector equipment drawings shared by catalog, profile preview and live link.
function equipment(id){
 const dark='#374345',ink='#263335',face='#d8dcd5',shade='#84918e',light='#f6f7f1',orange='#ed8535',lcd='#a9c9ba';
 const r=(x,y,w,h,c=face,rad=0)=>'<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="'+c+'" rx="'+rad+'"/>';
 const circle=(x,y,d,c=face)=>'<circle cx="'+x+'" cy="'+y+'" r="'+d+'" fill="'+c+'"/>';
 const line=(p,c="none",w=1.7)=>'<path d="'+p+'" fill="'+c+'" stroke-width="'+w+'"/>';
 const rep=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('');
 const box=(x,y,w,h,c=face)=>line('M'+x+' '+y+'l12 -7h'+w+'l-12 7z',light)+line('M'+(x+w)+' '+y+'l12 -7v'+h+'l-12 7z',shade)+r(x,y,w,h,c);
 const screen=(x,y,w=32,h=15)=>r(x,y,w,h,dark,2)+r(x+3,y+3,w-6,h-6,lcd)+line('M'+(x+6)+' '+(y+h-6)+'h4l3 -4l4 3l3 -2h2');
 const slots=(x,y,n=5)=>rep(n,i=>line('M'+x+' '+(y+i*5)+'h17'));
 const keys=(x,y,n=4)=>rep(n,i=>r(x+8*i,y,5,5,i?light:orange,1));
 const terminal=(x,y,n=6)=>rep(n,i=>r(x+10*i,y,10,10,shade)+circle(x+5+10*i,y+5,2.6,light));
 const rail=()=>box(14,35,118,49,dark)+rep(6,i=>r(20+i*18,31,17,59,i<2?shade:face)+r(23+i*18,40,11,24,dark)+circle(28+i*18,46,2.7,i<2?orange:lcd)+slots(23+i*18,72,2));
 let v='';
 switch(id){
 case 'weld':v=box(20,41,68,51,orange)+r(24,46,60,39,dark)+screen(28,51,30,16)+circle(70,59,7,shade)+slots(30,72,3)+circle(60,76,4,orange)+circle(74,76,4,light)+line('M74 76Q115 123 126 74L116 58', 'none',5)+line('M113 72l-10 -30l9 -5l15 30Z',orange)+line('M105 42l-6 -16l-19 -8','none',5)+line('M30 34V24h34v10','none',4);break;
 case 'drive':v=box(46,18,53,88,dark)+r(49,21,47,48,face)+screen(55,27,34,17)+circle(65,55,6,shade)+keys(75,52,2)+r(49,68,47,5,orange)+slots(53,79,4)+slots(76,79,4)+rep(7,i=>line('M103 '+(24+i*10)+'l5 -3'));break;
 case 'di':v=box(14,36,120,54)+r(19,44,27,39,dark)+r(23,49,19,12,shade)+keys(24,70,2)+terminal(50,38,8)+terminal(50,77,8)+r(50,50,80,24,dark)+rep(8,i=>r(53+10*i,54,5,6,i%3?orange:lcd)+r(53+10*i,64,5,6,shade));break;
 case 'relay':v=box(20,37,107,50,shade)+rep(4,i=>r(23+i*26,31,23,60,face)+r(26+i*26,43,17,34,dark)+r(29+i*26,48,11,9,orange)+line('M'+(31+i*26)+' 70l8 -8')+circle(34+i*26,37,3,shade)+circle(34+i*26,84,3,shade));break;
 case 'meter':v=box(37,27,73,74,dark)+r(42,32,63,64,face)+r(46,36,55,40,lcd)+rep(3,i=>line('M51 '+(44+i*12)+'h9m8 0h15m4 0h8','none',3))+keys(51,83,6);break;
 case 'air':v=box(13,33,122,61,shade)+r(17,36,76,55,face)+r(96,36,35,55,dark)+r(17,39,76,8,orange)+screen(99,43,29,18)+keys(100,65,3)+r(21,54,67,31,dark)+rep(5,i=>line('M26 '+(59+i*5)+'h57',shade,2))+r(17,94,19,5,dark)+r(111,94,19,5,dark);break;
 case 'flow':v=r(11,66,137,27,shade)+r(38,59,84,42,face,6)+r(24,54,13,51,dark,3)+r(122,54,13,51,dark,3)+r(68,43,24,16,shade)+circle(80,34,24,orange)+circle(80,34,19,face)+screen(65,25,30,17)+line('M60 80h40l-8 -6m8 6l-8 6','none',3);break;
 case 'climate':v=r(63,66,12,42,shade,4)+rep(5,i=>line('M63 '+(84+i*4)+'h12'))+box(41,22,65,55)+screen(48,31,50,26)+keys(55,64)+r(108,39,10,16,dark)+line('M118 47Q144 45 133 87','none',3);break;
 case 'cnc':v=box(12,29,125,68)+r(12,91,125,8,dark)+r(17,35,84,52,shade)+r(20,38,38,46,face)+r(59,38,38,46,face)+r(25,43,27,24,dark)+r(65,43,27,24,dark)+line('M54 51v20m9 -20v20','none',3)+r(104,35,29,52,dark)+screen(106,39,25,19)+keys(107,62,3)+circle(112,77,5,orange)+r(12,29,125,5,orange);break;
 case 'vision':v=box(59,37,68,48,dark)+r(68,44,53,34,orange)+slots(97,51,4)+r(36,46,47,36,shade,7)+circle(43,64,24,dark)+circle(43,64,18,shade)+circle(43,64,14,'#20383e')+circle(39,59,6,'#80b1ba')+r(132,45,13,12,shade)+line('M145 51q11 2 7 26','none',4);break;
 case 'robot':v=r(30,93,67,12,dark,3)+r(38,81,50,12,orange,4)+line('M53 84L24 38L41 30L79 75Z',orange)+circle(65,76,15,orange)+circle(65,76,9,shade)+line('M29 25L106 16L109 34L34 46Z',orange)+circle(34,35,14,orange)+circle(34,35,7,shade)+line('M103 31L120 61L134 55L116 19Z',orange)+circle(106,27,12,orange)+circle(106,27,6,shade)+circle(127,60,10,shade)+line('M127 69v8m-10 12v-12h20v12','none',5);break;
 default:v=rail()
 }
 return '<svg viewBox="0 0 160 120" aria-hidden="true" stroke="'+ink+'" stroke-width="1.65" stroke-linejoin="round"><ellipse cx="80" cy="102" rx="57" ry="6" fill="#303b3720" stroke="none"/>'+v+'</svg>';
}
