'use strict';
// Static navigation for both standalone documents. No external icon font or network calls.
const modules = [
  ['library', 'edge', '设备接入', 'M8 3v5m8-5v5M5 8h14v2a7 7 0 0 1-14 0zM12 17v5'],
  ['watch', 'watch', '实时监控', 'M3 4h18v13H3ZM8 21h8m-4-4v4M6 11h3l2-4 3 7 2-3h2'],
  ['alarms', 'alarms', '报警管理', 'M12 3 2 20h20ZM12 9v4m0 3v.5'],
  ['twin', 'twin', '数字孪生', 'M3 7l9-5 9 5v10l-9 5-9-5V7zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5'],
];
const glyph = d => `<svg class="obNavIcon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="${d}"/></svg>`;
const gear = glyph('M10 3h4l.7 2.4 2 .95 2.3-.95 2 3.4-1.8 1.85v2.7L21 15.2l-2 3.4-2.3-.95-2 .95L14 21h-4l-.7-2.4-2-.95-2.3.95-2-3.4 1.8-1.85v-2.7L3 8.8l2-3.4 2.3.95 2-.95zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0');
const home = glyph('M4 4h16v13H10l-6 4zM8 9h8M8 12h5');
function navigation(assistant) {
  const items = modules.map(([group,route,label,path]) => {
    const content = glyph(path) + `<span>${label}</span>`;
    return assistant ? `<a href="/#${route}">${content}</a>` :
      `<button type="button" data-view="${group}">${content}</button>`;
  });
  if(assistant)items.push('<a href="/#storage">'+gear+'<span>系统设置</span></a>');
  return '<small class="obCap obModulesLabel">工作台</small><nav aria-label="工作台" id="' +
    (assistant ? 'obTools' : 'apps5') + '">' + items.join('') + '</nav>';
}
module.exports = {navigation, home, gear};
